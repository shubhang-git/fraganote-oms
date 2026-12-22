import {
  type ArgumentsHost, Catch, type CanActivate, createParamDecorator, type ExceptionFilter, type ExecutionContext, HttpException,
  Injectable, type PipeTransform, SetMetadata,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import type { Request, Response } from 'express';
import { z } from 'zod';
import { sha256 } from './crypto.js';
import { Db, sql, type Tx } from './db.js';

// Errors -------------------------------------------------------------------
export class AppError extends Error {
  constructor(readonly status: number, readonly code: string, message: string, readonly details?: unknown) {
    super(message);
  }
}
export const bad = (m: string, details?: unknown) => new AppError(400, 'INVALID', m, details);
export const forbidden = (m = 'You do not have permission to do this') => new AppError(403, 'FORBIDDEN', m);
export const missing = (what: string) => new AppError(404, 'NOT_FOUND', `${what} not found`);
export const conflict = (m: string, code = 'CONFLICT', details?: unknown) => new AppError(409, code, m, details);

/** Finds the Postgres error inside whatever the driver wrapped it in. */
function pgError(e: any, depth = 0): { code: string; message: string; constraint?: string } | null {
  if (!e || typeof e !== 'object' || depth > 6) return null;
  if (typeof e.originalCode === 'string') return { code: e.originalCode, message: e.originalMessage ?? '', constraint: JSON.stringify(e.constraint ?? '') };
  for (const k of ['driverAdapterError', 'cause', 'meta']) {
    const hit = pgError(e[k], depth + 1);
    if (hit) return hit;
  }
  return null;
}
export function toAppError(e: any): AppError | null {
  if (e instanceof AppError) return e;
  if (e instanceof HttpException) return new AppError(e.getStatus(), 'HTTP_' + e.getStatus(), e.message);
  if (e?.type === 'entity.too.large') return new AppError(413, 'TOO_LARGE', 'The request is too large');
  const p = pgError(e);
  if (p?.code === 'OM001') return conflict(p.message, 'STOCK_RULE');
  if (p?.code === 'OM002') return conflict(p.message, 'INSUFFICIENT_STOCK');
  if (p?.code === '23505' || e?.code === 'P2002') return conflict('That code, number or name is already in use', 'DUPLICATE');
  if (p?.code === '23503' || e?.code === 'P2003') return conflict('This is linked to other records, or refers to one that does not exist', 'LINKED');
  if (p?.code === '23514') return bad('A value is outside the allowed range');
  if (e?.code === 'P2025') return missing('Record');
  return null;
}

@Catch()
export class ErrorFilter implements ExceptionFilter {
  catch(e: any, host: ArgumentsHost) {
    const res = host.switchToHttp().getResponse<Response>();
    let err = toAppError(e);
    if (!err) {
      console.error(e);
      err = new AppError(500, 'SERVER_ERROR', 'Something went wrong on the server. Nothing was saved.');
    }
    if (res.headersSent) return res.end();
    res.status(err.status).json({ code: err.code, message: err.message, details: err.details });
  }
}

// Validation ---------------------------------------------------------------
@Injectable()
export class Zod<T extends z.ZodType> implements PipeTransform {
  constructor(private readonly schema: T) {}
  transform(v: unknown): z.infer<T> {
    const r = this.schema.safeParse(v ?? {});
    if (r.success) return r.data;
    const issues = r.error.issues.map((i) => ({ field: i.path.join('.'), message: i.message }));
    throw bad(issues[0].field ? `${issues[0].field.replaceAll('_', ' ')}: ${issues[0].message}` : issues[0].message, issues);
  }
}
export const body = <T extends z.ZodType>(s: T) => new Zod(s);
export const id = z.uuid('must be chosen from the list');
export const IdPipe = new Zod(id);

const B36 = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ';
export function gstinOk(g: string) {
  if (!/^\d{2}[A-Z]{5}\d{4}[A-Z][1-9A-Z]Z[0-9A-Z]$/.test(g)) return false;
  let sum = 0;
  for (let i = 0; i < 14; i++) {
    const p = B36.indexOf(g[i]) * (i % 2 ? 2 : 1);
    sum += Math.floor(p / 36) + (p % 36);
  }
  return B36[(36 - (sum % 36)) % 36] === g[14];
}
const blank = (v: unknown) => (typeof v === 'string' ? v.trim() || null : v);
const upper = (v: unknown) => (typeof v === 'string' ? v.trim().toUpperCase() || null : v);
export const f = {
  text: (max = 200) => z.string().trim().min(1, 'is required').max(max),
  opt: (max = 200) => z.preprocess(blank, z.string().max(max).nullish()),
  optId: z.preprocess(blank, id.nullish()),
  code: z.string().trim().toUpperCase().regex(/^[A-Z0-9][A-Z0-9_.\-/]{0,49}$/, 'use letters, digits and . _ - /'),
  gstin: z.preprocess(upper, z.string().refine(gstinOk, 'is not a valid GSTIN (check digit does not match)').nullish()),
  pan: z.preprocess(upper, z.string().regex(/^[A-Z]{5}\d{4}[A-Z]$/, 'is not a valid PAN').nullish()),
  pincode: z.string().trim().regex(/^[1-9]\d{5}$/, 'must be 6 digits'),
  email: z.string().trim().toLowerCase().pipe(z.email('is not a valid email')),
  optEmail: z.preprocess(blank, z.email('is not a valid email').nullish()),
  phone: z.preprocess(blank, z.string().regex(/^[+\d][\d\s-]{6,17}$/, 'is not a valid phone number').nullish()),
  date: z.preprocess(blank, z.iso.date('must be a date (YYYY-MM-DD)').nullish()),
  int: z.coerce.number().int().min(0).max(2_000_000_000),
  optInt: z.preprocess((v) => (v === '' ? null : v), z.coerce.number().int().min(0).max(2_000_000_000).nullish()),
  qty: z.coerce.number().int('must be a whole number').min(1).max(10_000_000),
  bool: z.boolean(),
};

// Who is asking ------------------------------------------------------------
export type Scope = 'ALL' | Set<string>;
export class Ctx {
  constructor(
    readonly user: { id: string | null; name: string; email: string; super: boolean },
    readonly companyId: string,
    readonly grants: Map<string, Scope>,
    readonly ip: string | null = null,
    readonly sessionId: string | null = null,
  ) {}
  can(perm: string) {
    return this.user.super || this.grants.has(perm);
  }
  need(perm: string) {
    if (!this.can(perm)) throw forbidden();
  }
  /** Warehouses this permission covers, or null for all of them. */
  warehouses(perm: string): string[] | null {
    if (this.user.super) return null;
    const s = this.grants.get(perm);
    return s === 'ALL' ? null : [...(s ?? [])];
  }
  covers(perm: string, warehouseId: string) {
    const w = this.warehouses(perm);
    return w === null || w.includes(warehouseId);
  }
  needWarehouse(perm: string, warehouseId: string) {
    if (!this.covers(perm, warehouseId)) throw forbidden('You do not have permission to do this in that warehouse');
  }
  /** SQL condition limiting a warehouse column to the permitted ones. */
  inWarehouses(perm: string, column: ReturnType<typeof sql>) {
    const w = this.warehouses(perm);
    return w === null ? sql`true` : sql`${column} = ANY(${w}::uuid[])`;
  }
}
export const systemCtx = (companyId: string) => new Ctx({ id: null, name: 'System', email: '', super: true }, companyId, new Map());

type Rule = { kind: 'public' | 'signed-in' | 'super' | 'perm'; perm?: string; early?: boolean };
export const Public = () => SetMetadata('rule', { kind: 'public' } satisfies Rule);
/** Any signed-in user. `early` also admits people who must still change their password or set up MFA. */
export const SignedIn = (early = false) => SetMetadata('rule', { kind: 'signed-in', early } satisfies Rule);
export const SuperAdmin = () => SetMetadata('rule', { kind: 'super' } satisfies Rule);
export const Perm = (perm: string) => SetMetadata('rule', { kind: 'perm', perm } satisfies Rule);
export const Me = createParamDecorator((_: unknown, c: ExecutionContext): Ctx => c.switchToHttp().getRequest().ctx);

export const COOKIE = 'oms_session';
export const securitySchema = z.object({
  min_length: z.coerce.number().int().min(10).max(64).default(12),
  history: z.coerce.number().int().min(0).max(24).default(5),
  max_age_days: z.coerce.number().int().min(0).max(3650).default(0),
  max_failures: z.coerce.number().int().min(3).max(20).default(5),
  lock_minutes: z.coerce.number().int().min(1).max(1440).default(15),
  session_hours: z.coerce.number().int().min(1).max(720).default(12),
  idle_minutes: z.coerce.number().int().min(5).max(1440).default(120),
  require_mfa: z.boolean().default(false),
});
export async function security(db: Db | Tx) {
  const row = await db.system_settings.findUnique({ where: { key: 'security' } });
  return securitySchema.parse(row?.value ?? {});
}

@Injectable()
export class AccessGuard implements CanActivate {
  constructor(private readonly db: Db, private readonly reflector: Reflector) {}

  async canActivate(c: ExecutionContext) {
    const rule = this.reflector.getAllAndOverride<Rule>('rule', [c.getHandler(), c.getClass()]);
    if (!rule) throw new Error(`${c.getClass().name}.${c.getHandler().name} has no access rule`);
    const req = c.switchToHttp().getRequest<Request & { ctx: Ctx }>();
    // Browsers will not send this header cross-site without our permission, which blocks forged requests.
    if (req.method !== 'GET' && req.headers['x-requested-with'] !== 'oms') throw new AppError(403, 'CSRF', 'Missing request header');
    if (rule.kind === 'public') return true;

    const token = req.cookies?.[COOKIE];
    const policy = await security(this.db);
    const s = token
      ? (await this.db.$queryRaw<any[]>`
          SELECT s.id, s.last_used_at, u.id user_id, u.name, u.email, u.is_super_admin, u.must_change_password, u.mfa_enabled, u.password_changed_at
          FROM sessions s JOIN users u ON u.id = s.user_id
          WHERE s.token_hash = ${sha256(token)} AND s.revoked_at IS NULL AND s.expires_at > now() AND u.active
            AND s.last_used_at > now() - make_interval(mins => ${policy.idle_minutes}::int)`)[0]
      : null;
    if (!s) throw new AppError(401, 'SIGNED_OUT', 'Please sign in');
    if (Date.now() - s.last_used_at.getTime() > 60000) await this.db.$executeRaw`UPDATE sessions SET last_used_at = now() WHERE id = ${s.id}::uuid`;

    const user = { id: s.user_id as string, name: s.name, email: s.email, super: s.is_super_admin };
    const asked = String(req.headers['x-company-id'] ?? '');
    const companyId = id.safeParse(asked).success ? asked : '';
    const grants = new Map<string, Scope>();
    let member = false;
    if (companyId) {
      const rows = await this.db.$queryRaw<any[]>`
        SELECT r.permissions, a.all_warehouses, a.warehouse_ids
        FROM companies c LEFT JOIN company_users cu ON cu.company_id = c.id AND cu.user_id = ${user.id}::uuid AND cu.active
        LEFT JOIN role_assignments a ON a.company_id = cu.company_id AND a.user_id = cu.user_id LEFT JOIN roles r ON r.id = a.role_id
        WHERE c.id = ${companyId}::uuid AND c.active AND (cu.user_id IS NOT NULL OR ${user.super})`;
      member = rows.length > 0;
      for (const r of rows)
        for (const p of r.permissions ?? []) {
          const now = grants.get(p);
          if (now === 'ALL') continue;
          if (r.all_warehouses) grants.set(p, 'ALL');
          else grants.set(p, new Set([...(now ?? []), ...r.warehouse_ids]));
        }
    }
    req.ctx = new Ctx(user, member ? companyId : '', grants, req.ip ?? null, s.id);

    if (!rule.early) {
      const stale = policy.max_age_days > 0 && Date.now() - s.password_changed_at.getTime() > policy.max_age_days * 864e5;
      if (s.must_change_password || stale) throw new AppError(403, 'PASSWORD_CHANGE_REQUIRED', 'Choose a new password to continue');
      if (policy.require_mfa && !s.mfa_enabled) throw new AppError(403, 'MFA_SETUP_REQUIRED', 'Set up two-step sign-in to continue');
    }
    if (rule.kind === 'super' && !user.super) throw forbidden('Only a Super Admin can do this');
    if (rule.kind === 'perm') {
      if (!member) throw forbidden('You do not have access to this company');
      req.ctx.need(rule.perm!);
    }
    return true;
  }
}

// Audit --------------------------------------------------------------------
const HIDDEN = new Set(['password_hash', 'mfa_secret', 'mfa_last_step', 'updated_at', 'created_at']);
const clean = (o: any) => (o == null ? null : JSON.parse(JSON.stringify(o, (k, v) => (HIDDEN.has(k) ? undefined : typeof v === 'bigint' ? Number(v) : v))));

/** Records who did what. For edits, only the fields that changed are kept. */
export async function audit(tx: Tx | Db, ctx: Ctx, action: string, entity: string, entityId: string | null, label: string | null, before?: any, after?: any) {
  let b = clean(before), a = clean(after);
  if (b && a) {
    const changed = Object.keys(a).filter((k) => JSON.stringify(a[k]) !== JSON.stringify(b[k]));
    if (!changed.length) return;
    b = Object.fromEntries(changed.map((k) => [k, b[k] ?? null]));
    a = Object.fromEntries(changed.map((k) => [k, a[k]]));
  }
  await tx.$executeRaw`
    INSERT INTO audit_logs (company_id, user_id, user_name, action, entity, entity_id, label, before, after, ip)
    VALUES (${ctx.companyId || null}::uuid, ${ctx.user.id}::uuid, ${ctx.user.name}, ${action}, ${entity}, ${entityId}, ${label},
      ${b ? JSON.stringify(b) : null}::jsonb, ${a ? JSON.stringify(a) : null}::jsonb, ${ctx.ip})`;
}

/** Next document number, e.g. TRF/26-27/00001. Runs inside the caller's transaction, so numbers have no gaps. */
export async function nextNumber(tx: Tx, companyId: string, docType: string) {
  const [r] = await tx.$queryRaw<any[]>`
    WITH fy AS (
      SELECT to_char(d, 'YY') || '-' || to_char(d + interval '1 year', 'YY') label FROM (
        SELECT (now() AT TIME ZONE timezone) - make_interval(months => fy_start_month - 1) d FROM companies WHERE id = ${companyId}::uuid) x)
    UPDATE number_series n SET
      next_no = CASE WHEN n.include_fy AND n.current_fy IS DISTINCT FROM fy.label AND n.current_fy IS NOT NULL THEN 2 ELSE n.next_no + 1 END,
      current_fy = fy.label
    FROM fy WHERE n.company_id = ${companyId}::uuid AND n.doc_type = ${docType}
    RETURNING n.prefix, n.include_fy, n.padding, n.next_no - 1 AS no, fy.label`;
  if (!r) throw conflict(`No number series is set up for ${docType}`);
  return [r.prefix, ...(r.include_fy ? [r.label] : []), String(r.no).padStart(r.padding, '0')].join('/');
}
