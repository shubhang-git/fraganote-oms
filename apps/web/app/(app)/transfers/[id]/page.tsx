'use client';
import { useParams } from 'next/navigation';
import { useState } from 'react';
import { FormModal } from '@/components/form';
import { Button, Card, Facts, Loading, Notice, Page, Pill, useAction } from '@/components/ui';
import { api, fmt, useApi } from '@/lib/api';
import { useSession } from '@/lib/session';

export default function Transfer() {
  const { id } = useParams<{ id: string }>(), { canIn } = useSession(), { busy, run } = useAction();
  const { data: t, error, reload } = useApi(`/transfers/${id}`);
  const [open, setOpen] = useState<'dispatch' | 'cancel' | null>(null), [got, setGot] = useState<Record<string, { damaged: string; short: string }>>({});
  if (!t) return <Loading error={error} />;
  const receiving = t.status === 'IN_TRANSIT' && canIn('transfer.receive', t.to_warehouse_id);
  const val = (a: any) => { const g = got[a.id], damaged = Number(g?.damaged || 0), short = Number(g?.short || 0); return { damaged, short, good: a.qty - damaged - short }; };
  const wrong = t.allocations.some((a: any) => val(a).good < 0);
  const go = (path: string, body: any, done: string) => run(async () => { await api.post(`/transfers/${id}/${path}`, body); reload(); }, done);
  const short = t.lines.filter((l: any) => l.available < l.qty);
  const waiting = ['PENDING_APPROVAL', 'APPROVED'].includes(t.status);
  return <Page back={['/transfers', 'Transfers']} title={<><span className="font-mono">{t.transfer_no}</span> <Pill value={t.status} /></>} sub={`${t.from_name} to ${t.to_name}`} actions={<>
    {waiting && canIn('transfer.approve', t.from_warehouse_id) && <Button kind="danger" onClick={() => setOpen('cancel')}>Cancel transfer</Button>}
    {t.status === 'PENDING_APPROVAL' && canIn('transfer.approve', t.from_warehouse_id) && <Button kind="main" busy={busy} onClick={() => go('approve', {}, 'Transfer approved')}>Approve</Button>}
    {t.status === 'APPROVED' && canIn('transfer.dispatch', t.from_warehouse_id) && <Button kind="main" onClick={() => setOpen('dispatch')}>Dispatch</Button>}
    {receiving && <Button kind="main" busy={busy} disabled={wrong} onClick={() => go('receive', { lines: t.allocations.map((a: any) => ({ allocation_id: a.id, ...val(a) })) }, 'Transfer received')}>Confirm receipt</Button>}</>}>
    <div className="grid gap-4">
      {waiting && short.length > 0 && <Notice tone="warn">Not enough available in {t.from_code} right now: {short.map((l: any) => `${l.code} (${fmt.int(l.available)} of ${fmt.int(l.qty)})`).join(', ')}.</Notice>}
      {receiving && <Notice>Check the goods, then enter anything damaged or short. The rest is received as good.</Notice>}
      {t.cancelled_reason && <Notice tone="bad">Cancelled: {t.cancelled_reason}</Notice>}
      <Card><Facts items={[['Created', <>{t.created_by_name}<br />{fmt.time(t.created_at)}</>], ['Approved', t.approved_at && <>{t.approved_by_name}<br />{fmt.time(t.approved_at)}</>], ['Dispatched', t.dispatched_at && <>{t.dispatched_by_name}<br />{fmt.time(t.dispatched_at)}</>], ['Received', t.received_at && <>{t.received_by_name}<br />{fmt.time(t.received_at)}</>], ['Vehicle', t.vehicle_no], ['LR number', t.lr_no], ['Note', t.note]]} /></Card>
      <Card title="Items" pad={false}><div className="overflow-x-auto"><table className="w-full">{t.allocations.length ? <><thead className="bg-raised"><tr>{['Item', 'Batch / serial', 'Expiry', 'Sent', 'Good', 'Damaged', 'Short'].map((h, i) => <th key={h} className={`th ${i > 2 ? 'text-right' : ''}`}>{h}</th>)}</tr></thead><tbody>{t.allocations.map((a: any) => <tr key={a.id} className="border-t border-line"><td className="td"><span className="code">{a.code}</span><div className="text-sm text-muted">{a.product}</div></td><td className="td code">{a.lot ?? '–'}</td><td className="td whitespace-nowrap">{fmt.date(a.exp_date)}</td><td className="td text-right tabular-nums">{fmt.int(a.qty)}</td>
        <td className={`td text-right tabular-nums ${receiving && val(a).good < 0 ? 'text-bad' : ''}`}>{fmt.int(receiving ? val(a).good : a.good)}</td>{(['damaged', 'short'] as const).map((k) => <td key={k} className="td text-right tabular-nums">{receiving ? <input aria-label={`${k} ${a.code}`} type="number" min={0} max={a.qty} className="field ml-auto w-20 text-right" value={got[a.id]?.[k] ?? ''} placeholder="0" onChange={(e) => setGot({ ...got, [a.id]: { ...(got[a.id] ?? { damaged: '', short: '' }), [k]: e.target.value } })} /> : <span className={a[k] ? 'font-medium text-bad' : ''}>{fmt.int(a[k])}</span>}</td>)}</tr>)}</tbody></>
        : <><thead className="bg-raised"><tr><th className="th">Item</th><th className="th text-right">Quantity</th><th className="th text-right">Available in {t.from_code}</th></tr></thead><tbody>{t.lines.map((l: any) => <tr key={l.sku_id} className="border-t border-line"><td className="td"><span className="code">{l.code}</span><div className="text-sm text-muted">{l.product}</div></td><td className="td text-right tabular-nums">{fmt.int(l.qty)}</td><td className={`td text-right tabular-nums ${waiting && l.available < l.qty ? 'text-bad' : ''}`}>{fmt.int(l.available)}</td></tr>)}</tbody></>}</table></div></Card>
    </div>
    {open === 'dispatch' && <FormModal title={`Dispatch ${t.transfer_no}`} intro="Batches are chosen by earliest expiry. Stock shows as In transit until it is received." onClose={() => setOpen(null)} action="Dispatch" done="Transfer dispatched" fields={[{ key: 'vehicle_no', label: 'Vehicle number' }, { key: 'lr_no', label: 'LR number' }]} submit={async (v) => { await api.post(`/transfers/${id}/dispatch`, v); setOpen(null); reload(); }} />}
    {open === 'cancel' && <FormModal title={`Cancel ${t.transfer_no}`} onClose={() => setOpen(null)} action="Cancel transfer" done="Transfer cancelled" fields={[{ key: 'reason', label: 'Reason', required: true, wide: true }]} submit={async (v) => { await api.post(`/transfers/${id}/cancel`, v); setOpen(null); reload(); }} />}
  </Page>;
}
