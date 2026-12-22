'use client';
import Link from 'next/link';
import { Card, LinkButton, Loading, Page, Pill } from '@/components/ui';
import { fmt, useApi } from '@/lib/api';
import { useSession } from '@/lib/session';

const PARTS = [['available', 'Available', 'var(--accent)'], ['committed', 'Reserved', 'var(--info)'], ['in_transit', 'In transit', 'var(--line-strong)'], ['blocked', 'Blocked', 'var(--bad)']] as const;

export default function Home() {
  const { me, can, setWarehouse } = useSession();
  const { data: d, error } = useApi('/overview');
  if (!d) return <Loading error={error} />;
  const todo: [boolean, string, string, string, string][] = [
    [d.setup.gstin, 'Complete the company profile', 'GSTIN, addresses and invoice numbering', '/company', 'company.edit'],
    [d.setup.warehouses > 0, 'Add your warehouses', 'Delhi, Mumbai, Bengaluru and any others', '/warehouses', 'warehouse.create'],
    [d.setup.skus > 0, 'Import your SKUs', 'From an Excel or CSV sheet, or one at a time', '/inventory/import?tab=skus', 'product.import'],
    [d.setup.stock, 'Load opening stock', 'From a sheet, by warehouse, bin and batch', '/inventory/import?tab=stock', 'inventory.import'],
    [d.setup.users > 1, 'Invite your team', 'Give each person a role and their warehouses', '/users', 'user.create'],
  ];
  const left = todo.filter((t) => !t[0] && can(t[4]));
  const n = (list: any[], s: string) => list?.find((x) => x.status === s)?.n ?? 0;
  const work = [
    d.levels && ['Out of stock', d.levels.zero, '/inventory/levels?f.level=OUT_OF_STOCK', 'bad'], d.levels && ['Below minimum', d.levels.low, '/inventory/levels?f.level=LOW', 'warn'],
    d.expiry && ['Batches expired', d.expiry.expired, '/inventory/batches?f.state=EXPIRED', 'bad'], d.expiry && ['Batches expiring in 90 days', d.expiry.soon, '/inventory/batches?f.state=EXPIRING_SOON', 'warn'],
    d.transfers && ['Transfers to approve', n(d.transfers, 'PENDING_APPROVAL'), '/transfers?f.status=PENDING_APPROVAL', 'warn'], d.transfers && ['Transfers to dispatch', n(d.transfers, 'APPROVED'), '/transfers?f.status=APPROVED', 'warn'],
    d.transfers && ['Transfers to receive', n(d.transfers, 'IN_TRANSIT'), '/transfers?f.status=IN_TRANSIT', 'warn'], d.counts && ['Counts to finish', n(d.counts, 'OPEN'), '/counts?f.status=OPEN', 'warn'], d.counts && ['Counts to approve', n(d.counts, 'SUBMITTED'), '/counts?f.status=SUBMITTED', 'warn'],
  ].filter(Boolean) as [string, number, string, string][];
  const top = Math.max(1, ...(d.warehouses ?? []).map((w: any) => PARTS.reduce((s, [k]) => s + w[k], 0)));
  return (
    <Page title={`Hello, ${me.user.name.split(' ')[0]}`} actions={can('inventory.create') && d.setup.warehouses > 0 && <LinkButton kind="main" href="/inventory/entry">New stock entry</LinkButton>}>
      <div className="grid gap-4">
        {left.length > 0 && <Card title={`Finish setting up: ${left.length} step${left.length > 1 ? 's' : ''} left`} pad={false}><ol>{left.map(([, label, sub, href]) => <li key={label} className="border-b border-line px-4 py-2.5 last:border-0"><Link href={href} className="font-medium text-accent hover:underline">{label}</Link><p className="text-sm text-muted">{sub}</p></li>)}</ol></Card>}
        {d.stock && <div className="card grid grid-cols-2 gap-px overflow-hidden bg-line sm:grid-cols-5">{([['On hand', fmt.int(d.stock.on_hand), '/inventory'], ['Available', fmt.int(d.stock.available), '/inventory?sort=-available'], ['Reserved', fmt.int(d.stock.reserved), '/inventory?sort=-reserved'], ['Blocked', fmt.int(d.stock.blocked), '/inventory?tab=bins&sort=-qty'], ['Value at cost', fmt.rupees(d.stock.value_paise), '/inventory?sort=-value_paise']]).map(([k, v, h]) => <Link key={k} href={h} className="bg-surface px-4 py-3 last:max-sm:col-span-2 hover:bg-raised"><div className="text-sm text-muted">{k}</div><div className="mt-0.5 text-2xl font-semibold tabular-nums">{v}</div></Link>)}</div>}
        <div className="grid items-start gap-4 xl:grid-cols-[1fr_340px]">
          {d.warehouses?.length > 0 && <Card title="Stock by warehouse" actions={<div className="flex flex-wrap gap-3 text-xs text-muted">{PARTS.map(([k, l, c]) => <span key={k} className="flex items-center gap-1.5"><i className="size-2.5 rounded-xs" style={{ background: c }} />{l}</span>)}</div>}>
            <div className="grid gap-3">{d.warehouses.map((w: any) => { const sum = PARTS.reduce((s, [k]) => s + w[k], 0); return <Link key={w.id} href="/inventory" onClick={() => setWarehouse(w.id)} className="group grid grid-cols-[minmax(110px,200px)_1fr_76px] items-center gap-3">
              <span className="truncate group-hover:text-accent"><span className="code">{w.code}</span> <span className="text-muted">{w.name}</span></span>
              <span className="flex h-5 gap-px overflow-hidden rounded-xs bg-raised" title={PARTS.map(([k, l]) => `${l} ${fmt.int(w[k])}`).join(', ')}>{PARTS.map(([k, , c]) => w[k] > 0 && <i key={k} style={{ width: `${(w[k] / top) * 100}%`, background: c }} />)}</span>
              <span className="text-right tabular-nums">{fmt.int(sum)}</span></Link>; })}</div></Card>}
          {work.length > 0 && <Card title="Needs attention" pad={false}><ul>{work.map(([k, v, h, t]) => <li key={k} className="border-b border-line last:border-0"><Link href={h} className="flex items-center justify-between px-4 py-2 hover:bg-raised"><span className={v ? '' : 'text-muted'}>{k}</span><span className={`font-semibold tabular-nums ${!v ? 'text-muted' : t === 'bad' ? 'text-bad' : 'text-warn'}`}>{fmt.int(v)}</span></Link></li>)}</ul></Card>}
        </div>
        {d.recent?.length > 0 && <Card title="Latest stock entries" pad={false} actions={<Link href="/inventory/movements" className="text-accent hover:underline">All movements</Link>}><div className="overflow-x-auto"><table className="w-full"><tbody>{d.recent.map((r: any) => <tr key={r.id} className="border-b border-line last:border-0"><td className="td whitespace-nowrap text-muted">{fmt.time(r.at)}</td><td className="td"><Link className="code text-accent hover:underline" href={`/inventory/movements?q=${r.txn_no}`}>{r.txn_no}</Link></td><td className="td"><Pill value={r.type} /></td><td className="td">{r.reason}{r.reference_no && <span className="code text-muted"> {r.reference_no}</span>}</td><td className="td">{r.user_name}</td><td className="td whitespace-nowrap text-right tabular-nums">{r.net === 0 ? `${fmt.int(r.units)} moved` : `${r.net > 0 ? '+' : ''}${fmt.int(r.net)}`}</td></tr>)}</tbody></table></div></Card>}
      </div>
    </Page>
  );
}
