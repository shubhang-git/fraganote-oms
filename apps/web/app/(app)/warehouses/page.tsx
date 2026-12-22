'use client';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { FormModal } from '@/components/form';
import { WAREHOUSE_FIELDS } from '@/components/warehouse-fields';
import { Table } from '@/components/table';
import { Button, Page } from '@/components/ui';
import { api } from '@/lib/api';
import { useSession } from '@/lib/session';

export default function Warehouses() {
  const { can, refresh } = useSession(), router = useRouter(), [open, setOpen] = useState(false);
  return <Page title="Warehouses" actions={can('warehouse.create') && <Button kind="main" onClick={() => setOpen(true)}>Add warehouse</Button>}>
    <Table id="warehouses" path="/warehouses" module="warehouse" href={(r) => `/warehouses/${r.id}`} choices={[{ key: 'active', label: 'Active', options: ['true', 'false'] }]} empty="No warehouses yet. Add your first one to start holding stock." />
    {open && <FormModal wide title="Add warehouse" onClose={() => setOpen(false)} action="Create warehouse" done="Warehouse created" initial={{ opens_at: '09:00', closes_at: '18:00', working_days: [1, 2, 3, 4, 5, 6], active: true }} fields={WAREHOUSE_FIELDS} submit={async (v) => { const w = await api.post('/warehouses', v); await refresh(); router.push(`/warehouses/${w.id}`); }} />}
  </Page>;
}
