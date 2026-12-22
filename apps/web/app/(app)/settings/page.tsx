'use client';
import { useState } from 'react';
import { Form, FormModal } from '@/components/form';
import { Button, Card, Loading, Notice, Page, Pill, Tabs, useAction } from '@/components/ui';
import { api, useApi } from '@/lib/api';
import { useSession } from '@/lib/session';

function Security() {
  const { data, error } = useApi('/settings/security');
  if (!data) return <Loading error={error} />;
  const n = (key: string, label: string, hint?: string) => ({ key, label, hint, type: 'number' as const, required: true });
  return <Card title="Sign-in rules"><Form initial={data} done="Sign-in rules saved" submit={(v) => api.put('/settings/security', v)} fields={[n('min_length', 'Shortest password'), n('history', 'Old passwords that cannot be reused'), n('max_age_days', 'Password expires after (days)', '0 means never'), n('max_failures', 'Lock after failed attempts'), n('lock_minutes', 'Lock lasts (minutes)'), n('session_hours', 'Sign out after (hours)'), n('idle_minutes', 'Sign out when idle for (minutes)'), { key: 'require_mfa', label: 'Two-step sign-in', type: 'bool', placeholder: 'Required for everyone' }]} /></Card>;
}
function Companies() {
  const { refresh, me } = useSession(), { run } = useAction(), { data, error, reload } = useApi<any[]>('/companies'), [open, setOpen] = useState(false);
  if (!data) return <Loading error={error} />;
  return <Card title="Companies" pad={false} actions={<Button className="h-8" onClick={() => setOpen(true)}>Add company</Button>}><ul>{data.map((c) => <li key={c.id} className="flex items-center justify-between gap-3 border-b border-line px-4 py-2.5 last:border-0"><span><span className="code">{c.code}</span> {c.legal_name} {!c.active && <Pill value="INACTIVE" />}</span>{c.id !== me.company_id && <Button kind="quiet" className="h-8" onClick={() => run(async () => { await api.patch(`/companies/${c.id}`, { active: !c.active }); reload(); await refresh(); }, 'Company updated')}>{c.active ? 'Deactivate' : 'Activate'}</Button>}</li>)}</ul>
    {open && <FormModal title="Add company" intro="Each company has its own products, stock, users and roles. Switch between them at the top of the menu." onClose={() => setOpen(false)} action="Create company" done="Company created" fields={[{ key: 'legal_name', label: 'Legal name', required: true, wide: true }, { key: 'code', label: 'Short code', required: true }]} submit={async (v) => { await api.post('/companies', v); setOpen(false); reload(); await refresh(); }} />}</Card>;
}
export default function Settings() {
  const { me } = useSession();
  return <Page title="System settings">{me.user.super ? <Tabs tabs={[{ key: 'security', label: 'Security', body: () => <Security /> }, { key: 'companies', label: 'Companies', body: () => <Companies /> }]} /> : <Notice>Only a Super Admin can open this.</Notice>}</Page>;
}
