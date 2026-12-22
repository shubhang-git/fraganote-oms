'use client';
import { useState } from 'react';
import { Table } from '@/components/table';
import { Button, Page, useAction, useTell } from '@/components/ui';
import { api, fmt } from '@/lib/api';
import { useSession } from '@/lib/session';

export default function Batches() {
  const { can } = useSession(), { busy, run } = useAction(), { say } = useTell(), [n, setN] = useState(0);
  return <Page title="Batches and expiry" sub="Expired batches leave Available automatically just after midnight, and are never reserved." actions={can('inventory.move') && <Button busy={busy} onClick={() => run(async () => { const r = await api.post('/stock/expire'); say(r.units ? `Moved ${fmt.int(r.units)} units from ${r.batches} batch${r.batches === 1 ? '' : 'es'} to Expired` : 'No expired stock is sitting in Available'); setN((x) => x + 1); })}>Move expired stock now</Button>}>
    <Table id="lots" path="/stock/lots" module="inventory" warehouse version={n} href={(r) => `/inventory/movements?q=${encodeURIComponent(r.lot_no)}`} choices={[{ key: 'state', label: 'State', options: ['EXPIRED', 'EXPIRING_SOON', 'OK', 'NO_EXPIRY'] }]} empty="No batches or serial numbers in stock." />
  </Page>;
}
