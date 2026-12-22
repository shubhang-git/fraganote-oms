'use client';
import { useEffect, useId, useRef, useState } from 'react';
import { api, ApiError, useApi } from '@/lib/api';
import { Button, Modal, Notice, useTell } from './ui';

type Option = { value: string; label: string };
export type Field = {
  key: string; label: string; hint?: string; required?: boolean; wide?: boolean; disabled?: boolean; show?: (v: any) => boolean; placeholder?: string;
  type?: 'text' | 'textarea' | 'email' | 'password' | 'number' | 'money' | 'percent' | 'bool' | 'date' | 'time' | 'select' | 'days' | 'checks' | 'find';
  options?: Option[];
  /** Load choices from a list endpoint: path, then the columns used as the label. */
  from?: [path: string, ...label: string[]];
  /** For `find`: text shown for the current value. */
  text?: string;
  auto?: string;
};
export const opts = (...v: string[]): Option[] => v.map((x) => ({ value: x, label: x[0] + x.slice(1).toLowerCase().replaceAll('_', ' ') }));
const labelOf = (row: any, keys: string[]) => keys.map((k) => row[k]).filter(Boolean).join(' · ');
const joinQ = (p: string, q: string) => p + (p.includes('?') ? '&' : '?') + q;

/** Type-to-search picker. A barcode scanner types and presses Enter, which selects the exact match. */
export function Find({ from, value, text, onPick, disabled, placeholder, id, autoFocus }: { from: [string, ...string[]]; value?: string | null; text?: string; onPick: (row: any | null) => void; disabled?: boolean; placeholder?: string; id?: string; autoFocus?: boolean }) {
  const [term, setTerm] = useState<string | null>(null);
  const [shown, setShown] = useState(text ?? '');
  const [rows, setRows] = useState<any[]>([]);
  const [at, setAt] = useState(0);
  const [none, setNone] = useState(false);
  const seq = useRef(0), list = useId();
  const search = async (q: string) => {
    const n = ++seq.current;
    const r = await api.get(joinQ(from[0], `q=${encodeURIComponent(q)}&page_size=12`)).catch(() => ({ rows: [] }));
    if (n !== seq.current) return null;
    setRows(r.rows);
    setAt(0);
    setNone(!r.rows.length);
    return r.rows as any[];
  };
  useEffect(() => {
    if (term === null) return;
    const t = setTimeout(() => search(term), 180);
    return () => clearTimeout(t);
  }, [term]); // eslint-disable-line react-hooks/exhaustive-deps
  const pick = (r: any) => { seq.current++; setShown(labelOf(r, from.slice(1))); setTerm(null); setRows([]); setNone(false); onPick(r); };
  return (
    <div className="relative">
      <input id={id} role="combobox" aria-expanded={rows.length > 0} aria-controls={list} autoComplete="off" autoFocus={autoFocus} disabled={disabled} className="field" placeholder={placeholder ?? 'Type or scan to search'}
        value={term ?? (value ? shown || text || '' : '')} onFocus={(e) => e.target.select()} onClick={() => term === null && search('')} onChange={(e) => { setTerm(e.target.value); if (!e.target.value) onPick(null); }}
        onBlur={() => setTimeout(() => { setTerm(null); setRows([]); setNone(false); }, 150)}
        onKeyDown={async (e) => {
          if (e.key === 'ArrowDown') { e.preventDefault(); setAt((i) => Math.min(i + 1, rows.length - 1)); }
          if (e.key === 'ArrowUp') { e.preventDefault(); setAt((i) => Math.max(i - 1, 0)); }
          if (e.key === 'Enter') {
            e.preventDefault();
            if (term === null) return;
            const found = await search(term), code = term.trim().toUpperCase();
            const hit = found?.find((r) => [r.code, r.barcode, r.ean].some((x) => x?.toUpperCase() === code)) ?? found?.[at];
            if (hit) pick(hit);
          }
        }} />
      {(rows.length > 0 || none) && <ul id={list} role="listbox" className="absolute z-30 mt-1 max-h-64 w-full min-w-64 overflow-y-auto rounded border border-line-strong bg-surface py-1 shadow-lg">
        {none && <li className="px-3 py-1.5 text-muted">Nothing found</li>}
        {rows.map((r, i) => <li key={r.id} role="option" aria-selected={i === at} onMouseDown={(e) => { e.preventDefault(); pick(r); (document.activeElement as HTMLElement)?.blur(); }} className={`cursor-pointer px-3 py-1.5 ${i === at ? 'bg-accent-soft' : 'hover:bg-raised'}`}>{labelOf(r, from.slice(1))}</li>)}
      </ul>}
    </div>
  );
}

function Control({ f, v, set, id, bad }: { f: Field; v: any; set: (x: any) => void; id: string; bad?: boolean }) {
  const remote = useApi(f.from && f.type !== 'find' ? joinQ(f.from[0], 'page_size=500') : null);
  const options = f.options ?? remote.data?.rows.map((r: any) => ({ value: r.id, label: labelOf(r, f.from!.slice(1)) })) ?? [];
  const p = { id, disabled: f.disabled, required: f.required, placeholder: f.placeholder, 'aria-invalid': bad || undefined, className: `field ${bad ? 'border-bad' : ''}` };
  switch (f.type) {
    case 'textarea': return <textarea {...p} rows={3} value={v ?? ''} onChange={(e) => set(e.target.value)} />;
    case 'bool': return <label className="flex h-9 items-center gap-2"><input id={id} type="checkbox" className="size-4 accent-(--accent)" disabled={f.disabled} checked={!!v} onChange={(e) => set(e.target.checked)} />{f.placeholder ?? 'Yes'}</label>;
    case 'find': return <Find from={f.from!} value={v} text={f.text} onPick={(r) => set(r?.id ?? null)} disabled={f.disabled} placeholder={f.placeholder} id={id} />;
    case 'select': return <select {...p} value={v ?? ''} onChange={(e) => set(e.target.value || null)}>{(!f.required || !v) && <option value="">{f.required ? 'Choose…' : 'None'}</option>}{options.map((o: Option) => <option key={o.value} value={o.value}>{o.label}</option>)}</select>;
    case 'days': case 'checks': {
      const list = f.type === 'days' ? ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'].map((label, i) => ({ value: (i + 1) % 7 as any, label })) : options;
      const on: any[] = v ?? [];
      return <div role="group" aria-label={f.label} className="flex flex-wrap gap-1.5">{list.map((o: any) => <label key={o.value} className={`cursor-pointer rounded border px-2.5 py-1 has-focus-visible:outline-2 ${on.includes(o.value) ? 'border-accent bg-accent-soft text-accent' : 'border-line-strong'}`}><input type="checkbox" className="sr-only" checked={on.includes(o.value)} onChange={() => set(on.includes(o.value) ? on.filter((x) => x !== o.value) : [...on, o.value])} />{o.label}</label>)}</div>;
    }
    // Stored in paise and basis points, typed in rupees and percent.
    case 'money': case 'percent': return <input {...p} type="number" min={0} step="0.01" inputMode="decimal" defaultValue={v == null ? '' : v / 100} onChange={(e) => set(e.target.value === '' ? 0 : Math.round(Number(e.target.value) * 100))} />;
    case 'number': return <input {...p} type="number" step={1} inputMode="numeric" value={v ?? ''} onChange={(e) => set(e.target.value === '' ? null : Number(e.target.value))} />;
    default: return <input {...p} type={f.type ?? 'text'} autoComplete={f.auto ?? 'off'} value={(f.type === 'date' ? v?.slice(0, 10) : v) ?? ''} onChange={(e) => set(e.target.value)} />;
  }
}

export function Form({ fields, initial, submit, action = 'Save', onCancel, done, children, resetAfter }: {
  fields: Field[]; initial?: any; submit: (v: any) => Promise<any>; action?: string; onCancel?: () => void; done?: string; children?: (v: any, set: (patch: any) => void) => React.ReactNode; resetAfter?: boolean;
}) {
  const [v, setV] = useState<any>(() => ({ ...initial }));
  const [err, setErr] = useState<ApiError | null>(null);
  const [busy, setBusy] = useState(false);
  const [round, setRound] = useState(0);
  const base = useId(), { say } = useTell();
  const set = (patch: any) => setV((s: any) => ({ ...s, ...patch }));
  const problem = (k: string) => Array.isArray(err?.details) ? err.details.find((d: any) => d.field === k)?.message : null;
  const shown = fields.filter((f) => !f.show || f.show(v));
  const stray = err && !shown.some((f) => problem(f.key));
  return (
    <form key={round} noValidate className="grid gap-x-4 gap-y-3 sm:grid-cols-2" onSubmit={async (e) => {
      e.preventDefault();
      if (busy) return;
      const gap = shown.filter((f) => f.required && (v[f.key] == null || v[f.key] === ''));
      if (gap.length) return setErr(new ApiError(400, 'INVALID', 'Fill in the highlighted fields', gap.map((f) => ({ field: f.key, message: 'is required' }))));
      setBusy(true);
      setErr(null);
      try {
        await submit(v);
        if (done) say(done);
        if (resetAfter) { setV({ ...initial }); setRound((n) => n + 1); }
      } catch (x) {
        if (!(x instanceof ApiError)) throw x;
        setErr(x);
      } finally {
        setBusy(false);
      }
    }}>
      {shown.map((f) => {
        const id = `${base}-${f.key}`, bad = problem(f.key);
        return <div key={f.key} className={f.wide || f.type === 'textarea' ? 'sm:col-span-2' : ''}>
          <label htmlFor={id} className="mb-1 block text-sm font-medium">{f.label}{f.required && <span className="text-bad" aria-hidden> *</span>}</label>
          <Control f={f} v={v[f.key]} set={(x) => set({ [f.key]: x })} id={id} bad={!!bad} />
          {bad ? <p className="mt-1 text-sm text-bad">{f.label} {bad}</p> : f.hint && <p className="mt-1 text-xs text-muted">{f.hint}</p>}
        </div>;
      })}
      {children && <div className="sm:col-span-2">{children(v, set)}</div>}
      {stray && <div className="sm:col-span-2"><Notice tone="bad">{err.message}</Notice></div>}
      <div className="flex justify-end gap-2 sm:col-span-2">{onCancel && <Button onClick={onCancel}>Cancel</Button>}<Button type="submit" kind="main" busy={busy}>{action}</Button></div>
    </form>
  );
}
export const FormModal = ({ title, onClose, wide, intro, ...p }: Parameters<typeof Form>[0] & { title: string; onClose: () => void; wide?: boolean; intro?: React.ReactNode }) =>
  <Modal title={title} onClose={onClose} wide={wide}>{intro && <p className="mb-3 text-muted">{intro}</p>}<Form {...p} onCancel={onClose} /></Modal>;
