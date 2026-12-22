'use client';
import { useParams, useRouter } from 'next/navigation';
import { useState } from 'react';
import { Button, Card, Loading, Notice, Page, useAction, useTell } from '@/components/ui';
import { api, useApi } from '@/lib/api';
import { useSession } from '@/lib/session';

function Editor({ role, modules }: { role: any; modules: Record<string, { label: string; scoped?: boolean; actions: Record<string, string> }> }) {
  const { can, refresh } = useSession(), router = useRouter(), { busy, run } = useAction(), { ask } = useTell();
  const [on, setOn] = useState<Set<string>>(new Set(role.permissions)), [name, setName] = useState(role.name), [description, setDescription] = useState(role.description ?? '');
  const edit = can('role.edit');
  const flip = (ps: string[], to: boolean) => setOn((s) => { const n = new Set(s); for (const p of ps) { if (to) { n.add(p); const view = `${p.split('.')[0]}.view`; n.add(view); } else { n.delete(p); if (p.endsWith('.view')) for (const x of [...n]) if (x.startsWith(p.split('.')[0] + '.')) n.delete(x); } } return n; });
  return <Page back={['/roles', 'Roles']} title={role.name} sub={`${on.size} permissions, held by ${role.users} user${role.users === 1 ? '' : 's'}`} actions={<>{can('role.delete') && <Button kind="danger" onClick={async () => { if (await ask({ title: `Delete ${role.name}?`, body: 'Roles that someone holds cannot be deleted.', action: 'Delete role', danger: true })) run(async () => { await api.del(`/roles/${role.id}`); router.push('/roles'); }, 'Role deleted'); }}>Delete</Button>}{edit && <Button kind="main" busy={busy} onClick={() => run(async () => { await api.patch(`/roles/${role.id}`, { name, description, permissions: [...on] }); await refresh(); }, 'Role saved')}>Save role</Button>}</>}>
    <div className="grid gap-4">{edit && <Card><div className="grid gap-4 sm:grid-cols-2"><label><span className="mb-1 block text-sm font-medium">Name</span><input className="field" value={name} onChange={(e) => setName(e.target.value)} /></label><label><span className="mb-1 block text-sm font-medium">Description</span><input className="field" value={description} onChange={(e) => setDescription(e.target.value)} /></label></div></Card>}
      <Card title="Permissions" pad={false}>{Object.entries(modules).map(([m, d]) => { const ps = Object.keys(d.actions).map((a) => `${m}.${a}`), n = ps.filter((p) => on.has(p)).length; return <fieldset key={m} disabled={!edit} className="grid gap-2 border-b border-line px-4 py-3 last:border-0 md:grid-cols-[220px_1fr]"><legend className="sr-only">{d.label}</legend>
        <div><label className="flex items-center gap-2 font-medium"><input type="checkbox" className="accent-(--accent)" checked={n === ps.length} ref={(x) => { if (x) x.indeterminate = n > 0 && n < ps.length; }} onChange={() => flip(ps, n < ps.length)} />{d.label}</label>{d.scoped && <p className="ml-6 text-xs text-muted">Limited by warehouse</p>}</div>
        <div className="flex flex-wrap gap-x-5 gap-y-1.5">{Object.entries(d.actions).map(([a, label]) => <label key={a} className="flex items-center gap-2"><input type="checkbox" className="accent-(--accent)" checked={on.has(`${m}.${a}`)} onChange={(e) => flip([`${m}.${a}`], e.target.checked)} />{label}</label>)}</div></fieldset>; })}</Card>
      {!edit && <Notice>You can view roles but not change them.</Notice>}</div>
  </Page>;
}
export default function Role() {
  const { id } = useParams<{ id: string }>(), list = useApi('/roles?page_size=500'), mods = useApi('/permissions');
  const role = list.data?.rows.find((r: any) => r.id === id);
  if (list.data && !role) return <Loading error={{ message: 'Role not found' }} />;
  return role && mods.data ? <Editor role={role} modules={mods.data} /> : <Loading error={list.error ?? mods.error} />;
}
