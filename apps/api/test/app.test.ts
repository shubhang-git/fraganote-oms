/**
 * Runs the built server against a real PostgreSQL and Redis, and talks to it over HTTP like a browser would.
 * Needs TEST_DATABASE_URL (the database is wiped) and TEST_REDIS_URL. Leave the
 * second out to test the single-container setup: no Redis, uploads in the database.
 */
import { type ChildProcess, spawn, spawnSync } from 'node:child_process';
import { createHmac } from 'node:crypto';
import ExcelJS from 'exceljs';
import { Redis } from 'ioredis';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

const DB = process.env.TEST_DATABASE_URL!, REDIS = process.env.TEST_REDIS_URL ?? '';
const PORT = 4099, URL_ = `http://127.0.0.1:${PORT}/api/v1`;
const env = { ...process.env, DATABASE_URL: DB, REDIS_URL: REDIS, FILES_STORE: REDIS ? 'disk' : 'db', PORT: String(PORT), APP_SECRET: 'x'.repeat(40), SETUP_TOKEN: 'setup-token-for-tests', COOKIE_SECURE: 'false', FILES_DIR: '/tmp/oms-test-files' };
let server: ChildProcess, db: pg.Client;

class Client {
  cookie = '';
  company = '';
  async call(method: string, path: string, data?: any, headers: Record<string, string> = {}) {
    const form = data instanceof FormData;
    const r = await fetch(URL_ + path, {
      method, body: data === undefined ? undefined : form ? data : JSON.stringify(data),
      headers: { 'x-requested-with': 'oms', cookie: this.cookie, 'x-company-id': this.company, ...(form || data === undefined ? {} : { 'content-type': 'application/json' }), ...headers },
    });
    const set = r.headers.get('set-cookie');
    if (set) this.cookie = set.split(';')[0];
    const type = r.headers.get('content-type') ?? '';
    return { status: r.status, body: type.includes('json') ? await r.json() : Buffer.from(await r.arrayBuffer()) } as { status: number; body: any };
  }
  get = (p: string) => this.call('GET', p);
  post = (p: string, d: any = {}, h?: any) => this.call('POST', p, d, h);
  patch = (p: string, d: any) => this.call('PATCH', p, d);
  put = (p: string, d: any) => this.call('PUT', p, d);
  del = (p: string) => this.call('DELETE', p);
  async ok(method: 'get' | 'post' | 'patch' | 'put' | 'del', p: string, d?: any, h?: any) {
    const r = await (this as any)[method](p, d, h);
    if (r.status >= 300) throw new Error(`${method} ${p} → ${r.status} ${JSON.stringify(r.body)}`);
    return r.body;
  }
}
const root = new Client();
const PW = 'Correct-Horse-42!';
const W: Record<string, string> = {}, S: Record<string, string> = {}, R: Record<string, string> = {};
let productId = '';

const addr = (code: string, city: string) => ({ code, name: `${city} Warehouse`, line1: '1 Industrial Area', city, state: 'State', pincode: '110020' });
async function sku(code: string, extra: any = {}) {
  S[code] = (await root.ok('post', '/skus', { product_id: productId, code, cost_paise: 10000, price_paise: 40000, mrp_paise: 50000, ...extra })).id;
  return S[code];
}
const entry = (c: Client, type: string, wh: string, lines: any[], key?: string) => c.post('/stock/entries', { type, warehouse_id: W[wh], reason: 'Test', lines }, key ? { 'idempotency-key': key } : undefined);
async function held(code: string, wh: string) {
  const { rows } = await root.ok('get', `/stock?f.sku_id=${S[code]}&f.warehouse_id=${W[wh]}`);
  return rows[0] ?? { on_hand: 0, available: 0, reserved: 0, in_transit: 0, damaged: 0, lost: 0, expired: 0 };
}
async function newUser(name: string, roles: any[]) {
  const email = `${name}@example.com`;
  const { temporary_password } = await root.ok('post', '/users', { name: name.toUpperCase(), email, roles });
  const c = new Client();
  c.company = root.company;
  await c.ok('post', '/auth/login', { email, password: temporary_password });
  await c.ok('post', '/auth/password', { current: temporary_password, password: PW });
  return c;
}
const totp = (secret: string, shift = 0) => {
  const bits = [...secret].map((ch) => 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'.indexOf(ch).toString(2).padStart(5, '0')).join('');
  const msg = Buffer.alloc(8);
  msg.writeBigUInt64BE(BigInt(Math.floor(Date.now() / 30000) + shift));
  const h = createHmac('sha1', Buffer.from(bits.match(/.{8}/g)!.map((b) => parseInt(b, 2)))).update(msg).digest();
  return String((h.readUInt32BE(h[19] & 15) & 0x7fffffff) % 1e6).padStart(6, '0');
};
const sheet = (name: string, text: string) => {
  const f = new FormData();
  f.append('file', new Blob([text]), name);
  return f;
};

beforeAll(async () => {
  if (!/test/.test(DB)) throw new Error('TEST_DATABASE_URL must point at a database with "test" in its name');
  db = new pg.Client(DB);
  await db.connect();
  await db.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public');
  // A server set to Indian time once shifted every timestamp by 5½ hours. Keep testing on one.
  await db.query(`ALTER DATABASE "${new URL(DB).pathname.slice(1)}" SET timezone TO 'Asia/Kolkata'`);
  if (REDIS) {
    const r = new Redis(REDIS);
    await r.flushdb();
    r.disconnect();
  }
  const m = spawnSync('node', ['dist/migrate.js'], { env });
  if (m.status) throw new Error(m.stderr.toString());
  server = spawn('node', ['dist/main.js'], { env, stdio: 'inherit' });
  for (let i = 0; i < 100; i++) {
    if (await fetch(`${URL_}/health`).then((x) => x.ok, () => false)) return;
    await new Promise((ok) => setTimeout(ok, 200));
  }
  throw new Error('server did not start');
});
afterAll(async () => {
  server?.kill();
  await db?.end();
});

describe('setup and sign-in', () => {
  const first = { name: 'Asha Rao', email: 'root@example.com', password: PW, legal_name: 'Test Fragrances Pvt Ltd', company_code: 'TEST' };
  it('refuses setup without the right token or with a weak password', async () => {
    expect((await root.post('/setup', { ...first, setup_token: 'wrong' })).status).toBe(403);
    expect((await root.post('/setup', { ...first, setup_token: env.SETUP_TOKEN, password: 'short' })).status).toBe(400);
    expect((await root.get('/setup')).body.needed).toBe(true);
  });
  it('sets up once, even when submitted several times at once', async () => {
    const rs = await Promise.all([1, 2, 3].map(() => new Client().post('/setup', { ...first, setup_token: env.SETUP_TOKEN })));
    expect(rs.map((r) => r.status).sort()).toEqual([201, 409, 409]);
    await root.ok('post', '/auth/login', { email: 'ROOT@example.com', password: PW });
    root.company = (await root.ok('get', '/auth/me')).companies[0].id;
    for (const r of (await root.ok('get', '/roles')).rows) R[r.name] = r.id;
    expect(Object.keys(R)).toHaveLength(13);
  });
  it('needs a session, and blocks requests without the anti-forgery header', async () => {
    expect((await new Client().get('/stock')).status).toBe(401);
    const r = await fetch(`${URL_}/company/brands`, { method: 'POST', headers: { cookie: root.cookie, 'content-type': 'application/json' }, body: '{}' });
    expect(r.status).toBe(403);
  });
  it('locks an account after repeated failures, and an admin reset unlocks it', async () => {
    const c = await newUser('lock', []);
    const { rows } = await root.ok('get', '/users?q=lock');
    const guess = () => new Client().post('/auth/login', { email: 'lock@example.com', password: 'nope' });
    const rs = await Promise.all(Array.from({ length: 5 }, guess));
    expect(rs.every((r) => r.status === 401)).toBe(true);
    expect((await new Client().post('/auth/login', { email: 'lock@example.com', password: PW })).body.message).toMatch(/Too many/);
    const { temporary_password } = await root.ok('post', `/users/${rows[0].id}/reset-password`);
    expect((await c.get('/auth/me')).status).toBe(401);
    const again = new Client();
    await again.ok('post', '/auth/login', { email: 'lock@example.com', password: temporary_password });
    again.company = root.company;
    expect((await again.get('/stock')).body.code).toBe('PASSWORD_CHANGE_REQUIRED');
    expect((await again.post('/auth/password', { current: temporary_password, password: PW })).body.message).toMatch(/used recently/);
  });
  it('supports two-step sign-in, and a code works once', async () => {
    const c = await newUser('mfa', []);
    const { secret } = await c.ok('post', '/auth/mfa/start');
    await c.ok('post', '/auth/mfa/enable', { code: totp(secret) });
    const login = (code?: string) => new Client().post('/auth/login', { email: 'mfa@example.com', password: PW, code });
    expect((await login()).body.code).toBe('MFA_REQUIRED');
    expect((await login(totp(secret))).body.code).toBe('MFA_WRONG');
    expect((await login(totp(secret, 1))).status).toBe(200);
    expect((await login(totp(secret, 1))).body.code).toBe('MFA_WRONG');
    const { rows } = await db.query(`SELECT mfa_secret FROM users WHERE email = 'mfa@example.com'`);
    expect(rows[0].mfa_secret).not.toContain(secret);
  });
  it('ends access immediately when a user is deactivated', async () => {
    const c = await newUser('leaver', [{ role_id: R['Auditor'], all_warehouses: true }]);
    expect((await c.get('/stock')).status).toBe(200);
    const { rows } = await root.ok('get', '/users?q=leaver');
    const u = await root.ok('get', `/users/${rows[0].id}`);
    await root.ok('patch', `/users/${rows[0].id}`, { ...u, active: false });
    expect((await c.get('/stock')).status).toBe(403);
  });
});

describe('company, warehouses and products', () => {
  it('checks GSTIN check digits and that PAN matches', async () => {
    expect((await root.patch('/company', { gstin: '27AAPFU0939F1ZW' })).status).toBe(400);
    await root.ok('patch', '/company', { gstin: '27AAPFU0939F1ZV', pan: 'AAPFU0939F', trade_name: 'Test' });
    expect((await root.patch('/company', { pan: 'AAAAA0000A' })).body.message).toMatch(/does not match/);
  });
  it('limits invoice numbers to 16 characters, as GST requires', async () => {
    const inv = (await root.ok('get', '/company/number-series')).find((s: any) => s.doc_type === 'INVOICE');
    expect((await root.patch(`/company/number-series/${inv.id}`, { prefix: 'FRAGANOT', include_fy: true, padding: 6, next_no: 1 })).status).toBe(400);
    await root.ok('patch', `/company/number-series/${inv.id}`, { prefix: 'FRG', include_fy: true, padding: 5, next_no: 1 });
  });
  it('creates warehouses with bins', async () => {
    for (const [c, city] of [['DEL', 'Delhi'], ['BOM', 'Mumbai'], ['BLR', 'Bengaluru']]) W[c] = (await root.ok('post', '/warehouses', addr(c, city))).id;
    expect((await root.post('/warehouses', addr('DEL', 'Delhi'))).body.code).toBe('DUPLICATE');
    const { rows } = await root.ok('get', `/warehouses/${W.DEL}/zones`);
    const gen = { zone_id: rows[0].id, racks: 2, shelves: 2, bins: 3 };
    expect(await root.ok('post', `/warehouses/${W.DEL}/bins/generate`, gen)).toEqual({ created: 12, skipped: 0 });
    expect(await root.ok('post', `/warehouses/${W.DEL}/bins/generate`, { ...gen, racks: 3 })).toEqual({ created: 6, skipped: 12 });
  });
  it('creates SKUs and enforces product rules', async () => {
    productId = (await root.ok('post', '/products', { name: 'Oud Royale', gst_bp: 1800, hsn: '3303' })).id;
    await sku('OUD-50');
    await sku('OUD-100');
    await sku('BOX');
    await sku('BATCHED', { tracking: 'BATCH', has_expiry: true });
    await sku('SERIAL', { tracking: 'SERIAL' });
    await sku('DUO', { kind: 'COMBO' });
    await sku('GIFT', { kind: 'BUNDLE' });
    expect((await root.post('/skus', { product_id: productId, code: 'BAD', price_paise: 200, mrp_paise: 100 })).status).toBe(400);
    expect((await root.post('/skus', { product_id: productId, code: 'BAD', ean: '8901234567891' })).status).toBe(400);
    await root.ok('put', `/skus/${S.DUO}/components`, { components: [{ sku_id: S['OUD-50'], qty: 2 }, { sku_id: S.BOX, qty: 1 }] });
    await root.ok('put', `/skus/${S.GIFT}/components`, { components: [{ sku_id: S.BOX, qty: 1 }, { sku_id: S['OUD-100'], qty: 1 }] });
    expect((await root.put(`/skus/${S.GIFT}/components`, { components: [{ sku_id: S.DUO, qty: 1 }] })).body.message).toMatch(/itself a kit/);
  });
  it('imports all rows or none, and says what is wrong with each', async () => {
    const head = 'product_name,category,sku_code,mrp,selling_price,type,components,ean\n';
    const bad = await root.ok('post', '/skus/import', sheet('a.csv', head + 'Rose,Perfume,ROSE-1,500,400,,,\nRose,Perfume,ROSE-1,500,400,,,\nRose,Perfume,ROSE-2,100,400,,,\nRose,Perfume,ROSE-3,abc,1,,,\n'));
    expect(bad.saved).toBe(false);
    expect(bad.errors.map((e: any) => e.line)).toEqual([3, 4, 5]);
    expect((await root.ok('get', '/skus?q=ROSE')).total).toBe(0);
    const text = head + 'Rose Kit,Perfume,ROSE-KIT,"₹1,000",900,BUNDLE,"ROSE-1 x 2, BOX",\nRose,Perfume,ROSE-1,500,400,,,8901234567890\n';
    expect((await root.ok('post', '/skus/import?dry_run=true', sheet('a.csv', text)))).toMatchObject({ saved: false, created: 2, error_count: 0 });
    expect((await root.ok('post', '/skus/import', sheet('a.csv', text)))).toMatchObject({ saved: true, created: 2 });
    const { rows } = await root.ok('get', '/skus?q=ROSE-KIT');
    expect(rows[0]).toMatchObject({ components: 'BOX × 1, ROSE-1 × 2', mrp_paise: 100000 });
    expect((await root.ok('post', '/skus/import', sheet('a.csv', 'product_name,sku_code,mrp\nRose,ROSE-1,600\n')))).toMatchObject({ updated: 1, created: 0 });
    expect((await root.ok('get', '/skus?q=ROSE-1')).rows.find((r: any) => r.code === 'ROSE-1')).toMatchObject({ price_paise: 40000, mrp_paise: 60000, ean: '8901234567890' });
  });
  it('changes status in bulk', async () => {
    const ids = (await root.ok('get', '/skus?q=ROSE')).rows.map((r: any) => r.id);
    expect(await root.ok('post', '/skus/status', { ids, status: 'INACTIVE' })).toEqual({ updated: 2 });
    expect((await root.ok('get', '/skus?f.status=INACTIVE')).total).toBe(2);
  });
  it('accepts real images only', async () => {
    const img = (b: Buffer) => { const f = new FormData(); f.append('file', new Blob([b]), 'x.png'); return f; };
    expect((await root.post(`/skus/${S.BOX}/images`, img(Buffer.from('<svg onload=alert(1)>')))).status).toBe(400);
    const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');
    const { id } = await root.ok('post', `/skus/${S.BOX}/images`, img(png));
    expect(Buffer.compare((await root.get(`/files/${id}`)).body, png)).toBe(0);
  });
});

describe('stock', () => {
  it('records before, change and after on every movement', async () => {
    expect((await entry(root, 'OPENING', 'DEL', [{ sku_id: S['OUD-50'], qty: 100 }, { sku_id: S['OUD-100'], qty: 40 }, { sku_id: S.BOX, qty: 60 }])).status).toBe(201);
    await entry(root, 'ADJUSTMENT', 'DEL', [{ sku_id: S['OUD-50'], qty: -5 }]);
    const { rows } = await root.ok('get', `/stock/ledger?f.sku_id=${S['OUD-50']}`);
    expect(rows.map((r: any) => [r.type, r.qty_before, r.qty, r.qty_after, r.user_name])).toEqual([['ADJUSTMENT', 100, -5, 95, 'Asha Rao'], ['OPENING', 0, 100, 100, 'Asha Rao']]);
  });
  it('never goes below zero', async () => {
    const r = await entry(root, 'OUTWARD', 'DEL', [{ sku_id: S['OUD-50'], qty: 96 }]);
    expect(r.status).toBe(409);
    expect(r.body).toMatchObject({ code: 'INSUFFICIENT_STOCK', details: { needed: 96, available: 95 } });
    expect((await held('OUD-50', 'DEL')).available).toBe(95);
  });
  it('rolls the whole entry back if one line fails', async () => {
    expect((await entry(root, 'OUTWARD', 'DEL', [{ sku_id: S['OUD-100'], qty: 1 }, { sku_id: S.BOX, qty: 9999 }])).status).toBe(409);
    expect((await held('OUD-100', 'DEL')).available).toBe(40);
  });
  it('cannot be changed behind the ledger, even with direct database access', async () => {
    await expect(db.query('UPDATE stock_balances SET qty = qty + 1')).rejects.toThrow(/only through the stock ledger/);
    await expect(db.query('DELETE FROM stock_balances')).rejects.toThrow(/only through the stock ledger/);
    await expect(db.query('UPDATE stock_ledger SET qty = 1')).rejects.toThrow(/append-only/);
    await expect(db.query('DELETE FROM audit_logs')).rejects.toThrow(/append-only/);
    await expect(db.query('TRUNCATE stock_ledger')).rejects.toThrow(/append-only/);
  });
  it('sells the last units once: 60 simultaneous reservations against 20 in stock', async () => {
    await entry(root, 'INWARD', 'BOM', [{ sku_id: S['OUD-50'], qty: 20 }]);
    const rs = await Promise.all(Array.from({ length: 60 }, (_, i) => root.post('/reservations', { warehouse_id: W.BOM, reference_no: `RACE-${i}`, items: [{ sku_id: S['OUD-50'], qty: 1 }] })));
    expect(rs.filter((r) => r.status === 201)).toHaveLength(20);
    expect(rs.filter((r) => r.body.code === 'INSUFFICIENT_STOCK')).toHaveLength(40);
    expect(await held('OUD-50', 'BOM')).toMatchObject({ available: 0, reserved: 20, on_hand: 20 });
  });
  it('posts once when the same request arrives 25 times', async () => {
    const before = (await held('BOX', 'DEL')).available;
    const rs = await Promise.all(Array.from({ length: 25 }, () => entry(root, 'INWARD', 'DEL', [{ sku_id: S.BOX, qty: 10 }], 'same-key-1')));
    expect(new Set(rs.map((r) => r.body.id)).size).toBe(1);
    expect((await held('BOX', 'DEL')).available).toBe(before + 10);
  });
  it('handles kits that share a component in opposite order without deadlock', async () => {
    const rs = await Promise.all(Array.from({ length: 30 }, (_, i) => root.post('/reservations', { warehouse_id: W.DEL, reference_no: `KIT-${i}`, items: i % 2 ? [{ sku_id: S.DUO, qty: 1 }, { sku_id: S.GIFT, qty: 1 }] : [{ sku_id: S.GIFT, qty: 1 }, { sku_id: S.DUO, qty: 1 }] })));
    expect(rs.every((r) => r.status === 201)).toBe(true);
    expect(await held('OUD-50', 'DEL')).toMatchObject({ available: 35, reserved: 60 });
    expect(await held('BOX', 'DEL')).toMatchObject({ available: 10, reserved: 60 });
    const { rows } = await root.ok('get', `/stock/kits?f.sku_id=${S.DUO}&f.warehouse_id=${W.DEL}`);
    expect(rows[0]).toMatchObject({ can_ship: 10, limited_by: 'BOX' });
    for (const r of rs) await root.ok('post', `/reservations/${r.body.id}/release`);
    expect((await root.post(`/reservations/${rs[0].body.id}/release`)).status).toBe(409);
    expect(await held('OUD-50', 'DEL')).toMatchObject({ available: 95, reserved: 0 });
  });
  it('refuses stock on a kit', async () => {
    expect((await entry(root, 'INWARD', 'DEL', [{ sku_id: S.DUO, qty: 1 }])).body.message).toMatch(/is a kit/);
  });
  it('uses the earliest expiry first and never reserves expired batches', async () => {
    const day = (n: number) => new Date(Date.now() + n * 864e5).toISOString().slice(0, 10);
    const lot = (lot_no: string, exp_date: string, qty: number) => ({ sku_id: S.BATCHED, lot_no, exp_date, qty });
    expect((await entry(root, 'INWARD', 'DEL', [{ sku_id: S.BATCHED, qty: 1 }])).body.message).toMatch(/batch number/);
    expect((await entry(root, 'INWARD', 'DEL', [lot('LATE', day(300), 10), lot('SOON', day(30), 10), lot('GONE', day(-5), 10)])).status).toBe(201);
    expect((await entry(root, 'INWARD', 'DEL', [lot('SOON', day(31), 1)])).body.message).toMatch(/different dates/);
    const r = await root.ok('post', '/reservations', { warehouse_id: W.DEL, reference_no: 'FEFO', items: [{ sku_id: S.BATCHED, qty: 12 }] });
    const { rows } = await root.ok('get', `/stock/ledger?f.txn_id=${r.reserve_txn_id}&f.bucket=RESERVED`);
    expect(Object.fromEntries(rows.map((x: any) => [x.lot, x.qty]))).toEqual({ SOON: 10, LATE: 2 });
    expect((await root.post('/reservations', { warehouse_id: W.DEL, reference_no: 'X', items: [{ sku_id: S.BATCHED, qty: 9 }] })).body.details.available).toBe(8);
    expect(await root.ok('post', '/stock/expire')).toEqual({ units: 10, batches: 1 });
    expect(await held('BATCHED', 'DEL')).toMatchObject({ available: 8, expired: 10 });
    const { rows: gone } = await root.ok('get', `/stock/bins?f.sku_id=${S.BATCHED}&f.bucket=EXPIRED`);
    expect((await root.post('/stock/moves', { warehouse_id: W.DEL, reason: 'x', lines: [{ sku_id: S.BATCHED, lot_id: gone[0].lot_id, from_bin_id: gone[0].bin_id, from_bucket: 'EXPIRED', to_bucket: 'AVAILABLE', qty: 1 }] })).body.message).toMatch(/expired/);
  });
  it('keeps each serial number in one place', async () => {
    const one = (lot_no: string, qty = 1) => [{ sku_id: S.SERIAL, lot_no, qty }];
    expect((await entry(root, 'INWARD', 'DEL', one('SN-1'))).status).toBe(201);
    expect((await entry(root, 'INWARD', 'BOM', one('SN-1'))).body.message).toMatch(/already in stock/);
    expect((await entry(root, 'INWARD', 'BOM', one('SN-2', 2))).body.message).toMatch(/already in stock/);
    expect((await entry(root, 'OUTWARD', 'DEL', one('SN-1'))).status).toBe(201);
    expect((await entry(root, 'INWARD', 'BOM', one('SN-1'))).status).toBe(201);
  });
  it('moves stock between bins and buckets without changing the total', async () => {
    const { rows } = await root.ok('get', `/stock/bins?f.sku_id=${S['OUD-100']}`);
    const { rows: bins } = await root.ok('get', `/warehouses/${W.DEL}/bins?q=R01-S01-B01`);
    const base = { sku_id: S['OUD-100'], from_bin_id: rows[0].bin_id };
    await root.ok('post', '/stock/moves', { warehouse_id: W.DEL, reason: 'Leaking', lines: [{ ...base, from_bucket: 'AVAILABLE', to_bucket: 'DAMAGED', qty: 3 }, { ...base, to_bin_id: bins[0].id, from_bucket: 'AVAILABLE', to_bucket: 'AVAILABLE', qty: 7 }] });
    expect(await held('OUD-100', 'DEL')).toMatchObject({ on_hand: 40, available: 37, damaged: 3 });
    expect((await root.post('/stock/moves', { warehouse_id: W.DEL, reason: 'x', lines: [{ ...base, from_bucket: 'AVAILABLE', to_bucket: 'RESERVED', qty: 1 }] })).status).toBe(400);
    expect((await root.patch(`/warehouses/${W.DEL}/bins/${bins[0].id}`, { ...bins[0], active: false })).body.message).toMatch(/still holds stock/);
  });
  it('imports opening stock, all or nothing', async () => {
    const head = 'warehouse_code,sku_code,qty,bin_code,batch_or_serial,exp_date\n';
    const bad = await root.ok('post', '/stock/import', sheet('s.csv', head + 'BLR,OUD-50,50,,,\nBLR,NOPE,5,,,\nBLR,BATCHED,5,,B9,31/12/2027\n'));
    expect(bad).toMatchObject({ saved: false, error_count: 2 });
    expect((await held('OUD-50', 'BLR')).on_hand).toBe(0);
    expect(await root.ok('post', '/stock/import', sheet('s.csv', head + 'BLR,OUD-50,50,,,\nBLR,BATCHED,5,,B9,2027-12-31\n'))).toMatchObject({ saved: true, units: 55 });
  });
});

describe('transfers and counts', () => {
  let maker: Client;
  it('needs a second person to approve', async () => {
    maker = await newUser('maker', [{ role_id: R['Company Admin'], all_warehouses: true }]);
    const t = await maker.ok('post', '/transfers', { from_warehouse_id: W.DEL, to_warehouse_id: W.BOM, lines: [{ sku_id: S['OUD-100'], qty: 10 }, { sku_id: S.BATCHED, qty: 8 }] });
    expect(t.transfer_no).toMatch(/^TRF\/\d\d-\d\d\/00001$/);
    expect((await maker.post(`/transfers/${t.id}/approve`)).status).toBe(403);
    expect((await root.post(`/transfers/${t.id}/dispatch`)).status).toBe(409);
    await root.ok('post', `/transfers/${t.id}/approve`);
    const twice = await Promise.all([1, 2, 3].map(() => root.post(`/transfers/${t.id}/dispatch`, { vehicle_no: 'DL01AB1234' })));
    expect(twice.map((r) => r.status).sort()).toEqual([200, 409, 409]);
    expect(await held('OUD-100', 'DEL')).toMatchObject({ available: 27, in_transit: 10 });

    const d = await root.ok('get', `/transfers/${t.id}`);
    const lines = d.allocations.map((a: any) => ({ allocation_id: a.id, good: a.qty, damaged: 0, short: 0 }));
    expect((await root.post(`/transfers/${t.id}/receive`, { lines: lines.slice(1) })).status).toBe(400);
    const i = d.allocations.findIndex((a: any) => a.code === 'OUD-100' && a.qty >= 3);
    lines[i] = { allocation_id: d.allocations[i].id, good: d.allocations[i].qty - 3, damaged: 1, short: 2 };
    await root.ok('post', `/transfers/${t.id}/receive`, { lines });
    expect(await held('OUD-100', 'BOM')).toMatchObject({ available: 7, damaged: 1 });
    expect(await held('OUD-100', 'DEL')).toMatchObject({ available: 27, in_transit: 0, lost: 2, on_hand: 30 });
    const { rows } = await root.ok('get', `/stock/lots?f.sku_id=${S.BATCHED}&q=LATE`);
    expect(rows.find((r: any) => r.warehouse === 'BOM')).toMatchObject({ available: 8 });
  });
  it('counts blind, and a sale during the count is not treated as a loss', async () => {
    const c = await maker.ok('post', '/stock-counts', { warehouse_id: W.BLR, kind: 'FULL' });
    let d = await maker.ok('get', `/stock-counts/${c.id}`);
    expect(d.lines.every((l: any) => l.system_qty === null)).toBe(true);
    const line = d.lines.find((l: any) => l.code === 'OUD-50');
    expect((await maker.post(`/stock-counts/${c.id}/submit`)).body.message).toMatch(/not counted/);
    await maker.ok('post', `/stock-counts/${c.id}/lines`, { lines: d.lines.map((l: any) => ({ id: l.id, counted_qty: l === line ? 48 : 5 })) });
    await entry(root, 'OUTWARD', 'BLR', [{ sku_id: S['OUD-50'], qty: 4 }]);
    await maker.ok('post', `/stock-counts/${c.id}/submit`);
    expect((await maker.post(`/stock-counts/${c.id}/decide`, { approve: true })).status).toBe(403);
    d = await root.ok('get', `/stock-counts/${c.id}`);
    expect(d.lines.find((l: any) => l.code === 'OUD-50')).toMatchObject({ system_qty: 50, counted_qty: 48 });
    await root.ok('post', `/stock-counts/${c.id}/decide`, { approve: true });
    expect((await held('OUD-50', 'BLR')).available).toBe(44);
  });
  it('will not delete a warehouse that holds stock', async () => {
    expect((await root.del(`/warehouses/${W.BLR}`)).body.message).toMatch(/still holds 49 units/);
  });
});

describe('permissions', () => {
  it('limits people to their warehouses, per permission', async () => {
    const c = await newUser('scoped', [{ role_id: R['Inventory Manager'], all_warehouses: false, warehouse_ids: [W.DEL] }, { role_id: R['Auditor'], all_warehouses: true }]);
    const codes = new Set((await c.ok('get', '/stock')).rows.map((r: any) => r.warehouse));
    expect(codes).toEqual(new Set(['DEL', 'BOM', 'BLR']));
    expect((await entry(c, 'ADJUSTMENT', 'DEL', [{ sku_id: S.BOX, qty: 1 }])).status).toBe(201);
    expect((await entry(c, 'ADJUSTMENT', 'BOM', [{ sku_id: S.BOX, qty: 1 }])).status).toBe(403);
  });
  it('hides other warehouses entirely when no role covers them', async () => {
    const c = await newUser('delhi', [{ role_id: R['Warehouse Manager'], all_warehouses: false, warehouse_ids: [W.DEL] }]);
    for (const p of ['/stock', '/stock/bins', '/stock/ledger', '/stock/ageing', '/stock/non-moving?days=1', '/stock/lots']) for (const r of (await c.ok('get', p)).rows) expect(r.warehouse).toBe('DEL');
    expect((await c.get(`/warehouses/${W.BOM}`)).status).toBe(404);
    expect((await c.get(`/warehouses/${W.BOM}/bins`)).status).toBe(404);
    expect((await c.post('/stock-counts', { warehouse_id: W.BOM, kind: 'FULL' })).status).toBe(403);
    expect((await c.get('/users')).status).toBe(403);
    // They can still send stock out of their warehouse to one they cannot see.
    expect((await c.ok('get', '/transfers/warehouses')).map((w: any) => w.code)).toEqual(['BLR', 'BOM', 'DEL']);
    expect((await c.post('/transfers', { from_warehouse_id: W.DEL, to_warehouse_id: W.BOM, lines: [{ sku_id: S.BOX, qty: 1 }] })).status).toBe(201);
    expect((await c.post('/transfers', { from_warehouse_id: W.BLR, to_warehouse_id: W.BOM, lines: [{ sku_id: S.BOX, qty: 1 }] })).status).toBe(403);
    expect((await c.get('/settings/security')).status).toBe(403);
  });
  it('stops people granting themselves or others more than they have', async () => {
    const role = await root.ok('post', '/roles', { name: 'Desk Admin', permissions: ['user.view', 'user.create', 'user.edit', 'role.view', 'role.create', 'role.edit', 'product.view'] });
    const c = await newUser('desk', [{ role_id: role.id, all_warehouses: true }]);
    const me = (await c.ok('get', '/users?q=desk')).rows[0], boss = (await c.ok('get', '/users?q=maker')).rows[0];
    const admin = [{ role_id: R['Company Admin'], all_warehouses: true }];
    expect((await c.post('/users', { name: 'X', email: 'x@example.com', roles: admin })).status).toBe(403);
    expect((await c.patch(`/users/${me.id}`, { name: 'Desk', email: me.email, roles: admin })).status).toBe(403);
    expect((await c.post('/roles', { name: 'Sneaky', permissions: ['inventory.edit'] })).status).toBe(403);
    expect((await c.patch(`/roles/${role.id}`, { name: 'Desk Admin', permissions: ['inventory.edit'] })).status).toBe(403);
    expect((await c.post(`/users/${boss.id}/reset-password`)).status).toBe(403);
    const sup = (await db.query(`SELECT id FROM users WHERE is_super_admin`)).rows[0].id;
    expect((await c.post(`/users/${sup}/reset-password`)).status).toBe(403);
    expect((await c.post('/users', { name: 'Y', email: 'y@example.com', roles: [{ role_id: role.id, all_warehouses: true }] })).status).toBe(201);
  });
  it('keeps companies apart', async () => {
    const other = await root.ok('post', '/companies', { code: 'OTHER', legal_name: 'Other Ltd' });
    const b = new Client();
    b.cookie = root.cookie;
    b.company = other.id;
    expect((await b.ok('get', '/stock')).total).toBe(0);
    expect((await b.ok('get', '/skus')).total).toBe(0);
    expect((await b.get(`/skus/${S.BOX}`)).status).toBe(404);
    expect((await b.get(`/warehouses/${W.DEL}`)).status).toBe(404);
    expect((await b.post('/stock/entries', { type: 'INWARD', warehouse_id: W.DEL, reason: 'x', lines: [{ sku_id: S.BOX, qty: 1 }] })).status).toBe(404);
    const w = await b.ok('post', '/warehouses', addr('OTH', 'Pune'));
    expect((await b.post('/stock/entries', { type: 'INWARD', warehouse_id: w.id, reason: 'x', lines: [{ sku_id: S.BOX, qty: 1 }] })).status).toBe(404);
    const c = await newUser('insider', [{ role_id: R['Company Admin'], all_warehouses: true }]);
    c.company = other.id;
    expect((await c.get('/stock')).status).toBe(403);
  });
});

describe('every list', () => {
  const lists = () => ['/company/addresses', '/company/brands', '/company/channels', '/company/tax-rates', '/warehouses', `/warehouses/${W.DEL}/zones`, `/warehouses/${W.DEL}/bins`, `/warehouses/${W.DEL}/holidays`, '/users', '/roles', '/categories', '/products', '/skus', '/stock', '/stock?group=company', '/stock/bins', '/stock/ledger', '/stock/lots', '/stock/kits', '/stock/low', '/stock/ageing', '/stock/non-moving?days=1', '/reservations', '/transfers', '/stock-counts', '/audit-logs', '/login-events'];
  it('sorts by every column, searches, pages and exports', async () => {
    await root.ok('put', `/skus/${S.BOX}/stock-settings`, { warehouse_id: W.DEL, min_qty: 100, max_qty: 200 });
    for (const p of lists()) {
      const s = p.includes('?') ? '&' : '?';
      const first = await root.ok('get', p);
      for (const c of first.columns) for (const dir of ['', '-']) expect((await root.get(`${p}${s}sort=${dir}${c.key}&page_size=2&q=a%25_`)).status, `${p} by ${c.key}`).toBe(200);
      const csv = await root.ok('get', `${p}${s}format=csv`);
      expect(csv.toString('utf8').split('\n')[0].replace('\ufeff', '').split(',')[0].replaceAll('"', '')).toBe(first.columns.filter((c: any) => !c.hidden)[0].label);
      const wb = new ExcelJS.Workbook();
      await wb.xlsx.load(await root.ok('get', `${p}${s}format=xlsx`));
      expect(wb.worksheets[0].rowCount - 1, p).toBe((await root.ok('get', p)).total + (p === '/audit-logs' ? -1 : 0));
    }
    expect((await root.get('/stock?sort=nope')).status).toBe(400);
    expect((await root.get('/stock?f.nope=1')).status).toBe(400);
  });
  it('defuses spreadsheet formulas in exports', async () => {
    await root.ok('post', '/products', { name: '=HYPERLINK("http://x")', gst_bp: 0 });
    expect((await root.ok('get', '/products?format=csv')).toString()).toContain(`'=HYPERLINK`);
  });
});

describe('the books balance', () => {
  it('rebuilds every balance from the ledger with no differences', async () => {
    const r = await root.ok('get', '/stock/reconcile');
    expect(r.checked).toBeGreaterThan(15);
    expect(r.differences).toEqual([]);
  });
  it('ages exactly what is on hand', async () => {
    const age = (await root.ok('get', '/stock/ageing?page_size=500')).rows, stock = (await root.ok('get', '/stock?page_size=500')).rows.filter((r: any) => r.on_hand);
    expect(age.length).toBe(stock.length);
    for (const s of stock) {
      const a = age.find((x: any) => x.id === s.id);
      expect(a.on_hand, s.id).toBe(s.on_hand);
      expect(a.d30 + a.d60 + a.d90 + a.d180 + a.older).toBe(s.on_hand);
    }
  });
  it('matches the home screen figures', async () => {
    const o = await root.ok('get', '/overview'), stock = (await root.ok('get', '/stock?page_size=500')).rows;
    const sum = (k: string) => stock.reduce((s: number, r: any) => s + r[k], 0);
    expect(o.stock).toMatchObject({ on_hand: sum('on_hand'), available: sum('available'), reserved: sum('reserved'), value_paise: sum('value_paise') });
    expect(o.levels).toEqual({ zero: 0, low: 1 });
  });
});
