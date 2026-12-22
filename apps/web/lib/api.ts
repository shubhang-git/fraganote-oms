'use client';
import { useCallback, useEffect, useState } from 'react';

export class ApiError extends Error {
  constructor(readonly status: number, readonly code: string, message: string, readonly details?: any) {
    super(message);
  }
}
let company = '';
export const setCompany = (id: string) => { company = id; };
/** Set by the shell. Sends people back to sign-in when their session ends. */
export const onSignedOut = { run: () => {} };

export async function request(method: string, path: string, data?: unknown, key?: string): Promise<Response> {
  const form = data instanceof FormData;
  let r: Response;
  try {
    r = await fetch(`/api/v1${path}`, {
      method, body: data === undefined ? undefined : form ? data : JSON.stringify(data),
      headers: { 'x-requested-with': 'oms', ...(company && { 'x-company-id': company }), ...(!form && data !== undefined && { 'content-type': 'application/json' }), ...(key && { 'idempotency-key': key }) },
    });
  } catch {
    throw new ApiError(0, 'OFFLINE', 'Cannot reach the server. Check your connection and try again');
  }
  if (r.ok) return r;
  const e = await r.json().catch(() => null);
  if (r.status === 401 && e?.code === 'SIGNED_OUT') onSignedOut.run();
  throw new ApiError(r.status, e?.code ?? 'ERROR', e?.message ?? 'The server is not responding. Try again in a moment', e?.details);
}
export const api = {
  get: <T = any>(p: string): Promise<T> => request('GET', p).then((r) => r.json()),
  post: <T = any>(p: string, d: unknown = {}, key?: string): Promise<T> => request('POST', p, d, key).then((r) => r.json()),
  patch: <T = any>(p: string, d: unknown): Promise<T> => request('PATCH', p, d).then((r) => r.json()),
  put: <T = any>(p: string, d: unknown): Promise<T> => request('PUT', p, d).then((r) => r.json()),
  del: <T = any>(p: string): Promise<T> => request('DELETE', p).then((r) => r.json()),
  async download(p: string) {
    const r = await request('GET', p);
    const name = r.headers.get('content-disposition')?.match(/filename="(.+)"/)?.[1] ?? 'export';
    const a = Object.assign(document.createElement('a'), { href: URL.createObjectURL(await r.blob()), download: name });
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 10000);
  },
};

export function useApi<T = any>(path: string | null) {
  const [state, set] = useState<{ path: string | null; data?: T; error?: ApiError }>({ path: null });
  const [n, setN] = useState(0);
  useEffect(() => {
    if (!path) return;
    let live = true;
    api.get<T>(path).then((data) => live && set({ path, data }), (error) => live && set((s) => ({ path, data: s.path === path ? s.data : undefined, error })));
    return () => { live = false; };
  }, [path, n]);
  const fresh = state.path === path;
  return { data: fresh ? state.data : undefined, error: fresh ? state.error : undefined, last: state.data, loading: !!path && !fresh, reload: useCallback(() => setN((x) => x + 1), []) };
}

// Formatting ---------------------------------------------------------------
const inr = new Intl.NumberFormat('en-IN', { style: 'currency', currency: 'INR' });
const inr0 = new Intl.NumberFormat('en-IN', { style: 'currency', currency: 'INR', maximumFractionDigits: 0 });
const num = new Intl.NumberFormat('en-IN');
export const fmt = {
  int: (v: number | null | undefined) => (v == null ? '–' : num.format(v)),
  money: (p: number | null | undefined) => (p == null ? '–' : inr.format(p / 100)),
  rupees: (p: number) => inr0.format(p / 100),
  percent: (bp: number | null | undefined) => (bp == null ? '–' : `${num.format(bp / 100)}%`),
  date: (v?: string | null) => (v ? new Date(`${v.slice(0, 10)}T12:00:00Z`).toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric', timeZone: 'UTC' }) : '–'),
  time: (v?: string | null) => (v ? new Date(v).toLocaleString('en-IN', { day: '2-digit', month: 'short', year: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false, timeZone: 'Asia/Kolkata' }) : '–'),
  words: (v?: string | null) => {
    if (!v) return '–';
    const keep: Record<string, string> = { QC_PENDING: 'QC pending', B2B: 'B2B', API: 'API', QC: 'QC', WOOCOMMERCE: 'WooCommerce', MFA_ENABLED: 'Two-step on', MFA_DISABLED: 'Two-step off' };
    return keep[v] ?? v[0] + v.slice(1).toLowerCase().replaceAll('_', ' ');
  },
};
export const newKey = () => crypto.randomUUID();
