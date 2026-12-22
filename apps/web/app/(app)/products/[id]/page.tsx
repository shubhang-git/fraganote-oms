'use client';
import { Trash2, Upload } from 'lucide-react';
import { useParams, useRouter } from 'next/navigation';
import { useState } from 'react';
import { Find, Form, FormModal, opts } from '@/components/form';
import { SKU_FIELDS, SKU_NEW, tidySku } from '@/components/product-fields';
import { Table } from '@/components/table';
import { Button, Card, Loading, Page, Pill, Tabs, useAction, useTell } from '@/components/ui';
import { api, fmt, useApi } from '@/lib/api';
import { useSession } from '@/lib/session';

const STATUS = { key: 'status', label: 'Status', type: 'select' as const, required: true, options: opts('ACTIVE', 'INACTIVE', 'DISCONTINUED') };

function Components({ sku, reload }: { sku: any; reload: () => void }) {
  const { can } = useSession(), { busy, run } = useAction();
  const [rows, setRows] = useState<any[]>(sku.components), [n, setN] = useState(0);
  const edit = can('product.edit');
  return <Card title="Components" actions={edit && <Button kind="main" className="h-8" busy={busy} onClick={() => run(async () => { await api.put(`/skus/${sku.id}/components`, { components: rows.map((r) => ({ sku_id: r.sku_id, qty: Number(r.qty) })) }); reload(); }, 'Components saved')}>Save components</Button>}>
    <p className="mb-3 text-muted">One {sku.code} uses these. Reserving it reserves each component.</p>
    <table className="mb-3 w-full max-w-2xl"><tbody>{rows.map((r, i) => <tr key={r.sku_id} className="border-b border-line"><td className="py-2"><span className="code">{r.code}</span> <span className="text-muted">{r.product}</span></td><td className="w-28 py-2"><input aria-label={`Quantity of ${r.code}`} type="number" min={1} disabled={!edit} className="field text-right" value={r.qty} onChange={(e) => setRows(rows.map((x, j) => (j === i ? { ...x, qty: e.target.value } : x)))} /></td>{edit && <td className="w-10 text-right"><button aria-label={`Remove ${r.code}`} className="rounded p-1.5 text-muted hover:text-bad" onClick={() => setRows(rows.filter((_, j) => j !== i))}><Trash2 size={16} /></button></td>}</tr>)}</tbody></table>
    {edit && <div className="max-w-sm"><Find key={n} from={['/skus?f.kind=SIMPLE', 'code', 'product']} placeholder="Add a component" onPick={(r) => { if (r && !rows.some((x) => x.sku_id === r.id)) setRows([...rows, { sku_id: r.id, code: r.code, product: r.product, qty: 1 }]); setN(n + 1); }} /></div>}
  </Card>;
}

function Images({ id }: { id: string }) {
  const { can } = useSession(), { busy, run } = useAction();
  const { data, error, reload } = useApi<any[]>(`/skus/${id}/images`);
  if (!data) return <Loading error={error} />;
  return <Card title="Images" actions={can('product.edit') && <label className={`inline-flex h-8 cursor-pointer items-center gap-1.5 rounded border border-line-strong px-3 font-medium hover:bg-raised has-focus-visible:outline-2 ${busy ? 'opacity-50' : ''}`}><Upload size={15} />{busy ? 'Uploading…' : 'Upload'}<input type="file" accept="image/png,image/jpeg,image/webp" className="sr-only" disabled={busy} onChange={(e) => { const file = e.target.files?.[0]; e.target.value = ''; if (!file) return; const f = new FormData(); f.append('file', file); run(async () => { await api.post(`/skus/${id}/images`, f); reload(); }, 'Image added'); }} /></label>}>
    {data.length ? <div className="flex flex-wrap gap-3">{data.map((f) => <figure key={f.id} className="relative"><img src={`/api/v1/files/${f.id}`} alt={f.name} className="size-36 rounded border border-line object-cover" />{can('product.edit') && <button aria-label={`Remove ${f.name}`} className="absolute right-1 top-1 rounded bg-surface p-1 text-bad shadow" onClick={() => run(async () => { await api.del(`/skus/${id}/images/${f.id}`); reload(); }, 'Image removed')}><Trash2 size={15} /></button>}</figure>)}</div> : <p className="text-muted">No images yet. PNG, JPEG or WebP up to 5 MB.</p>}
  </Card>;
}

function Levels({ sku }: { sku: any }) {
  const { canIn } = useSession();
  const { data, error, reload } = useApi<any[]>(`/skus/${sku.id}/stock-settings`);
  const [row, setRow] = useState<any>(null);
  if (!data) return <Loading error={error} />;
  return <Card title="Levels and home bin" pad={false}><div className="overflow-x-auto"><table className="w-full"><thead className="bg-raised"><tr>{['Warehouse', 'Minimum', 'Maximum', 'Home bin', ''].map((h, i) => <th key={i} className={`th ${i === 1 || i === 2 ? 'text-right' : ''}`}>{h}</th>)}</tr></thead><tbody>{data.map((r) => <tr key={r.warehouse_id} className="border-t border-line"><td className="td"><span className="code">{r.warehouse}</span> <span className="text-muted">{r.name}</span></td><td className="td text-right tabular-nums">{fmt.int(r.min_qty)}</td><td className="td text-right tabular-nums">{fmt.int(r.max_qty)}</td><td className="td code">{r.default_bin ?? 'DEFAULT'}</td><td className="px-3 text-right">{canIn('inventory.configure', r.warehouse_id) && <Button kind="quiet" className="h-8" onClick={() => setRow(r)}>Edit</Button>}</td></tr>)}</tbody></table></div>
    {row && <FormModal title={`${sku.code} at ${row.warehouse}`} onClose={() => setRow(null)} initial={row} done="Levels saved" fields={[{ key: 'min_qty', label: 'Minimum', type: 'number', hint: 'Below this, it shows as Low' }, { key: 'max_qty', label: 'Maximum', type: 'number' }, { key: 'default_bin_id', label: 'Home bin', type: 'find', from: [`/warehouses/${row.warehouse_id}/bins?f.active=true`, 'code', 'zone'], text: row.default_bin, wide: true, hint: 'Where incoming stock goes unless you choose otherwise' }]}
      submit={async ({ min_qty, max_qty, default_bin_id }) => { await api.put(`/skus/${sku.id}/stock-settings`, { warehouse_id: row.warehouse_id, min_qty, max_qty, default_bin_id }); setRow(null); reload(); }} />}</Card>;
}

export default function Sku() {
  const { id } = useParams<{ id: string }>(), router = useRouter(), { can } = useSession(), { ask } = useTell(), { run } = useAction();
  const { data: s, error, reload } = useApi(`/skus/${id}`), [adding, setAdding] = useState(false);
  if (!s) return <Loading error={error} />;
  const lock = s.has_history ? ['kind', 'tracking'] : [];
  const kit = s.kind !== 'SIMPLE';
  return <Page back={['/products', 'Products']} title={<><span className="font-mono">{s.code}</span> <Pill value={s.status} /></>} sub={[s.product, s.variant].filter(Boolean).join(' · ')}
    actions={<>{can('product.delete') && !s.has_history && <Button kind="danger" onClick={async () => { if (await ask({ title: `Delete ${s.code}?`, body: 'It has no stock history, so it can be removed completely. This cannot be undone.', action: 'Delete SKU', danger: true })) run(async () => { await api.del(`/skus/${id}`); router.push('/products'); }, `${s.code} deleted`); }}>Delete</Button>}{can('product.create') && <Button onClick={() => setAdding(true)}>Add another size</Button>}</>}>
    <Tabs tabs={[
      { key: 'details', label: 'Details', body: () => <div className="grid items-start gap-4 xl:grid-cols-2"><Card title="SKU details">{can('product.edit') ? <Form key={s.updated_at} initial={s} done="SKU saved" fields={[...SKU_FIELDS.map((f) => (lock.includes(f.key) ? { ...f, disabled: true, hint: 'Fixed, because this SKU has stock history' } : f)), STATUS]} submit={async (v) => { await api.patch(`/skus/${id}`, tidySku(v)); reload(); }} /> : <p className="text-muted">{fmt.words(s.kind)} · MRP {fmt.money(s.mrp_paise)} · sells at {fmt.money(s.price_paise)}</p>}</Card><div className="grid gap-4">{kit && <Components key={JSON.stringify(s.components)} sku={s} reload={reload} />}<Images id={id} /></div></div> },
      { key: 'stock', label: kit ? 'Availability' : 'Stock', show: can('inventory.view'), body: () => kit ? <Table id="sku-kits" path="/stock/kits" module="inventory" params={{ 'f.sku_id': id }} empty="Add components to see how many can ship." /> : <div className="grid gap-4"><Levels sku={s} /><Table id="sku-bins" path="/stock/bins" module="inventory" params={{ 'f.sku_id': id }} empty="No stock anywhere." /></div> },
      { key: 'movements', label: 'Movements', show: can('inventory.view') && !kit, body: () => <Table id="sku-ledger" path="/stock/ledger" module="inventory" params={{ 'f.sku_id': id }} /> },
      { key: 'changes', label: 'Changes', show: can('audit.view'), body: () => <Table id="sku-audit" path="/audit-logs" module="audit" params={{ 'f.entity_id': id }} /> },
    ]} />
    {adding && <FormModal wide title={`Add another size of ${s.product}`} onClose={() => setAdding(false)} fields={SKU_FIELDS} initial={{ ...SKU_NEW, tracking: kit ? 'NONE' : s.tracking, has_expiry: s.has_expiry, stock_class: s.stock_class }} action="Create SKU" submit={async (v) => { const r = await api.post('/skus', { ...tidySku(v), product_id: s.product_id }); setAdding(false); router.push(`/products/${r.id}`); }} />}
  </Page>;
}
