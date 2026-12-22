'use client';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { Form } from '@/components/form';
import { Lines } from '@/components/lines';
import { Card, Page } from '@/components/ui';
import { api, useApi } from '@/lib/api';

export default function NewTransfer() {
  const router = useRouter(), [rows, setRows] = useState<any[]>([]);
  const { data } = useApi<any[]>('/transfers/warehouses');
  const options = (data ?? []).map((w: any) => ({ value: w.id, label: `${w.code} · ${w.name}` }));
  return <Page title="New transfer" back={['/transfers', 'Transfers']} sub="Stock leaves the first warehouse when it is dispatched, after approval."><Card>
    <Form action="Send for approval" done="Transfer created" fields={[{ key: 'from_warehouse_id', label: 'From', type: 'select', required: true, options }, { key: 'to_warehouse_id', label: 'To', type: 'select', required: true, options }, { key: 'note', label: 'Note', wide: true }]}
      submit={async (v) => { const t = await api.post('/transfers', { ...v, lines: rows.map((r) => ({ sku_id: r.sku_id, qty: Number(r.qty) })) }); router.push(`/transfers/${t.id}`); }}>{() => <><h2 className="mb-2 font-semibold">Items</h2><Lines rows={rows} setRows={setRows} /></>}</Form>
  </Card></Page>;
}
