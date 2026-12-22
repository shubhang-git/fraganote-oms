import { Body, Controller, Delete, Get, HttpCode, Param, Post, Req, Res } from '@nestjs/common';
import type { Request, Response } from 'express';
import { z } from 'zod';
import { AppError, audit, bad, body, conflict, COOKIE, Ctx, f, IdPipe, Me, Public, security, SignedIn } from './core.js';
import { checkPassword, checkTotp, decrypt, dummyHash, encrypt, hashPassword, newToken, newTotpSecret, sameText, sha256 } from './crypto.js';
import { Cache, Db, sql, type Tx } from './db.js';
import { env } from './env.js';
import { createCompany } from './org.js';

const cookie = { httpOnly: true, sameSite: 'lax' as const, secure: env.COOKIE_SECURE === 'true', path: '/' };

/** Checks policy and reuse, then stores the new password and keeps the old one in history. */
export async function setPassword(tx: Tx, userId: string, password: string, mustChange: boolean, identity: string[] = []) {
  const policy = await security(tx);
  if (password.length < policy.min_length) throw bad(`Use at least ${policy.min_length} characters`);
  if (password.length > 200) throw bad('Use at most 200 characters');
  if (new Set(password).size < 6) throw bad('Use a less repetitive password');
  if (identity.some((x) => x.length > 3 && password.toLowerCase().includes(x.toLowerCase()))) throw bad('Do not use your name or email in the password');
  if (policy.history > 0) {
    const old = await tx.password_history.findMany({ where: { user_id: userId }, orderBy: { id: 'desc' }, take: policy.history });
    for (const o of old) if (await checkPassword(password, o.password_hash)) throw bad(`That password was used recently. Choose one you have not used in your last ${policy.history}`);
  }
  const hash = await hashPassword(password);
  await tx.users.update({ where: { id: userId }, data: { password_hash: hash, must_change_password: mustChange, password_changed_at: new Date(), failed_logins: 0, locked_until: null } });
  await tx.password_history.create({ data: { user_id: userId, password_hash: hash } });
}

const login = z.object({ email: f.email, password: z.string().min(1, 'is required').max(200), code: z.string().trim().max(10).optional() });
const setup = z.object({
  setup_token: z.string().min(1, 'is required'), name: f.text(), email: f.email, password: z.string(),
  legal_name: f.text(), company_code: f.code,
});

@Controller()
export class AuthController {
  constructor(private readonly db: Db, private readonly cache: Cache) {}

  @Public() @Get('health')
  async health() {
    await this.db.$queryRaw`SELECT 1`;
    return { ok: true };
  }

  @Public() @Get('setup')
  async setupState() {
    return { needed: (await this.db.users.count()) === 0 };
  }

  /** Creates the first company and Super Admin. Works once. */
  @Public() @Post('setup')
  async setup(@Body(body(setup)) b: z.infer<typeof setup>, @Req() req: Request, @Res({ passthrough: true }) res: Response) {
    if (await this.cache.overLimit(`setup:${req.ip}`, 10, 600)) throw new AppError(429, 'TOO_MANY', 'Too many attempts. Wait 10 minutes');
    if (!sameText(b.setup_token, env.SETUP_TOKEN)) throw new AppError(403, 'BAD_TOKEN', 'The setup token is not correct. It is SETUP_TOKEN in your .env file');
    const userId = await this.db.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(727002)`;
      if (await tx.users.count()) throw conflict('Setup has already been completed');
      const u = await tx.users.create({ data: { email: b.email, name: b.name, password_hash: '-', is_super_admin: true } });
      await setPassword(tx, u.id, b.password, false, [b.email.split('@')[0], b.name]);
      const ctx = new Ctx({ id: u.id, name: u.name, email: u.email, super: true }, '', new Map(), req.ip ?? null);
      await createCompany(tx, ctx, { code: b.company_code, legal_name: b.legal_name });
      return u.id;
    });
    await this.open(userId, req, res);
    return { ok: true };
  }

  @Public() @Post('auth/login') @HttpCode(200)
  async login(@Body(body(login)) b: z.infer<typeof login>, @Req() req: Request, @Res({ passthrough: true }) res: Response) {
    if (await this.cache.overLimit(`login:${req.ip}`, 30, 300)) throw new AppError(429, 'TOO_MANY', 'Too many sign-in attempts from this network. Wait 5 minutes');
    const policy = await security(this.db);
    // The row lock makes parallel guesses count one after another.
    const result = await this.db.$transaction(async (tx) => {
      const [u] = await tx.$queryRaw<any[]>`SELECT * FROM users WHERE lower(email) = ${b.email} FOR UPDATE`;
      const note = (success: boolean, reason: string) =>
        tx.login_events.create({ data: { user_id: u?.id ?? null, email: b.email, success, reason, ip: req.ip, user_agent: req.headers['user-agent']?.slice(0, 300) } });
      const wrong = new AppError(401, 'BAD_LOGIN', 'Email or password is not correct');
      const right = await checkPassword(b.password, u?.password_hash ?? dummyHash);
      if (!u) return await note(false, 'Unknown email'), wrong;
      if (u.locked_until && u.locked_until > new Date()) {
        await note(false, 'Locked');
        return new AppError(401, 'BAD_LOGIN', 'Too many failed attempts. Try again later or ask an admin to unlock the account');
      }
      const fail = async (reason: string, err: AppError) => {
        const n = u.failed_logins + 1, lock = n >= policy.max_failures;
        await tx.users.update({ where: { id: u.id }, data: { failed_logins: lock ? 0 : n, locked_until: lock ? new Date(Date.now() + policy.lock_minutes * 60000) : null } });
        await note(false, lock ? `${reason}, account locked` : reason);
        return err;
      };
      if (!right) return fail('Wrong password', wrong);
      if (!u.active) return await note(false, 'Inactive user'), wrong;
      if (u.mfa_enabled) {
        if (!b.code) return new AppError(401, 'MFA_REQUIRED', 'Enter the 6-digit code from your authenticator app');
        const step = checkTotp(decrypt(u.mfa_secret), b.code, u.mfa_last_step);
        if (step === null) return fail('Wrong code', new AppError(401, 'MFA_WRONG', 'That code is not correct, or was already used'));
        await tx.users.update({ where: { id: u.id }, data: { mfa_last_step: step } });
      }
      await tx.users.update({ where: { id: u.id }, data: { failed_logins: 0, locked_until: null, last_login_at: new Date() } });
      await note(true, 'Signed in');
      return u.id as string;
    });
    if (result instanceof AppError) throw result;
    await this.open(result, req, res);
    return { ok: true };
  }

  private async open(userId: string, req: Request, res: Response) {
    const token = newToken(), hours = (await security(this.db)).session_hours;
    await this.db.sessions.create({ data: { user_id: userId, token_hash: sha256(token), ip: req.ip, user_agent: req.headers['user-agent']?.slice(0, 300), expires_at: new Date(Date.now() + hours * 36e5) } });
    res.cookie(COOKIE, token, { ...cookie, maxAge: hours * 36e5 });
  }

  @SignedIn(true) @Post('auth/logout') @HttpCode(200)
  async logout(@Me() me: Ctx, @Res({ passthrough: true }) res: Response) {
    await this.db.sessions.update({ where: { id: me.sessionId! }, data: { revoked_at: new Date() } });
    res.clearCookie(COOKIE, cookie);
    return { ok: true };
  }

  @SignedIn(true) @Get('auth/me')
  async me(@Me() me: Ctx) {
    const u = await this.db.users.findUniqueOrThrow({ where: { id: me.user.id! } });
    const companies = await this.db.$queryRaw<any[]>`
      SELECT c.id, c.code, coalesce(c.trade_name, c.legal_name) name, c.logo_file_id FROM companies c
      WHERE c.active AND (${me.user.super} OR EXISTS (SELECT 1 FROM company_users cu WHERE cu.company_id = c.id AND cu.user_id = ${u.id}::uuid AND cu.active)) ORDER BY c.created_at`;
    const policy = await security(this.db);
    const warehouses = me.companyId
      ? await this.db.$queryRaw<any[]>`SELECT w.id, w.code, w.name, w.active FROM warehouses w WHERE w.company_id = ${me.companyId}::uuid AND w.deleted_at IS NULL
          AND ${me.inWarehouses('warehouse.view', sql`w.id`)} ORDER BY w.code`
      : [];
    const stale = policy.max_age_days > 0 && Date.now() - u.password_changed_at.getTime() > policy.max_age_days * 864e5;
    const prefs = await this.db.user_prefs.findMany({ where: { user_id: u.id } });
    return {
      user: { id: u.id, name: u.name, email: u.email, super: u.is_super_admin, mfa_enabled: u.mfa_enabled },
      todo: u.must_change_password || stale ? 'password' : policy.require_mfa && !u.mfa_enabled ? 'mfa' : null,
      companies, company_id: me.companyId || null, warehouses,
      permissions: me.user.super ? '*' : Object.fromEntries([...me.grants].map(([p, s]) => [p, s === 'ALL' ? 'ALL' : [...s]])),
      prefs: Object.fromEntries(prefs.map((p) => [p.key, p.value])),
    };
  }

  @SignedIn() @Post('auth/prefs') @HttpCode(200)
  async pref(@Me() me: Ctx, @Body(body(z.object({ key: z.string().regex(/^[\w.:/-]{1,80}$/), value: z.json() }))) b: { key: string; value: any }) {
    if (JSON.stringify(b.value).length > 10000) throw bad('That setting is too large');
    const data = { user_id: me.user.id!, key: b.key, value: b.value };
    await this.db.user_prefs.upsert({ where: { user_id_key: { user_id: data.user_id, key: b.key } }, create: data, update: { value: b.value } });
    return { ok: true };
  }

  @SignedIn(true) @Post('auth/password') @HttpCode(200)
  async password(@Me() me: Ctx, @Body(body(z.object({ current: z.string().max(200), password: z.string() }))) b: { current: string; password: string }) {
    if (await this.cache.overLimit(`pw:${me.user.id}`, 10, 600)) throw new AppError(429, 'TOO_MANY', 'Too many attempts. Wait 10 minutes');
    await this.db.$transaction(async (tx) => {
      const u = await tx.users.findUniqueOrThrow({ where: { id: me.user.id! } });
      if (!(await checkPassword(b.current, u.password_hash))) throw bad('The current password is not correct');
      await setPassword(tx, u.id, b.password, false, [u.email.split('@')[0], u.name]);
      await tx.sessions.updateMany({ where: { user_id: u.id, revoked_at: null, NOT: { id: me.sessionId! } }, data: { revoked_at: new Date() } });
      await audit(tx, me, 'PASSWORD_CHANGED', 'user', u.id, u.email);
    });
    return { ok: true };
  }

  @SignedIn(true) @Post('auth/mfa/start') @HttpCode(200)
  async mfaStart(@Me() me: Ctx) {
    const u = await this.db.users.findUniqueOrThrow({ where: { id: me.user.id! } });
    if (u.mfa_enabled) throw conflict('Two-step sign-in is already on');
    const secret = newTotpSecret();
    await this.db.users.update({ where: { id: u.id }, data: { mfa_secret: encrypt(secret), mfa_last_step: 0 } });
    return { secret, url: `otpauth://totp/${encodeURIComponent('Fraganote OMS:' + u.email)}?secret=${secret}&issuer=${encodeURIComponent('Fraganote OMS')}` };
  }

  @SignedIn(true) @Post('auth/mfa/enable') @HttpCode(200)
  async mfaEnable(@Me() me: Ctx, @Body(body(z.object({ code: z.string().trim() }))) b: { code: string }) {
    if (await this.cache.overLimit(`mfa:${me.user.id}`, 10, 600)) throw new AppError(429, 'TOO_MANY', 'Too many attempts. Wait 10 minutes');
    const u = await this.db.users.findUniqueOrThrow({ where: { id: me.user.id! } });
    if (u.mfa_enabled || !u.mfa_secret) throw conflict('Start two-step setup again');
    const step = checkTotp(decrypt(u.mfa_secret), b.code, u.mfa_last_step);
    if (step === null) throw bad('That code is not correct. Check that your phone clock is set automatically');
    await this.db.users.update({ where: { id: u.id }, data: { mfa_enabled: true, mfa_last_step: step } });
    await audit(this.db, me, 'MFA_ENABLED', 'user', u.id, u.email);
    return { ok: true };
  }

  @SignedIn() @Post('auth/mfa/disable') @HttpCode(200)
  async mfaDisable(@Me() me: Ctx, @Body(body(z.object({ password: z.string().max(200) }))) b: { password: string }) {
    if (await this.cache.overLimit(`pw:${me.user.id}`, 10, 600)) throw new AppError(429, 'TOO_MANY', 'Too many attempts. Wait 10 minutes');
    if ((await security(this.db)).require_mfa) throw conflict('Two-step sign-in is required for everyone');
    const u = await this.db.users.findUniqueOrThrow({ where: { id: me.user.id! } });
    if (!(await checkPassword(b.password, u.password_hash))) throw bad('The password is not correct');
    await this.db.users.update({ where: { id: u.id }, data: { mfa_enabled: false, mfa_secret: null } });
    await audit(this.db, me, 'MFA_DISABLED', 'user', u.id, u.email);
    return { ok: true };
  }

  @SignedIn() @Get('auth/sessions')
  async sessions(@Me() me: Ctx) {
    const rows = await this.db.sessions.findMany({
      where: { user_id: me.user.id!, revoked_at: null, expires_at: { gt: new Date() } }, orderBy: { last_used_at: 'desc' },
      select: { id: true, ip: true, user_agent: true, created_at: true, last_used_at: true },
    });
    return rows.map((r) => ({ ...r, current: r.id === me.sessionId }));
  }

  @SignedIn() @Delete('auth/sessions/:id')
  async revoke(@Me() me: Ctx, @Param('id', IdPipe) sid: string) {
    await this.db.sessions.updateMany({ where: { id: sid, user_id: me.user.id! }, data: { revoked_at: new Date() } });
    return { ok: true };
  }
}
