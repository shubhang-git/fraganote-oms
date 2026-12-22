'use client';
import { Table } from '@/components/table';
import { LinkButton, Page } from '@/components/ui';
import { useSession } from '@/lib/session';

export default function Transfers() {
  const { can } = useSession();
  return <Page title="Stock transfers" actions={can('transfer.create') && <LinkButton kind="main" href="/transfers/new">New transfer</LinkButton>}>
    <Table id="transfers" path="/transfers" module="transfer" href={(r) => `/transfers/${r.id}`} choices={[{ key: 'status', label: 'Status', options: ['PENDING_APPROVAL', 'APPROVED', 'IN_TRANSIT', 'RECEIVED', 'CANCELLED'] }]} empty="No transfers between warehouses yet." />
  </Page>;
}
