import { Body, Controller, Get, Injectable, type OnModuleDestroy, type OnModuleInit, Put, Query as Q, Res } from '@nestjs/common';
import { Queue, Worker } from 'bullmq';
import type { Response } from 'express';
import type { z } from 'zod';
import { audit, body, type Ctx, Me, Perm, security, securitySchema, SignedIn, SuperAdmin, systemCtx } from './core.js';
import { Db, sql } from './db.js';
import { env } from './env.js';
import { list, plain, type Query } from './list.js';
import { StockEngine } from './stock.js';

@Controller()
export class OversightController {
  constructor(private readonly db: Db) {}

  @Perm('audit.view') @Get('audit-logs')
  audit(@Me() me: Ctx, @Q() q: Query, @Res() res: Response) {
    return list(this.db, me, {
      name: 'activity-log', module: 'audit', sort: '-at', dateCol: 'at', search: ['user_name', 'action', 'entity', 'label'], filters: ['entity_id', 'user_id'],
      from: sql`SELECT * FROM audit_logs WHERE company_id = ${me.companyId}::uuid`,
      columns: [['at', 'Time', 'datetime'], ['user_name', 'User'], ['action', 'Action', 'status'], ['entity', 'Record'], ['label', 'Name'], ['before', 'Before', 'json'], ['after', 'After', 'json'], ['ip', 'IP address', 'code', 'hidden']],
    }, q, res);
  }
  @Perm('audit.view') @Get('login-events')
  logins(@Me() me: Ctx, @Q() q: Query, @Res() res: Response) {
    return list(this.db, me, {
      name: 'sign-in-history', module: 'audit', sort: '-at', dateCol: 'at', search: ['email', 'reason', 'ip'],
      from: sql`SELECT e.id, e.at, e.email, e.success, e.reason, e.ip, e.user_agent FROM login_events e
        WHERE ${me.user.super} OR EXISTS (SELECT 1 FROM company_users cu WHERE cu.user_id = e.user_id AND cu.company_id = ${me.companyId}::uuid)`,
      columns: [['at', 'Time', 'datetime'], ['email', 'Email'], ['success', 'Signed in', 'bool'], ['reason', 'Result'], ['ip', 'IP address', 'code'], ['user_agent', 'Device', 'text', 'hidden']],
    }, q, res);
  }

  @SuperAdmin() @Get('settings/security')
  security() {
    return security(this.db);
  }
  @SuperAdmin() @Put('settings/security')
  async saveSecurity(@Me() me: Ctx, @Body(body(securitySchema)) b: z.infer<typeof securitySchema>) {
    const before = await security(this.db);
    await this.db.system_settings.upsert({ where: { key: 'security' }, create: { key: 'security', value: b }, update: { value: b } });
    await audit(this.db, me, 'UPDATE', 'security policy', null, null, before, b);
    return b;
  }

  /** Figures for the home screen. Each one links to the list it was counted from. */
  @SignedIn() @Get('overview')
  async overview(@Me() me: Ctx) {
    if (!me.companyId) return {};
    const c = me.companyId, out: any = {};
    if (me.can('inventory.view')) {
      const w = me.inWarehouses('inventory.view', sql`b.warehouse_id`);
      [out.stock] = await this.db.$queryRaw<any[]>`
        SELECT coalesce(sum(b.qty) FILTER (WHERE bucket <> 'LOST'), 0)::float8 on_hand, coalesce(sum(b.qty) FILTER (WHERE bucket = 'AVAILABLE'), 0)::float8 available, coalesce(sum(b.qty) FILTER (WHERE bucket = 'RESERVED'), 0)::float8 reserved,
          coalesce(sum(b.qty) FILTER (WHERE bucket IN ('DAMAGED','EXPIRED','QUARANTINE','ON_HOLD','QC_PENDING')), 0)::float8 blocked, coalesce(sum(b.qty::float8 * s.cost_paise) FILTER (WHERE bucket <> 'LOST'), 0) value_paise
        FROM stock_balances b JOIN skus s ON s.id = b.sku_id WHERE b.company_id = ${c}::uuid AND ${w}`;
      [out.levels] = await this.db.$queryRaw<any[]>`
        SELECT count(*) FILTER (WHERE a = 0)::int zero, count(*) FILTER (WHERE a > 0 AND a < min_qty)::int low FROM (
          SELECT b.min_qty, coalesce((SELECT sum(qty) FROM stock_balances x WHERE x.sku_id = b.sku_id AND x.warehouse_id = b.warehouse_id AND x.bucket = 'AVAILABLE'), 0) a
          FROM sku_settings b JOIN skus s ON s.id = b.sku_id JOIN warehouses n ON n.id = b.warehouse_id WHERE s.company_id = ${c}::uuid AND s.status = 'ACTIVE' AND n.deleted_at IS NULL AND ${w}) t`;
      [out.expiry] = await this.db.$queryRaw<any[]>`
        SELECT count(DISTINCT (l.id, b.warehouse_id)) FILTER (WHERE l.exp_date >= d.t AND l.exp_date < d.t + 90)::int soon, count(DISTINCT (l.id, b.warehouse_id)) FILTER (WHERE l.exp_date < d.t)::int expired
        FROM stock_balances b JOIN lots l ON l.id = b.lot_id, (SELECT (now() AT TIME ZONE 'Asia/Kolkata')::date t) d WHERE b.company_id = ${c}::uuid AND b.qty > 0 AND ${w}`;
      out.warehouses = await this.db.$queryRaw`
        SELECT n.id, n.code, n.name, n.capacity_units, coalesce(sum(b.qty) FILTER (WHERE bucket = 'AVAILABLE'), 0)::float8 available, coalesce(sum(b.qty) FILTER (WHERE bucket IN ('RESERVED','ALLOCATED','PICKED','PACKED')), 0)::float8 committed,
          coalesce(sum(b.qty) FILTER (WHERE bucket IN ('ON_HOLD','DAMAGED','EXPIRED','QC_PENDING','RETURN_PENDING','QUARANTINE')), 0)::float8 blocked, coalesce(sum(b.qty) FILTER (WHERE bucket = 'IN_TRANSIT'), 0)::float8 in_transit
        FROM warehouses n LEFT JOIN stock_balances b ON b.warehouse_id = n.id WHERE n.company_id = ${c}::uuid AND n.deleted_at IS NULL AND ${me.inWarehouses('inventory.view', sql`n.id`)} GROUP BY n.id ORDER BY n.code`;
      out.recent = await this.db.$queryRaw`
        SELECT t.id, t.txn_no, t.type, t.reason, t.reference_no, t.at, coalesce(u.name, 'System') user_name, sum(b.qty)::int net, sum(greatest(b.qty, 0))::int units FROM stock_txns t JOIN stock_ledger b ON b.txn_id = t.id LEFT JOIN users u ON u.id = t.user_id
        WHERE t.id IN (SELECT id FROM stock_txns WHERE company_id = ${c}::uuid ORDER BY at DESC LIMIT 200) AND ${w} GROUP BY t.id, u.name ORDER BY t.at DESC LIMIT 8`;
    }
    if (me.can('transfer.view'))
      out.transfers = await this.db.$queryRaw`SELECT status, count(*)::int n FROM transfers WHERE company_id = ${c}::uuid AND status IN ('PENDING_APPROVAL','APPROVED','IN_TRANSIT')
        AND (${me.inWarehouses('transfer.view', sql`from_warehouse_id`)} OR ${me.inWarehouses('transfer.view', sql`to_warehouse_id`)}) GROUP BY 1`;
    if (me.can('stock_count.view'))
      out.counts = await this.db.$queryRaw`SELECT status, count(*)::int n FROM stock_counts WHERE company_id = ${c}::uuid AND status IN ('OPEN','SUBMITTED') AND ${me.inWarehouses('stock_count.view', sql`warehouse_id`)} GROUP BY 1`;
    [out.setup] = await this.db.$queryRaw<any[]>`SELECT (SELECT count(*)::int FROM warehouses WHERE company_id = ${c}::uuid AND deleted_at IS NULL) warehouses, (SELECT count(*)::int FROM skus WHERE company_id = ${c}::uuid) skus,
      EXISTS (SELECT 1 FROM stock_txns WHERE company_id = ${c}::uuid) stock, (SELECT count(*)::int FROM company_users WHERE company_id = ${c}::uuid) users, (SELECT gstin IS NOT NULL FROM companies WHERE id = ${c}::uuid) gstin`;
    return plain(out);
  }

  @SignedIn() @Get('search')
  async search(@Me() me: Ctx, @Q('q') q = '') {
    const term = q.trim();
    if (!me.companyId || term.length < 2) return [];
    const like = `%${term.replace(/[\\%_]/g, '\\$&')}%`, c = me.companyId;
    const hits: Promise<any[]>[] = [];
    if (me.can('product.view')) hits.push(this.db.$queryRaw`SELECT 'SKU' kind, s.id, s.code title, p.name subtitle FROM skus s JOIN products p ON p.id = s.product_id WHERE s.company_id = ${c}::uuid AND (s.code ILIKE ${like} OR p.name ILIKE ${like} OR s.barcode = ${term} OR s.ean = ${term}) ORDER BY s.code LIMIT 8`);
    if (me.can('transfer.view')) hits.push(this.db.$queryRaw`SELECT 'Transfer' kind, id, transfer_no title, initcap(replace(status, '_', ' ')) subtitle FROM transfers WHERE company_id = ${c}::uuid AND transfer_no ILIKE ${like} AND (${me.inWarehouses('transfer.view', sql`from_warehouse_id`)} OR ${me.inWarehouses('transfer.view', sql`to_warehouse_id`)}) ORDER BY created_at DESC LIMIT 5`);
    if (me.can('stock_count.view')) hits.push(this.db.$queryRaw`SELECT 'Stock count' kind, id, count_no title, initcap(status) subtitle FROM stock_counts WHERE company_id = ${c}::uuid AND count_no ILIKE ${like} AND ${me.inWarehouses('stock_count.view', sql`warehouse_id`)} ORDER BY created_at DESC LIMIT 5`);
    if (me.can('warehouse.view')) hits.push(this.db.$queryRaw`SELECT 'Warehouse' kind, id, code title, name subtitle FROM warehouses WHERE company_id = ${c}::uuid AND deleted_at IS NULL AND (code ILIKE ${like} OR name ILIKE ${like} OR city ILIKE ${like}) AND ${me.inWarehouses('warehouse.view', sql`id`)} LIMIT 5`);
    return (await Promise.all(hits)).flat();
  }
}

/** Nightly work. Runs once even with several API servers, because the queue is shared. */
@Injectable()
export class Jobs implements OnModuleInit, OnModuleDestroy {
  private readonly connection = { url: env.REDIS_URL, maxRetriesPerRequest: null };
  private readonly queue = env.REDIS_URL ? new Queue('nightly', { connection: this.connection }) : null;
  private timer?: NodeJS.Timeout;
  private worker?: Worker;
  constructor(private readonly db: Db, private readonly engine: StockEngine) {
    this.queue?.on('error', (e) => console.error('queue:', e.message));
  }
  onModuleInit() {
    if (!this.queue) {
      // Free hosts sleep at night, so catch up on start and then check hourly. Repeating it is harmless.
      const run = () => void this.nightly().catch((e) => console.error('nightly job failed:', e));
      run();
      this.timer = setInterval(run, 36e5);
      return;
    }
    this.queue.upsertJobScheduler('nightly', { pattern: '15 0 * * *', tz: 'Asia/Kolkata' }, { name: 'nightly', opts: { attempts: 5, backoff: { type: 'exponential', delay: 60000 }, removeOnComplete: 30, removeOnFail: 100 } }).catch((e) => console.error('queue:', e.message));
    this.worker = new Worker('nightly', () => this.nightly(), { connection: this.connection });
    this.worker.on('error', (e) => console.error('worker:', e.message));
    this.worker.on('failed', (_, e) => console.error('nightly job failed:', e));
  }
  async nightly() {
    for (const c of await this.db.companies.findMany({ where: { active: true } })) {
      const r = await this.db.$transaction((tx) => this.engine.sweepExpired(tx, systemCtx(c.id)));
      if (r.units) console.log(`${c.code}: moved ${r.units} expired units out of Available`);
    }
    await this.db.sessions.deleteMany({ where: { expires_at: { lt: new Date(Date.now() - 90 * 864e5) } } });
  }
  async onModuleDestroy() {
    await this.worker?.close();
    clearInterval(this.timer);
    await this.queue?.close();
  }
}
