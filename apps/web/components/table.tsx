'use client';
import { ArrowDown, ArrowUp, ChevronLeft, ChevronRight, Columns3, Download, Search } from 'lucide-react';
import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import { useEffect, useRef, useState } from 'react';
import { api, fmt, useApi } from '@/lib/api';
import { useSession } from '@/lib/session';
import { Button, Notice, Pill, useAction } from './ui';

type Col = { key: string; label: string; type: string; hidden: boolean };
export type Choice = { key: string; label: string; options: string[] };
const RIGHT = new Set(['int', 'money', 'percent']);

function Cell({ v, type }: { v: any; type: string }) {
  switch (type) {
    case 'int': return fmt.int(v);
    case 'money': return fmt.money(v);
    case 'percent': return fmt.percent(v);
    case 'date': return fmt.date(v);
    case 'datetime': return <span className="whitespace-nowrap">{fmt.time(v)}</span>;
    case 'status': return <Pill value={v} />;
    case 'bool': return v == null ? '–' : v ? 'Yes' : <span className="text-muted">No</span>;
    case 'code': return v ? <span className="code whitespace-nowrap">{v}</span> : '–';
    case 'json': return v ? <ul className="min-w-40 text-xs">{Object.entries(v).slice(0, 12).map(([k, x]) => <li key={k}><span className="text-muted">{fmt.words(k)}:</span> <span className="break-words">{x === null || x === '' ? '–' : typeof x === 'object' ? JSON.stringify(x).slice(0, 160) : String(x).slice(0, 160)}</span></li>)}</ul> : '–';
    default: return v == null || v === '' ? '–' : String(v).length > 24 ? <span className="block min-w-48">{v}</span> : String(v);
  }
}

/** One table for every list: search, filters, sorting, paging, chosen columns, selection and export. */
export function Table({ path, id, module, params = {}, warehouse, choices = [], href, row, cells = {}, actions, bulk, version = 0, empty, extra }: {
  path: string; id: string; module: string; params?: Record<string, string>;
  /** Follow the warehouse chosen in the top bar. */
  warehouse?: boolean; choices?: Choice[]; href?: (r: any) => string | null; row?: (r: any) => void; cells?: Record<string, (r: any) => React.ReactNode>;
  actions?: (r: any) => React.ReactNode; bulk?: (ids: string[], clear: () => void) => React.ReactNode; version?: number; empty?: React.ReactNode; extra?: React.ReactNode;
}) {
  const { can, warehouse: wh, me, setPref } = useSession();
  const url = useSearchParams();
  const pref = me.prefs[`table:${id}`] ?? {};
  const [term, setTerm] = useState(url.get('q') ?? ''), [q, setQ] = useState(term);
  const [filters, setFilters] = useState<Record<string, string>>(() => Object.fromEntries(choices.map((c) => [`f.${c.key}`, url.get(`f.${c.key}`) ?? ''])));
  const [dates, setDates] = useState({ from: url.get('from') ?? '', to: url.get('to') ?? '' });
  const [sort, setSort] = useState(url.get('sort') ?? ''), [page, setPage] = useState(1), [size, setSize] = useState<number>(pref.size ?? 50);
  const [shown, setShown] = useState<string[] | null>(pref.cols ?? null);
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [menu, setMenu] = useState<'cols' | 'export' | null>(null);
  const bar = useRef<HTMLDivElement>(null);
  const { busy, run } = useAction();
  useEffect(() => { const t = setTimeout(() => { setQ(term); setPage(1); }, 250); return () => clearTimeout(t); }, [term]);
  useEffect(() => { setPage(1); setPicked(new Set()); }, [wh, path]);
  useEffect(() => {
    if (!menu) return;
    const off = (e: Event) => { if (e instanceof KeyboardEvent ? e.key === 'Escape' : !bar.current?.contains(e.target as Node)) setMenu(null); };
    addEventListener('mousedown', off); addEventListener('keydown', off);
    return () => { removeEventListener('mousedown', off); removeEventListener('keydown', off); };
  }, [menu]);

  const base = new URLSearchParams(Object.entries({ ...params, ...filters, ...dates, q, sort, ...(warehouse && { 'f.warehouse_id': wh }) }).filter(([, v]) => v));
  const join = path.includes('?') ? '&' : '?';
  const { data, last, error, loading, reload } = useApi(`${path}${join}${new URLSearchParams([...base, ['page', String(page)], ['page_size', String(size)]])}`);
  const seen = useRef(version);
  useEffect(() => { if (seen.current !== version) { seen.current = version; reload(); } }, [version, reload]);
  const d = data ?? last;
  const all: Col[] = d?.columns ?? [];
  const cols = all.filter((c) => (shown ? shown.includes(c.key) : !c.hidden));
  const pages = Math.max(1, Math.ceil((d?.total ?? 0) / size));
  const filtered = !!q || Object.values(filters).some(Boolean) || !!dates.from || !!dates.to;
  const ids: string[] = d?.rows.map((r: any) => r.id) ?? [];
  const save = (cols: string[] | null, s = size) => { setShown(cols); setPref(`table:${id}`, { cols, size: s }); };

  return (
    <div className="card min-w-0">
      <div ref={bar} className="flex flex-wrap items-center gap-2 border-b border-line p-2.5">
        <div className="relative w-full sm:w-64"><Search size={15} className="absolute left-2.5 top-2.5 text-muted" /><input aria-label="Search this list" className="field pl-8" placeholder="Search this list" value={term} onChange={(e) => setTerm(e.target.value)} /></div>
        {choices.map((c) => <select key={c.key} aria-label={c.label} className="field w-auto" value={filters[`f.${c.key}`]} onChange={(e) => { setFilters({ ...filters, [`f.${c.key}`]: e.target.value }); setPage(1); }}><option value="">{c.label}: all</option>{c.options.map((o) => <option key={o} value={o}>{o === 'true' ? 'Yes' : o === 'false' ? 'No' : fmt.words(o)}</option>)}</select>)}
        {d?.has_dates && <div className="flex items-center gap-1.5 text-muted">{(['from', 'to'] as const).map((k) => <label key={k} className="flex items-center gap-1.5">{k === 'from' ? 'From' : 'to'}<input type="date" className="field w-36" value={dates[k]} onChange={(e) => { setDates({ ...dates, [k]: e.target.value }); setPage(1); }} /></label>)}</div>}
        {extra}
        {filtered && <Button kind="quiet" onClick={() => { setTerm(''); setQ(''); setFilters(Object.fromEntries(Object.keys(filters).map((k) => [k, '']))); setDates({ from: '', to: '' }); }}>Clear</Button>}
        <div className="relative ml-auto flex gap-2">
          <Button onClick={() => setMenu(menu === 'cols' ? null : 'cols')} aria-expanded={menu === 'cols'}><Columns3 size={15} />Columns</Button>
          {can(`${module}.export`) && <Button busy={busy} onClick={() => setMenu(menu === 'export' ? null : 'export')} aria-expanded={menu === 'export'}><Download size={15} />Export</Button>}
          {menu === 'cols' && <div className="absolute right-0 top-10 z-20 max-h-80 w-56 overflow-y-auto rounded border border-line-strong bg-surface p-2 shadow-lg">
            {all.map((c) => <label key={c.key} className="flex items-center gap-2 rounded px-1.5 py-1 hover:bg-raised"><input type="checkbox" className="accent-(--accent)" checked={cols.includes(c)} disabled={cols.length === 1 && cols.includes(c)} onChange={() => save(all.filter((x) => cols.includes(x) !== (x === c)).map((x) => x.key))} />{c.label}</label>)}
            <button className="mt-1 w-full rounded px-1.5 py-1 text-left text-accent hover:bg-raised" onClick={() => save(null)}>Reset to default</button></div>}
          {menu === 'export' && <div className="absolute right-0 top-10 z-20 w-52 rounded border border-line-strong bg-surface p-1 shadow-lg">
            {([['xlsx', 'Excel (.xlsx)'], ['csv', 'CSV (.csv)']] as const).map(([k, l]) => <button key={k} className="block w-full rounded px-2.5 py-1.5 text-left hover:bg-raised" onClick={() => { setMenu(null); run(() => api.download(`${path}${join}${new URLSearchParams([...base, ['format', k], ['cols', cols.map((c) => c.key).join(',')]])}`)); }}>{l}</button>)}
            <p className="px-2.5 py-1 text-xs text-muted">All matching rows, with the columns you can see</p></div>}
        </div>
      </div>
      {bulk && picked.size > 0 && <div className="flex flex-wrap items-center gap-2 border-b border-line bg-accent-soft px-3 py-2"><strong>{picked.size} selected</strong>{bulk([...picked], () => setPicked(new Set()))}</div>}
      {error ? <div className="p-4"><Notice tone="bad">{error.message}</Notice></div> : (
        <div className={`relative overflow-x-auto ${loading && d ? 'opacity-60' : ''}`}>
          <table className="w-full border-collapse">
            <thead className="bg-raised"><tr className="border-b border-line">
              {bulk && <th className="w-8 pl-3"><input type="checkbox" aria-label="Select all on this page" className="accent-(--accent)" checked={ids.length > 0 && ids.every((i) => picked.has(i))} onChange={(e) => setPicked(e.target.checked ? new Set(ids) : new Set())} /></th>}
              {cols.map((c) => { const on = sort.replace('-', '') === c.key; return <th key={c.key} aria-sort={on ? (sort[0] === '-' ? 'descending' : 'ascending') : undefined} className={`th ${RIGHT.has(c.type) ? 'text-right' : ''}`}><button className={`inline-flex items-center gap-1 hover:text-ink ${on ? 'text-ink' : ''}`} onClick={() => { setSort(on && sort[0] !== '-' ? `-${c.key}` : c.key); setPage(1); }}>{c.label}{on && (sort[0] === '-' ? <ArrowDown size={12} /> : <ArrowUp size={12} />)}</button></th>; })}
              {actions && <th className="th"><span className="sr-only">Actions</span></th>}
            </tr></thead>
            <tbody>{d?.rows.map((r: any) => {
              const to = href?.(r);
              return <tr key={r.id} className="border-b border-line last:border-0 hover:bg-raised">
                {bulk && <td className="pl-3"><input type="checkbox" aria-label={`Select ${r.code ?? r.name ?? 'row'}`} className="accent-(--accent)" checked={picked.has(r.id)} onChange={() => setPicked((s) => { const n = new Set(s); if (!n.delete(r.id)) n.add(r.id); return n; })} /></td>}
                {cols.map((c, i) => { const inner = cells[c.key]?.(r) ?? <Cell v={r[c.key]} type={c.type} />; return <td key={c.key} className={`td ${RIGHT.has(c.type) ? 'text-right tabular-nums' : ''}`}>{i === 0 && to ? <Link href={to} className="font-medium text-accent hover:underline">{inner}</Link> : i === 0 && row ? <button className="text-left font-medium text-accent hover:underline" onClick={() => row(r)}>{inner}</button> : inner}</td>; })}
                {actions && <td className="whitespace-nowrap px-3 py-1 text-right">{actions(r)}</td>}
              </tr>;
            })}</tbody>
          </table>
          {!d && <p className="p-6 text-muted">Loading…</p>}
          {d && !d.rows.length && <div className="p-8 text-center text-muted">{filtered ? 'Nothing matches these filters.' : empty ?? 'Nothing here yet.'}</div>}
        </div>
      )}
      <div className="flex flex-wrap items-center justify-between gap-2 border-t border-line px-3 py-2 text-sm text-muted">
        <span className="tabular-nums">{d ? `${fmt.int(d.total ? (d.page - 1) * d.page_size + 1 : 0)}–${fmt.int(Math.min(d.page * d.page_size, d.total))} of ${fmt.int(d.total)}` : ' '}</span>
        <div className="flex items-center gap-2">
          <label className="flex items-center gap-1.5">Rows<select className="field h-8 w-auto" value={size} onChange={(e) => { const n = Number(e.target.value); setSize(n); setPage(1); save(shown, n); }}>{[25, 50, 100, 200].map((n) => <option key={n}>{n}</option>)}</select></label>
          <Button className="h-8 px-2" aria-label="Previous page" disabled={page <= 1} onClick={() => setPage(page - 1)}><ChevronLeft size={16} /></Button>
          <span className="tabular-nums">{page} / {pages}</span>
          <Button className="h-8 px-2" aria-label="Next page" disabled={page >= pages} onClick={() => setPage(page + 1)}><ChevronRight size={16} /></Button>
        </div>
      </div>
    </div>
  );
}
