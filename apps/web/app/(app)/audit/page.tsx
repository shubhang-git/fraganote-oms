'use client';
import { Table } from '@/components/table';
import { Button, Card, Loading, Notice, Page, Tabs } from '@/components/ui';
import { fmt, useApi } from '@/lib/api';
import { useSession } from '@/lib/session';

function Check() {
  const { data, error, loading, reload } = useApi('/stock/reconcile');
  if (!data) return <Loading error={error} />;
  return <Card title="Stock against ledger" actions={<Button className="h-8" busy={loading} onClick={reload}>Check again</Button>}><p className="mb-3 max-w-[70ch] text-muted">Adds up every movement ever recorded and compares the result with the stock shown on screen.</p>{data.differences.length ? <><Notice tone="bad">{data.differences.length} balances do not match. Stop stock work and call your developer.</Notice><ul className="mt-3">{data.differences.map((d: any, i: number) => <li key={i}><span className="code">{d.sku}</span> {fmt.words(d.bucket)}: ledger {fmt.int(d.ledger)}, shown {fmt.int(d.balance)}</li>)}</ul></> : <Notice tone="good">All {fmt.int(data.checked)} balances match the ledger.</Notice>}</Card>;
}
export default function Audit() {
  const { can } = useSession();
  return <Page title="Audit trail" sub="These records cannot be edited or deleted, even by an admin."><Tabs tabs={[
    { key: 'activity', label: 'Activity', body: () => <Table id="audit" path="/audit-logs" module="audit" choices={[{ key: 'action', label: 'Action', options: ['CREATE', 'UPDATE', 'DELETE', 'APPROVE', 'REJECT', 'IMPORT', 'EXPORT'] }]} /> },
    { key: 'logins', label: 'Sign-ins', body: () => <Table id="logins" path="/login-events" module="audit" choices={[{ key: 'success', label: 'Signed in', options: ['true', 'false'] }]} /> },
    { key: 'check', label: 'Ledger check', show: can('inventory.view'), body: () => <Check /> },
  ]} /></Page>;
}
