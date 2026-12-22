'use client';
import { Upload } from 'lucide-react';
import { useState } from 'react';
import { type Field, Form, FormModal, opts } from '@/components/form';
import { Table } from '@/components/table';
import { Button, Card, Facts, Loading, Page, Tabs, useAction, useTell } from '@/components/ui';
import { api, fmt, useApi } from '@/lib/api';
import { useSession } from '@/lib/session';

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const PROFILE: Field[] = [
  { key: 'legal_name', label: 'Legal name', required: true }, { key: 'trade_name', label: 'Trade name', hint: 'Shown at the top of the menu' }, { key: 'gstin', label: 'GSTIN' }, { key: 'pan', label: 'PAN' }, { key: 'cin', label: 'CIN' },
  { key: 'email', label: 'Email', type: 'email' }, { key: 'phone', label: 'Phone' }, { key: 'website', label: 'Website' },
  { key: 'fy_start_month', label: 'Financial year starts', type: 'select', required: true, options: MONTHS.map((label, i) => ({ value: String(i + 1), label })) }, { key: 'default_gst_bp', label: 'Default GST %', type: 'percent', required: true },
  { key: 'prices_include_tax', label: 'Selling prices', type: 'bool', placeholder: 'Include GST' }, { key: 'self_approval', label: 'Approvals', type: 'bool', placeholder: 'Let people approve their own transfers and counts', hint: 'Leave off once you have two or more managers' },
];
const active: Field = { key: 'active', label: 'Active', type: 'bool' };
const LISTS: Record<string, { label: string; one: string; fields: Field[]; blank: any; remove?: boolean }> = {
  addresses: { label: 'Addresses', one: 'address', remove: true, blank: { kind: 'REGISTERED', is_default: false }, fields: [{ key: 'label', label: 'Name', required: true, placeholder: 'Head office' }, { key: 'kind', label: 'Type', type: 'select', required: true, options: opts('REGISTERED', 'BILLING', 'SHIPPING', 'BRANCH') }, { key: 'line1', label: 'Address', required: true, wide: true }, { key: 'line2', label: 'Address line 2', wide: true }, { key: 'city', label: 'City', required: true }, { key: 'state', label: 'State', required: true }, { key: 'pincode', label: 'PIN code', required: true }, { key: 'gstin', label: 'GSTIN' }, { key: 'contact_name', label: 'Contact person' }, { key: 'phone', label: 'Phone' }, { key: 'email', label: 'Email', type: 'email' }, { key: 'is_default', label: 'Default', type: 'bool', placeholder: 'Use by default for this type' }] },
  brands: { label: 'Brands', one: 'brand', blank: { active: true }, fields: [{ key: 'name', label: 'Name', required: true }, { key: 'code', label: 'Code', required: true }, active] },
  channels: { label: 'Sales channels', one: 'channel', blank: { active: true, kind: 'SHOPIFY' }, fields: [{ key: 'name', label: 'Name', required: true, placeholder: 'Fraganote Shopify' }, { key: 'code', label: 'Code', required: true }, { key: 'kind', label: 'Platform', type: 'select', required: true, options: ['SHOPIFY', 'WOOCOMMERCE', 'AMAZON', 'FLIPKART', 'MYNTRA', 'NYKAA', 'BLINKIT', 'ZEPTO', 'MANUAL', 'B2B', 'API', 'OTHER'].map((value) => ({ value, label: fmt.words(value) })) }, { key: 'brand_id', label: 'Brand', type: 'select', from: ['/company/brands', 'name'] }, active] },
  'tax-rates': { label: 'GST rates', one: 'GST rate', blank: { active: true }, fields: [{ key: 'name', label: 'Name', required: true }, { key: 'rate_bp', label: 'Rate %', type: 'percent', required: true }, active] },
};

function List({ k }: { k: string }) {
  const { can } = useSession(), { run } = useAction(), { ask } = useTell(), [open, setOpen] = useState<{ row?: any } | null>(null), [n, setN] = useState(0);
  const d = LISTS[k], path = `/company/${k}`, edit = can('company.edit');
  return <><div className="mb-3 flex items-center justify-between gap-3"><p className="text-muted">{k === 'channels' && 'Channels are labels for now. Live connections to Shopify and the marketplaces come in Phase 4.'}</p>{edit && <Button kind="main" onClick={() => setOpen({})}>Add {d.one}</Button>}</div>
    <Table id={`company-${k}`} path={path} module="company" version={n} row={edit ? (row) => setOpen({ row }) : undefined} actions={d.remove && edit ? (r) => <Button kind="quiet" className="h-8" onClick={async () => { if (await ask({ title: `Remove ${r.label}?`, action: 'Remove', danger: true })) run(async () => { await api.del(`${path}/${r.id}`); setN(n + 1); }, 'Removed'); }}>Remove</Button> : undefined} />
    {open && <FormModal wide={k === 'addresses'} title={open.row ? open.row.name ?? open.row.label : `Add ${d.one}`} onClose={() => setOpen(null)} initial={open.row ?? d.blank} fields={d.fields} done="Saved" submit={async (v) => { await (open.row ? api.patch(`${path}/${open.row.id}`, v) : api.post(path, v)); setOpen(null); setN(n + 1); }} />}</>;
}

function Profile() {
  const { me, can, refresh } = useSession(), { busy, run } = useAction(), { data: c, error, reload } = useApi('/company');
  if (!c) return <Loading error={error} />;
  const logo = me.companies.find((x) => x.id === me.company_id)?.logo_file_id;
  if (!can('company.edit')) return <Card><Facts items={[['Legal name', c.legal_name], ['GSTIN', c.gstin], ['PAN', c.pan], ['Email', c.email], ['Phone', c.phone]]} /></Card>;
  return <div className="grid items-start gap-4 xl:grid-cols-[1fr_280px]"><Card><Form key={c.updated_at} initial={{ ...c, fy_start_month: String(c.fy_start_month) }} fields={PROFILE} done="Company saved" submit={async (v) => { await api.patch('/company', v); reload(); await refresh(); }} /></Card>
    <Card title="Logo"><div className="grid gap-3">{logo ? <img src={`/api/v1/files/${logo}`} alt="Company logo" className="max-h-32 object-contain" /> : <p className="text-muted">No logo yet.</p>}<label className="inline-flex h-9 cursor-pointer items-center justify-center gap-1.5 rounded border border-line-strong px-3 font-medium hover:bg-raised has-focus-visible:outline-2"><Upload size={15} />{busy ? 'Uploading…' : 'Upload logo'}<input type="file" accept="image/png,image/jpeg,image/webp" className="sr-only" disabled={busy} onChange={(e) => { const x = e.target.files?.[0]; e.target.value = ''; if (!x) return; const f = new FormData(); f.append('file', x); run(async () => { await api.post('/company/logo', f); await refresh(); }, 'Logo updated'); }} /></label></div></Card></div>;
}

function Numbering() {
  const { can } = useSession(), { data, error, reload } = useApi<any[]>('/company/number-series'), [row, setRow] = useState<any>(null);
  if (!data) return <Loading error={error} />;
  const sample = (r: any) => [r.prefix, ...(r.include_fy ? [r.current_fy ?? '26-27'] : []), String(r.next_no || 1).padStart(r.padding || 1, '0')].join('/');
  return <Card pad={false}><div className="overflow-x-auto"><table className="w-full"><thead className="bg-raised"><tr>{['Document', 'Next number', 'Restarts each year', ''].map((h, i) => <th key={i} className="th">{h}</th>)}</tr></thead><tbody>{data.map((r) => <tr key={r.id} className="border-t border-line"><td className="td">{r.label}</td><td className="td code">{sample(r)}</td><td className="td">{r.include_fy ? 'Yes' : 'No'}</td><td className="px-3 text-right">{can('company.edit') && <Button kind="quiet" className="h-8" onClick={() => setRow(r)}>Edit</Button>}</td></tr>)}</tbody></table></div>
    {row && <FormModal title={`${row.label} numbers`} onClose={() => setRow(null)} initial={row} done="Numbering saved" fields={[{ key: 'prefix', label: 'Prefix', required: true }, { key: 'padding', label: 'Digits', type: 'number', required: true }, { key: 'next_no', label: 'Next number', type: 'number', required: true }, { key: 'include_fy', label: 'Financial year', type: 'bool', placeholder: 'Include it, and restart from 1 each year' }]} submit={async (v) => { await api.patch(`/company/number-series/${row.id}`, v); setRow(null); reload(); }}>{(v) => <p className="text-muted">Next: <span className="code text-ink">{sample(v)}</span></p>}</FormModal>}</Card>;
}

export default function Company() {
  return <Page title="Company"><Tabs tabs={[{ key: 'profile', label: 'Profile', body: () => <Profile /> }, ...Object.entries(LISTS).map(([key, d]) => ({ key, label: d.label, body: () => <List k={key} /> })), { key: 'numbering', label: 'Numbering', body: () => <Numbering /> }]} /></Page>;
}
