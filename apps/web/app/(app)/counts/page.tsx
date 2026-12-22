'use client';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { FormModal } from '@/components/form';
import { Table } from '@/components/table';
import { Button, Page } from '@/components/ui';
import { api, useApi } from '@/lib/api';
import { useSession } from '@/lib/session';

function Zones({ v, set }: { v: any; set: (p: any) => void }) {
  const { data } = useApi(v.warehouse_id && v.kind === 'CYCLE' ? `/warehouses/${v.warehouse_id}/zones` : null);
  if (!data) return null;
  const on: string[] = v.zone_ids ?? [];
  return <fieldset><legend className="mb-1 text-sm font-medium">Zones to count</legend><div className="flex flex-wrap gap-x-4 gap-y-1">{data.rows.map((z: any) => <label key={z.id} className="flex items-center gap-2"><input type="checkbox" className="accent-(--accent)" checked={on.includes(z.id)} onChange={() => set({ zone_ids: on.includes(z.id) ? on.filter((x) => x !== z.id) : [...on, z.id] })} />{z.name}</label>)}</div><p className="mt-1 text-xs text-muted">Leave all empty to count every zone</p></fieldset>;
}
export default function Counts() {
  const { me, can, canIn, warehouse } = useSession(), router = useRouter(), [open, setOpen] = useState(false);
  return <Page title="Stock counts" sub="Count what is on the shelf, then approve the difference." actions={can('stock_count.create') && <Button kind="main" onClick={() => setOpen(true)}>New count</Button>}>
    <Table id="counts" path="/stock-counts" module="stock_count" warehouse href={(r) => `/counts/${r.id}`} choices={[{ key: 'status', label: 'Status', options: ['OPEN', 'SUBMITTED', 'APPROVED', 'REJECTED'] }]} empty="No counts yet." />
    {open && <FormModal title="New stock count" onClose={() => setOpen(false)} action="Create count" initial={{ warehouse_id: warehouse, kind: 'CYCLE', blind: true }} fields={[
      { key: 'warehouse_id', label: 'Warehouse', type: 'select', required: true, options: me.warehouses.filter((w) => canIn('stock_count.create', w.id)).map((w) => ({ value: w.id, label: `${w.code} · ${w.name}` })) }, { key: 'kind', label: 'Type', type: 'select', required: true, options: [{ value: 'CYCLE', label: 'Cycle count (part)' }, { value: 'FULL', label: 'Full audit' }] },
      { key: 'blind', label: 'Blind count', type: 'bool', placeholder: 'Hide expected quantities', wide: true }, { key: 'note', label: 'Note', wide: true }]}
      submit={async (v) => router.push(`/counts/${(await api.post('/stock-counts', v)).id}`)}>{(v, set) => <Zones key={v.warehouse_id} v={v} set={set} />}</FormModal>}
  </Page>;
}
