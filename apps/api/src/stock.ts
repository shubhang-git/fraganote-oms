import { Injectable } from '@nestjs/common';
import { AppError, bad, conflict, type Ctx, missing } from './core.js';
import { sql, type Tx } from './db.js';

export const BUCKETS = ['AVAILABLE', 'RESERVED', 'ALLOCATED', 'PICKED', 'PACKED', 'IN_TRANSIT', 'ON_HOLD', 'DAMAGED', 'EXPIRED', 'QC_PENDING', 'RETURN_PENDING', 'QUARANTINE', 'LOST'] as const;
export type Bucket = (typeof BUCKETS)[number];
/** Buckets people may move stock between by hand. The rest belong to a reservation, order or transfer. */
export const MANUAL_BUCKETS = ['AVAILABLE', 'ON_HOLD', 'DAMAGED', 'EXPIRED', 'QC_PENDING', 'RETURN_PENDING', 'QUARANTINE', 'LOST'] as const;

export type Line = { warehouse_id: string; bin_id: string; sku_id: string; lot_id: string | null; bucket: Bucket; qty: number };
export type Head = { type: string; reason: string; reference_type?: string; reference_no?: string | null; reference_id?: string; note?: string | null; key?: string };
export type Pick = { bin_id: string; lot_id: string | null; qty: number };

/** The only code that posts stock. The database trigger behind stock_ledger is the final check. */
@Injectable()
export class StockEngine {
  /** Serialises work on each (warehouse, SKU). Sorted, so two postings can never wait on each other in a circle. */
  async lock(tx: Tx, pairs: { warehouse_id: string; sku_id: string }[]) {
    const keys = [...new Set(pairs.map((p) => `${p.warehouse_id}/${p.sku_id}`))].sort();
    if (keys.length) await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(k, 42)) FROM (SELECT k FROM unnest(${keys}::text[]) WITH ORDINALITY u(k, o) ORDER BY o) x`;
  }

  /** Returns the earlier transaction if this key was already posted. Concurrent repeats wait here, then see it. */
  async replay(tx: Tx, ctx: Ctx, key?: string) {
    if (!key) return null;
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${ctx.companyId + key}, 43))`;
    return tx.stock_txns.findFirst({ where: { company_id: ctx.companyId, idempotency_key: key } });
  }

  async post(tx: Tx, ctx: Ctx, head: Head, lines: Line[]) {
    const merged = new Map<string, Line>();
    for (const l of lines) {
      const k = [l.warehouse_id, l.sku_id, l.bin_id, l.lot_id, l.bucket].join('/');
      const m = merged.get(k);
      if (m) m.qty += l.qty;
      else merged.set(k, { ...l });
    }
    // Removals first, so moving a serial number never shows it in two places.
    const final = [...merged.values()].filter((l) => l.qty).sort((a, b) => Math.sign(a.qty) - Math.sign(b.qty));
    if (!final.length) throw bad('There is nothing to post');
    await this.lock(tx, final);
    const txn = await tx.stock_txns.create({
      data: { company_id: ctx.companyId, type: head.type, reason: head.reason, reference_type: head.reference_type, reference_no: head.reference_no, reference_id: head.reference_id, note: head.note, user_id: ctx.user.id, idempotency_key: head.key },
    });
    await tx.$executeRaw`
      INSERT INTO stock_ledger (txn_id, company_id, warehouse_id, bin_id, sku_id, lot_id, bucket, qty, at)
      SELECT ${txn.id}::uuid, ${ctx.companyId}::uuid, warehouse_id, bin_id, sku_id, lot_id, bucket, qty, ${txn.at}
      FROM jsonb_to_recordset(${JSON.stringify(final.map((l, o) => ({ ...l, o })))}::jsonb)
        AS x(warehouse_id uuid, bin_id uuid, sku_id uuid, lot_id uuid, bucket text, qty int, o int) ORDER BY o`;
    return txn;
  }

  /** Chooses stock to take: earliest expiry first, then walking order. Call after lock(). */
  async pick(tx: Tx, warehouseId: string, sku: { id: string; code: string }, qty: number, opts: { bucket?: Bucket; lot_id?: string | null; bin_id?: string | null; expired?: boolean } = {}): Promise<Pick[]> {
    const rows = await tx.$queryRaw<{ bin_id: string; lot_id: string | null; qty: number }[]>`
      SELECT b.bin_id, b.lot_id, b.qty FROM stock_balances b JOIN bins n ON n.id = b.bin_id LEFT JOIN lots l ON l.id = b.lot_id
      WHERE b.warehouse_id = ${warehouseId}::uuid AND b.sku_id = ${sku.id}::uuid AND b.bucket = ${opts.bucket ?? 'AVAILABLE'} AND b.qty > 0
        AND (${opts.lot_id ?? null}::uuid IS NULL OR b.lot_id = ${opts.lot_id ?? null}::uuid) AND (${opts.bin_id ?? null}::uuid IS NULL OR b.bin_id = ${opts.bin_id ?? null}::uuid)
        AND (${opts.expired ?? false} OR l.exp_date IS NULL OR l.exp_date >= (now() AT TIME ZONE 'Asia/Kolkata')::date)
      ORDER BY l.exp_date NULLS LAST, n.pick_seq, n.code, l.lot_no`;
    const have = rows.reduce((s, r) => s + r.qty, 0);
    if (have < qty) throw new AppError(409, 'INSUFFICIENT_STOCK', `${sku.code}: ${qty} needed, ${have} available`, { sku: sku.code, needed: qty, available: have });
    const out: Pick[] = [];
    for (const r of rows) {
      if (qty <= 0) break;
      const take = Math.min(r.qty, qty);
      out.push({ bin_id: r.bin_id, lot_id: r.lot_id, qty: take });
      qty -= take;
    }
    return out;
  }

  /** Turns kits into the simple SKUs they are made of and adds up repeats. */
  async explode(tx: Tx, ctx: Ctx, items: { sku_id: string; qty: number }[]) {
    const rows = await tx.$queryRaw<any[]>`
      SELECT s.id, s.code, s.kind, s.status, s.tracking, coalesce(json_agg(json_build_object('id', c.id, 'code', c.code, 'qty', k.qty)) FILTER (WHERE c.id IS NOT NULL), '[]') parts
      FROM skus s LEFT JOIN kit_components k ON k.kit_sku_id = s.id LEFT JOIN skus c ON c.id = k.component_sku_id
      WHERE s.company_id = ${ctx.companyId}::uuid AND s.id = ANY(${items.map((i) => i.sku_id)}::uuid[]) GROUP BY s.id`;
    const by = new Map(rows.map((r) => [r.id, r]));
    const need = new Map<string, { id: string; code: string; qty: number }>();
    for (const i of items) {
      const s = by.get(i.sku_id);
      if (!s) throw missing('SKU');
      if (s.kind !== 'SIMPLE' && !s.parts.length) throw conflict(`${s.code} has no components yet`);
      for (const p of s.kind === 'SIMPLE' ? [{ id: s.id, code: s.code, qty: 1 }] : s.parts) {
        const n = need.get(p.id) ?? { id: p.id, code: p.code, qty: 0 };
        n.qty += p.qty * i.qty;
        need.set(p.id, n);
      }
    }
    return [...need.values()];
  }

  /** Finds or creates a batch or serial on the way in. Dates that disagree with the existing batch are refused. */
  async lotFor(tx: Tx, ctx: Ctx, sku: { id: string; code: string; tracking: string; has_expiry: boolean }, l: { lot_no?: string | null; mfg_date?: string | null; exp_date?: string | null }, create: boolean) {
    if (sku.tracking === 'NONE') {
      if (l.lot_no) throw bad(`${sku.code} is not tracked by batch or serial, so leave that blank`);
      return null;
    }
    const word = sku.tracking === 'BATCH' ? 'batch' : 'serial';
    if (!l.lot_no) throw bad(`${sku.code} needs a ${word} number`);
    const old = await tx.lots.findUnique({ where: { sku_id_lot_no: { sku_id: sku.id, lot_no: l.lot_no } } });
    const iso = (d: Date | null) => d?.toISOString().slice(0, 10) ?? null;
    if (old) {
      if ((l.exp_date && iso(old.exp_date) !== l.exp_date) || (l.mfg_date && iso(old.mfg_date) !== l.mfg_date)) throw conflict(`Batch ${l.lot_no} of ${sku.code} is already recorded with different dates (expiry ${iso(old.exp_date) ?? 'not set'})`);
      return old.id;
    }
    if (!create) throw missing(`${sku.code} ${word} ${l.lot_no}`);
    if (sku.has_expiry && !l.exp_date) throw bad(`${sku.code} batch ${l.lot_no} needs an expiry date`);
    if (l.mfg_date && l.exp_date && l.exp_date <= l.mfg_date) throw bad(`${sku.code} batch ${l.lot_no} expires before it was made`);
    const d = (x?: string | null) => (x ? new Date(x) : null);
    return (await tx.lots.create({ data: { company_id: ctx.companyId, sku_id: sku.id, kind: sku.tracking, lot_no: l.lot_no, mfg_date: d(l.mfg_date), exp_date: d(l.exp_date) } })).id;
  }

  /** The SKU's own bin in this warehouse if one is set, otherwise the warehouse default. */
  async binFor(tx: Tx, warehouseId: string, skuId: string | null) {
    const [r] = await tx.$queryRaw<{ id: string }[]>`
      SELECT coalesce((SELECT default_bin_id FROM sku_settings WHERE warehouse_id = ${warehouseId}::uuid AND sku_id = ${skuId}::uuid),
        (SELECT id FROM bins WHERE warehouse_id = ${warehouseId}::uuid AND is_default)) id`;
    return r.id;
  }

  /** Moves expired batches out of Available so they can no longer be reserved. */
  async sweepExpired(tx: Tx, ctx: Ctx) {
    const find = () => tx.$queryRaw<any[]>`
      SELECT b.warehouse_id, b.bin_id, b.sku_id, b.lot_id, b.qty FROM stock_balances b JOIN lots l ON l.id = b.lot_id
      WHERE b.company_id = ${ctx.companyId}::uuid AND b.bucket = 'AVAILABLE' AND b.qty > 0 AND l.exp_date < (now() AT TIME ZONE 'Asia/Kolkata')::date AND ${ctx.inWarehouses('inventory.move', sql`b.warehouse_id`)}`;
    await this.lock(tx, await find());
    const rows = await find();
    if (!rows.length) return { units: 0, batches: 0 };
    await this.post(tx, ctx, { type: 'EXPIRY', reason: 'Batch passed its expiry date' }, rows.flatMap((r) => [{ ...r, bucket: 'AVAILABLE', qty: -r.qty }, { ...r, bucket: 'EXPIRED' }]));
    return { units: rows.reduce((s, r) => s + r.qty, 0), batches: new Set(rows.map((r) => r.lot_id)).size };
  }
}
