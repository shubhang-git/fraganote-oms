'use client';
import { Trash2 } from 'lucide-react';
import { useState } from 'react';
import { type Field, FormModal } from '@/components/form';
import { Table } from '@/components/table';
import { Button, Modal, Notice, Page, useAction, useTell } from '@/components/ui';
import { api, useApi } from '@/lib/api';
import { useSession } from '@/lib/session';

const FIELDS: Field[] = [{ key: 'name', label: 'Name', required: true }, { key: 'email', label: 'Email', type: 'email', required: true }, { key: 'phone', label: 'Phone' }, { key: 'department', label: 'Department' }, { key: 'employee_code', label: 'Employee code' }, { key: 'active', label: 'Active', type: 'bool', placeholder: 'Can sign in to this company' }];

function Roles({ v, set }: { v: any; set: (p: any) => void }) {
  const { me } = useSession(), { data } = useApi('/roles?page_size=500'), rows: any[] = v.roles ?? [];
  const put = (i: number, p: any) => set({ roles: rows.map((r, j) => (j === i ? { ...r, ...p } : r)) });
  return <fieldset className="grid gap-2"><legend className="mb-1 text-sm font-medium">Roles</legend>
    {rows.map((r, i) => <div key={i} className="rounded border border-line p-3"><div className="flex items-center gap-2"><select aria-label="Role" className="field" value={r.role_id} onChange={(e) => put(i, { role_id: e.target.value })}><option value="">Choose a role…</option>{data?.rows.map((x: any) => <option key={x.id} value={x.id} disabled={rows.some((o, j) => j !== i && o.role_id === x.id)}>{x.name}</option>)}</select><button type="button" aria-label="Remove role" className="rounded p-1.5 text-muted hover:text-bad" onClick={() => set({ roles: rows.filter((_, j) => j !== i) })}><Trash2 size={16} /></button></div>
      <div className="mt-2 flex flex-wrap gap-x-4 gap-y-1"><label className="flex items-center gap-2"><input type="checkbox" className="accent-(--accent)" checked={r.all_warehouses} onChange={(e) => put(i, { all_warehouses: e.target.checked })} />All warehouses</label>{!r.all_warehouses && me.warehouses.map((w) => <label key={w.id} className="flex items-center gap-2"><input type="checkbox" className="accent-(--accent)" checked={r.warehouse_ids.includes(w.id)} onChange={() => put(i, { warehouse_ids: r.warehouse_ids.includes(w.id) ? r.warehouse_ids.filter((x: string) => x !== w.id) : [...r.warehouse_ids, w.id] })} />{w.code}</label>)}</div></div>)}
    <div><Button onClick={() => set({ roles: [...rows, { role_id: '', all_warehouses: false, warehouse_ids: [] }] })}>Add a role</Button></div></fieldset>;
}

export default function Users() {
  const { can, me } = useSession(), { run } = useAction(), { ask } = useTell();
  const [open, setOpen] = useState<any>(null), [temp, setTemp] = useState<{ email: string; pw: string } | null>(null), [n, setN] = useState(0);
  const refresh = () => { setOpen(null); setN((x) => x + 1); };
  return <Page title="Users" actions={can('user.create') && <Button kind="main" onClick={() => setOpen({ active: true, roles: [] })}>Add user</Button>}>
    <Table id="users" path="/users" module="user" version={n} row={can('user.edit') ? (r) => run(async () => setOpen(await api.get(`/users/${r.id}`))) : undefined} choices={[{ key: 'active', label: 'Active', options: ['true', 'false'] }]}
      actions={(r) => can('user.edit') && r.id !== me.user.id && <Button kind="quiet" className="h-8" onClick={async () => { if (await ask({ title: `Reset access for ${r.name}?`, body: 'They are signed out everywhere, two-step sign-in is turned off, and they get a new temporary password.', action: 'Reset access' })) run(async () => { const x = await api.post(`/users/${r.id}/reset-password`); setTemp({ email: r.email, pw: x.temporary_password }); setN((y) => y + 1); }); }}>Reset access</Button>} />
    {open && <FormModal wide title={open.id ? open.name : 'Add user'} onClose={() => setOpen(null)} initial={open} fields={FIELDS} action={open.id ? 'Save' : 'Create user'} done={open.id ? 'User saved' : undefined} submit={async (v) => { if (open.id) await api.patch(`/users/${open.id}`, v); else { const r = await api.post('/users', v); if (r.temporary_password) setTemp({ email: v.email, pw: r.temporary_password }); } refresh(); }}>{(v, set) => <Roles v={v} set={set} />}</FormModal>}
    {temp && <Modal title="Temporary password" onClose={() => setTemp(null)}><div className="grid gap-3"><p>Give this to <strong>{temp.email}</strong> privately. They choose their own password at first sign-in.</p><p className="code select-all rounded border border-line bg-raised px-3 py-2 text-base">{temp.pw}</p><Notice tone="warn">It is shown only now. If it is lost, reset their access again.</Notice><div className="flex justify-end"><Button kind="main" onClick={() => setTemp(null)}>Done</Button></div></div></Modal>}
  </Page>;
}
