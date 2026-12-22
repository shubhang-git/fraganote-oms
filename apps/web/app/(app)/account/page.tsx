'use client';
import { ChangePassword, TwoStep } from '@/components/security';
import { Button, Card, Loading, Page, Pill, useAction } from '@/components/ui';
import { api, fmt, useApi } from '@/lib/api';
import { useSession } from '@/lib/session';

export default function Account() {
  const { me } = useSession(), { run } = useAction();
  const { data, error, reload } = useApi<any[]>('/auth/sessions');
  return <Page title="My account" sub={`${me.user.name} · ${me.user.email}`}><div className="grid items-start gap-4 lg:grid-cols-2">
    <Card title="Password"><ChangePassword /></Card><Card title="Two-step sign-in"><TwoStep /></Card>
    <div className="lg:col-span-2"><Card title="Where you are signed in" pad={false}>{!data ? <Loading error={error} /> : <ul>{data.map((s) => <li key={s.id} className="flex flex-wrap items-center justify-between gap-2 border-b border-line px-4 py-2.5 last:border-0"><div className="min-w-0"><div className="truncate">{s.user_agent?.match(/(Edg|OPR|Chrome|Firefox|Safari)\//)?.[1]?.replace('Edg', 'Edge').replace('OPR', 'Opera') ?? 'Unknown browser'} on {s.user_agent?.match(/Windows|Android|iPhone|iPad|Mac OS|Linux/)?.[0] ?? 'an unknown device'} {s.current && <Pill value="THIS_DEVICE" tone="good" />}</div><div className="text-sm text-muted">{s.ip} · last used {fmt.time(s.last_used_at)}</div></div>{!s.current && <Button onClick={() => run(async () => { await api.del(`/auth/sessions/${s.id}`); reload(); }, 'Signed out that device')}>Sign out</Button>}</li>)}</ul>}</Card></div>
  </div></Page>;
}
