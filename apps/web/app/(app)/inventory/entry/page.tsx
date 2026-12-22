'use client';
import Link from 'next/link';
import { useState } from 'react';
import { Find } from '@/components/form';
import { Lines } from '@/components/lines';
import { Button, Card, Notice, Page, useAction } from '@/components/ui';
import { api, fmt, newKey } from '@/lib/api';
import { useSession } from '@/lib/session';

const TYPES = [
  { key: 'INWARD', label: 'Inward', perm: 'inventory.create', help: 'Stock coming in without a purchase order', reasons: ['Received from supplier', 'Customer return', 'Freebies received', 'Packaging received', 'Consumables received'] },
  { key: 'OUTWARD', label: 'Outward', perm: 'inventory.create', help: 'Stock leaving. If you leave bin and batch empty, the earliest expiry goes first', reasons: ['Dispatched to customer', 'Sample', 'Internal consumption', 'Freebie issued', 'Damaged stock disposed'] },
  { key: 'ADJUSTMENT', label: 'Adjustment', perm: 'inventory.edit', help: 'Corrects a difference. Use a minus quantity to reduce stock', reasons: ['Count correction', 'Data entry mistake', 'Found stock', 'Missing stock'] },
  { key: 'OPENING', label: 'Opening stock', perm: 'inventory.edit', help: 'The first balance when you start using the system', reasons: ['Opening balance'] },
];

export default function Entry() {
  const { me, can, canIn, warehouse } = useSession(), { busy, run } = useAction();
  const types = TYPES.filter((t) => can(t.perm));
  const [type, setType] = useState(types[0]), [wh, setWh] = useState(warehouse), [reason, setReason] = useState(''), [ref, setRef] = useState(''), [note, setNote] = useState('');
  const [rows, setRows] = useState<any[]>([]), [key, setKey] = useState(newKey), [last, setLast] = useState<any>(null);
  if (!type) return <Page title="Stock entry"><Notice>Your role can view stock but not change it.</Notice></Page>;
  const incoming = (r: any) => type.key !== 'OUTWARD' && Number(r.qty) > 0;
  const total = rows.reduce((s, r) => s + (Number(r.qty) || 0), 0);
  const post = () => run(async () => {
    const t = await api.post('/stock/entries', { type: type.key, warehouse_id: wh, reason, reference_no: ref, note, lines: rows.map(({ sku_id, qty, bin_id, lot_no, mfg_date, exp_date, bucket }) => ({ sku_id, qty: Number(qty), bin_id, lot_no, mfg_date, exp_date, bucket })) }, key);
    setLast({ ...t, total }); setRows([]); setRef(''); setNote(''); setKey(newKey());
  }, 'Stock entry posted');
  return <Page title="Stock entry" sub={type.help} back={['/inventory', 'Stock on hand']}><div className="grid gap-4">
    {last && <Notice tone="good">Posted <Link className="code underline" href={`/inventory/movements?q=${last.txn_no}`}>{last.txn_no}</Link>: {last.total > 0 ? '+' : ''}{fmt.int(last.total)} units.</Notice>}
    <Card><div className="grid gap-x-4 gap-y-3 sm:grid-cols-2 lg:grid-cols-4">
      <fieldset className="sm:col-span-2 lg:col-span-4"><legend className="mb-1 text-sm font-medium">Type</legend><div className="inline-flex flex-wrap rounded border border-line-strong">{types.map((t) => <label key={t.key} className={`cursor-pointer px-3 py-1.5 has-focus-visible:outline-2 ${t === type ? 'bg-accent text-on-accent' : 'hover:bg-raised'}`}><input type="radio" name="type" className="sr-only" checked={t === type} onChange={() => { setType(t); setReason(''); }} />{t.label}</label>)}</div></fieldset>
      <label className="block"><span className="mb-1 block text-sm font-medium">Warehouse</span><select className="field" value={wh} onChange={(e) => { setWh(e.target.value); setRows((r) => r.map((x) => ({ ...x, bin_id: null }))); }}><option value="">Choose…</option>{me.warehouses.filter((w) => w.active && canIn(type.perm, w.id)).map((w) => <option key={w.id} value={w.id}>{w.code} · {w.name}</option>)}</select></label>
      <label className="block"><span className="mb-1 block text-sm font-medium">Reason</span><input className="field" list="reasons" value={reason} onChange={(e) => setReason(e.target.value)} placeholder="Choose or type" /><datalist id="reasons">{type.reasons.map((r) => <option key={r} value={r} />)}</datalist></label>
      <label className="block"><span className="mb-1 block text-sm font-medium">Reference</span><input className="field" value={ref} onChange={(e) => setRef(e.target.value)} placeholder="Invoice or challan no." /></label>
      <label className="block"><span className="mb-1 block text-sm font-medium">Note</span><input className="field" value={note} onChange={(e) => setNote(e.target.value)} /></label>
    </div></Card>
    <Card title="Items">{!wh ? <p className="text-muted">Choose a warehouse first.</p> : <Lines rows={rows} setRows={setRows} filter="&f.kind=SIMPLE" blank={{ bucket: 'AVAILABLE' }} stackable={(r) => r.tracking === 'NONE'} heads={['Bin', 'Batch / serial', 'Made', 'Expiry', type.key === 'OUTWARD' ? 'From bucket' : 'Bucket']} extra={(r, set) => <>
      <td className="td min-w-40"><Find key={wh} from={[`/warehouses/${wh}/bins?f.active=true`, 'code']} value={r.bin_id} text={r.bin} placeholder={incoming(r) ? 'Home bin' : 'Any bin'} onPick={(b) => set({ bin_id: b?.id ?? null, bin: b?.code })} /></td>
      <td className="td"><input aria-label="Batch or serial" className="field w-32" disabled={r.tracking === 'NONE'} placeholder={r.tracking === 'NONE' ? 'Not tracked' : incoming(r) ? 'Required' : 'Any'} value={r.lot_no ?? ''} onChange={(e) => set({ lot_no: e.target.value })} /></td>
      {(['mfg_date', 'exp_date'] as const).map((k) => <td key={k} className="td"><input type="date" aria-label={k === 'mfg_date' ? 'Made on' : 'Expires on'} className="field w-36" disabled={r.tracking !== 'BATCH' || !incoming(r)} value={r[k] ?? ''} onChange={(e) => set({ [k]: e.target.value })} /></td>)}
      <td className="td"><select aria-label="Bucket" className="field w-36" value={r.bucket} onChange={(e) => set({ bucket: e.target.value })}>{['AVAILABLE', 'QC_PENDING', 'ON_HOLD', 'DAMAGED', 'EXPIRED', 'QUARANTINE', 'LOST'].map((b) => <option key={b} value={b}>{fmt.words(b)}</option>)}</select></td></>} />}</Card>
    <div className="flex items-center justify-end gap-4"><span className="text-muted tabular-nums">{rows.length} item{rows.length === 1 ? '' : 's'}, {fmt.int(total)} units</span><Button kind="main" busy={busy} disabled={!wh || !reason.trim() || !rows.length} onClick={post}>Post {type.label.toLowerCase()}</Button></div>
  </div></Page>;
}
