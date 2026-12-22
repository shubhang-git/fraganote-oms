'use client';
import { useParams, useRouter } from 'next/navigation';
import { useState } from 'react';
import { type Field, Form, FormModal, opts } from '@/components/form';
import { Table } from '@/components/table';
import { Button, Card, Facts, Loading, Page, Pill, Tabs, useAction, useTell } from '@/components/ui';
import { WAREHOUSE_FIELDS } from '@/components/warehouse-fields';
import { api, fmt, useApi } from '@/lib/api';
import { useSession } from '@/lib/session';

type Open = { kind: 'zone' | 'bin' | 'grid' | 'holiday'; row?: any } | null;

export default function WarehousePage() {
  const { id } = useParams<{ id: string }>(), { canIn, refresh } = useSession(), router = useRouter(), { run } = useAction(), { ask, say } = useTell();
  const { data: w, error, reload } = useApi(`/warehouses/${id}`), [open, setOpen] = useState<Open>(null), [n, setN] = useState(0);
  if (!w) return <Loading error={error} />;
  const edit = canIn('warehouse.edit', id), base = `/warehouses/${id}`;
  const done = () => { setOpen(null); setN(n + 1); };
  const zone: Field = { key: 'zone_id', label: 'Zone', type: 'select', required: true, from: [`${base}/zones?f.active=true`, 'code', 'name'] };
  return <Page back={['/warehouses', 'Warehouses']} title={<>{w.name} {!w.active && <Pill value="INACTIVE" />}</>} sub={<><span className="code">{w.code}</span> · {w.city}, {w.state}</>} actions={canIn('warehouse.delete', id) && <Button kind="danger" onClick={async () => { if (await ask({ title: `Delete ${w.name}?`, body: 'This works only if it holds no stock and has no open transfers. Its history is kept.', action: 'Delete warehouse', danger: true })) run(async () => { await api.del(base); await refresh(); router.push('/warehouses'); }, `${w.name} deleted`); }}>Delete</Button>}>
    <Tabs tabs={[
      { key: 'bins', label: 'Bins', body: () => <><div className="mb-3 flex justify-end gap-2">{edit && <><Button onClick={() => setOpen({ kind: 'grid' })}>Create many bins</Button><Button kind="main" onClick={() => setOpen({ kind: 'bin' })}>Add bin</Button></>}</div><Table id="bins" path={`${base}/bins`} module="warehouse" version={n} row={edit ? (row) => setOpen({ kind: 'bin', row }) : undefined} choices={[{ key: 'active', label: 'Active', options: ['true', 'false'] }]} /></> },
      { key: 'zones', label: 'Zones', body: () => <><div className="mb-3 flex justify-end">{edit && <Button kind="main" onClick={() => setOpen({ kind: 'zone' })}>Add zone</Button>}</div><Table id="zones" path={`${base}/zones`} module="warehouse" version={n} row={edit ? (row) => setOpen({ kind: 'zone', row }) : undefined} /></> },
      { key: 'holidays', label: 'Holidays', body: () => <><div className="mb-3 flex justify-end">{edit && <Button kind="main" onClick={() => setOpen({ kind: 'holiday' })}>Add holiday</Button>}</div><Table id="holidays" path={`${base}/holidays`} module="warehouse" version={n} empty="No holidays added." actions={(r) => edit && <Button kind="quiet" className="h-8" onClick={() => run(async () => { await api.del(`${base}/holidays/${r.id}`); setN(n + 1); }, 'Holiday removed')}>Remove</Button>} /></> },
      { key: 'details', label: 'Details', body: () => <Card>{edit ? <Form initial={w} fields={WAREHOUSE_FIELDS} done="Warehouse saved" submit={async (v) => { await api.patch(base, v); await refresh(); reload(); }} /> : <Facts items={[['Address', [w.line1, w.line2, w.city, w.state, w.pincode].filter(Boolean).join(', ')], ['GSTIN', w.gstin], ['Phone', w.phone], ['Hours', `${w.opens_at} to ${w.closes_at}`], ['Capacity', w.capacity_units && fmt.int(w.capacity_units)]]} />}</Card> },
    ]} />
    {open?.kind === 'zone' && <FormModal title={open.row?.name ?? 'Add zone'} onClose={() => setOpen(null)} initial={open.row ?? { kind: 'STORAGE', active: true }} done="Zone saved" fields={[{ key: 'code', label: 'Code', required: true }, { key: 'name', label: 'Name', required: true }, { key: 'kind', label: 'Use', type: 'select', required: true, options: opts('STORAGE', 'RECEIVING', 'QC', 'PACKING', 'DISPATCH', 'RETURNS', 'DAMAGED') }, { key: 'active', label: 'Active', type: 'bool' }]} submit={async (v) => { await (open.row ? api.patch(`${base}/zones/${open.row.id}`, v) : api.post(`${base}/zones`, v)); done(); }} />}
    {open?.kind === 'bin' && <FormModal title={open.row?.code ?? 'Add bin'} onClose={() => setOpen(null)} initial={open.row ?? { active: true, pick_seq: 0 }} done="Bin saved" fields={[{ key: 'code', label: 'Code', required: true }, zone, { key: 'rack', label: 'Rack' }, { key: 'shelf', label: 'Shelf' }, { key: 'capacity_units', label: 'Capacity (units)', type: 'number' }, { key: 'pick_seq', label: 'Pick order', type: 'number', hint: 'Lower numbers are picked first' }, { key: 'active', label: 'Active', type: 'bool' }]} submit={async (v) => { const b = { ...v, pick_seq: v.pick_seq ?? 0 }; await (open.row ? api.patch(`${base}/bins/${open.row.id}`, b) : api.post(`${base}/bins`, b)); done(); }} />}
    {open?.kind === 'grid' && <FormModal title="Create many bins" intro="Creates codes such as MAIN-R01-S02-B03, in walking order. Codes that exist are left alone." onClose={() => setOpen(null)} action="Create bins" fields={[{ ...zone, wide: true }, { key: 'racks', label: 'Racks', type: 'number', required: true }, { key: 'shelves', label: 'Shelves per rack', type: 'number', required: true }, { key: 'bins', label: 'Bins per shelf', type: 'number', required: true }, { key: 'capacity_units', label: 'Capacity per bin', type: 'number' }]} submit={async (v) => { const r = await api.post(`${base}/bins/generate`, v); say(`${fmt.int(r.created)} bins created${r.skipped ? `, ${fmt.int(r.skipped)} already existed` : ''}`); done(); }} />}
    {open?.kind === 'holiday' && <FormModal title="Add holiday" onClose={() => setOpen(null)} done="Holiday added" fields={[{ key: 'date', label: 'Date', type: 'date', required: true }, { key: 'name', label: 'Name', required: true, placeholder: 'Republic Day' }]} submit={async (v) => { await api.post(`${base}/holidays`, v); done(); }} />}
  </Page>;
}
