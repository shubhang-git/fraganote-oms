import { Body, Controller, Delete, Get, HttpCode, Param, Patch, Post, Query as Q, Res } from '@nestjs/common';
import type { Response } from 'express';
import { z } from 'zod';
import { setPassword } from './auth.js';
import { audit, body, conflict, type Ctx, f, forbidden, id as uuid, IdPipe, Me, missing, Perm } from './core.js';
import { randomInt } from 'node:crypto';
import { Db, sql, type Tx } from './db.js';
import { list, type Query } from './list.js';
import { ALL_PERMISSIONS, MODULES } from './permissions.js';

const assignment = z.object({ role_id: uuid, all_warehouses: f.bool, warehouse_ids: z.array(uuid).default([]) })
  .refine((a) => a.all_warehouses || a.warehouse_ids.length > 0, 'choose at least one warehouse, or all of them');
const user = z.object({
  name: f.text(), email: f.email, phone: f.phone, department: f.opt(80), employee_code: f.opt(40), active: f.bool.default(true),
  roles: z.array(assignment).refine((r) => new Set(r.map((x) => x.role_id)).size === r.length, 'each role can be added once').default([]),
});
const role = z.object({ name: f.text(80), description: f.opt(), permissions: z.array(z.enum(ALL_PERMISSIONS as [string, ...string[]])).transform((p) => [...new Set(p)].sort()) });

const WORDS = 'amber cedar clove coral fern honey indigo jasmine lemon lotus mango maple marble mint musk neroli olive orchid pepper pine rose saffron sage sandal silver tulip vanilla violet walnut willow'.split(' ');
const tempPassword = () => Array.from({ length: 4 }, () => WORDS[randomInt(WORDS.length)]).join('-') + '-' + randomInt(1000, 10000);

@Controller()
export class PeopleController {
  constructor(private readonly db: Db) {}

  @Perm('user.view') @Get('users')
  users(@Me() me: Ctx, @Q() q: Query, @Res() res: Response) {
    return list(this.db, me, {
      name: 'users', module: 'user', sort: 'name', search: ['name', 'email', 'employee_code', 'department', 'roles'],
      from: sql`SELECT u.id, u.name, u.email, u.phone, cu.department, cu.employee_code, cu.active AND u.active active, u.mfa_enabled, u.last_login_at,
          u.locked_until > now() locked, (SELECT string_agg(r.name, ', ' ORDER BY r.name) FROM role_assignments a JOIN roles r ON r.id = a.role_id
            WHERE a.user_id = u.id AND a.company_id = cu.company_id) roles
        FROM company_users cu JOIN users u ON u.id = cu.user_id WHERE cu.company_id = ${me.companyId}::uuid`,
      columns: [['name', 'Name'], ['email', 'Email'], ['roles', 'Roles'], ['department', 'Department'], ['employee_code', 'Employee code', 'code', 'hidden'], ['phone', 'Phone', 'text', 'hidden'], ['last_login_at', 'Last sign-in', 'datetime'], ['mfa_enabled', 'Two-step', 'bool'], ['locked', 'Locked', 'bool'], ['active', 'Active', 'bool']],
    }, q, res);
  }

  @Perm('user.view') @Get('users/:id')
  async one(@Me() me: Ctx, @Param('id', IdPipe) id: string) {
    const [u] = await this.db.$queryRaw<any[]>`
      SELECT u.id, u.name, u.email, u.phone, cu.department, cu.employee_code, cu.active, u.locked_until > now() locked, u.mfa_enabled,
        coalesce((SELECT json_agg(json_build_object('role_id', a.role_id, 'all_warehouses', a.all_warehouses, 'warehouse_ids', a.warehouse_ids))
          FROM role_assignments a WHERE a.user_id = u.id AND a.company_id = cu.company_id), '[]') roles
      FROM company_users cu JOIN users u ON u.id = cu.user_id WHERE cu.company_id = ${me.companyId}::uuid AND u.id = ${id}::uuid`;
    if (!u) throw missing('User');
    return u;
  }

  /** Nobody can hand out access they do not have themselves. */
  private async checkGrant(tx: Tx, me: Ctx, roles: z.infer<typeof assignment>[]) {
    for (const a of roles) {
      const r = await tx.roles.findFirst({ where: { id: a.role_id, company_id: me.companyId } });
      if (!r) throw missing('Role');
      const n = a.warehouse_ids.length ? await tx.warehouses.count({ where: { id: { in: a.warehouse_ids }, company_id: me.companyId } }) : 0;
      if (n !== new Set(a.warehouse_ids).size) throw missing('Warehouse');
      for (const p of r.permissions) {
        const mine = me.warehouses(p);
        if (!me.can(p) || (mine !== null && (a.all_warehouses || a.warehouse_ids.some((w) => !mine.includes(w))))) throw forbidden(`You cannot give the ${r.name} role, because it includes access you do not have`);
      }
    }
  }
  /** Editing someone must not be a way to take over a more powerful account. */
  private async target(tx: Tx, me: Ctx, id: string) {
    const u = await tx.users.findUnique({ where: { id } });
    const cu = await tx.company_users.findUnique({ where: { company_id_user_id: { company_id: me.companyId, user_id: id } } });
    if (!u || !cu) throw missing('User');
    if (!me.user.super) {
      if (u.is_super_admin) throw forbidden('Only a Super Admin can change this user');
      const held = await tx.role_assignments.findMany({ where: { user_id: id, company_id: me.companyId } });
      if (id !== me.user.id) await this.checkGrant(tx, me, held);
    }
    return { u, cu };
  }
  private async setRoles(tx: Tx, me: Ctx, userId: string, roles: z.infer<typeof assignment>[]) {
    await tx.role_assignments.deleteMany({ where: { user_id: userId, company_id: me.companyId } });
    await tx.role_assignments.createMany({ data: roles.map((a) => ({ ...a, warehouse_ids: a.all_warehouses ? [] : a.warehouse_ids, user_id: userId, company_id: me.companyId })) });
  }

  @Perm('user.create') @Post('users')
  add(@Me() me: Ctx, @Body(body(user)) b: z.infer<typeof user>) {
    return this.db.$transaction(async (tx) => {
      await this.checkGrant(tx, me, b.roles);
      const [found] = await tx.$queryRaw<any[]>`SELECT id FROM users WHERE lower(email) = ${b.email}`;
      let temp: string | null = null, uid = found?.id as string;
      if (found) {
        // The account belongs to another company here. Linking it is a Super Admin decision.
        if (!me.user.super) throw conflict('That email already has an account. Ask a Super Admin to add it to this company');
        if (await tx.company_users.findUnique({ where: { company_id_user_id: { company_id: me.companyId, user_id: uid } } })) throw conflict('That user is already in this company');
      } else {
        temp = tempPassword();
        uid = (await tx.users.create({ data: { name: b.name, email: b.email, phone: b.phone, password_hash: '-' } })).id;
        await setPassword(tx, uid, temp, true);
      }
      await tx.company_users.create({ data: { company_id: me.companyId, user_id: uid, department: b.department, employee_code: b.employee_code, active: b.active } });
      await this.setRoles(tx, me, uid, b.roles);
      await audit(tx, me, 'CREATE', 'user', uid, b.email, null, b);
      return { id: uid, temporary_password: temp };
    });
  }

  @Perm('user.edit') @Patch('users/:id')
  edit(@Me() me: Ctx, @Param('id', IdPipe) id: string, @Body(body(user)) b: z.infer<typeof user>) {
    return this.db.$transaction(async (tx) => {
      const { u, cu } = await this.target(tx, me, id);
      const held = await tx.role_assignments.findMany({ where: { user_id: id, company_id: me.companyId }, select: { role_id: true, all_warehouses: true, warehouse_ids: true } });
      if (id === me.user.id) {
        if (!b.active) throw conflict('You cannot deactivate yourself');
        const key = (r: any[]) => JSON.stringify(r.map((x) => [x.role_id, x.all_warehouses, x.all_warehouses ? [] : [...x.warehouse_ids].sort()]).sort());
        if (!me.user.super && key(held) !== key(b.roles)) throw forbidden('You cannot change your own roles');
      } else await this.checkGrant(tx, me, b.roles);
      const elsewhere = await tx.company_users.count({ where: { user_id: id, NOT: { company_id: me.companyId } } });
      if (!me.user.super && elsewhere && (u.email !== b.email || u.name !== b.name)) throw forbidden('This person also works in another company, so only a Super Admin can change their name or email');
      await tx.users.update({ where: { id }, data: { name: b.name, email: b.email, phone: b.phone } });
      await tx.company_users.update({ where: { company_id_user_id: { company_id: me.companyId, user_id: id } }, data: { department: b.department, employee_code: b.employee_code, active: b.active } });
      await this.setRoles(tx, me, id, b.roles);
      const was = { name: u.name, email: u.email, phone: u.phone, department: cu.department, employee_code: cu.employee_code, active: cu.active, roles: held };
      await audit(tx, me, 'UPDATE', 'user', id, b.email, was, b);
      return { ok: true };
    });
  }

  @Perm('user.edit') @Post('users/:id/reset-password') @HttpCode(200)
  reset(@Me() me: Ctx, @Param('id', IdPipe) id: string) {
    return this.db.$transaction(async (tx) => {
      const { u } = await this.target(tx, me, id);
      if (id === me.user.id) throw conflict('Change your own password under My account');
      const temp = tempPassword();
      await setPassword(tx, id, temp, true);
      await tx.users.update({ where: { id }, data: { mfa_enabled: false, mfa_secret: null } });
      await tx.sessions.updateMany({ where: { user_id: id, revoked_at: null }, data: { revoked_at: new Date() } });
      await audit(tx, me, 'PASSWORD_RESET', 'user', id, u.email);
      return { temporary_password: temp };
    });
  }

  @Perm('role.view') @Get('permissions')
  permissions() {
    return MODULES;
  }
  @Perm('role.view') @Get('roles')
  roles(@Me() me: Ctx, @Q() q: Query, @Res() res: Response) {
    return list(this.db, me, {
      name: 'roles', module: 'role', sort: 'name', search: ['name', 'description'],
      from: sql`SELECT r.*, cardinality(r.permissions) granted, (SELECT count(*)::int FROM role_assignments a WHERE a.role_id = r.id) users FROM roles r WHERE r.company_id = ${me.companyId}::uuid`,
      columns: [['name', 'Role'], ['description', 'Description'], ['granted', 'Permissions', 'int'], ['users', 'Users', 'int']],
    }, q, res);
  }
  @Perm('role.create') @Post('roles')
  addRole(@Me() me: Ctx, @Body(body(role)) b: z.infer<typeof role>) {
    return this.saveRole(me, null, b);
  }
  @Perm('role.edit') @Patch('roles/:id')
  editRole(@Me() me: Ctx, @Param('id', IdPipe) id: string, @Body(body(role)) b: z.infer<typeof role>) {
    return this.saveRole(me, id, b);
  }
  private saveRole(me: Ctx, id: string | null, b: z.infer<typeof role>) {
    return this.db.$transaction(async (tx) => {
      const before = id ? await tx.roles.findFirst({ where: { id, company_id: me.companyId } }) : null;
      if (id && !before) throw missing('Role');
      // A permission held for only some warehouses must not become company-wide through a role someone else holds.
      const extra = b.permissions.filter((p) => !before?.permissions.includes(p));
      if (extra.some((p) => !me.can(p) || me.warehouses(p) !== null)) throw forbidden('You can only add permissions that you hold for all warehouses');
      if (id && !me.user.super && (await tx.role_assignments.findFirst({ where: { role_id: id, user_id: me.user.id! } })) && extra.length) throw forbidden('You cannot add permissions to a role you hold');
      const after = id ? await tx.roles.update({ where: { id }, data: b }) : await tx.roles.create({ data: { ...b, company_id: me.companyId } });
      await audit(tx, me, id ? 'UPDATE' : 'CREATE', 'role', after.id, after.name, before, after);
      return after;
    });
  }
  @Perm('role.delete') @Delete('roles/:id')
  dropRole(@Me() me: Ctx, @Param('id', IdPipe) id: string) {
    return this.db.$transaction(async (tx) => {
      const r = await tx.roles.findFirst({ where: { id, company_id: me.companyId } });
      if (!r) throw missing('Role');
      const n = await tx.role_assignments.count({ where: { role_id: id } });
      if (n) throw conflict(`${n} user${n > 1 ? 's hold' : ' holds'} this role. Remove it from them first`);
      await tx.roles.delete({ where: { id } });
      await audit(tx, me, 'DELETE', 'role', id, r.name, r);
      return { ok: true };
    });
  }
}
