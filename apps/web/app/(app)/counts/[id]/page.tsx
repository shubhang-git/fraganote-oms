'use client';
import { useParams } from 'next/navigation';
import { useState } from 'react';
import { FormModal } from '@/components/form';
import { Button, Card, Facts, Loading, Notice, Page, Pill, useAction } from '@/components/ui';
import { api, fmt, useApi } from '@/lib/api';
import { useSession } from '@/lib/session';

export default function Count() {
  const { id } = useParams<{ id: string }>(), { canIn } = useSession(), { busy, run } = useAction();
  const { data: c, error, reload } = useApi(`/stock-counts/${id}`);
  const [edits, setEdits] = useState<Record<string, string>>({}), [found, setFound] = useState(false), [decide, setDecide] = useState<boolean | null>(null), [q, setQ] = useState('');
  if (!c) return <Loading error={error} />;
  const editing = c.status === 'OPEN' && canIn('stock_count.edit', c.warehouse_id), dirty = Object.keys(edits).length > 0;
  const save = async () => { if (dirty) await api.post(`/stock-counts/${id}/lines`, { lines: Object.entries(edits).map(([id, v]) => ({ id, counted_qty: v })) }); setEdits({}); };
  const value = (l: any) => edits[l.id] ?? l.counted_qty ?? '';
  const left = c.lines.filter((l: any) => value(l) === '').length;
  const off = c.expected_hidden ? [] : c.lines.filter((l: any) => l.counted_qty != null && l.counted_qty !== l.system_qty);
  const lines = c.lines.filter((l: any) => !q || [l.code, l.bin, l.lot, l.product].some((x) => x?.toLowerCase().includes(q.toLowerCase())));
  return <Page back={['/counts', 'Stock counts']} title={<><span className="font-mono">{c.count_no}</span> <Pill value={c.status} /></>} sub={`${c.warehouse_name}, ${c.kind === 'FULL' ? 'full audit' : 'cycle count'}`} actions={<>
    {editing && <><Button onClick={() => setFound(true)}>Add found item</Button><Button busy={busy} disabled={!dirty} onClick={() => run(async () => { await save(); reload(); }, 'Counts saved')}>Save</Button><Button kind="main" busy={busy} disabled={left > 0 || !c.lines.length} onClick={() => run(async () => { await save(); await api.post(`/stock-counts/${id}/submit`); reload(); }, 'Count submitted for approval')}>{left ? `${fmt.int(left)} left to count` : 'Submit'}</Button></>}
    {c.status === 'SUBMITTED' && canIn('stock_count.approve', c.warehouse_id) && <><Button kind="danger" onClick={() => setDecide(false)}>Reject</Button><Button kind="main" onClick={() => setDecide(true)}>Approve</Button></>}</>}>
    <div className="grid gap-4">
      {c.expected_hidden && <Notice>Blind count. Expected quantities appear {c.status === 'OPEN' ? 'after you submit' : 'once it is decided'}.</Notice>}
      {!c.expected_hidden && c.status !== 'OPEN' && <Notice tone={off.length ? 'warn' : 'good'}>{off.length ? `${off.length} of ${c.lines.length} lines differ. Net ${fmt.int(off.reduce((s: number, l: any) => s + l.counted_qty - l.system_qty, 0))} units, ${fmt.money(off.reduce((s: number, l: any) => s + l.value_paise, 0))} at cost.` : 'Every line matches.'}</Notice>}
      <Card><Facts items={[['Created', <>{c.created_by_name}<br />{fmt.time(c.created_at)}</>], ['Submitted', c.submitted_at && <>{c.submitted_by_name}<br />{fmt.time(c.submitted_at)}</>], [c.status === 'REJECTED' ? 'Rejected' : 'Approved', c.decided_at && <>{c.decided_by_name}<br />{fmt.time(c.decided_at)}</>], ['Note', c.decision_note ?? c.note]]} /></Card>
      <Card title={`${fmt.int(c.lines.length)} lines`} pad={false} actions={<input aria-label="Filter lines" className="field h-8 w-56" placeholder="Filter by SKU, bin or batch" value={q} onChange={(e) => setQ(e.target.value)} />}><div className="overflow-x-auto"><table className="w-full"><thead className="bg-raised"><tr><th className="th">Bin</th><th className="th">Item</th><th className="th">Batch / serial</th>{!c.expected_hidden && <th className="th text-right">Expected</th>}<th className="th text-right">Counted</th>{!c.expected_hidden && <th className="th text-right">Difference</th>}</tr></thead><tbody>{lines.map((l: any) => { const d = l.counted_qty == null ? null : l.counted_qty - l.system_qty; return <tr key={l.id} className="border-t border-line"><td className="td code whitespace-nowrap">{l.bin}</td><td className="td"><span className="code">{l.code}</span><div className="text-sm text-muted">{l.product}</div></td><td className="td code">{l.lot ?? '–'}</td>{!c.expected_hidden && <td className="td text-right tabular-nums">{fmt.int(l.system_qty)}</td>}
        <td className="td text-right tabular-nums">{editing ? <input aria-label={`Counted ${l.code} in ${l.bin}`} type="number" min={0} inputMode="numeric" className="field ml-auto w-24 text-right" value={value(l)} onChange={(e) => setEdits({ ...edits, [l.id]: e.target.value })} /> : fmt.int(l.counted_qty)}</td>{!c.expected_hidden && <td className={`td text-right font-medium tabular-nums ${!d ? 'text-muted' : d < 0 ? 'text-bad' : 'text-good'}`}>{d == null ? '–' : `${d > 0 ? '+' : ''}${fmt.int(d)}`}</td>}</tr>; })}</tbody></table>{!lines.length && <p className="p-6 text-center text-muted">{q ? 'No lines match.' : 'No stock was on record here. Use “Add found item” for anything on the shelf.'}</p>}</div></Card>
    </div>
    {found && <FormModal title="Add found item" intro="For stock on the shelf that is not in the list." onClose={() => setFound(false)} action="Add to count" done="Added" fields={[{ key: 'sku_id', label: 'SKU', type: 'find', from: ['/skus?f.kind=SIMPLE', 'code', 'product'], required: true, wide: true }, { key: 'bin_id', label: 'Bin', type: 'find', from: [`/warehouses/${c.warehouse_id}/bins`, 'code'], required: true }, { key: 'counted_qty', label: 'Quantity', type: 'number', required: true }, { key: 'lot_no', label: 'Batch / serial', hint: 'If the SKU is tracked' }, { key: 'exp_date', label: 'Expiry', type: 'date', hint: 'For a new batch' }]}
      submit={async (v) => { await api.post(`/stock-counts/${id}/lines`, { found: [v] }); setFound(false); reload(); }} />}
    {decide !== null && <FormModal title={decide ? 'Approve this count?' : 'Reject this count?'} intro={decide ? (off.length ? `Stock will be corrected on ${off.length} line${off.length > 1 ? 's' : ''}.` : 'Every line matches, so stock will not change.') : 'Stock stays as it is. Create a new count to try again.'} onClose={() => setDecide(null)} action={decide ? 'Approve' : 'Reject'} done={decide ? 'Count approved' : 'Count rejected'} fields={[{ key: 'note', label: decide ? 'Note' : 'Reason', required: !decide, wide: true }]} submit={async (v) => { await api.post(`/stock-counts/${id}/decide`, { approve: decide, ...v }); setDecide(null); reload(); }} />}
  </Page>;
}
