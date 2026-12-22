import { Body, Controller, Get, HttpCode, Param, Post, Query as Q, Res } from '@nestjs/common';
import type { Response } from 'express';
import { z } from 'zod';
import { audit, bad, body, conflict, type Ctx, f, forbidden, id as uuid, IdPipe, Me, missing, nextNumber, Perm } from './core.js';
import { Db, sql, type Tx } from './db.js';
import { list, type Query } from './list.js';
import { type Line, StockEngine } from './stock.js';

const transfer = z.object({ from_warehouse_id: uuid, to_warehouse_id: uuid, note: f.opt(1000), lines: z.array(z.object({ sku_id: uuid, qty: f.qty })).min(1, 'add at least one item').max(500) });
const receive = z.object({ lines: z.array(z.object({ allocation_id: uuid, good: f.int, damaged: f.int.default(0), short: f.int.default(0), bin_id: f.optId })).min(1) });
const count = z.object({ warehouse_id: uuid, kind: z.enum(['CYCLE', 'FULL']), blind: f.bool.default(true), note: f.opt(1000), zone_ids: z.array(uuid).default([]), sku_ids: z.array(uuid).max(500).default([]) });
const counted = z.object({
  lines: z.array(z.object({ id: uuid, counted_qty: f.optInt })).max(2000).default([]),
  found: z.array(z.object({ sku_id: uuid, bin_id: uuid, lot_no: f.opt(80), mfg_date: f.date, exp_date: f.date, counted_qty: f.qty })).max(200).default([]),
});

async function separateApprover(tx: Tx, me: Ctx, createdBy: string | null) {
  const c = await tx.companies.findUniqueOrThrow({ where: { id: me.companyId } });
  if (createdBy === me.user.id && !c.self_approval) throw forbidden('Someone other than the creator must approve this. An admin can allow self-approval in the company profile');
}

@Controller()
export class DocumentController {
  constructor(private readonly db: Db, private readonly engine: StockEngine) {}

  // Transfers --------------------------------------------------------------
  @Perm('transfer.view') @Get('transfers')
  transfers(@Me() me: Ctx, @Q() q: Query, @Res() res: Response) {
    return list(this.db, me, {
      name: 'transfers', module: 'transfer', sort: '-created_at', dateCol: 'created_at', search: ['transfer_no', 'note', 'vehicle_no', 'lr_no', 'created_by'], filters: ['from_warehouse_id', 'to_warehouse_id'],
      from: sql`SELECT t.id, t.transfer_no, t.status, t.from_warehouse_id, t.to_warehouse_id, a.code from_code, b.code to_code, x.skus, x.units, z.short, z.damaged, t.vehicle_no, t.lr_no, t.note, u.name created_by, t.created_at, t.dispatched_at, t.received_at
        FROM transfers t JOIN warehouses a ON a.id = t.from_warehouse_id JOIN warehouses b ON b.id = t.to_warehouse_id LEFT JOIN users u ON u.id = t.created_by
        JOIN LATERAL (SELECT count(*)::int skus, sum(qty)::int units FROM transfer_lines l WHERE l.transfer_id = t.id) x ON true
        LEFT JOIN LATERAL (SELECT sum(qty_short)::int short, sum(qty_damaged)::int damaged FROM transfer_allocations l WHERE l.transfer_id = t.id) z ON true
        WHERE t.company_id = ${me.companyId}::uuid AND (${me.inWarehouses('transfer.view', sql`a.id`)} OR ${me.inWarehouses('transfer.view', sql`b.id`)})`,
      columns: [['transfer_no', 'Transfer', 'code'], ['from_code', 'From', 'code'], ['to_code', 'To', 'code'], ['status', 'Status', 'status'], ['skus', 'SKUs', 'int'], ['units', 'Units', 'int'], ['short', 'Short', 'int'], ['damaged', 'Damaged', 'int'], ['vehicle_no', 'Vehicle', 'code', 'hidden'], ['lr_no', 'LR no.', 'code', 'hidden'], ['created_by', 'Created by'], ['created_at', 'Created', 'datetime'], ['dispatched_at', 'Dispatched', 'datetime', 'hidden'], ['received_at', 'Received', 'datetime', 'hidden']],
    }, q, res);
  }
  /** Names only: someone limited to Delhi must still be able to send stock to Mumbai. */
  @Perm('transfer.create') @Get('transfers/warehouses')
  ends(@Me() me: Ctx) {
    return this.db.warehouses.findMany({ where: { company_id: me.companyId, deleted_at: null, active: true }, select: { id: true, code: true, name: true }, orderBy: { code: 'asc' } });
  }
  @Perm('transfer.view') @Get('transfers/:id')
  async transfer(@Me() me: Ctx, @Param('id', IdPipe) id: string) {
    const [t] = await this.db.$queryRaw<any[]>`
      SELECT t.*, a.code from_code, a.name from_name, b.code to_code, b.name to_name, u1.name created_by_name, u2.name approved_by_name, u3.name dispatched_by_name, u4.name received_by_name,
        (SELECT json_agg(json_build_object('sku_id', s.id, 'code', s.code, 'product', p.name, 'qty', l.qty,
            'available', coalesce((SELECT sum(qty) FROM stock_balances x WHERE x.sku_id = s.id AND x.warehouse_id = t.from_warehouse_id AND x.bucket = 'AVAILABLE'), 0)) ORDER BY s.code)
          FROM transfer_lines l JOIN skus s ON s.id = l.sku_id JOIN products p ON p.id = s.product_id WHERE l.transfer_id = t.id) lines,
        coalesce((SELECT json_agg(json_build_object('id', l.id, 'code', s.code, 'product', p.name, 'lot', o.lot_no, 'exp_date', o.exp_date, 'bin', n.code, 'qty', l.qty, 'good', l.qty_good, 'damaged', l.qty_damaged, 'short', l.qty_short) ORDER BY s.code, o.lot_no)
          FROM transfer_allocations l JOIN skus s ON s.id = l.sku_id JOIN products p ON p.id = s.product_id JOIN bins n ON n.id = l.bin_id LEFT JOIN lots o ON o.id = l.lot_id WHERE l.transfer_id = t.id), '[]') allocations
      FROM transfers t JOIN warehouses a ON a.id = t.from_warehouse_id JOIN warehouses b ON b.id = t.to_warehouse_id
      LEFT JOIN users u1 ON u1.id = t.created_by LEFT JOIN users u2 ON u2.id = t.approved_by LEFT JOIN users u3 ON u3.id = t.dispatched_by LEFT JOIN users u4 ON u4.id = t.received_by
      WHERE t.id = ${id}::uuid AND t.company_id = ${me.companyId}::uuid AND (${me.inWarehouses('transfer.view', sql`a.id`)} OR ${me.inWarehouses('transfer.view', sql`b.id`)})`;
    if (!t) throw missing('Transfer');
    return t;
  }
  private async open(tx: Tx, me: Ctx, id: string, allowed: string[], action: string) {
    const [t] = await tx.$queryRaw<any[]>`SELECT * FROM transfers WHERE id = ${id}::uuid AND company_id = ${me.companyId}::uuid FOR UPDATE`;
    if (!t) throw missing('Transfer');
    if (!allowed.includes(t.status)) throw conflict(`${t.transfer_no} is ${t.status.toLowerCase().replaceAll('_', ' ')}, so it cannot be ${action}`);
    return t;
  }

  @Perm('transfer.create') @Post('transfers')
  addTransfer(@Me() me: Ctx, @Body(body(transfer)) b: z.infer<typeof transfer>) {
    if (b.from_warehouse_id === b.to_warehouse_id) throw bad('Choose two different warehouses');
    return this.db.$transaction(async (tx) => {
      if (!me.covers('transfer.create', b.from_warehouse_id) && !me.covers('transfer.create', b.to_warehouse_id)) throw forbidden('You need access to one of the two warehouses');
      if ((await tx.warehouses.count({ where: { id: { in: [b.from_warehouse_id, b.to_warehouse_id] }, company_id: me.companyId, deleted_at: null, active: true } })) !== 2) throw missing('Active warehouse');
      const need = await this.engine.explode(tx, me, b.lines);
      const t = await tx.transfers.create({ data: { company_id: me.companyId, transfer_no: await nextNumber(tx, me.companyId, 'TRANSFER'), from_warehouse_id: b.from_warehouse_id, to_warehouse_id: b.to_warehouse_id, note: b.note, created_by: me.user.id } });
      await tx.transfer_lines.createMany({ data: need.map((n) => ({ transfer_id: t.id, sku_id: n.id, qty: n.qty })) });
      await audit(tx, me, 'CREATE', 'transfer', t.id, t.transfer_no, null, { ...t, lines: need });
      return t;
    });
  }
  @Perm('transfer.approve') @Post('transfers/:id/approve') @HttpCode(200)
  approve(@Me() me: Ctx, @Param('id', IdPipe) id: string) {
    return this.db.$transaction(async (tx) => {
      const t = await this.open(tx, me, id, ['PENDING_APPROVAL'], 'approved');
      me.needWarehouse('transfer.approve', t.from_warehouse_id);
      await separateApprover(tx, me, t.created_by);
      await audit(tx, me, 'APPROVE', 'transfer', id, t.transfer_no);
      return tx.transfers.update({ where: { id }, data: { status: 'APPROVED', approved_by: me.user.id, approved_at: new Date() } });
    });
  }
  @Perm('transfer.approve') @Post('transfers/:id/cancel') @HttpCode(200)
  cancel(@Me() me: Ctx, @Param('id', IdPipe) id: string, @Body(body(z.object({ reason: f.text() }))) b: { reason: string }) {
    return this.db.$transaction(async (tx) => {
      const t = await this.open(tx, me, id, ['PENDING_APPROVAL', 'APPROVED'], 'cancelled');
      me.needWarehouse('transfer.approve', t.from_warehouse_id);
      await audit(tx, me, 'CANCEL', 'transfer', id, t.transfer_no, null, b);
      return tx.transfers.update({ where: { id }, data: { status: 'CANCELLED', cancelled_reason: b.reason } });
    });
  }
  /** Stock stays on the sender's books as In transit until the receiver confirms it. */
  @Perm('transfer.dispatch') @Post('transfers/:id/dispatch') @HttpCode(200)
  dispatch(@Me() me: Ctx, @Param('id', IdPipe) id: string, @Body(body(z.object({ vehicle_no: f.opt(40), lr_no: f.opt(60) }))) b: { vehicle_no?: string | null; lr_no?: string | null }) {
    return this.db.$transaction(async (tx) => {
      const t = await this.open(tx, me, id, ['APPROVED'], 'dispatched');
      const from = t.from_warehouse_id;
      me.needWarehouse('transfer.dispatch', from);
      const need = await tx.$queryRaw<any[]>`SELECT s.id, s.code, l.qty FROM transfer_lines l JOIN skus s ON s.id = l.sku_id WHERE l.transfer_id = ${id}::uuid ORDER BY s.code`;
      await this.engine.lock(tx, need.map((n) => ({ warehouse_id: from, sku_id: n.id })));
      const dock = await this.engine.binFor(tx, from, null);
      const out: Line[] = [], picks = [];
      for (const n of need)
        for (const p of await this.engine.pick(tx, from, n, n.qty)) {
          const base = { warehouse_id: from, sku_id: n.id, lot_id: p.lot_id };
          out.push({ ...base, bin_id: p.bin_id, bucket: 'AVAILABLE', qty: -p.qty }, { ...base, bin_id: dock, bucket: 'IN_TRANSIT', qty: p.qty });
          picks.push({ transfer_id: id, sku_id: n.id, lot_id: p.lot_id, bin_id: p.bin_id, qty: p.qty });
        }
      await tx.transfer_allocations.createMany({ data: picks });
      await this.engine.post(tx, me, { type: 'TRANSFER_OUT', reason: 'Transfer dispatched', reference_type: 'TRANSFER', reference_id: id, reference_no: t.transfer_no }, out);
      await audit(tx, me, 'DISPATCH', 'transfer', id, t.transfer_no, null, b);
      return tx.transfers.update({ where: { id }, data: { ...b, status: 'IN_TRANSIT', dispatched_by: me.user.id, dispatched_at: new Date() } });
    });
  }
  @Perm('transfer.receive') @Post('transfers/:id/receive') @HttpCode(200)
  receive(@Me() me: Ctx, @Param('id', IdPipe) id: string, @Body(body(receive)) b: z.infer<typeof receive>) {
    return this.db.$transaction(async (tx) => {
      const t = await this.open(tx, me, id, ['IN_TRANSIT'], 'received');
      const from = t.from_warehouse_id, to = t.to_warehouse_id;
      me.needWarehouse('transfer.receive', to);
      const sent = await tx.$queryRaw<any[]>`SELECT a.*, s.code FROM transfer_allocations a JOIN skus s ON s.id = a.sku_id WHERE a.transfer_id = ${id}::uuid`;
      const got = new Map(b.lines.map((l) => [l.allocation_id, l]));
      if (got.size !== sent.length || sent.some((s) => !got.has(s.id))) throw bad('Enter a result for every line');
      const dock = await this.engine.binFor(tx, from, null);
      const out: Line[] = [];
      let short = 0, damaged = 0;
      for (const s of sent) {
        const g = got.get(s.id)!;
        if (g.good + g.damaged + g.short !== s.qty) throw bad(`${s.code}: good, damaged and short must add up to the ${s.qty} sent`);
        const bin = g.bin_id ?? (await this.engine.binFor(tx, to, s.sku_id));
        const base = { sku_id: s.sku_id, lot_id: s.lot_id };
        out.push({ ...base, warehouse_id: from, bin_id: dock, bucket: 'IN_TRANSIT', qty: -s.qty }, { ...base, warehouse_id: to, bin_id: bin, bucket: 'AVAILABLE', qty: g.good },
          { ...base, warehouse_id: to, bin_id: bin, bucket: 'DAMAGED', qty: g.damaged }, { ...base, warehouse_id: from, bin_id: dock, bucket: 'LOST', qty: g.short });
        short += g.short;
        damaged += g.damaged;
        await tx.transfer_allocations.update({ where: { id: s.id }, data: { qty_good: g.good, qty_damaged: g.damaged, qty_short: g.short } });
      }
      await this.engine.post(tx, me, { type: 'TRANSFER_IN', reason: short || damaged ? `Transfer received: ${short} short, ${damaged} damaged` : 'Transfer received', reference_type: 'TRANSFER', reference_id: id, reference_no: t.transfer_no }, out);
      await audit(tx, me, 'RECEIVE', 'transfer', id, t.transfer_no, null, { short, damaged });
      return tx.transfers.update({ where: { id }, data: { status: 'RECEIVED', received_by: me.user.id, received_at: new Date() } });
    });
  }

  // Counts -----------------------------------------------------------------
  @Perm('stock_count.view') @Get('stock-counts')
  counts(@Me() me: Ctx, @Q() q: Query, @Res() res: Response) {
    return list(this.db, me, {
      name: 'stock-counts', module: 'stock_count', sort: '-created_at', dateCol: 'created_at', search: ['count_no', 'note', 'created_by'], filters: ['warehouse_id'],
      from: sql`SELECT c.id, c.count_no, c.kind, c.status, c.warehouse_id, w.code warehouse, u.name created_by, c.created_at, c.note, x.lines, x.done,
          CASE WHEN c.status IN ('APPROVED','REJECTED') THEN x.off END off, CASE WHEN c.status IN ('APPROVED','REJECTED') THEN x.net END net
        FROM stock_counts c JOIN warehouses w ON w.id = c.warehouse_id LEFT JOIN users u ON u.id = c.created_by
        JOIN LATERAL (SELECT count(*)::int lines, count(counted_qty)::int done, count(*) FILTER (WHERE counted_qty <> system_qty)::int off, coalesce(sum(counted_qty - system_qty), 0)::int net FROM count_lines l WHERE l.count_id = c.id) x ON true
        WHERE c.company_id = ${me.companyId}::uuid AND ${me.inWarehouses('stock_count.view', sql`c.warehouse_id`)}`,
      columns: [['count_no', 'Count', 'code'], ['warehouse', 'Warehouse', 'code'], ['kind', 'Type', 'status'], ['status', 'Status', 'status'], ['lines', 'Lines', 'int'], ['done', 'Counted', 'int'], ['off', 'Lines off', 'int'], ['net', 'Net change', 'int'], ['created_by', 'Created by'], ['created_at', 'Created', 'datetime']],
    }, q, res);
  }
  @Perm('stock_count.view') @Get('stock-counts/:id')
  async count(@Me() me: Ctx, @Param('id', IdPipe) id: string) {
    const [c] = await this.db.$queryRaw<any[]>`
      SELECT c.*, w.code warehouse, w.name warehouse_name, u1.name created_by_name, u2.name submitted_by_name, u3.name decided_by_name,
        coalesce((SELECT json_agg(json_build_object('id', l.id, 'sku_id', l.sku_id, 'code', s.code, 'product', p.name, 'bin', n.code, 'lot', o.lot_no, 'system_qty', l.system_qty, 'counted_qty', l.counted_qty, 'value_paise', (l.counted_qty - l.system_qty)::bigint * s.cost_paise) ORDER BY n.pick_seq, n.code, s.code, o.lot_no)
          FROM count_lines l JOIN skus s ON s.id = l.sku_id JOIN products p ON p.id = s.product_id JOIN bins n ON n.id = l.bin_id LEFT JOIN lots o ON o.id = l.lot_id WHERE l.count_id = c.id), '[]') lines
      FROM stock_counts c JOIN warehouses w ON w.id = c.warehouse_id LEFT JOIN users u1 ON u1.id = c.created_by LEFT JOIN users u2 ON u2.id = c.submitted_by LEFT JOIN users u3 ON u3.id = c.decided_by
      WHERE c.id = ${id}::uuid AND c.company_id = ${me.companyId}::uuid AND ${me.inWarehouses('stock_count.view', sql`c.warehouse_id`)}`;
    if (!c) throw missing('Stock count');
    // In a blind count the expected figure stays hidden, so people count instead of copying it.
    c.expected_hidden = c.blind && (c.status === 'OPEN' || !me.covers('stock_count.approve', c.warehouse_id) && c.status === 'SUBMITTED');
    if (c.expected_hidden) for (const l of c.lines) l.system_qty = l.value_paise = null;
    return c;
  }
  private async openCount(tx: Tx, me: Ctx, id: string, perm: string, status: string) {
    const [c] = await tx.$queryRaw<any[]>`SELECT * FROM stock_counts WHERE id = ${id}::uuid AND company_id = ${me.companyId}::uuid FOR UPDATE`;
    if (!c) throw missing('Stock count');
    me.needWarehouse(perm, c.warehouse_id);
    if (c.status !== status) throw conflict(`${c.count_no} is already ${c.status.toLowerCase()}`);
    return c;
  }
  @Perm('stock_count.create') @Post('stock-counts')
  addCount(@Me() me: Ctx, @Body(body(count)) b: z.infer<typeof count>) {
    return this.db.$transaction(async (tx) => {
      if (!(await tx.warehouses.findFirst({ where: { id: b.warehouse_id, company_id: me.companyId, deleted_at: null } }))) throw missing('Warehouse');
      me.needWarehouse('stock_count.create', b.warehouse_id);
      const c = await tx.stock_counts.create({ data: { company_id: me.companyId, count_no: await nextNumber(tx, me.companyId, 'STOCK_COUNT'), warehouse_id: b.warehouse_id, kind: b.kind, blind: b.blind, note: b.note, created_by: me.user.id } });
      const all = b.kind === 'FULL';
      const n = await tx.$executeRaw`
        INSERT INTO count_lines (count_id, bin_id, sku_id, lot_id, system_qty)
        SELECT ${c.id}::uuid, s.bin_id, s.sku_id, s.lot_id, s.qty FROM stock_balances s JOIN bins n ON n.id = s.bin_id
        WHERE s.warehouse_id = ${b.warehouse_id}::uuid AND s.bucket = 'AVAILABLE' AND s.qty > 0
          AND (${all || !b.zone_ids.length} OR n.zone_id = ANY(${b.zone_ids}::uuid[])) AND (${all || !b.sku_ids.length} OR s.sku_id = ANY(${b.sku_ids}::uuid[]))`;
      if (n > 20000) throw bad('That is more than 20,000 lines. Count one zone at a time');
      await audit(tx, me, 'CREATE', 'stock count', c.id, c.count_no, null, { ...c, lines: n });
      return c;
    });
  }
  /** Saves counts. The expected figure is re-read at this moment, so later sales do not look like losses. */
  @Perm('stock_count.edit') @Post('stock-counts/:id/lines') @HttpCode(200)
  saveCount(@Me() me: Ctx, @Param('id', IdPipe) id: string, @Body(body(counted)) b: z.infer<typeof counted>) {
    return this.db.$transaction(async (tx) => {
      const c = await this.openCount(tx, me, id, 'stock_count.edit', 'OPEN');
      await tx.$executeRaw`
        UPDATE count_lines l SET counted_qty = x.counted_qty, counted_by = ${me.user.id}::uuid, counted_at = now(),
          system_qty = coalesce((SELECT qty FROM stock_balances s WHERE s.warehouse_id = ${c.warehouse_id}::uuid AND s.bin_id = l.bin_id AND s.sku_id = l.sku_id AND s.lot_id IS NOT DISTINCT FROM l.lot_id AND s.bucket = 'AVAILABLE'), 0)
        FROM jsonb_to_recordset(${JSON.stringify(b.lines)}::jsonb) AS x(id uuid, counted_qty int)
        WHERE l.id = x.id AND l.count_id = ${id}::uuid AND l.counted_qty IS DISTINCT FROM x.counted_qty`;
      for (const n of b.found) {
        const s = await tx.skus.findFirst({ where: { id: n.sku_id, company_id: me.companyId } });
        if (!s) throw missing('SKU');
        if (s.kind !== 'SIMPLE') throw bad(`${s.code} is a kit. Count its components instead`);
        if (!(await tx.bins.findFirst({ where: { id: n.bin_id, warehouse_id: c.warehouse_id } }))) throw missing('Bin');
        const lot = await this.engine.lotFor(tx, me, s, n, true);
        await tx.$executeRaw`
          INSERT INTO count_lines (count_id, bin_id, sku_id, lot_id, system_qty, counted_qty, counted_by, counted_at)
          VALUES (${id}::uuid, ${n.bin_id}::uuid, ${n.sku_id}::uuid, ${lot}::uuid,
            coalesce((SELECT qty FROM stock_balances s WHERE s.bin_id = ${n.bin_id}::uuid AND s.sku_id = ${n.sku_id}::uuid AND s.lot_id IS NOT DISTINCT FROM ${lot}::uuid AND s.bucket = 'AVAILABLE'), 0), ${n.counted_qty}, ${me.user.id}::uuid, now())
          ON CONFLICT ON CONSTRAINT count_lines_key DO UPDATE SET counted_qty = EXCLUDED.counted_qty, system_qty = EXCLUDED.system_qty, counted_by = EXCLUDED.counted_by, counted_at = now()`;
      }
      return { ok: true };
    });
  }
  @Perm('stock_count.edit') @Post('stock-counts/:id/submit') @HttpCode(200)
  submit(@Me() me: Ctx, @Param('id', IdPipe) id: string) {
    return this.db.$transaction(async (tx) => {
      const c = await this.openCount(tx, me, id, 'stock_count.edit', 'OPEN');
      const left = await tx.count_lines.count({ where: { count_id: id, counted_qty: null } });
      if (left) throw conflict(`${left} line${left > 1 ? 's are' : ' is'} not counted yet. Enter 0 where nothing was found`);
      if (!(await tx.count_lines.count({ where: { count_id: id } }))) throw conflict('Nothing has been counted');
      await audit(tx, me, 'SUBMIT', 'stock count', id, c.count_no);
      return tx.stock_counts.update({ where: { id }, data: { status: 'SUBMITTED', submitted_by: me.user.id, submitted_at: new Date() } });
    });
  }
  @Perm('stock_count.approve') @Post('stock-counts/:id/decide') @HttpCode(200)
  decide(@Me() me: Ctx, @Param('id', IdPipe) id: string, @Body(body(z.object({ approve: f.bool, note: f.opt(1000) }))) b: { approve: boolean; note?: string | null }) {
    return this.db.$transaction(async (tx) => {
      const c = await this.openCount(tx, me, id, 'stock_count.approve', 'SUBMITTED');
      await separateApprover(tx, me, c.submitted_by);
      let txn_id: string | null = null;
      if (b.approve) {
        const off = await tx.$queryRaw<any[]>`SELECT bin_id, sku_id, lot_id, counted_qty - system_qty qty FROM count_lines WHERE count_id = ${id}::uuid AND counted_qty <> system_qty`;
        if (off.length) txn_id = (await this.engine.post(tx, me, { type: 'COUNT', reason: b.note || 'Stock count difference', reference_type: 'STOCK_COUNT', reference_id: id, reference_no: c.count_no }, off.map((o) => ({ ...o, warehouse_id: c.warehouse_id, bucket: 'AVAILABLE' })))).id;
      } else if (!b.note) throw bad('Give a reason for rejecting');
      await audit(tx, me, b.approve ? 'APPROVE' : 'REJECT', 'stock count', id, c.count_no, null, b);
      return tx.stock_counts.update({ where: { id }, data: { status: b.approve ? 'APPROVED' : 'REJECTED', decided_by: me.user.id, decided_at: new Date(), decision_note: b.note, txn_id } });
    });
  }
}
