import { Body, Controller, Get, Headers, HttpCode, Param, Post, Put, Query as Q, Res, UploadedFile, UseInterceptors } from '@nestjs/common';
import type { Response } from 'express';
import { z } from 'zod';
import { audit, bad, body, conflict, type Ctx, f, id as uuid, IdPipe, Me, missing, Perm, toAppError } from './core.js';
import { Db, Prisma, sql, type Tx } from './db.js';
import { upload } from './files.js';
import { type Col, list, type Query, readSheet, sendFile } from './list.js';
import { BUCKETS, type Line, MANUAL_BUCKETS, StockEngine } from './stock.js';

const line = z.object({
  sku_id: uuid, bin_id: f.optId, lot_no: f.opt(80), mfg_date: f.date, exp_date: f.date,
  bucket: z.enum(MANUAL_BUCKETS).default('AVAILABLE'), qty: z.coerce.number().int('must be a whole number').min(-10_000_000).max(10_000_000).refine((n) => n !== 0, 'cannot be zero'),
});
const entry = z.object({
  type: z.enum(['OPENING', 'INWARD', 'OUTWARD', 'ADJUSTMENT']), warehouse_id: uuid, reason: f.text(120), reference_no: f.opt(80), note: f.opt(1000),
  lines: z.array(line).min(1, 'add at least one item').max(500),
});
const move = z.object({
  warehouse_id: uuid, reason: f.text(120), reference_no: f.opt(80), note: f.opt(1000),
  lines: z.array(z.object({ sku_id: uuid, lot_id: f.optId, from_bin_id: uuid, to_bin_id: f.optId, from_bucket: z.enum(MANUAL_BUCKETS), to_bucket: z.enum(MANUAL_BUCKETS), qty: f.qty })).min(1).max(500),
});
const reserve = z.object({ warehouse_id: uuid, reference_no: f.text(80), note: f.opt(1000), items: z.array(z.object({ sku_id: uuid, qty: f.qty })).min(1).max(200) });
const setting = z.object({ warehouse_id: uuid, min_qty: f.optInt, max_qty: f.optInt, default_bin_id: f.optId })
  .refine((s) => s.min_qty == null || s.max_qty == null || s.max_qty >= s.min_qty, 'The maximum must be at least the minimum');
/** Clients send a random key per form. Retrying with the same key posts once. */
const keyOf = (h?: string) => (h ? z.string().min(8).max(100).parse(h) : undefined);

const label = (b: string) => b[0] + b.slice(1).toLowerCase().replaceAll('_', ' ');
const SHOWN = ['AVAILABLE', 'RESERVED', 'ON_HOLD', 'DAMAGED', 'IN_TRANSIT'];
const bucketCols = BUCKETS.map((b): Col => [b.toLowerCase(), label(b), 'int', SHOWN.includes(b) ? undefined : 'hidden']);
const pivot = Prisma.join(BUCKETS.map((b) => sql`coalesce(sum(b.qty) FILTER (WHERE b.bucket = ${b}), 0)::int ${Prisma.raw(`"${b.toLowerCase()}"`)}`), ', ');
const today = sql`(now() AT TIME ZONE 'Asia/Kolkata')::date`;
const IMPORT = ['warehouse_code', 'sku_code', 'qty', 'bin_code', 'batch_or_serial', 'mfg_date', 'exp_date'];

@Controller()
export class InventoryController {
  constructor(private readonly db: Db, private readonly engine: StockEngine) {}

  // Views ------------------------------------------------------------------
  /** Stock per SKU, across all permitted warehouses or split by warehouse. */
  @Perm('inventory.view') @Get('stock')
  stock(@Me() me: Ctx, @Q() q: Query, @Res() res: Response) {
    const split = q.group !== 'company';
    const wh = q['f.warehouse_id'] ? sql`AND b.warehouse_id = ANY(${q['f.warehouse_id'].split(',')}::uuid[])` : Prisma.empty;
    const { group: _g, 'f.warehouse_id': _w, ...rest } = q;
    return list(this.db, me, {
      name: split ? 'stock-by-warehouse' : 'stock-by-sku', module: 'inventory', sort: 'sku', search: ['sku', 'product', 'variant', 'barcode'], filters: ['sku_id'],
      from: sql`SELECT ${split ? sql`s.id || '/' || w.id` : sql`s.id::text`} id, s.id sku_id, ${split ? sql`w.id warehouse_id, w.code warehouse,` : Prisma.empty} s.code sku, p.name product, s.variant, s.barcode, s.stock_class, c.name category,
          coalesce(sum(b.qty) FILTER (WHERE b.bucket <> 'LOST'), 0)::int on_hand, ${pivot},
          coalesce(sum(b.qty) FILTER (WHERE b.bucket <> 'LOST'), 0)::float8 * s.cost_paise value_paise
        FROM stock_balances b JOIN skus s ON s.id = b.sku_id JOIN products p ON p.id = s.product_id LEFT JOIN categories c ON c.id = p.category_id JOIN warehouses w ON w.id = b.warehouse_id
        WHERE b.company_id = ${me.companyId}::uuid AND ${me.inWarehouses('inventory.view', sql`b.warehouse_id`)} ${wh}
        GROUP BY s.id, p.name, c.name ${split ? sql`, w.id` : Prisma.empty}`,
      columns: [['sku', 'SKU', 'code'], ['product', 'Product'], ['variant', 'Variant', 'text', 'hidden'], ...(split ? [['warehouse', 'Warehouse', 'code'] as Col] : []), ['category', 'Category', 'text', 'hidden'], ['stock_class', 'Class', 'status', 'hidden'], ['on_hand', 'On hand', 'int'], ...bucketCols, ['value_paise', 'Value at cost', 'money']],
    }, rest, res);
  }

  /** Every pile of stock: bin, batch and bucket. */
  @Perm('inventory.view') @Get('stock/bins')
  bins(@Me() me: Ctx, @Q() q: Query, @Res() res: Response) {
    return list(this.db, me, {
      name: 'stock-by-bin', module: 'inventory', sort: 'sku', search: ['sku', 'product', 'bin', 'lot'], filters: ['sku_id', 'warehouse_id', 'lot_id', 'bin_id'],
      from: sql`SELECT b.id, b.sku_id, b.warehouse_id, b.bin_id, b.lot_id, s.code sku, p.name product, w.code warehouse, n.code bin, l.lot_no lot, l.exp_date, b.bucket, b.qty, b.updated_at
        FROM stock_balances b JOIN skus s ON s.id = b.sku_id JOIN products p ON p.id = s.product_id JOIN warehouses w ON w.id = b.warehouse_id JOIN bins n ON n.id = b.bin_id LEFT JOIN lots l ON l.id = b.lot_id
        WHERE b.company_id = ${me.companyId}::uuid AND b.qty > 0 AND ${me.inWarehouses('inventory.view', sql`b.warehouse_id`)}`,
      columns: [['sku', 'SKU', 'code'], ['product', 'Product'], ['warehouse', 'Warehouse', 'code'], ['bin', 'Bin', 'code'], ['lot', 'Batch / serial', 'code'], ['exp_date', 'Expiry', 'date'], ['bucket', 'Bucket', 'status'], ['qty', 'Quantity', 'int'], ['updated_at', 'Last change', 'datetime']],
    }, q, res);
  }

  @Perm('inventory.view') @Get('stock/ledger')
  ledger(@Me() me: Ctx, @Q() q: Query, @Res() res: Response) {
    return list(this.db, me, {
      name: 'stock-movements', module: 'inventory', sort: '-id', dateCol: 'at', search: ['txn_no', 'sku', 'product', 'reference_no', 'reason', 'lot', 'bin', 'user_name'], filters: ['sku_id', 'warehouse_id', 'txn_id'],
      from: sql`SELECT g.id, g.at, g.txn_id, t.txn_no, t.type, t.reason, t.reference_type, t.reference_no, t.note, coalesce(u.name, 'System') user_name, g.sku_id, s.code sku, p.name product, g.warehouse_id, w.code warehouse, n.code bin, l.lot_no lot, g.bucket, g.qty_before, g.qty, g.qty_after
        FROM stock_ledger g JOIN stock_txns t ON t.id = g.txn_id JOIN skus s ON s.id = g.sku_id JOIN products p ON p.id = s.product_id JOIN warehouses w ON w.id = g.warehouse_id JOIN bins n ON n.id = g.bin_id LEFT JOIN lots l ON l.id = g.lot_id LEFT JOIN users u ON u.id = t.user_id
        WHERE g.company_id = ${me.companyId}::uuid AND ${me.inWarehouses('inventory.view', sql`g.warehouse_id`)}`,
      columns: [['at', 'Time', 'datetime'], ['txn_no', 'Entry', 'code'], ['id', 'Line', 'int', 'hidden'], ['type', 'Type', 'status'], ['sku', 'SKU', 'code'], ['product', 'Product', 'text', 'hidden'], ['warehouse', 'Warehouse', 'code'], ['bin', 'Bin', 'code'], ['lot', 'Batch / serial', 'code', 'hidden'], ['bucket', 'Bucket', 'status'], ['qty_before', 'Before', 'int'], ['qty', 'Change', 'int'], ['qty_after', 'After', 'int'], ['reason', 'Reason'], ['reference_no', 'Reference', 'code'], ['note', 'Note', 'text', 'hidden'], ['user_name', 'User']],
    }, q, res);
  }

  @Perm('inventory.view') @Get('stock/lots')
  lots(@Me() me: Ctx, @Q() q: Query, @Res() res: Response) {
    return list(this.db, me, {
      name: 'batches', module: 'inventory', sort: 'exp_date', search: ['lot_no', 'sku', 'product'], filters: ['sku_id'],
      from: sql`SELECT l.id || '/' || w.id id, l.sku_id, w.id warehouse_id, l.lot_no, l.kind, s.code sku, p.name product, w.code warehouse, l.mfg_date, l.exp_date, l.exp_date - ${today} days_left,
          sum(b.qty) FILTER (WHERE b.bucket <> 'LOST')::int on_hand, coalesce(sum(b.qty) FILTER (WHERE b.bucket = 'AVAILABLE'), 0)::int available,
          CASE WHEN l.exp_date IS NULL THEN 'NO_EXPIRY' WHEN l.exp_date < ${today} THEN 'EXPIRED' WHEN l.exp_date < ${today} + 90 THEN 'EXPIRING_SOON' ELSE 'OK' END state
        FROM lots l JOIN skus s ON s.id = l.sku_id JOIN products p ON p.id = s.product_id JOIN stock_balances b ON b.lot_id = l.id AND b.qty > 0 JOIN warehouses w ON w.id = b.warehouse_id
        WHERE l.company_id = ${me.companyId}::uuid AND ${me.inWarehouses('inventory.view', sql`b.warehouse_id`)} GROUP BY l.id, s.code, p.name, w.id`,
      columns: [['lot_no', 'Batch / serial', 'code'], ['kind', 'Kind', 'status', 'hidden'], ['sku', 'SKU', 'code'], ['product', 'Product'], ['warehouse', 'Warehouse', 'code'], ['mfg_date', 'Made', 'date'], ['exp_date', 'Expiry', 'date'], ['days_left', 'Days left', 'int'], ['state', 'State', 'status'], ['on_hand', 'On hand', 'int'], ['available', 'Available', 'int']],
    }, q, res);
  }

  /** What each kit could ship right now, limited by its scarcest component. */
  @Perm('inventory.view') @Get('stock/kits')
  kits(@Me() me: Ctx, @Q() q: Query, @Res() res: Response) {
    return list(this.db, me, {
      name: 'kit-availability', module: 'inventory', sort: 'sku', search: ['sku', 'product'], filters: ['sku_id', 'warehouse_id'],
      from: sql`SELECT DISTINCT ON (s.id, w.id) s.id || '/' || w.id id, s.id sku_id, w.id warehouse_id, s.code sku, p.name product, s.kind, w.code warehouse, (coalesce(a.qty, 0) / k.qty)::int can_ship, c.code limited_by
        FROM skus s JOIN products p ON p.id = s.product_id JOIN kit_components k ON k.kit_sku_id = s.id JOIN skus c ON c.id = k.component_sku_id
        JOIN warehouses w ON w.company_id = s.company_id AND w.deleted_at IS NULL
        LEFT JOIN LATERAL (SELECT sum(b.qty) qty FROM stock_balances b LEFT JOIN lots l ON l.id = b.lot_id WHERE b.sku_id = c.id AND b.warehouse_id = w.id AND b.bucket = 'AVAILABLE' AND (l.exp_date IS NULL OR l.exp_date >= ${today})) a ON true
        WHERE s.company_id = ${me.companyId}::uuid AND ${me.inWarehouses('inventory.view', sql`w.id`)} ORDER BY s.id, w.id, coalesce(a.qty, 0) / k.qty, c.code`,
      columns: [['sku', 'Kit SKU', 'code'], ['product', 'Product'], ['kind', 'Type', 'status'], ['warehouse', 'Warehouse', 'code'], ['can_ship', 'Can ship', 'int'], ['limited_by', 'Limited by', 'code']],
    }, q, res);
  }

  @Perm('inventory.view') @Get('stock/low')
  low(@Me() me: Ctx, @Q() q: Query, @Res() res: Response) {
    return list(this.db, me, {
      name: 'stock-levels', module: 'inventory', sort: 'cover', search: ['sku', 'product'], filters: ['sku_id', 'warehouse_id'],
      from: sql`SELECT x.*, CASE WHEN available = 0 THEN 'OUT_OF_STOCK' WHEN min_qty IS NOT NULL AND available < min_qty THEN 'LOW' WHEN max_qty IS NOT NULL AND available > max_qty THEN 'OVERSTOCK' ELSE 'OK' END level,
            greatest(coalesce(max_qty, min_qty, 0) - available, 0) top_up, CASE WHEN min_qty > 0 THEN available * 10000 / min_qty END cover
        FROM (SELECT t.sku_id || '/' || t.warehouse_id id, t.sku_id, t.warehouse_id, s.code sku, p.name product, w.code warehouse, t.min_qty, t.max_qty, n.code bin,
            coalesce((SELECT sum(qty) FROM stock_balances b WHERE b.sku_id = t.sku_id AND b.warehouse_id = t.warehouse_id AND b.bucket = 'AVAILABLE'), 0)::int available
          FROM sku_settings t JOIN skus s ON s.id = t.sku_id JOIN products p ON p.id = s.product_id JOIN warehouses w ON w.id = t.warehouse_id LEFT JOIN bins n ON n.id = t.default_bin_id
          WHERE s.company_id = ${me.companyId}::uuid AND s.status = 'ACTIVE' AND w.deleted_at IS NULL AND ${me.inWarehouses('inventory.view', sql`t.warehouse_id`)}) x`,
      columns: [['sku', 'SKU', 'code'], ['product', 'Product'], ['warehouse', 'Warehouse', 'code'], ['level', 'Level', 'status'], ['available', 'Available', 'int'], ['min_qty', 'Minimum', 'int'], ['max_qty', 'Maximum', 'int'], ['top_up', 'Top up by', 'int'], ['cover', 'Of minimum', 'percent'], ['bin', 'Home bin', 'code', 'hidden']],
    }, q, res);
  }

  /** First in, first out: what is left is assumed to be the most recent receipts. */
  @Perm('inventory.view') @Get('stock/ageing')
  ageing(@Me() me: Ctx, @Q() q: Query, @Res() res: Response) {
    const band = (lo: number, hi: number | null) => sql`coalesce(sum(r.left_qty) FILTER (WHERE r.age >= ${lo}::int AND (${hi}::int IS NULL OR r.age <= ${hi}::int)), 0)::int`;
    return list(this.db, me, {
      name: 'stock-ageing', module: 'inventory', sort: '-oldest', search: ['sku', 'product'], filters: ['sku_id', 'warehouse_id'],
      from: sql`WITH held AS (SELECT warehouse_id, sku_id, sum(qty)::int qty FROM stock_balances WHERE company_id = ${me.companyId}::uuid AND bucket <> 'LOST' AND ${me.inWarehouses('inventory.view', sql`warehouse_id`)} GROUP BY 1, 2 HAVING sum(qty) > 0),
          receipts AS (SELECT g.warehouse_id, g.sku_id, t.at, sum(g.qty) qty, sum(sum(g.qty)) OVER (PARTITION BY g.warehouse_id, g.sku_id ORDER BY t.at DESC, t.id) running
            FROM stock_ledger g JOIN stock_txns t ON t.id = g.txn_id WHERE g.company_id = ${me.companyId}::uuid AND g.bucket NOT IN ('LOST')
            GROUP BY g.warehouse_id, g.sku_id, t.id HAVING sum(g.qty) > 0),
          remaining AS (SELECT h.warehouse_id, h.sku_id, ${today} - (r.at AT TIME ZONE 'Asia/Kolkata')::date age, least(r.qty, h.qty - (r.running - r.qty)) left_qty
            FROM held h JOIN receipts r USING (warehouse_id, sku_id) WHERE h.qty > r.running - r.qty)
        SELECT r.sku_id || '/' || r.warehouse_id id, r.sku_id, r.warehouse_id, s.code sku, p.name product, w.code warehouse, sum(r.left_qty)::int on_hand,
          ${band(0, 30)} d30, ${band(31, 60)} d60, ${band(61, 90)} d90, ${band(91, 180)} d180, ${band(181, null)} older, max(r.age) oldest, sum(r.left_qty)::float8 * s.cost_paise value_paise
        FROM remaining r JOIN skus s ON s.id = r.sku_id JOIN products p ON p.id = s.product_id JOIN warehouses w ON w.id = r.warehouse_id GROUP BY r.sku_id, r.warehouse_id, s.code, s.cost_paise, p.name, w.code`,
      columns: [['sku', 'SKU', 'code'], ['product', 'Product'], ['warehouse', 'Warehouse', 'code'], ['on_hand', 'On hand', 'int'], ['d30', '0–30 days', 'int'], ['d60', '31–60 days', 'int'], ['d90', '61–90 days', 'int'], ['d180', '91–180 days', 'int'], ['older', 'Over 180 days', 'int'], ['oldest', 'Oldest (days)', 'int'], ['value_paise', 'Value at cost', 'money']],
    }, q, res);
  }

  /** On hand, but nothing has left in the chosen number of days. */
  @Perm('inventory.view') @Get('stock/non-moving')
  nonMoving(@Me() me: Ctx, @Q() { days: d, ...q }: Query, @Res() res: Response) {
    const days = Math.min(Math.max(Number(d) || 60, 1), 3650);
    return list(this.db, me, {
      name: 'non-moving-stock', module: 'inventory', sort: '-value_paise', search: ['sku', 'product'], filters: ['sku_id', 'warehouse_id'],
      from: sql`SELECT * FROM (SELECT h.sku_id || '/' || h.warehouse_id id, h.sku_id, h.warehouse_id, s.code sku, p.name product, w.code warehouse, h.qty on_hand, m.last_in, m.last_out,
            ${today} - (coalesce(m.last_out, m.first_in) AT TIME ZONE 'Asia/Kolkata')::date idle_days, h.qty::float8 * s.cost_paise value_paise
          FROM (SELECT warehouse_id, sku_id, sum(qty)::int qty FROM stock_balances WHERE company_id = ${me.companyId}::uuid AND bucket <> 'LOST' AND ${me.inWarehouses('inventory.view', sql`warehouse_id`)} GROUP BY 1, 2 HAVING sum(qty) > 0) h
          JOIN LATERAL (SELECT max(at) FILTER (WHERE net > 0) last_in, min(at) FILTER (WHERE net > 0) first_in, max(at) FILTER (WHERE net < 0) last_out
            FROM (SELECT at, sum(qty) net FROM stock_ledger g WHERE g.sku_id = h.sku_id AND g.warehouse_id = h.warehouse_id GROUP BY txn_id, at) n) m ON true
          JOIN skus s ON s.id = h.sku_id JOIN products p ON p.id = s.product_id JOIN warehouses w ON w.id = h.warehouse_id) x WHERE idle_days >= ${days}::int`,
      columns: [['sku', 'SKU', 'code'], ['product', 'Product'], ['warehouse', 'Warehouse', 'code'], ['on_hand', 'On hand', 'int'], ['idle_days', 'Idle days', 'int'], ['last_out', 'Last out', 'datetime'], ['last_in', 'Last in', 'datetime'], ['value_paise', 'Value at cost', 'money']],
    }, q, res);
  }

  /** Rebuilds every balance from the ledger and reports any that differ. Should always be empty. */
  @Perm('inventory.view') @Get('stock/reconcile')
  async reconcile(@Me() me: Ctx) {
    const [r] = await this.db.$queryRaw<any[]>`
      WITH g AS (SELECT warehouse_id, bin_id, sku_id, lot_id, bucket, sum(qty) q FROM stock_ledger WHERE company_id = ${me.companyId}::uuid AND ${me.inWarehouses('inventory.view', sql`warehouse_id`)} GROUP BY 1, 2, 3, 4, 5),
        b AS (SELECT warehouse_id, bin_id, sku_id, lot_id, bucket, qty q FROM stock_balances WHERE company_id = ${me.companyId}::uuid AND ${me.inWarehouses('inventory.view', sql`warehouse_id`)}),
        d AS (SELECT (SELECT code FROM skus WHERE id = coalesce(g.sku_id, b.sku_id)) sku, coalesce(g.bucket, b.bucket) bucket, coalesce(g.q, 0)::int ledger, coalesce(b.q, 0)::int balance
          FROM g FULL JOIN b ON g.warehouse_id = b.warehouse_id AND g.bin_id = b.bin_id AND g.sku_id = b.sku_id AND g.lot_id IS NOT DISTINCT FROM b.lot_id AND g.bucket = b.bucket
          WHERE coalesce(g.q, 0) <> coalesce(b.q, 0))
      SELECT (SELECT count(*)::int FROM b) checked, coalesce((SELECT json_agg(d) FROM d), '[]') differences`;
    return r;
  }

  // Entries ----------------------------------------------------------------
  private async warehouse(tx: Tx, me: Ctx, perm: string, id: string) {
    const w = await tx.warehouses.findFirst({ where: { id, company_id: me.companyId, deleted_at: null } });
    if (!w) throw missing('Warehouse');
    me.needWarehouse(perm, id);
    if (!w.active) throw conflict(`${w.name} is inactive`);
    return w;
  }
  private async skus(tx: Tx, me: Ctx, ids: string[]) {
    const m = new Map((await tx.skus.findMany({ where: { id: { in: ids }, company_id: me.companyId } })).map((s) => [s.id, s]));
    for (const i of ids) if (!m.has(i)) throw missing('SKU');
    return m;
  }

  private async postEntry(tx: Tx, me: Ctx, b: z.infer<typeof entry>, key?: string) {
    const again = await this.engine.replay(tx, me, key);
    if (again) return again;
    if (b.type !== 'ADJUSTMENT' && b.lines.some((l) => l.qty < 0)) throw bad('Quantities must be positive. Use an adjustment to correct stock');
    const skus = await this.skus(tx, me, b.lines.map((l) => l.sku_id));
    await this.engine.lock(tx, b.lines.map((l) => ({ warehouse_id: b.warehouse_id, sku_id: l.sku_id })));
    const out: Line[] = [];
    const taken = new Map<string, number>();
    for (const l of b.lines) {
      const s = skus.get(l.sku_id)!;
      if (s.kind !== 'SIMPLE') throw bad(`${s.code} is a kit. Enter its components instead`);
      const adding = b.type !== 'OUTWARD' && l.qty > 0;
      if (adding && s.status === 'INACTIVE') throw conflict(`${s.code} is inactive`);
      const base = { warehouse_id: b.warehouse_id, sku_id: s.id, bucket: l.bucket };
      if (adding) {
        const bin_id = l.bin_id ?? (await this.engine.binFor(tx, b.warehouse_id, s.id));
        out.push({ ...base, bin_id, lot_id: await this.engine.lotFor(tx, me, s, l, true), qty: l.qty });
      } else {
        const lot_id = l.lot_no ? await this.engine.lotFor(tx, me, s, l, false) : null;
        const k = `${s.id}/${l.bucket}`;
        if (taken.has(k) && (!lot_id || !l.bin_id)) throw bad(`${s.code} appears twice. Combine the lines, or give a bin and batch on each`);
        taken.set(k, 1);
        for (const p of await this.engine.pick(tx, b.warehouse_id, s, Math.abs(l.qty), { bucket: l.bucket, lot_id, bin_id: l.bin_id, expired: true })) out.push({ ...base, bin_id: p.bin_id, lot_id: p.lot_id, qty: -p.qty });
      }
    }
    return this.engine.post(tx, me, { type: b.type, reason: b.reason, reference_no: b.reference_no, reference_type: b.reference_no ? 'MANUAL' : undefined, note: b.note, key }, out);
  }

  /** Opening stock, inward, outward and adjustments. */
  @Perm('inventory.view') @Post('stock/entries')
  entries(@Me() me: Ctx, @Body(body(entry)) b: z.infer<typeof entry>, @Headers('idempotency-key') key?: string) {
    const perm = b.type === 'ADJUSTMENT' || b.type === 'OPENING' ? 'inventory.edit' : 'inventory.create';
    me.need(perm);
    return this.db.$transaction(async (tx) => {
      await this.warehouse(tx, me, perm, b.warehouse_id);
      return this.postEntry(tx, me, b, keyOf(key));
    });
  }

  /** Changes bucket or bin without changing how much is held. */
  @Perm('inventory.move') @Post('stock/moves')
  moves(@Me() me: Ctx, @Body(body(move)) b: z.infer<typeof move>, @Headers('idempotency-key') key?: string) {
    return this.db.$transaction(async (tx) => {
      await this.warehouse(tx, me, 'inventory.move', b.warehouse_id);
      const again = await this.engine.replay(tx, me, keyOf(key));
      if (again) return again;
      const out: Line[] = [];
      for (const l of b.lines) {
        const base = { warehouse_id: b.warehouse_id, sku_id: l.sku_id, lot_id: l.lot_id ?? null };
        const to = l.to_bin_id ?? l.from_bin_id;
        if (to === l.from_bin_id && l.from_bucket === l.to_bucket) throw bad('Choose a different bin or bucket to move to');
        if (l.to_bucket === 'AVAILABLE' && l.lot_id) {
          const [x] = await tx.$queryRaw<any[]>`SELECT lot_no FROM lots WHERE id = ${l.lot_id}::uuid AND exp_date < ${today}`;
          if (x) throw conflict(`Batch ${x.lot_no} has expired, so it cannot be made available`, 'STOCK_RULE');
        }
        const target = await tx.bins.findFirst({ where: { id: to, warehouse_id: b.warehouse_id } });
        if (!target?.active) throw missing('Destination bin');
        out.push({ ...base, bin_id: l.from_bin_id, bucket: l.from_bucket, qty: -l.qty }, { ...base, bin_id: to, bucket: l.to_bucket, qty: l.qty });
      }
      return this.engine.post(tx, me, { type: b.lines.every((l) => l.from_bucket === l.to_bucket) ? 'BIN_MOVE' : 'BUCKET_MOVE', reason: b.reason, reference_no: b.reference_no, note: b.note, key: keyOf(key) }, out);
    });
  }

  @Perm('inventory.move') @Post('stock/expire') @HttpCode(200)
  expire(@Me() me: Ctx) {
    return this.db.$transaction((tx) => this.engine.sweepExpired(tx, me));
  }

  @Perm('inventory.import') @Get('stock/template')
  template(@Res() res: Response) {
    return sendFile(res, 'opening-stock-template', 'xlsx', IMPORT.map((c) => [c, c]), []);
  }
  /** Opening stock from a sheet. All rows post, or none do. */
  @Perm('inventory.import') @Post('stock/import') @HttpCode(200) @UseInterceptors(upload(10))
  async import(@Me() me: Ctx, @UploadedFile() file: any, @Q('dry_run') dry?: string, @Headers('idempotency-key') key?: string) {
    const { heads, rows } = await readSheet(file);
    for (const h of ['warehouse_code', 'sku_code', 'qty']) if (!heads.includes(h)) throw bad(`The file needs a ${h} column. Download the template to see the layout`);
    const errors: { line: number; message: string }[] = [];
    const DRY = new Error('dry run');
    let units = 0;
    try {
      await this.db.$transaction(async (tx) => {
        if (await this.engine.replay(tx, me, keyOf(key))) throw conflict('This import was already posted');
        const whs = new Map((await tx.warehouses.findMany({ where: { company_id: me.companyId, deleted_at: null } })).map((w) => [w.code, w]));
        const skus = new Map((await tx.skus.findMany({ where: { company_id: me.companyId } })).map((s) => [s.code, s]));
        const bins = new Map((await tx.bins.findMany({ where: { warehouse_id: { in: [...whs.values()].map((w) => w.id) }, active: true } })).map((b) => [`${b.warehouse_id}/${b.code}`, b.id]));
        const out: Line[] = [];
        for (const { line, data: d } of rows) {
          await tx.$executeRaw`SAVEPOINT import_row`;
          try {
            const w = whs.get(d.warehouse_code.toUpperCase()), s = skus.get(d.sku_code.toUpperCase()), qty = Number(d.qty.replace(/,/g, ''));
            if (!w) throw bad(`Warehouse "${d.warehouse_code}" not found`);
            me.needWarehouse('inventory.import', w.id);
            if (!w.active) throw bad(`${w.name} is inactive`);
            if (!s) throw bad(`SKU "${d.sku_code}" not found`);
            if (s.kind !== 'SIMPLE') throw bad(`${s.code} is a kit. Import its components instead`);
            if (!Number.isInteger(qty) || qty < 1) throw bad(`Quantity "${d.qty}" must be a whole number above zero`);
            const bin_id = d.bin_code ? bins.get(`${w.id}/${d.bin_code.toUpperCase()}`) : await this.engine.binFor(tx, w.id, s.id);
            if (!bin_id) throw bad(`Bin "${d.bin_code}" not found in ${w.code}`);
            for (const k of ['mfg_date', 'exp_date']) if (d[k] && !z.iso.date().safeParse(d[k]).success) throw bad(`${k} "${d[k]}" must look like 2027-03-31`);
            const lot_id = await this.engine.lotFor(tx, me, s, { lot_no: d.batch_or_serial, mfg_date: d.mfg_date, exp_date: d.exp_date }, true);
            out.push({ warehouse_id: w.id, sku_id: s.id, bin_id, lot_id, bucket: 'AVAILABLE', qty });
            units += qty;
            await tx.$executeRaw`RELEASE SAVEPOINT import_row`;
          } catch (e) {
            await tx.$executeRaw`ROLLBACK TO SAVEPOINT import_row`;
            const err = toAppError(e);
            if (!err) throw e;
            errors.push({ line, message: err.message });
          }
        }
        if (errors.length) throw DRY;
        await this.engine.post(tx, me, { type: 'OPENING', reason: 'Opening stock import', reference_type: 'IMPORT', reference_no: String(file.originalname).slice(0, 80), key: keyOf(key) }, out);
        if (dry === 'true') throw DRY;
        await audit(tx, me, 'IMPORT', 'stock', null, `${units} units from ${file.originalname}`);
      });
    } catch (e) {
      if (e !== DRY) throw e;
    }
    return { saved: !errors.length && dry !== 'true', rows: rows.length, units, errors: errors.slice(0, 200), error_count: errors.length };
  }

  @Perm('inventory.view') @Get('skus/:id/stock-settings')
  settings(@Me() me: Ctx, @Param('id', IdPipe) id: string) {
    return this.db.$queryRaw`SELECT w.id warehouse_id, w.code warehouse, w.name, t.min_qty, t.max_qty, t.default_bin_id, n.code default_bin
      FROM warehouses w LEFT JOIN sku_settings t ON t.warehouse_id = w.id AND t.sku_id = ${id}::uuid LEFT JOIN bins n ON n.id = t.default_bin_id
      WHERE w.company_id = ${me.companyId}::uuid AND w.deleted_at IS NULL AND ${me.inWarehouses('inventory.view', sql`w.id`)} ORDER BY w.code`;
  }
  @Perm('inventory.configure') @Put('skus/:id/stock-settings')
  saveSetting(@Me() me: Ctx, @Param('id', IdPipe) id: string, @Body(body(setting)) b: z.infer<typeof setting>) {
    return this.db.$transaction(async (tx) => {
      const w = await this.warehouse(tx, me, 'inventory.configure', b.warehouse_id);
      const s = (await this.skus(tx, me, [id])).get(id)!;
      if (s.kind !== 'SIMPLE') throw bad('Kits hold no stock, so set levels on their components');
      if (b.default_bin_id && !(await tx.bins.findFirst({ where: { id: b.default_bin_id, warehouse_id: w.id, active: true } }))) throw missing('Bin');
      const where = { sku_id_warehouse_id: { sku_id: id, warehouse_id: w.id } };
      const before = await tx.sku_settings.findUnique({ where });
      const after = await tx.sku_settings.upsert({ where, create: { ...b, sku_id: id }, update: b });
      await audit(tx, me, 'STOCK_LEVELS', 'sku', id, `${s.code} at ${w.code}`, before ?? {}, after);
      return after;
    });
  }

  // Reservations -----------------------------------------------------------
  @Perm('inventory.view') @Get('reservations')
  reservations(@Me() me: Ctx, @Q() q: Query, @Res() res: Response) {
    return list(this.db, me, {
      name: 'reservations', module: 'inventory', sort: '-created_at', dateCol: 'created_at', search: ['reference_no', 'items_text', 'created_by'], filters: ['warehouse_id', 'id'],
      from: sql`SELECT r.id, r.reference_no, r.status, r.note, r.created_at, r.released_at, r.warehouse_id, w.code warehouse, u.name created_by,
          (SELECT string_agg(s.code || ' × ' || (i->>'qty'), ', ') FROM jsonb_array_elements(r.items) i JOIN skus s ON s.id = (i->>'sku_id')::uuid) items_text,
          (SELECT sum(qty)::int FROM stock_ledger g WHERE g.txn_id = r.reserve_txn_id AND g.bucket = 'RESERVED') units
        FROM reservations r JOIN warehouses w ON w.id = r.warehouse_id LEFT JOIN users u ON u.id = r.created_by
        WHERE r.company_id = ${me.companyId}::uuid AND ${me.inWarehouses('inventory.view', sql`r.warehouse_id`)}`,
      columns: [['reference_no', 'Reference', 'code'], ['warehouse', 'Warehouse', 'code'], ['items_text', 'Items'], ['units', 'Units held', 'int'], ['status', 'Status', 'status'], ['created_by', 'Reserved by'], ['created_at', 'Reserved', 'datetime'], ['released_at', 'Released', 'datetime', 'hidden'], ['note', 'Note', 'text', 'hidden']],
    }, q, res);
  }
  @Perm('inventory.reserve') @Post('reservations')
  reserve(@Me() me: Ctx, @Body(body(reserve)) b: z.infer<typeof reserve>, @Headers('idempotency-key') key?: string) {
    return this.db.$transaction(async (tx) => {
      await this.warehouse(tx, me, 'inventory.reserve', b.warehouse_id);
      const again = await this.engine.replay(tx, me, keyOf(key));
      if (again) return tx.reservations.findFirstOrThrow({ where: { reserve_txn_id: again.id } });
      const need = await this.engine.explode(tx, me, b.items);
      await this.engine.lock(tx, need.map((n) => ({ warehouse_id: b.warehouse_id, sku_id: n.id })));
      const out: Line[] = [];
      for (const n of need)
        for (const p of await this.engine.pick(tx, b.warehouse_id, n, n.qty)) {
          const base = { warehouse_id: b.warehouse_id, sku_id: n.id, bin_id: p.bin_id, lot_id: p.lot_id };
          out.push({ ...base, bucket: 'AVAILABLE', qty: -p.qty }, { ...base, bucket: 'RESERVED', qty: p.qty });
        }
      const r = await tx.reservations.create({ data: { company_id: me.companyId, warehouse_id: b.warehouse_id, reference_no: b.reference_no, note: b.note, items: b.items, created_by: me.user.id } });
      const t = await this.engine.post(tx, me, { type: 'RESERVE', reason: 'Reserved', reference_type: 'RESERVATION', reference_id: r.id, reference_no: b.reference_no, note: b.note, key: keyOf(key) }, out);
      return tx.reservations.update({ where: { id: r.id }, data: { reserve_txn_id: t.id } });
    });
  }
  @Perm('inventory.reserve') @Post('reservations/:id/release') @HttpCode(200)
  release(@Me() me: Ctx, @Param('id', IdPipe) id: string) {
    return this.db.$transaction(async (tx) => {
      const [r] = await tx.$queryRaw<any[]>`SELECT * FROM reservations WHERE id = ${id}::uuid AND company_id = ${me.companyId}::uuid FOR UPDATE`;
      if (!r) throw missing('Reservation');
      me.needWarehouse('inventory.reserve', r.warehouse_id);
      if (r.status !== 'ACTIVE') throw conflict('This reservation was already released');
      const held = await tx.stock_ledger.findMany({ where: { txn_id: r.reserve_txn_id } });
      const t = await this.engine.post(tx, me, { type: 'RELEASE', reason: 'Reservation released', reference_type: 'RESERVATION', reference_id: id, reference_no: r.reference_no },
        held.map((h) => ({ warehouse_id: h.warehouse_id, bin_id: h.bin_id, sku_id: h.sku_id, lot_id: h.lot_id, bucket: h.bucket as any, qty: -h.qty })));
      return tx.reservations.update({ where: { id }, data: { status: 'RELEASED', released_at: new Date(), release_txn_id: t.id } });
    });
  }
}
