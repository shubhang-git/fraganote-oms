'use client';
import { useState } from 'react';
import { FormModal } from '@/components/form';
import { Lines } from '@/components/lines';
import { Table } from '@/components/table';
import { Button, Page, useAction, useTell } from '@/components/ui';
import { api, newKey } from '@/lib/api';
import { useSession } from '@/lib/session';

export default function Reservations() {
  const { me, can, canIn, warehouse } = useSession(), { ask } = useTell(), { run } = useAction();
  const [key, setKey] = useState<string | null>(null), [rows, setRows] = useState<any[]>([]), [n, setN] = useState(0);
  return <Page title="Reservations" sub="Holds stock for a customer or event, so nobody else can use it." actions={can('inventory.reserve') && <Button kind="main" onClick={() => { setRows([]); setKey(newKey()); }}>Reserve stock</Button>}>
    <Table id="reservations" path="/reservations" module="inventory" warehouse version={n} href={(r) => `/inventory/movements?q=${encodeURIComponent(r.reference_no)}`} choices={[{ key: 'status', label: 'Status', options: ['ACTIVE', 'RELEASED'] }]} empty="Nothing is reserved."
      actions={(r) => r.status === 'ACTIVE' && canIn('inventory.reserve', r.warehouse_id) && <Button kind="quiet" className="h-8" onClick={async () => { if (await ask({ title: `Release ${r.reference_no}?`, body: `${r.items_text} goes back to Available in ${r.warehouse}.`, action: 'Release stock' })) run(async () => { await api.post(`/reservations/${r.id}/release`); setN(n + 1); }, 'Stock released'); }}>Release</Button>} />
    {key && <FormModal wide title="Reserve stock" onClose={() => setKey(null)} action="Reserve" done="Stock reserved" initial={{ warehouse_id: warehouse }} fields={[{ key: 'warehouse_id', label: 'Warehouse', type: 'select', required: true, options: me.warehouses.filter((w) => w.active && canIn('inventory.reserve', w.id)).map((w) => ({ value: w.id, label: `${w.code} · ${w.name}` })) }, { key: 'reference_no', label: 'Reference', required: true, placeholder: 'Customer PO or order number' }, { key: 'note', label: 'Note', wide: true }]}
      submit={async (v) => { await api.post('/reservations', { ...v, items: rows.map((r) => ({ sku_id: r.sku_id, qty: Number(r.qty) })) }, key); setKey(null); setN(n + 1); }}>{() => <Lines rows={rows} setRows={setRows} />}</FormModal>}
  </Page>;
}
