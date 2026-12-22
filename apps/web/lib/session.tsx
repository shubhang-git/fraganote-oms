'use client';
import { useRouter } from 'next/navigation';
import { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react';
import { api, onSignedOut, setCompany } from './api';

export type Warehouse = { id: string; code: string; name: string; active: boolean };
export type Me = {
  user: { id: string; name: string; email: string; super: boolean; mfa_enabled: boolean };
  todo: 'password' | 'mfa' | null;
  companies: { id: string; code: string; name: string; logo_file_id: string | null }[];
  company_id: string | null; warehouses: Warehouse[]; permissions: '*' | Record<string, 'ALL' | string[]>; prefs: Record<string, any>;
};
type Session = {
  me: Me; can: (perm: string) => boolean; canIn: (perm: string, warehouse: string) => boolean;
  warehouse: string; setWarehouse: (id: string) => void; switchCompany: (id: string) => void; refresh: () => Promise<void>; setPref: (key: string, value: any) => void;
};
const Context = createContext<Session | null>(null);
export const useSession = () => useContext(Context)!;

const store = {
  get(k: string) { try { return localStorage.getItem(k) ?? ''; } catch { return ''; } },
  set(k: string, v: string) { try { localStorage.setItem(k, v); } catch { /* private window */ } },
};

export function SessionProvider({ children, fallback }: { children: React.ReactNode; fallback: (error?: string) => React.ReactNode }) {
  const [me, setMe] = useState<Me | null>(null);
  const [error, setError] = useState<string>();
  const [warehouse, setWh] = useState('');
  const router = useRouter();

  const load = useCallback(async (companyId?: string) => {
    onSignedOut.run = () => router.replace('/login');
    try {
      setCompany(companyId ?? store.get('company'));
      let m = await api.get<Me>('/auth/me');
      if (!m.company_id && m.companies.length) {
        setCompany(m.companies[0].id);
        m = await api.get<Me>('/auth/me');
      }
      if (m.company_id) store.set('company', m.company_id);
      const w = store.get('warehouse');
      setWh(m.warehouses.some((x) => x.id === w) ? w : '');
      setError(undefined);
      setMe(m);
    } catch (e: any) {
      if (e.status !== 401) setError(e.message);
    }
  }, [router]);
  useEffect(() => { load(); }, [load]);

  const value = useMemo<Session | null>(() => me && {
    me, warehouse,
    can: (p) => me.permissions === '*' || p in me.permissions,
    canIn: (p, w) => me.permissions === '*' || me.permissions[p] === 'ALL' || !!me.permissions[p]?.includes(w),
    setWarehouse: (id) => { store.set('warehouse', id); setWh(id); },
    switchCompany: (id) => { store.set('warehouse', ''); load(id).then(() => router.push('/')); },
    refresh: () => load(me.company_id ?? undefined),
    setPref: (key, v) => { me.prefs[key] = v; api.post('/auth/prefs', { key, value: v }).catch(() => {}); },
  }, [me, warehouse, load, router]);
  return value ? <Context value={value}>{children}</Context> : <>{fallback(error)}</>;
}
