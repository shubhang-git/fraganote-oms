'use client';
import { ArrowLeftRight, Boxes, Building2, ClipboardList, History, Home, KeyRound, LogOut, Menu, Moon, Package, PanelLeft, Search, Settings, Sun, UserRound, Users, Warehouse } from 'lucide-react';
import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import { Suspense, useEffect, useRef, useState } from 'react';
import { Gate } from '@/components/gate';
import { ChangePassword, TwoStep } from '@/components/security';
import { Button, Notice, useAction } from '@/components/ui';
import { api } from '@/lib/api';
import { SessionProvider, useSession } from '@/lib/session';

type Item = { href: string; label: string; perm?: string; icon?: typeof Home; sub?: Item[]; super?: boolean };
const NAV: { group?: string; items: Item[] }[] = [
  { items: [{ href: '/', label: 'Home', icon: Home }] },
  { group: 'Stock', items: [
    { href: '/inventory', label: 'Inventory', perm: 'inventory.view', icon: Boxes, sub: [
      { href: '/inventory', label: 'Stock on hand' }, { href: '/inventory/entry', label: 'Stock entry' }, { href: '/inventory/movements', label: 'Movements' }, { href: '/inventory/batches', label: 'Batches and expiry' },
      { href: '/inventory/reservations', label: 'Reservations' }, { href: '/inventory/levels', label: 'Stock levels' }, { href: '/inventory/ageing', label: 'Ageing' }] },
    { href: '/transfers', label: 'Transfers', perm: 'transfer.view', icon: ArrowLeftRight },
    { href: '/counts', label: 'Stock counts', perm: 'stock_count.view', icon: ClipboardList },
  ] },
  { group: 'Masters', items: [
    { href: '/products', label: 'Products', perm: 'product.view', icon: Package },
    { href: '/warehouses', label: 'Warehouses', perm: 'warehouse.view', icon: Warehouse },
  ] },
  { group: 'Admin', items: [
    { href: '/company', label: 'Company', perm: 'company.view', icon: Building2 },
    { href: '/users', label: 'Users', perm: 'user.view', icon: Users },
    { href: '/roles', label: 'Roles', perm: 'role.view', icon: KeyRound },
    { href: '/audit', label: 'Audit trail', perm: 'audit.view', icon: History },
    { href: '/settings', label: 'System settings', super: true, icon: Settings },
  ] },
];

function SearchBox() {
  const [q, setQ] = useState(''), [hits, setHits] = useState<any[] | null>(null), [at, setAt] = useState(0);
  const router = useRouter(), input = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (q.trim().length < 2) return setHits(null);
    let live = true;
    const t = setTimeout(() => api.get(`/search?q=${encodeURIComponent(q)}`).then((r) => { if (live) { setHits(r); setAt(0); } }).catch(() => {}), 200);
    return () => { live = false; clearTimeout(t); };
  }, [q]);
  useEffect(() => {
    const k = (e: KeyboardEvent) => { if (e.key === '/' && !/INPUT|TEXTAREA|SELECT/.test((e.target as HTMLElement).tagName)) { e.preventDefault(); input.current?.focus(); } };
    addEventListener('keydown', k);
    return () => removeEventListener('keydown', k);
  }, []);
  const go = (h: any) => { setQ(''); setHits(null); input.current?.blur(); router.push(({ SKU: '/products/', Transfer: '/transfers/', 'Stock count': '/counts/', Warehouse: '/warehouses/' } as any)[h.kind] + h.id); };
  return <div className="relative w-full max-w-md">
    <Search size={15} className="absolute left-2.5 top-2.5 text-muted" />
    <input ref={input} aria-label="Search everything" className="field pl-8" placeholder="Find a SKU, barcode, transfer or warehouse" value={q} onChange={(e) => setQ(e.target.value)} onBlur={() => setTimeout(() => setHits(null), 150)}
      onKeyDown={(e) => { if (e.key === 'ArrowDown') { e.preventDefault(); setAt((i) => Math.min(i + 1, (hits?.length ?? 1) - 1)); } if (e.key === 'ArrowUp') { e.preventDefault(); setAt((i) => Math.max(0, i - 1)); } if (e.key === 'Enter' && hits?.[at]) go(hits[at]); if (e.key === 'Escape') setHits(null); }} />
    {hits && <ul className="absolute z-40 mt-1 max-h-96 w-full overflow-y-auto rounded border border-line-strong bg-surface py-1 shadow-lg">
      {!hits.length && <li className="px-3 py-2 text-muted">Nothing found for “{q}”</li>}
      {hits.map((h, i) => <li key={h.kind + h.id}><button onMouseDown={(e) => { e.preventDefault(); go(h); }} className={`flex w-full items-baseline gap-2 px-3 py-1.5 text-left ${i === at ? 'bg-accent-soft' : 'hover:bg-raised'}`}><span className="code">{h.title}</span><span className="truncate text-muted">{h.subtitle}</span><span className="ml-auto text-xs text-muted">{h.kind}</span></button></li>)}
    </ul>}
  </div>;
}

function Shell({ children }: { children: React.ReactNode }) {
  const { me, can, warehouse, setWarehouse, switchCompany, refresh } = useSession();
  const path = usePathname(), router = useRouter();
  const [slim, setSlim] = useState<boolean>(me.prefs.nav_slim ?? false), [open, setOpen] = useState(false), [dark, setDark] = useState(false);
  const { setPref } = useSession(), { busy, run } = useAction();
  useEffect(() => setDark(document.documentElement.dataset.theme === 'dark'), []);
  useEffect(() => setOpen(false), [path]);
  const signOut = () => run(async () => { await api.post('/auth/logout'); router.replace('/login'); });

  if (me.todo) return <Gate title={me.todo === 'password' ? 'Choose a new password' : 'Set up two-step sign-in'} sub={me.todo === 'password' ? 'Your current password is temporary or has expired.' : 'Your company requires it for everyone.'}>
    {me.todo === 'password' ? <ChangePassword /> : <TwoStep />}<div className="mt-4 flex justify-between"><Button kind="quiet" onClick={() => refresh()}>I have done this</Button><Button kind="quiet" busy={busy} onClick={signOut}>Sign out</Button></div></Gate>;

  const on = (h: string) => (h === '/' ? path === '/' : path === h || path.startsWith(h + '/'));
  const company = me.companies.find((c) => c.id === me.company_id);
  const nav = (small: boolean) => <nav aria-label="Main" className="flex-1 overflow-y-auto px-2 py-2">
    {NAV.map((g, i) => { const items = g.items.filter((x) => (x.super ? me.user.super : !x.perm || can(x.perm))); return items.length > 0 && <div key={i} className="mb-3">
      {g.group && !small && <p className="px-2.5 pb-1 text-xs font-medium text-muted">{g.group}</p>}
      {items.map((x) => { const Icon = x.icon!, cur = on(x.href); return <div key={x.href}>
        <Link href={x.href} title={small ? x.label : undefined} aria-current={cur && !x.sub ? 'page' : undefined} className={`flex h-9 items-center gap-2.5 rounded px-2.5 ${cur ? 'bg-accent-soft font-medium text-accent' : 'hover:bg-raised'}`}><Icon size={17} className="shrink-0" />{small ? <span className="sr-only">{x.label}</span> : x.label}</Link>
        {x.sub && cur && !small && <div className="my-1 ml-[1.15rem] border-l border-line pl-2">{x.sub.map((s) => <Link key={s.href} href={s.href} aria-current={path === s.href ? 'page' : undefined} className={`block rounded px-2.5 py-1 ${path === s.href ? 'font-medium text-accent' : 'text-muted hover:bg-raised hover:text-ink'}`}>{s.label}</Link>)}</div>}
      </div>; })}
    </div>; })}
  </nav>;
  const brand = (small: boolean) => <div className="flex h-14 items-center gap-2 border-b border-line px-3">
    <img src={company?.logo_file_id ? `/api/v1/files/${company.logo_file_id}` : '/icon.svg'} alt="" className="size-7 rounded object-contain" />
    {!small && (me.companies.length > 1 ? <select aria-label="Company" className="min-w-0 flex-1 truncate rounded bg-transparent font-semibold" value={me.company_id ?? ''} onChange={(e) => switchCompany(e.target.value)}>{me.companies.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</select> : <span className="truncate font-semibold">{company?.name ?? 'Fraganote OMS'}</span>)}
  </div>;

  return (
    <div className="flex min-h-dvh">
      <aside className={`sticky top-0 hidden h-dvh shrink-0 flex-col border-r border-line bg-surface lg:flex ${slim ? 'w-14' : 'w-56'}`}>{brand(slim)}{nav(slim)}
        <button aria-label={slim ? 'Expand menu' : 'Collapse menu'} onClick={() => { setSlim(!slim); setPref('nav_slim', !slim); }} className="flex h-10 items-center gap-2.5 border-t border-line px-4 text-muted hover:text-ink"><PanelLeft size={17} />{!slim && 'Collapse'}</button></aside>
      {open && <div className="fixed inset-0 z-40 bg-black/50 lg:hidden" onClick={() => setOpen(false)}><aside className="flex h-full w-64 flex-col bg-surface" onClick={(e) => e.stopPropagation()}>{brand(false)}{nav(false)}</aside></div>}
      <div className="flex min-w-0 flex-1 flex-col">
        <header className="sticky top-0 z-30 flex h-14 items-center gap-2 border-b border-line bg-surface px-3 sm:px-4">
          <button aria-label="Open menu" className="rounded p-2 hover:bg-raised lg:hidden" onClick={() => setOpen(true)}><Menu size={18} /></button>
          <SearchBox />
          <div className="ml-auto flex items-center gap-1">
            {me.warehouses.length > 1 && <select aria-label="Warehouse" className="field hidden w-auto max-w-52 sm:block" value={warehouse} onChange={(e) => setWarehouse(e.target.value)}><option value="">All warehouses</option>{me.warehouses.map((w) => <option key={w.id} value={w.id}>{w.code} · {w.name}</option>)}</select>}
            <button aria-label={dark ? 'Use light mode' : 'Use dark mode'} className="rounded p-2 hover:bg-raised" onClick={() => { const t = dark ? 'light' : 'dark'; document.documentElement.dataset.theme = t; setDark(!dark); try { localStorage.setItem('theme', t); } catch { /* private window */ } }}>{dark ? <Sun size={17} /> : <Moon size={17} />}</button>
            <Link href="/account" aria-label="My account" title={me.user.name} className="rounded p-2 hover:bg-raised"><UserRound size={17} /></Link>
            <button aria-label="Sign out" className="rounded p-2 hover:bg-raised" onClick={signOut}><LogOut size={17} /></button>
          </div>
        </header>
        <main className="min-w-0 flex-1" key={me.company_id}><Suspense>{me.company_id || path === '/account' ? children : <div className="p-6"><Notice>You are signed in, but not assigned to a company yet. Ask an admin to add you.</Notice></div>}</Suspense></main>
      </div>
    </div>
  );
}

export default function AppLayout({ children }: { children: React.ReactNode }) {
  return <SessionProvider fallback={(e) => <div className="grid min-h-dvh place-items-center p-6">{e ? <div className="grid gap-3"><Notice tone="bad">{e}</Notice><Button onClick={() => location.reload()}>Try again</Button></div> : <span className="text-muted">Loading…</span>}</div>}><Shell>{children}</Shell></SessionProvider>;
}
