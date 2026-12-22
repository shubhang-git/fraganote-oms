import { Body, Controller, Delete, Get, HttpCode, Param, Patch, Post, Put, Query as Q, Res, UploadedFile, UseInterceptors } from '@nestjs/common';
import type { Response } from 'express';
import { z } from 'zod';
import { audit, bad, body, conflict, type Ctx, f, id as uuid, IdPipe, Me, missing, Perm, toAppError } from './core.js';
import { Db, sql, type Tx } from './db.js';
import { upload } from './files.js';
import { list, type Query, readSheet, sendFile } from './list.js';

const barcode = z.preprocess((v) => (typeof v === 'string' ? v.trim() || null : v), z.string().regex(/^[\x21-\x7e]{3,60}$/, 'must be 3 to 60 characters without spaces').nullish());
export function eanOk(e: string) {
  if (!/^(\d{8}|\d{12}|\d{13}|\d{14})$/.test(e)) return false;
  const d = [...e].reverse().map(Number);
  return d.reduce((s, x, i) => s + x * (i % 2 ? 3 : 1), 0) % 10 === 0;
}
const ean = z.preprocess((v) => (typeof v === 'string' ? v.trim() || null : v), z.string().refine(eanOk, 'is not a valid EAN/UPC (check digit does not match)').nullish());
const hsn = z.preprocess((v) => (typeof v === 'string' ? v.trim() || null : v), z.string().regex(/^(\d{4}|\d{6}|\d{8})$/, 'must be 4, 6 or 8 digits').nullish());

const product = z.object({
  name: f.text(), category_id: f.optId, brand_id: f.optId, description: f.opt(5000), hsn,
  gst_bp: z.coerce.number().int().min(0).max(10000), status: z.enum(['ACTIVE', 'INACTIVE']).default('ACTIVE'),
});
const skuFields = z.object({
  code: f.code, variant: f.opt(120), kind: z.enum(['SIMPLE', 'BUNDLE', 'COMBO', 'MULTIPACK', 'VIRTUAL']).default('SIMPLE'),
  stock_class: z.enum(['GOODS', 'FREEBIE', 'PACKAGING', 'CONSUMABLE']).default('GOODS'), tracking: z.enum(['NONE', 'BATCH', 'SERIAL']).default('NONE'),
  has_expiry: f.bool.default(false), barcode, ean, mrp_paise: f.int.default(0), price_paise: f.int.default(0), cost_paise: f.int.default(0),
  weight_g: f.optInt, length_mm: f.optInt, width_mm: f.optInt, height_mm: f.optInt, status: z.enum(['ACTIVE', 'INACTIVE', 'DISCONTINUED']).default('ACTIVE'),
});
type SkuIn = z.infer<typeof skuFields>;
const sku = skuFields.extend({ product_id: uuid });
const components = z.object({ components: z.array(z.object({ sku_id: uuid, qty: f.qty })).max(100) });

function skuRules(s: SkuIn) {
  if (s.kind !== 'SIMPLE' && s.tracking !== 'NONE') throw bad('A kit has no batch or serial of its own. Tracking belongs to its components');
  if (s.has_expiry && s.tracking !== 'BATCH') throw bad('Expiry dates need batch tracking');
  if (s.mrp_paise && s.price_paise > s.mrp_paise) throw bad('The selling price is higher than the MRP');
}

const IMPORT_COLUMNS = ['product_name', 'category', 'brand', 'hsn', 'gst_percent', 'description', 'sku_code', 'variant', 'type', 'stock_class', 'tracking', 'has_expiry', 'barcode', 'ean', 'mrp', 'selling_price', 'purchase_price', 'weight_g', 'length_mm', 'width_mm', 'height_mm', 'status', 'components'];

@Controller()
export class ProductController {
  constructor(private readonly db: Db) {}

  // Categories -------------------------------------------------------------
  @Perm('product.view') @Get('categories')
  categories(@Me() me: Ctx, @Q() q: Query, @Res() res: Response) {
    return list(this.db, me, {
      name: 'categories', module: 'product', sort: 'path', search: ['path'],
      from: sql`SELECT c.id, c.name, c.parent_id, c.active, coalesce(p.name || ' › ', '') || c.name path, (SELECT count(*)::int FROM products x WHERE x.category_id = c.id) products
        FROM categories c LEFT JOIN categories p ON p.id = c.parent_id WHERE c.company_id = ${me.companyId}::uuid`,
      columns: [['path', 'Category'], ['products', 'Products', 'int'], ['active', 'Active', 'bool']],
    }, q, res);
  }
  @Perm('product.create') @Post('categories')
  addCategory(@Me() me: Ctx, @Body(body(z.object({ name: f.text(80), parent_id: f.optId, active: f.bool.default(true) }))) b: any) { return this.saveCategory(me, null, b); }
  @Perm('product.edit') @Patch('categories/:id')
  editCategory(@Me() me: Ctx, @Param('id', IdPipe) id: string, @Body(body(z.object({ name: f.text(80), parent_id: f.optId, active: f.bool.default(true) }))) b: any) { return this.saveCategory(me, id, b); }
  private saveCategory(me: Ctx, id: string | null, b: { name: string; parent_id?: string | null; active: boolean }) {
    return this.db.$transaction(async (tx) => {
      const before = id ? await tx.categories.findFirst({ where: { id, company_id: me.companyId } }) : null;
      if (id && !before) throw missing('Category');
      if (b.parent_id) {
        const p = await tx.categories.findFirst({ where: { id: b.parent_id, company_id: me.companyId } });
        if (!p) throw missing('Parent category');
        if (p.parent_id || p.id === id) throw bad('Categories go two levels deep');
        if (id && (await tx.categories.count({ where: { parent_id: id } }))) throw bad('This category has sub-categories, so it must stay at the top level');
      }
      const after = id ? await tx.categories.update({ where: { id }, data: b }) : await tx.categories.create({ data: { ...b, company_id: me.companyId } });
      await audit(tx, me, id ? 'UPDATE' : 'CREATE', 'category', after.id, after.name, before, after);
      return after;
    });
  }

  // Products ---------------------------------------------------------------
  @Perm('product.view') @Get('products')
  products(@Me() me: Ctx, @Q() q: Query, @Res() res: Response) {
    return list(this.db, me, {
      name: 'products', module: 'product', sort: 'name', search: ['name', 'category', 'brand', 'hsn', 'sku_codes'],
      from: sql`SELECT p.*, c.name category, b.name brand, s.n skus, s.codes sku_codes FROM products p LEFT JOIN categories c ON c.id = p.category_id LEFT JOIN brands b ON b.id = p.brand_id
        LEFT JOIN LATERAL (SELECT count(*)::int n, string_agg(code, ', ' ORDER BY code) codes FROM skus WHERE product_id = p.id) s ON true
        WHERE p.company_id = ${me.companyId}::uuid`,
      columns: [['name', 'Product'], ['category', 'Category'], ['brand', 'Brand'], ['hsn', 'HSN', 'code'], ['gst_bp', 'GST', 'percent'], ['skus', 'SKUs', 'int'], ['sku_codes', 'SKU codes', 'code', 'hidden'], ['status', 'Status', 'status']],
    }, q, res);
  }
  private async links(tx: Tx, me: Ctx, b: { category_id?: string | null; brand_id?: string | null }) {
    if (b.category_id && !(await tx.categories.findFirst({ where: { id: b.category_id, company_id: me.companyId } }))) throw missing('Category');
    if (b.brand_id && !(await tx.brands.findFirst({ where: { id: b.brand_id, company_id: me.companyId } }))) throw missing('Brand');
  }
  /** Creates a product, optionally with its first SKU in the same step. */
  @Perm('product.create') @Post('products')
  addProduct(@Me() me: Ctx, @Body(body(product.extend({ sku: skuFields.optional() }))) { sku: first, ...b }: z.infer<typeof product> & { sku?: SkuIn }) {
    return this.db.$transaction(async (tx) => {
      await this.links(tx, me, b);
      const p = await tx.products.create({ data: { ...b, company_id: me.companyId } });
      await audit(tx, me, 'CREATE', 'product', p.id, p.name, null, p);
      return { ...p, sku: first ? await this.saveSku(tx, me, null, { ...first, product_id: p.id }) : null };
    });
  }
  @Perm('product.edit') @Patch('products/:id')
  editProduct(@Me() me: Ctx, @Param('id', IdPipe) id: string, @Body(body(product)) b: z.infer<typeof product>) {
    return this.db.$transaction(async (tx) => {
      const before = await tx.products.findFirst({ where: { id, company_id: me.companyId } });
      if (!before) throw missing('Product');
      await this.links(tx, me, b);
      const after = await tx.products.update({ where: { id }, data: b });
      await audit(tx, me, 'UPDATE', 'product', id, after.name, before, after);
      return after;
    });
  }

  // SKUs -------------------------------------------------------------------
  @Perm('product.view') @Get('skus')
  skus(@Me() me: Ctx, @Q() q: Query, @Res() res: Response) {
    return list(this.db, me, {
      name: 'skus', module: 'product', sort: 'code', search: ['code', 'product', 'variant', 'barcode', 'ean'], filters: ['product_id'],
      from: sql`SELECT s.*, p.name product, c.name category, b.name brand, p.hsn, p.gst_bp,
          (SELECT string_agg(k.code || ' × ' || kc.qty, ', ' ORDER BY k.code) FROM kit_components kc JOIN skus k ON k.id = kc.component_sku_id WHERE kc.kit_sku_id = s.id) components,
          (SELECT id FROM files WHERE owner_type = 'sku' AND owner_id = s.id AND deleted_at IS NULL ORDER BY created_at LIMIT 1) image_id
        FROM skus s JOIN products p ON p.id = s.product_id LEFT JOIN categories c ON c.id = p.category_id LEFT JOIN brands b ON b.id = p.brand_id
        WHERE s.company_id = ${me.companyId}::uuid`,
      columns: [['code', 'SKU', 'code'], ['product', 'Product'], ['variant', 'Variant'], ['kind', 'Type', 'status'], ['category', 'Category'], ['brand', 'Brand', 'text', 'hidden'], ['stock_class', 'Class', 'status', 'hidden'], ['tracking', 'Tracking', 'status'], ['barcode', 'Barcode', 'code'], ['ean', 'EAN/UPC', 'code', 'hidden'], ['hsn', 'HSN', 'code', 'hidden'], ['gst_bp', 'GST', 'percent'], ['mrp_paise', 'MRP', 'money'], ['price_paise', 'Selling price', 'money'], ['cost_paise', 'Purchase price', 'money'], ['weight_g', 'Weight (g)', 'int', 'hidden'], ['components', 'Components', 'text', 'hidden'], ['status', 'Status', 'status']],
    }, q, res);
  }
  @Perm('product.view') @Get('skus/template')
  template(@Res() res: Response) {
    return sendFile(res, 'sku-import-template', 'xlsx', IMPORT_COLUMNS.map((c) => [c, c]), []);
  }
  @Perm('product.view') @Get('skus/:id')
  async one(@Me() me: Ctx, @Param('id', IdPipe) id: string) {
    const [s] = await this.db.$queryRaw<any[]>`
      SELECT s.*, p.name product, p.hsn, p.gst_bp, EXISTS (SELECT 1 FROM stock_ledger l WHERE l.sku_id = s.id) has_history,
        coalesce((SELECT json_agg(json_build_object('sku_id', k.id, 'code', k.code, 'product', kp.name, 'qty', kc.qty) ORDER BY k.code)
          FROM kit_components kc JOIN skus k ON k.id = kc.component_sku_id JOIN products kp ON kp.id = k.product_id WHERE kc.kit_sku_id = s.id), '[]') components
      FROM skus s JOIN products p ON p.id = s.product_id WHERE s.id = ${id}::uuid AND s.company_id = ${me.companyId}::uuid`;
    if (!s) throw missing('SKU');
    return s;
  }
  private async saveSku(tx: Tx, me: Ctx, id: string | null, b: SkuIn & { product_id: string }) {
    skuRules(b);
    if (!(await tx.products.findFirst({ where: { id: b.product_id, company_id: me.companyId } }))) throw missing('Product');
    const before = id ? await tx.skus.findFirst({ where: { id, company_id: me.companyId } }) : null;
    if (id && !before) throw missing('SKU');
    if (before && before.kind !== 'SIMPLE' && b.kind === 'SIMPLE') await tx.kit_components.deleteMany({ where: { kit_sku_id: id! } });
    const after = id ? await tx.skus.update({ where: { id }, data: b }) : await tx.skus.create({ data: { ...b, company_id: me.companyId } });
    await audit(tx, me, id ? 'UPDATE' : 'CREATE', 'sku', after.id, after.code, before, after);
    return after;
  }
  @Perm('product.create') @Post('skus')
  addSku(@Me() me: Ctx, @Body(body(sku)) b: z.infer<typeof sku>) {
    return this.db.$transaction((tx) => this.saveSku(tx, me, null, b));
  }
  @Perm('product.edit') @Patch('skus/:id')
  editSku(@Me() me: Ctx, @Param('id', IdPipe) id: string, @Body(body(sku)) b: z.infer<typeof sku>) {
    return this.db.$transaction((tx) => this.saveSku(tx, me, id, b));
  }
  @Perm('product.edit') @Post('skus/status') @HttpCode(200)
  bulkStatus(@Me() me: Ctx, @Body(body(z.object({ ids: z.array(uuid).min(1).max(500), status: z.enum(['ACTIVE', 'INACTIVE', 'DISCONTINUED']) }))) b: { ids: string[]; status: string }) {
    return this.db.$transaction(async (tx) => {
      const rows = await tx.skus.findMany({ where: { id: { in: b.ids }, company_id: me.companyId, NOT: { status: b.status } } });
      await tx.skus.updateMany({ where: { id: { in: rows.map((r) => r.id) } }, data: { status: b.status } });
      for (const r of rows) await audit(tx, me, 'UPDATE', 'sku', r.id, r.code, { status: r.status }, { status: b.status });
      return { updated: rows.length };
    });
  }
  @Perm('product.delete') @Delete('skus/:id')
  dropSku(@Me() me: Ctx, @Param('id', IdPipe) id: string) {
    return this.db.$transaction(async (tx) => {
      const s = await tx.skus.findFirst({ where: { id, company_id: me.companyId } });
      if (!s) throw missing('SKU');
      if (await tx.stock_ledger.count({ where: { sku_id: id } })) throw conflict(`${s.code} has stock history, so it cannot be deleted. Mark it Discontinued instead`);
      if (await tx.kit_components.count({ where: { component_sku_id: id } })) throw conflict(`${s.code} is used in a kit. Remove it from the kit first`);
      await tx.kit_components.deleteMany({ where: { kit_sku_id: id } });
      await tx.sku_settings.deleteMany({ where: { sku_id: id } });
      await tx.skus.delete({ where: { id } });
      await audit(tx, me, 'DELETE', 'sku', id, s.code, s);
      return { ok: true };
    });
  }
  private async setComponents(tx: Tx, me: Ctx, kit: { id: string; code: string; kind: string }, items: { sku_id: string; qty: number }[]) {
    if (kit.kind === 'SIMPLE') throw bad(`${kit.code} is a simple SKU. Change its type to add components`);
    if (new Set(items.map((i) => i.sku_id)).size !== items.length) throw bad('Each component can be listed once');
    if (kit.kind === 'VIRTUAL' && items.length > 1) throw bad('A virtual SKU points to exactly one real SKU');
    const read = async () => (await tx.$queryRaw<any[]>`SELECT string_agg(s.code || ' × ' || c.qty, ', ' ORDER BY s.code) x FROM kit_components c JOIN skus s ON s.id = c.component_sku_id WHERE c.kit_sku_id = ${kit.id}::uuid`)[0].x;
    const before = await read();
    await tx.kit_components.deleteMany({ where: { kit_sku_id: kit.id } });
    await tx.kit_components.createMany({ data: items.map((i) => ({ kit_sku_id: kit.id, component_sku_id: i.sku_id, qty: i.qty })) });
    await audit(tx, me, 'COMPONENTS', 'sku', kit.id, kit.code, { components: before }, { components: await read() });
  }
  @Perm('product.edit') @Put('skus/:id/components')
  components(@Me() me: Ctx, @Param('id', IdPipe) id: string, @Body(body(components)) b: z.infer<typeof components>) {
    return this.db.$transaction(async (tx) => {
      const kit = await tx.skus.findFirst({ where: { id, company_id: me.companyId } });
      if (!kit) throw missing('SKU');
      await this.setComponents(tx, me, kit, b.components);
      return { ok: true };
    });
  }

  /** Creates or updates SKUs by code. Every row is checked, and one bad row means nothing is saved. */
  @Perm('product.import') @Post('skus/import') @HttpCode(200) @UseInterceptors(upload(10))
  async import(@Me() me: Ctx, @UploadedFile() file: any, @Q('dry_run') dry?: string) {
    const { heads, rows } = await readSheet(file);
    for (const h of ['product_name', 'sku_code']) if (!heads.includes(h)) throw bad(`The file needs a ${h} column. Download the template to see the layout`);
    const unknown = heads.filter((h) => !IMPORT_COLUMNS.includes(h));
    if (unknown.length) throw bad(`Unknown column: ${unknown.join(', ')}. Column names must match the template`);
    const errors: { line: number; message: string }[] = [];
    let created = 0, updated = 0;
    const rupees = (v: string) => { const n = Number(v.replace(/[₹,\s]/g, '')); if (!Number.isFinite(n) || n < 0) throw bad(`${v} is not an amount`); return Math.round(n * 100); };
    const DRY = new Error('dry run');
    const seen = new Set<string>(), kits: { line: number; code: string; text: string }[] = [];
    try {
      await this.db.$transaction(async (tx) => {
        const cats = new Map((await tx.categories.findMany({ where: { company_id: me.companyId } })).map((c) => [c.name.toLowerCase(), c.id]));
        const brands = new Map((await tx.brands.findMany({ where: { company_id: me.companyId } })).map((c) => [c.name.toLowerCase(), c.id]));
        const prods = new Map((await tx.products.findMany({ where: { company_id: me.companyId } })).map((p) => [p.name.toLowerCase(), p]));
        const touched = new Set<string>();
        const codes = new Map((await tx.skus.findMany({ where: { company_id: me.companyId } })).map((s) => [s.code, s]));
        for (const { line, data: d } of rows) {
          await tx.$executeRaw`SAVEPOINT import_row`;
          try {
            const has = (k: string) => heads.includes(k) && d[k] !== '';
            const code = (d.sku_code ?? '').toUpperCase();
            if (seen.has(code)) throw bad(`SKU ${code} appears twice in the file`);
            seen.add(code);
            const old = codes.get(code);
            let categoryId: string | undefined, brandId: string | undefined;
            if (has('category') && !(categoryId = cats.get(d.category.toLowerCase()))) {
              categoryId = (await tx.categories.create({ data: { company_id: me.companyId, name: d.category } })).id;
              cats.set(d.category.toLowerCase(), categoryId);
            }
            if (has('brand') && !(brandId = brands.get(d.brand.toLowerCase()))) throw bad(`Brand "${d.brand}" does not exist. Add it under Company first`);
            const key = (d.product_name ?? '').toLowerCase();
            let p = prods.get(key);
            const pin = body(product).transform({
              name: d.product_name, category_id: categoryId ?? p?.category_id, brand_id: brandId ?? p?.brand_id, description: has('description') ? d.description : p?.description,
              hsn: has('hsn') ? d.hsn : p?.hsn, gst_bp: has('gst_percent') ? Math.round(Number(d.gst_percent.replace('%', '')) * 100) : p?.gst_bp ?? 1800, status: p?.status ?? 'ACTIVE',
            });
            if (!p) p = await tx.products.create({ data: { ...pin, company_id: me.companyId } });
            else if (!touched.has(p.id)) p = await tx.products.update({ where: { id: p.id }, data: pin });
            touched.add(p.id);
            prods.set(key, p);
            const yes = /^(y|yes|true|1)$/i;
            const sin = body(skuFields).transform({
              code, variant: has('variant') ? d.variant : old?.variant, kind: has('type') ? d.type.toUpperCase() : old?.kind ?? 'SIMPLE',
              stock_class: has('stock_class') ? d.stock_class.toUpperCase() : old?.stock_class ?? 'GOODS', tracking: has('tracking') ? d.tracking.toUpperCase() : old?.tracking ?? 'NONE',
              has_expiry: has('has_expiry') ? yes.test(d.has_expiry) : old?.has_expiry ?? false, barcode: has('barcode') ? d.barcode : old?.barcode, ean: has('ean') ? d.ean : old?.ean,
              mrp_paise: has('mrp') ? rupees(d.mrp) : old?.mrp_paise ?? 0, price_paise: has('selling_price') ? rupees(d.selling_price) : old?.price_paise ?? 0,
              cost_paise: has('purchase_price') ? rupees(d.purchase_price) : old?.cost_paise ?? 0,
              ...Object.fromEntries((['weight_g', 'length_mm', 'width_mm', 'height_mm'] as const).map((k) => [k, has(k) ? d[k] : old?.[k]])),
              status: has('status') ? d.status.toUpperCase() : old?.status ?? 'ACTIVE',
            });
            await this.saveSku(tx, me, old?.id ?? null, { ...sin, product_id: p.id });
            old ? updated++ : created++;
            if (has('components')) kits.push({ line, code, text: d.components });
            await tx.$executeRaw`RELEASE SAVEPOINT import_row`;
          } catch (e) {
            await tx.$executeRaw`ROLLBACK TO SAVEPOINT import_row`;
            const err = toAppError(e);
            if (!err) throw e;
            errors.push({ line, message: err.message });
          }
        }
        // Components last, so a kit can refer to SKUs further down the file. Format: "SKU-A x 2, SKU-B x 1".
        for (const k of errors.length ? [] : kits) {
          await tx.$executeRaw`SAVEPOINT import_row`;
          try {
            const items = [];
            for (const part of k.text.split(/[,;]/).map((x) => x.trim()).filter(Boolean)) {
              const m = part.match(/^(\S+)(?:\s*[x×*]\s*|\s+)(\d+)$/i) ?? part.match(/^(\S+)$/);
              const c = m && (await tx.skus.findUnique({ where: { company_id_code: { company_id: me.companyId, code: m[1].toUpperCase() } } }));
              if (!c) throw bad(`Component "${part}" not found. Write components as "SKU-A x 2, SKU-B x 1"`);
              items.push({ sku_id: c.id, qty: Number(m![2] ?? 1) });
            }
            const kit = await tx.skus.findUniqueOrThrow({ where: { company_id_code: { company_id: me.companyId, code: k.code } } });
            await this.setComponents(tx, me, kit, items);
          } catch (e) {
            await tx.$executeRaw`ROLLBACK TO SAVEPOINT import_row`;
            const err = toAppError(e);
            if (!err) throw e;
            errors.push({ line: k.line, message: err.message });
          }
        }
        if (errors.length || dry === 'true') throw DRY;
        await audit(tx, me, 'IMPORT', 'sku', null, `${created} new, ${updated} updated`);
      });
    } catch (e) {
      if (e !== DRY) throw e;
    }
    return { saved: !errors.length && dry !== 'true', created, updated, rows: rows.length, errors: errors.slice(0, 200), error_count: errors.length };
  }
}
