'use client';
import { useState } from 'react';
import { FormModal, opts } from '@/components/form';
import { Table } from '@/components/table';
import { Button, LinkButton, Page, Tabs } from '@/components/ui';
import { api, fmt, newKey } from '@/lib/api';
import { useSession } from '@/lib/session';

const MANUAL = ['AVAILABLE', 'ON_HOLD', 'DAMAGED', 'EXPIRED', 'QC_PENDING', 'RETURN_PENDING', 'QUARANTINE', 'LOST'];
const BUCKETS = ['AVAILABLE', 'RESERVED', 'IN_TRANSIT', 'ON_HOLD', 'DAMAGED', 'EXPIRED', 'QC_PENDING', 'RETURN_PENDING', 'QUARANTINE', 'LOST'];

export default function Stock() {
  const { can, canIn } = useSession(), [m, setM] = useState<any>(null), [n, setN] = useState(0);
  const sku = { sku: (r: any) => <span className="code whitespace-nowrap">{r.sku}</span> };
  return <Page title="Stock on hand" actions={<>{can('inventory.import') && <LinkButton href="/inventory/import?tab=stock">Import stock</LinkButton>}{(can('inventory.create') || can('inventory.edit')) && <LinkButton kind="main" href="/inventory/entry">New stock entry</LinkButton>}</>}>
    <Tabs tabs={[
      { key: 'warehouse', label: 'By warehouse', body: () => <Table id="stock" path="/stock" module="inventory" warehouse cells={sku} href={(r) => `/products/${r.sku_id}?tab=stock`} empty="No stock yet. Import opening stock or make a stock entry." /> },
      { key: 'company', label: 'All warehouses together', body: () => <Table id="stock-company" path="/stock?group=company" module="inventory" warehouse cells={sku} href={(r) => `/products/${r.sku_id}?tab=stock`} empty="No stock yet." /> },
      { key: 'bins', label: 'By bin and batch', body: () => <Table id="stock-bins" path="/stock/bins" module="inventory" warehouse version={n} href={(r) => `/products/${r.sku_id}?tab=stock`} choices={[{ key: 'bucket', label: 'Bucket', options: BUCKETS }]} empty="No stock yet."
        actions={(r) => canIn('inventory.move', r.warehouse_id) && MANUAL.includes(r.bucket) && <Button kind="quiet" className="h-8" onClick={() => setM({ ...r, key: newKey() })}>Move</Button>} /> },
      { key: 'kits', label: 'Kits', body: () => <Table id="kits" path="/stock/kits" module="inventory" warehouse href={(r) => `/products/${r.sku_id}`} empty="No kits with components yet." /> },
    ]} />
    {m && <FormModal title={`Move ${m.sku}`} intro={<>{fmt.int(m.qty)} {fmt.words(m.bucket).toLowerCase()} in <span className="code">{m.bin}</span>, {m.warehouse}{m.lot && <>, batch <span className="code">{m.lot}</span></>}</>} onClose={() => setM(null)} action="Move stock" done="Stock moved"
      initial={{ qty: m.qty, to_bucket: m.bucket, to_bin_id: m.bin_id }} fields={[
        { key: 'qty', label: 'Quantity', type: 'number', required: true }, { key: 'to_bucket', label: 'Move to bucket', type: 'select', required: true, options: opts(...MANUAL) },
        { key: 'to_bin_id', label: 'Move to bin', type: 'find', from: [`/warehouses/${m.warehouse_id}/bins?f.active=true`, 'code', 'zone'], text: m.bin, wide: true }, { key: 'reason', label: 'Reason', required: true, wide: true, placeholder: 'For example: leaking bottle found' }]}
      submit={async (v) => { await api.post('/stock/moves', { warehouse_id: m.warehouse_id, reason: v.reason, lines: [{ sku_id: m.sku_id, lot_id: m.lot_id, from_bin_id: m.bin_id, from_bucket: m.bucket, to_bin_id: v.to_bin_id ?? m.bin_id, to_bucket: v.to_bucket, qty: v.qty }] }, m.key); setM(null); setN(n + 1); }} />}
  </Page>;
}
