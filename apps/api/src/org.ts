import { Body, Controller, Delete, Get, HttpCode, Param, Patch, Post, Query as Q, Res } from '@nestjs/common';
import type { Response } from 'express';
import { z } from 'zod';
import { audit, bad, body, conflict, type Ctx, f, IdPipe, Me, missing, Perm, SuperAdmin } from './core.js';
import { Db, sql, type Tx } from './db.js';
import { list, type Query } from './list.js';
import { ROLE_TEMPLATES } from './permissions.js';

export const DOC_TYPES: Record<string, [label: string, prefix: string]> = {
  INVOICE: ['Invoice', 'INV'], TRANSFER: ['Stock transfer', 'TRF'], STOCK_COUNT: ['Stock count', 'CNT'],
};

export async function createCompany(tx: Tx, ctx: Ctx, data: { code: string; legal_name: string }) {
  const c = await tx.companies.create({ data });
  await tx.number_series.createMany({ data: Object.entries(DOC_TYPES).map(([doc_type, [, prefix]]) => ({ company_id: c.id, doc_type, prefix })) });
  await tx.tax_rates.createMany({ data: [0, 500, 1800, 4000].map((r) => ({ company_id: c.id, name: `GST ${r / 100}%`, rate_bp: r })) });
  await tx.roles.createMany({ data: ROLE_TEMPLATES.map((r) => ({ ...r, company_id: c.id })) });
  if (ctx.user.id) await tx.company_users.create({ data: { company_id: c.id, user_id: ctx.user.id, department: 'Administration' } });
  await audit(tx, { ...ctx, companyId: c.id } as Ctx, 'CREATE', 'company', c.id, c.legal_name, null, c);
  return c;
}

const company = z.object({
  legal_name: f.text(), trade_name: f.opt(), gstin: f.gstin, pan: f.pan, cin: f.opt(21), email: f.optEmail, phone: f.phone, website: f.opt(),
  fy_start_month: z.coerce.number().int().min(1).max(12), prices_include_tax: f.bool, default_gst_bp: z.coerce.number().int().min(0).max(10000),
  self_approval: f.bool, timezone: z.string().refine((t) => { try { new Date().toLocaleString('en', { timeZone: t }); return true; } catch { return false; } }, 'is not a known time zone'),
}).partial();
const address = z.object({
  kind: z.enum(['REGISTERED', 'BILLING', 'SHIPPING', 'BRANCH']), label: f.text(80), line1: f.text(), line2: f.opt(), city: f.text(80), state: f.text(80),
  pincode: f.pincode, gstin: f.gstin, contact_name: f.opt(), phone: f.phone, email: f.optEmail, is_default: f.bool.default(false),
});
const brand = z.object({ code: f.code, name: f.text(), active: f.bool.default(true) });
export const CHANNEL_KINDS = ['SHOPIFY', 'WOOCOMMERCE', 'AMAZON', 'FLIPKART', 'MYNTRA', 'NYKAA', 'BLINKIT', 'ZEPTO', 'MANUAL', 'B2B', 'API', 'OTHER'] as const;
const channel = z.object({ code: f.code, name: f.text(), kind: z.enum(CHANNEL_KINDS), brand_id: f.optId, active: f.bool.default(true) });
const tax = z.object({ name: f.text(40), rate_bp: z.coerce.number().int().min(0).max(10000), active: f.bool.default(true) });
const series = z.object({ prefix: z.string().trim().toUpperCase().regex(/^[A-Z0-9-]{1,8}$/, 'use 1 to 8 letters, digits or -'), include_fy: f.bool, padding: z.coerce.number().int().min(1).max(10), next_no: z.coerce.number().int().min(1) });

@Controller()
export class OrgController {
  constructor(private readonly db: Db) {}

  @SuperAdmin() @Get('companies')
  companies() {
    return this.db.companies.findMany({ orderBy: { created_at: 'asc' } });
  }
  @SuperAdmin() @Post('companies')
  addCompany(@Me() me: Ctx, @Body(body(z.object({ code: f.code, legal_name: f.text() }))) b: { code: string; legal_name: string }) {
    return this.db.$transaction((tx) => createCompany(tx, me, b));
  }
  @SuperAdmin() @Patch('companies/:id')
  async companyActive(@Me() me: Ctx, @Param('id', IdPipe) id: string, @Body(body(z.object({ active: f.bool }))) b: { active: boolean }) {
    if (!b.active && (await this.db.companies.count({ where: { active: true, NOT: { id } } })) === 0) throw conflict('At least one company must stay active');
    const before = await this.db.companies.findUnique({ where: { id } });
    if (!before) throw missing('Company');
    const after = await this.db.companies.update({ where: { id }, data: b });
    await audit(this.db, me, 'UPDATE', 'company', id, after.legal_name, before, after);
    return after;
  }

  @Perm('company.view') @Get('company')
  company(@Me() me: Ctx) {
    return this.db.companies.findUniqueOrThrow({ where: { id: me.companyId } });
  }
  @Perm('company.edit') @Patch('company')
  async edit(@Me() me: Ctx, @Body(body(company)) b: z.infer<typeof company>) {
    return this.db.$transaction(async (tx) => {
      const before = await tx.companies.findUniqueOrThrow({ where: { id: me.companyId } });
      const gstin = b.gstin === undefined ? before.gstin : b.gstin, pan = b.pan === undefined ? before.pan : b.pan;
      if (gstin && pan && gstin.slice(2, 12) !== pan) throw bad('The PAN does not match the PAN inside the GSTIN');
      const after = await tx.companies.update({ where: { id: me.companyId }, data: b });
      await audit(tx, me, 'UPDATE', 'company', after.id, after.legal_name, before, after);
      return after;
    });
  }

  // Addresses, brands, channels and tax rates share the same four operations.
  @Perm('company.view') @Get('company/addresses')
  addresses(@Me() me: Ctx, @Q() q: Query, @Res() res: Response) {
    return list(this.db, me, {
      name: 'addresses', module: 'company', sort: 'label', search: ['label', 'line1', 'city', 'pincode'],
      from: sql`SELECT * FROM company_addresses WHERE company_id = ${me.companyId}::uuid AND deleted_at IS NULL`,
      columns: [['label', 'Name'], ['kind', 'Type', 'status'], ['line1', 'Address'], ['line2', 'Address line 2', 'text', 'hidden'], ['city', 'City'], ['state', 'State'], ['pincode', 'PIN code', 'code'], ['gstin', 'GSTIN', 'code'], ['contact_name', 'Contact'], ['phone', 'Phone'], ['email', 'Email', 'text', 'hidden'], ['is_default', 'Default', 'bool']],
    }, q, res);
  }
  @Perm('company.view') @Get('company/brands')
  brands(@Me() me: Ctx, @Q() q: Query, @Res() res: Response) {
    return list(this.db, me, {
      name: 'brands', module: 'company', sort: 'name', search: ['code', 'name'],
      from: sql`SELECT b.*, (SELECT count(*)::int FROM products p WHERE p.brand_id = b.id) products FROM brands b WHERE b.company_id = ${me.companyId}::uuid`,
      columns: [['code', 'Code', 'code'], ['name', 'Brand'], ['products', 'Products', 'int'], ['active', 'Active', 'bool']],
    }, q, res);
  }
  @Perm('company.view') @Get('company/channels')
  channels(@Me() me: Ctx, @Q() q: Query, @Res() res: Response) {
    return list(this.db, me, {
      name: 'channels', module: 'company', sort: 'name', search: ['code', 'name', 'kind'],
      from: sql`SELECT c.*, b.name brand FROM channels c LEFT JOIN brands b ON b.id = c.brand_id WHERE c.company_id = ${me.companyId}::uuid`,
      columns: [['code', 'Code', 'code'], ['name', 'Channel'], ['kind', 'Platform', 'status'], ['brand', 'Brand'], ['active', 'Active', 'bool']],
    }, q, res);
  }
  @Perm('company.view') @Get('company/tax-rates')
  taxes(@Me() me: Ctx, @Q() q: Query, @Res() res: Response) {
    return list(this.db, me, {
      name: 'tax-rates', module: 'company', sort: 'rate_bp', search: ['name'],
      from: sql`SELECT * FROM tax_rates WHERE company_id = ${me.companyId}::uuid`,
      columns: [['name', 'Name'], ['rate_bp', 'Rate', 'percent'], ['active', 'Active', 'bool']],
    }, q, res);
  }

  @Perm('company.edit') @Post('company/addresses')
  addAddress(@Me() me: Ctx, @Body(body(address)) b: any) { return this.save(me, 'company_addresses', 'address', null, b); }
  @Perm('company.edit') @Patch('company/addresses/:id')
  editAddress(@Me() me: Ctx, @Param('id', IdPipe) id: string, @Body(body(address)) b: any) { return this.save(me, 'company_addresses', 'address', id, b); }
  @Perm('company.edit') @Delete('company/addresses/:id')
  dropAddress(@Me() me: Ctx, @Param('id', IdPipe) id: string) { return this.save(me, 'company_addresses', 'address', id, { deleted_at: new Date() }); }
  @Perm('company.edit') @Post('company/brands')
  addBrand(@Me() me: Ctx, @Body(body(brand)) b: any) { return this.save(me, 'brands', 'brand', null, b); }
  @Perm('company.edit') @Patch('company/brands/:id')
  editBrand(@Me() me: Ctx, @Param('id', IdPipe) id: string, @Body(body(brand)) b: any) { return this.save(me, 'brands', 'brand', id, b); }
  @Perm('company.edit') @Post('company/channels')
  addChannel(@Me() me: Ctx, @Body(body(channel)) b: any) { return this.save(me, 'channels', 'channel', null, b); }
  @Perm('company.edit') @Patch('company/channels/:id')
  editChannel(@Me() me: Ctx, @Param('id', IdPipe) id: string, @Body(body(channel)) b: any) { return this.save(me, 'channels', 'channel', id, b); }
  @Perm('company.edit') @Post('company/tax-rates')
  addTax(@Me() me: Ctx, @Body(body(tax)) b: any) { return this.save(me, 'tax_rates', 'tax rate', null, b); }
  @Perm('company.edit') @Patch('company/tax-rates/:id')
  editTax(@Me() me: Ctx, @Param('id', IdPipe) id: string, @Body(body(tax)) b: any) { return this.save(me, 'tax_rates', 'tax rate', id, b); }

  private save(me: Ctx, table: 'company_addresses' | 'brands' | 'channels' | 'tax_rates', label: string, id: string | null, data: any) {
    return this.db.$transaction(async (tx) => {
      const t = tx[table] as any;
      if (data.brand_id && !(await tx.brands.findFirst({ where: { id: data.brand_id, company_id: me.companyId } }))) throw missing('Brand');
      if (data.is_default) await tx.company_addresses.updateMany({ where: { company_id: me.companyId, kind: data.kind }, data: { is_default: false } });
      const before = id ? await t.findFirst({ where: { id, company_id: me.companyId } }) : null;
      if (id && !before) throw missing(label);
      const after = id ? await t.update({ where: { id }, data }) : await t.create({ data: { ...data, company_id: me.companyId } });
      await audit(tx, me, !id ? 'CREATE' : data.deleted_at ? 'DELETE' : 'UPDATE', label, after.id, after.name ?? after.label, before, after);
      return after;
    });
  }

  @Perm('company.view') @Get('company/number-series')
  async series(@Me() me: Ctx) {
    const rows = await this.db.number_series.findMany({ where: { company_id: me.companyId }, orderBy: { doc_type: 'asc' } });
    return rows.map((r) => ({ ...r, label: DOC_TYPES[r.doc_type]?.[0] ?? r.doc_type }));
  }
  @Perm('company.edit') @Patch('company/number-series/:id') @HttpCode(200)
  editSeries(@Me() me: Ctx, @Param('id', IdPipe) id: string, @Body(body(series)) b: z.infer<typeof series>) {
    return this.db.$transaction(async (tx) => {
      const before = await tx.number_series.findFirst({ where: { id, company_id: me.companyId } });
      if (!before) throw missing('Number series');
      const length = b.prefix.length + (b.include_fy ? 6 : 0) + 1 + b.padding;
      if (before.doc_type === 'INVOICE' && length > 16) throw bad(`GST allows at most 16 characters in an invoice number. This format uses ${length}`);
      if (b.prefix === before.prefix && b.include_fy === before.include_fy && b.next_no < before.next_no) throw conflict(`Numbers up to ${before.next_no - 1} are already used with this prefix`);
      const after = await tx.number_series.update({ where: { id }, data: b });
      await audit(tx, me, 'UPDATE', 'number series', id, DOC_TYPES[before.doc_type]?.[0], before, after);
      return after;
    });
  }
}
