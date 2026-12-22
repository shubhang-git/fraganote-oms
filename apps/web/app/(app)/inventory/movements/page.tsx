'use client';
import { useSearchParams } from 'next/navigation';
import { Table } from '@/components/table';
import { Page } from '@/components/ui';
import { fmt } from '@/lib/api';

export default function Movements() {
  const q = useSearchParams().get('q') ?? '';
  return <Page title="Stock movements" sub="Every change to stock, in order. Entries cannot be edited or deleted. To correct one, post an adjustment.">
    <Table key={q} id="ledger" path="/stock/ledger" module="inventory" warehouse href={() => null}
      choices={[{ key: 'type', label: 'Type', options: ['OPENING', 'INWARD', 'OUTWARD', 'ADJUSTMENT', 'RESERVE', 'RELEASE', 'BUCKET_MOVE', 'BIN_MOVE', 'TRANSFER_OUT', 'TRANSFER_IN', 'COUNT', 'EXPIRY'] }, { key: 'bucket', label: 'Bucket', options: ['AVAILABLE', 'RESERVED', 'IN_TRANSIT', 'ON_HOLD', 'DAMAGED', 'EXPIRED', 'QC_PENDING', 'QUARANTINE', 'LOST'] }]}
      cells={{ qty: (r) => <span className={`font-medium ${r.qty < 0 ? 'text-bad' : 'text-good'}`}>{r.qty > 0 ? '+' : '−'}{fmt.int(Math.abs(r.qty))}</span> }} />
  </Page>;
}
