'use client';
import { Table } from '@/components/table';
import { Page } from '@/components/ui';

export default function Levels() {
  return <Page title="Stock levels" sub="Available stock against the minimum and maximum set on each SKU’s Stock tab.">
    <Table id="levels" path="/stock/low" module="inventory" warehouse href={(r) => `/products/${r.sku_id}?tab=stock`} choices={[{ key: 'level', label: 'Level', options: ['OUT_OF_STOCK', 'LOW', 'OK', 'OVERSTOCK'] }]} empty="No SKU has a minimum or maximum yet. Set them on a SKU’s Stock tab." />
  </Page>;
}
