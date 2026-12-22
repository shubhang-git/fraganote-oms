import { Body, Controller, Delete, Get, HttpCode, Param, Patch, Post, Query as Q, Res } from '@nestjs/common';
import type { Response } from 'express';
import { z } from 'zod';
import { audit, bad, body, conflict, type Ctx, f, id as uuid, IdPipe, Me, missing, Perm } from './core.js';
import { Db, sql, type Tx } from './db.js';
import { list, type Query } from './list.js';

const time = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'must be a time such as 09:30');
const wh = z.object({
  code: f.code, name: f.text(), line1: f.text(), line2: f.opt(), city: f.text(80), state: f.text(80), pincode: f.pincode, gstin: f.gstin,
  phone: f.phone, email: f.optEmail, manager_id: f.optId, opens_at: time.default('09:00'), closes_at: time.default('18:00'),
  working_days: z.array(z.coerce.number().int().min(0).max(6)).min(1, 'choose at least one day').default([1, 2, 3, 4, 5, 6]),
  capacity_units: f.optInt, active: f.bool.default(true),
});
const zone = z.object({ code: f.code, name: f.text(80), kind: z.enum(['STORAGE', 'RECEIVING', 'QC', 'PACKING', 'DISPATCH', 'RETURNS', 'DAMAGED']), active: f.bool.default(true) });
const bin = z.object({ zone_id: uuid, code: f.code, rack: f.opt(20), shelf: f.opt(20), capacity_units: f.optInt, pick_seq: f.int.default(0), active: f.bool.default(true) });
const generate = z.object({ zone_id: uuid, racks: z.coerce.number().int().min(1).max(200), shelves: z.coerce.number().int().min(1).max(50), bins: z.coerce.number().int().min(1).max(50), capacity_units: f.optInt });

@Controller('warehouses')
export class WarehouseController {
  constructor(private readonly db: Db) {}

  @Perm('warehouse.view') @Get()
  all(@Me() me: Ctx, @Q() q: Query, @Res() res: Response) {
    return list(this.db, me, {
      name: 'warehouses', module: 'warehouse', sort: 'code', search: ['code', 'name', 'city', 'pincode'],
      from: sql`SELECT w.*, u.name manager, w.opens_at || '–' || w.closes_at hours, coalesce(s.units, 0)::int units,
          CASE WHEN w.capacity_units > 0 THEN round(coalesce(s.units, 0) * 10000.0 / w.capacity_units)::int END used,
          (SELECT count(*)::int FROM bins b WHERE b.warehouse_id = w.id AND b.active) bins
        FROM warehouses w LEFT JOIN users u ON u.id = w.manager_id
        LEFT JOIN (SELECT warehouse_id, sum(qty) units FROM stock_balances WHERE bucket NOT IN ('LOST','IN_TRANSIT') GROUP BY 1) s ON s.warehouse_id = w.id
        WHERE w.company_id = ${me.companyId}::uuid AND w.deleted_at IS NULL AND ${me.inWarehouses('warehouse.view', sql`w.id`)}`,
      columns: [['code', 'Code', 'code'], ['name', 'Warehouse'], ['city', 'City'], ['state', 'State'], ['pincode', 'PIN code', 'code', 'hidden'], ['gstin', 'GSTIN', 'code', 'hidden'], ['manager', 'Manager'], ['hours', 'Hours'], ['bins', 'Bins', 'int'], ['units', 'Units held', 'int'], ['capacity_units', 'Capacity', 'int'], ['used', 'Space used', 'percent'], ['active', 'Active', 'bool']],
    }, q, res);
  }

  private async find(me: Ctx, perm: string, id: string, tx: Db | Tx = this.db) {
    const w = await tx.warehouses.findFirst({ where: { id, company_id: me.companyId, deleted_at: null } });
    if (!w || !me.covers('warehouse.view', id)) throw missing('Warehouse');
    me.needWarehouse(perm, id);
    return w;
  }
  private async manager(me: Ctx, tx: Tx, userId?: string | null) {
    if (userId && !(await tx.$queryRaw<any[]>`SELECT 1 FROM users u LEFT JOIN company_users cu ON cu.user_id = u.id AND cu.company_id = ${me.companyId}::uuid
        WHERE u.id = ${userId}::uuid AND (u.is_super_admin OR cu.user_id IS NOT NULL)`).length) throw missing('Manager');
  }

  @Perm('warehouse.create') @Post()
  add(@Me() me: Ctx, @Body(body(wh)) b: z.infer<typeof wh>) {
    if (me.warehouses('warehouse.create') !== null) throw bad('Creating a warehouse needs a role that covers all warehouses');
    return this.db.$transaction(async (tx) => {
      await this.manager(me, tx, b.manager_id);
      const w = await tx.warehouses.create({ data: { ...b, company_id: me.companyId } });
      // Stock always sits in a bin, so each warehouse starts with one.
      const z0 = await tx.zones.create({ data: { warehouse_id: w.id, code: 'MAIN', name: 'Main storage', kind: 'STORAGE' } });
      await tx.bins.create({ data: { warehouse_id: w.id, zone_id: z0.id, code: 'DEFAULT', is_default: true, pick_seq: 999999 } });
      await audit(tx, me, 'CREATE', 'warehouse', w.id, w.name, null, w);
      return w;
    });
  }
  @Perm('warehouse.view') @Get(':id')
  one(@Me() me: Ctx, @Param('id', IdPipe) id: string) {
    return this.find(me, 'warehouse.view', id);
  }
  @Perm('warehouse.edit') @Patch(':id')
  edit(@Me() me: Ctx, @Param('id', IdPipe) id: string, @Body(body(wh)) b: z.infer<typeof wh>) {
    return this.db.$transaction(async (tx) => {
      const before = await this.find(me, 'warehouse.edit', id, tx);
      await this.manager(me, tx, b.manager_id);
      const after = await tx.warehouses.update({ where: { id }, data: b });
      await audit(tx, me, 'UPDATE', 'warehouse', id, after.name, before, after);
      return after;
    });
  }
  @Perm('warehouse.delete') @Delete(':id')
  drop(@Me() me: Ctx, @Param('id', IdPipe) id: string) {
    return this.db.$transaction(async (tx) => {
      const w = await this.find(me, 'warehouse.delete', id, tx);
      await tx.$executeRaw`SELECT 1 FROM warehouses WHERE id = ${id}::uuid FOR UPDATE`;
      const [s] = await tx.$queryRaw<any[]>`SELECT coalesce(sum(qty), 0)::int units FROM stock_balances WHERE warehouse_id = ${id}::uuid AND bucket <> 'LOST'`;
      if (s.units) throw conflict(`${w.name} still holds ${s.units} units. Move or write them off first`);
      const open = await tx.$queryRaw<any[]>`SELECT 1 FROM transfers WHERE status IN ('PENDING_APPROVAL','APPROVED','IN_TRANSIT') AND ${id}::uuid IN (from_warehouse_id, to_warehouse_id) LIMIT 1`;
      if (open.length) throw conflict(`${w.name} has open transfers`);
      await tx.warehouses.update({ where: { id }, data: { deleted_at: new Date(), active: false } });
      await audit(tx, me, 'DELETE', 'warehouse', id, w.name, w);
      return { ok: true };
    });
  }

  @Perm('warehouse.view') @Get(':id/holidays')
  async holidays(@Me() me: Ctx, @Param('id', IdPipe) id: string, @Q() q: Query, @Res() res: Response) {
    await this.find(me, 'warehouse.view', id);
    return list(this.db, me, { name: 'holidays', module: 'warehouse', sort: 'date', search: ['name'],
      from: sql`SELECT * FROM warehouse_holidays WHERE warehouse_id = ${id}::uuid`, columns: [['date', 'Date', 'date'], ['name', 'Holiday']] }, q, res);
  }
  @Perm('warehouse.edit') @Post(':id/holidays')
  async addHoliday(@Me() me: Ctx, @Param('id', IdPipe) id: string, @Body(body(z.object({ date: z.iso.date(), name: f.text(80) }))) b: { date: string; name: string }) {
    await this.find(me, 'warehouse.edit', id);
    const h = await this.db.warehouse_holidays.create({ data: { warehouse_id: id, name: b.name, date: new Date(b.date) } });
    await audit(this.db, me, 'CREATE', 'holiday', h.id, `${b.date} ${b.name}`, null, h);
    return h;
  }
  @Perm('warehouse.edit') @Delete(':id/holidays/:hid')
  async dropHoliday(@Me() me: Ctx, @Param('id', IdPipe) id: string, @Param('hid', IdPipe) hid: string) {
    await this.find(me, 'warehouse.edit', id);
    const h = await this.db.warehouse_holidays.findFirst({ where: { id: hid, warehouse_id: id } });
    if (!h) throw missing('Holiday');
    await this.db.warehouse_holidays.delete({ where: { id: hid } });
    await audit(this.db, me, 'DELETE', 'holiday', hid, h.name, h);
    return { ok: true };
  }

  @Perm('warehouse.view') @Get(':id/zones')
  async zones(@Me() me: Ctx, @Param('id', IdPipe) id: string, @Q() q: Query, @Res() res: Response) {
    await this.find(me, 'warehouse.view', id);
    return list(this.db, me, { name: 'zones', module: 'warehouse', sort: 'code', search: ['code', 'name'],
      from: sql`SELECT z.*, (SELECT count(*)::int FROM bins b WHERE b.zone_id = z.id) bins FROM zones z WHERE z.warehouse_id = ${id}::uuid`,
      columns: [['code', 'Code', 'code'], ['name', 'Zone'], ['kind', 'Use', 'status'], ['bins', 'Bins', 'int'], ['active', 'Active', 'bool']] }, q, res);
  }
  @Perm('warehouse.edit') @Post(':id/zones')
  async addZone(@Me() me: Ctx, @Param('id', IdPipe) id: string, @Body(body(zone)) b: z.infer<typeof zone>) {
    await this.find(me, 'warehouse.edit', id);
    const r = await this.db.zones.create({ data: { ...b, warehouse_id: id } });
    await audit(this.db, me, 'CREATE', 'zone', r.id, r.code, null, r);
    return r;
  }
  @Perm('warehouse.edit') @Patch(':id/zones/:zid')
  async editZone(@Me() me: Ctx, @Param('id', IdPipe) id: string, @Param('zid', IdPipe) zid: string, @Body(body(zone)) b: z.infer<typeof zone>) {
    await this.find(me, 'warehouse.edit', id);
    const before = await this.db.zones.findFirst({ where: { id: zid, warehouse_id: id } });
    if (!before) throw missing('Zone');
    const after = await this.db.zones.update({ where: { id: zid }, data: b });
    await audit(this.db, me, 'UPDATE', 'zone', zid, after.code, before, after);
    return after;
  }

  @Perm('warehouse.view') @Get(':id/bins')
  async bins(@Me() me: Ctx, @Param('id', IdPipe) id: string, @Q() q: Query, @Res() res: Response) {
    await this.find(me, 'warehouse.view', id);
    return list(this.db, me, { name: 'bins', module: 'warehouse', sort: 'code', search: ['code', 'zone', 'rack', 'shelf'], filters: ['zone_id'],
      from: sql`SELECT b.*, z.name zone, coalesce(s.units, 0)::int units, coalesce(s.skus, 0)::int skus,
          CASE WHEN b.capacity_units > 0 THEN round(coalesce(s.units, 0) * 10000.0 / b.capacity_units)::int END used
        FROM bins b JOIN zones z ON z.id = b.zone_id
        LEFT JOIN (SELECT bin_id, sum(qty) units, count(DISTINCT sku_id) skus FROM stock_balances WHERE qty > 0 AND bucket NOT IN ('LOST','IN_TRANSIT') GROUP BY 1) s ON s.bin_id = b.id
        WHERE b.warehouse_id = ${id}::uuid`,
      columns: [['code', 'Bin', 'code'], ['zone', 'Zone'], ['rack', 'Rack'], ['shelf', 'Shelf'], ['skus', 'SKUs', 'int'], ['units', 'Units', 'int'], ['capacity_units', 'Capacity', 'int'], ['used', 'Space used', 'percent'], ['pick_seq', 'Pick order', 'int'], ['active', 'Active', 'bool']] }, q, res);
  }
  private async zoneOf(id: string, zid: string) {
    const z0 = await this.db.zones.findFirst({ where: { id: zid, warehouse_id: id } });
    if (!z0) throw missing('Zone');
    return z0;
  }
  @Perm('warehouse.edit') @Post(':id/bins')
  async addBin(@Me() me: Ctx, @Param('id', IdPipe) id: string, @Body(body(bin)) b: z.infer<typeof bin>) {
    await this.find(me, 'warehouse.edit', id);
    await this.zoneOf(id, b.zone_id);
    const r = await this.db.bins.create({ data: { ...b, warehouse_id: id } });
    await audit(this.db, me, 'CREATE', 'bin', r.id, r.code, null, r);
    return r;
  }
  @Perm('warehouse.edit') @Patch(':id/bins/:bid')
  async editBin(@Me() me: Ctx, @Param('id', IdPipe) id: string, @Param('bid', IdPipe) bid: string, @Body(body(bin)) b: z.infer<typeof bin>) {
    await this.find(me, 'warehouse.edit', id);
    await this.zoneOf(id, b.zone_id);
    const before = await this.db.bins.findFirst({ where: { id: bid, warehouse_id: id } });
    if (!before) throw missing('Bin');
    if (!b.active) {
      if (before.is_default) throw conflict('The default bin must stay active');
      if (await this.db.stock_balances.count({ where: { bin_id: bid, qty: { gt: 0 } } })) throw conflict(`${before.code} still holds stock. Move it first`);
    }
    const after = await this.db.bins.update({ where: { id: bid }, data: b });
    await audit(this.db, me, 'UPDATE', 'bin', bid, after.code, before, after);
    return after;
  }
  /** Creates a rack × shelf × bin grid, e.g. MAIN-R01-S02-B03, in walking order. Existing codes are skipped. */
  @Perm('warehouse.edit') @Post(':id/bins/generate') @HttpCode(200)
  async generate(@Me() me: Ctx, @Param('id', IdPipe) id: string, @Body(body(generate)) b: z.infer<typeof generate>) {
    await this.find(me, 'warehouse.edit', id);
    const z0 = await this.zoneOf(id, b.zone_id);
    if (b.racks * b.shelves * b.bins > 10000) throw bad('Create at most 10,000 bins at a time');
    const pad = (n: number) => String(n).padStart(2, '0');
    const data = [];
    for (let r = 1; r <= b.racks; r++) for (let s = 1; s <= b.shelves; s++) for (let n = 1; n <= b.bins; n++)
      data.push({ warehouse_id: id, zone_id: z0.id, code: `${z0.code}-R${pad(r)}-S${pad(s)}-B${pad(n)}`, rack: `R${pad(r)}`, shelf: `S${pad(s)}`, capacity_units: b.capacity_units, pick_seq: r * 10000 + s * 100 + n });
    const { count } = await this.db.bins.createMany({ data, skipDuplicates: true });
    await audit(this.db, me, 'CREATE', 'bin', null, `${count} bins in ${z0.code}`, null, b);
    return { created: count, skipped: data.length - count };
  }
}
