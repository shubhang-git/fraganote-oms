'use client';
import { useState } from 'react';
import { Table } from '@/components/table';
import { Page, Tabs } from '@/components/ui';

function Idle() {
  const [days, setDays] = useState('60');
  return <Table key={days} id="idle" path={`/stock/non-moving?days=${days}`} module="inventory" warehouse href={(r) => `/products/${r.sku_id}?tab=movements`} empty={`Everything has moved in the last ${days} days.`}
    extra={<label className="flex items-center gap-2">No outward for<select className="field w-auto" value={days} onChange={(e) => setDays(e.target.value)}>{['15', '30', '60', '90', '180'].map((d) => <option key={d} value={d}>{d} days</option>)}</select></label>} />;
}
export default function Ageing() {
  return <Page title="Ageing"><Tabs tabs={[
    { key: 'age', label: 'By age', body: () => <><p className="mb-3 text-muted">Assumes first in, first out. Stock received by transfer starts again at day 0 in the new warehouse.</p><Table id="ageing" path="/stock/ageing" module="inventory" warehouse href={(r) => `/products/${r.sku_id}?tab=stock`} empty="No stock on hand." /></> },
    { key: 'idle', label: 'Not moving', body: () => <Idle /> },
  ]} /></Page>;
}
