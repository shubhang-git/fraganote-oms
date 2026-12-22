'use client';
import { X } from 'lucide-react';
import Link from 'next/link';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import { createContext, useCallback, useContext, useEffect, useRef, useState } from 'react';
import { ApiError, fmt } from '@/lib/api';

type Tone = 'good' | 'warn' | 'bad' | 'info' | 'plain';
const TONES: Record<Tone, string> = { good: 'bg-good-soft text-good', warn: 'bg-warn-soft text-warn', bad: 'bg-bad-soft text-bad', info: 'bg-info-soft text-info', plain: 'bg-raised text-muted ring-1 ring-inset ring-line' };
const TONE_OF: Record<string, Tone> = {
  ACTIVE: 'good', AVAILABLE: 'good', APPROVED: 'good', RECEIVED: 'good', OK: 'good', APPROVE: 'good', RECEIVE: 'good',
  LOW: 'warn', ON_HOLD: 'warn', QC_PENDING: 'warn', RETURN_PENDING: 'warn', PENDING_APPROVAL: 'warn', SUBMITTED: 'warn', EXPIRING_SOON: 'warn', QUARANTINE: 'warn', OVERSTOCK: 'warn',
  DAMAGED: 'bad', EXPIRED: 'bad', LOST: 'bad', OUT_OF_STOCK: 'bad', REJECTED: 'bad', DELETE: 'bad', REJECT: 'bad', CANCEL: 'bad',
  RESERVED: 'info', ALLOCATED: 'info', PICKED: 'info', PACKED: 'info', IN_TRANSIT: 'info', OPEN: 'info',
};
export const Pill = ({ value, tone }: { value?: string | null; tone?: Tone }) =>
  value ? <span className={`inline-block whitespace-nowrap rounded-sm px-1.5 py-px text-xs font-medium ${TONES[tone ?? TONE_OF[value] ?? 'plain']}`}>{fmt.words(value)}</span> : <>–</>;

export function Button({ kind = 'plain', busy, className = '', ...p }: React.ComponentProps<'button'> & { kind?: 'main' | 'plain' | 'quiet' | 'danger'; busy?: boolean }) {
  const look = { main: 'bg-accent text-on-accent hover:opacity-90', plain: 'border border-line-strong bg-surface hover:bg-raised', quiet: 'text-accent hover:bg-accent-soft', danger: 'border border-bad text-bad hover:bg-bad-soft' }[kind];
  return <button type="button" {...p} disabled={p.disabled || busy} className={`inline-flex h-9 items-center justify-center gap-1.5 whitespace-nowrap rounded px-3 font-medium disabled:opacity-50 ${look} ${className}`}>{busy ? 'Working…' : p.children}</button>;
}
export const LinkButton = ({ href, children, kind }: { href: string; children: React.ReactNode; kind?: 'main' }) =>
  <Link href={href} className={`inline-flex h-9 items-center gap-1.5 whitespace-nowrap rounded px-3 font-medium ${kind === 'main' ? 'bg-accent text-on-accent hover:opacity-90' : 'border border-line-strong bg-surface hover:bg-raised'}`}>{children}</Link>;

export const Page = ({ title, sub, actions, back, children }: { title: React.ReactNode; sub?: React.ReactNode; actions?: React.ReactNode; back?: [string, string]; children: React.ReactNode }) => (
  <div className="mx-auto max-w-[1500px] p-4 sm:p-6">
    {back && <Link href={back[0]} className="mb-1 inline-block text-sm text-accent hover:underline">← {back[1]}</Link>}
    <div className="mb-4 flex flex-wrap items-start justify-between gap-3">
      <div className="min-w-0"><h1 className="text-xl font-semibold">{title}</h1>{sub && <div className="mt-0.5 max-w-[70ch] text-muted">{sub}</div>}</div>
      <div className="flex flex-wrap gap-2">{actions}</div>
    </div>
    {children}
  </div>
);
export const Card = ({ title, actions, children, pad = true }: { title?: React.ReactNode; actions?: React.ReactNode; children: React.ReactNode; pad?: boolean }) => (
  <section className="card min-w-0">
    {title && <header className="flex min-h-11 flex-wrap items-center justify-between gap-2 border-b border-line px-4 py-1.5"><h2 className="font-semibold">{title}</h2>{actions}</header>}
    <div className={pad ? 'p-4' : ''}>{children}</div>
  </section>
);
export const Notice = ({ tone = 'info', children }: { tone?: Tone; children: React.ReactNode }) => <div role={tone === 'bad' ? 'alert' : undefined} className={`rounded px-3 py-2 ${TONES[tone]}`}>{children}</div>;
export const Facts = ({ items }: { items: [string, React.ReactNode][] }) => (
  <dl className="grid grid-cols-[repeat(auto-fill,minmax(180px,1fr))] gap-x-6 gap-y-3">{items.map(([k, v]) => <div key={k}><dt className="text-xs text-muted">{k}</dt><dd className="break-words">{v || '–'}</dd></div>)}</dl>
);
export const Loading = ({ error }: { error?: { message: string } }) => <div className="p-6">{error ? <Notice tone="bad">{error.message}</Notice> : <span className="text-muted">Loading…</span>}</div>;

/** Tabs whose choice lives in the address bar, so a view can be linked to and survives a refresh. */
export function Tabs({ tabs, param = 'tab' }: { tabs: { key: string; label: string; show?: boolean; body: () => React.ReactNode }[]; param?: string }) {
  const search = useSearchParams(), path = usePathname(), router = useRouter();
  const open = tabs.filter((t) => t.show !== false);
  const on = open.find((t) => t.key === search.get(param)) ?? open[0];
  if (!on) return <Notice>You do not have access to anything here.</Notice>;
  return <>
    <div role="tablist" className="mb-4 flex gap-1 overflow-x-auto border-b border-line">
      {open.map((t) => <button key={t.key} role="tab" aria-selected={t === on} onClick={() => router.replace(`${path}?${param}=${t.key}`, { scroll: false })}
        className={`-mb-px whitespace-nowrap border-b-2 px-3 py-2 font-medium ${t === on ? 'border-accent text-accent' : 'border-transparent text-muted hover:text-ink'}`}>{t.label}</button>)}
    </div>
    <div key={on.key}>{on.body()}</div>
  </>;
}

export function Modal({ title, onClose, children, wide }: { title: string; onClose: () => void; children: React.ReactNode; wide?: boolean }) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => { ref.current?.showModal(); }, []);
  return (
    <dialog ref={ref} aria-label={title} onCancel={(e) => { e.preventDefault(); onClose(); }} className={`max-h-[calc(100dvh-2rem)] w-[calc(100vw-2rem)] overflow-visible rounded-md border border-line bg-surface p-0 ${wide ? 'max-w-3xl' : 'max-w-lg'}`}>
      <div className="flex max-h-[calc(100dvh-2rem)] flex-col">
        <header className="flex items-center justify-between border-b border-line px-4 py-3"><h2 className="text-base font-semibold">{title}</h2><button aria-label="Close" onClick={onClose} className="rounded p-1 hover:bg-raised"><X size={18} /></button></header>
        <div className="overflow-y-auto p-4">{children}</div>
      </div>
    </dialog>
  );
}

// Messages and confirmations ----------------------------------------------
type Ask = { title: string; body?: React.ReactNode; action: string; danger?: boolean };
const Bus = createContext<{ say: (m: string, bad?: boolean) => void; ask: (a: Ask) => Promise<boolean> }>(null!);
export const useTell = () => useContext(Bus);
export function Messages({ children }: { children: React.ReactNode }) {
  const [list, setList] = useState<{ id: number; text: string; bad?: boolean }[]>([]);
  const [q, setQ] = useState<(Ask & { done: (v: boolean) => void }) | null>(null);
  const say = useCallback((text: string, bad?: boolean) => {
    const id = Math.random();
    setList((l) => [...l.slice(-2), { id, text, bad }]);
    setTimeout(() => setList((l) => l.filter((x) => x.id !== id)), bad ? 9000 : 4000);
  }, []);
  const ask = useCallback((a: Ask) => new Promise<boolean>((done) => setQ({ ...a, done })), []);
  const end = (v: boolean) => { q?.done(v); setQ(null); };
  return (
    <Bus value={{ say, ask }}>
      {children}
      {q && <Modal title={q.title} onClose={() => end(false)}><div className="mb-4 text-muted">{q.body}</div><div className="flex justify-end gap-2"><Button onClick={() => end(false)}>Keep as is</Button><Button kind={q.danger ? 'danger' : 'main'} onClick={() => end(true)}>{q.action}</Button></div></Modal>}
      <div aria-live="polite" className="fixed bottom-4 right-4 z-50 flex max-w-sm flex-col gap-2">{list.map((m) => <div key={m.id} className={`rounded-md border px-3 py-2 shadow-lg ${m.bad ? 'border-bad bg-bad-soft text-bad' : 'border-line bg-surface'}`}>{m.text}</div>)}</div>
    </Bus>
  );
}
/** Runs an action once at a time and reports how it went. */
export function useAction() {
  const { say } = useTell();
  const [busy, setBusy] = useState(false);
  const run = async <T,>(fn: () => Promise<T>, done?: string): Promise<T | undefined> => {
    if (busy) return;
    setBusy(true);
    try {
      const r = await fn();
      if (done) say(done);
      return r;
    } catch (e) {
      say(e instanceof ApiError ? e.message : 'Something went wrong', true);
      if (!(e instanceof ApiError)) console.error(e);
    } finally {
      setBusy(false);
    }
  };
  return { busy, run };
}
