'use client';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { FormModal } from '@/components/form';
import { Table } from '@/components/table';
import { Button, Page } from '@/components/ui';
import { api } from '@/lib/api';
import { useSession } from '@/lib/session';

export default function Roles() {
  const { can } = useSession(), router = useRouter(), [open, setOpen] = useState(false);
  return <Page title="Roles" sub="A role is a set of permissions. You choose the warehouses it covers when you give it to a user." actions={can('role.create') && <Button kind="main" onClick={() => setOpen(true)}>Add role</Button>}>
    <Table id="roles" path="/roles" module="role" href={(r) => `/roles/${r.id}`} />
    {open && <FormModal title="Add role" onClose={() => setOpen(false)} action="Create role" fields={[{ key: 'name', label: 'Name', required: true, wide: true }, { key: 'description', label: 'Description', wide: true }]} submit={async (v) => router.push(`/roles/${(await api.post('/roles', { ...v, permissions: [] })).id}`)} />}
  </Page>;
}
