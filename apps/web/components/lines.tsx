'use client';
import { Trash2 } from 'lucide-react';
import { useRef, useState } from 'react';
import { Find } from './form';

/** Editable item list with a scan box. Scanning a SKU already in the list adds one to it. */
export function Lines({ rows, setRows, filter = '', extra, heads = [], blank = {}, stackable = () => true }: {
  rows: any[]; setRows: (f: (r: any[]) => any[]) => void; filter?: string; heads?: string[]; extra?: (r: any, set: (patch: any) => void) => React.ReactNode; blank?: any; stackable?: (r: any) => boolean;
}) {
  const [n, setN] = useState(0), id = useRef(0);
  return <div className="grid gap-3">
    <div className="max-w-md"><Find key={n} autoFocus={n > 0} from={[`/skus?f.status=ACTIVE,DISCONTINUED${filter}`, 'code', 'product', 'variant']} placeholder="Scan a barcode or type a SKU" onPick={(s) => {
      if (!s) return;
      setRows((rs) => { const at = rs.findIndex((r) => r.sku_id === s.id && stackable(r)); return at >= 0 ? rs.map((r, i) => (i === at ? { ...r, qty: Number(r.qty || 0) + 1 } : r)) : [...rs, { ...blank, id: ++id.current, sku_id: s.id, code: s.code, product: s.product, tracking: s.tracking, has_expiry: s.has_expiry, qty: 1 }]; });
      setN((x) => x + 1);
    }} /></div>
    {rows.length > 0 && <div className="overflow-x-auto"><table className="w-full"><thead className="bg-raised"><tr>{['Item', 'Quantity', ...heads, ''].map((h, i) => <th key={i} className="th">{h}</th>)}</tr></thead><tbody>{rows.map((r) => {
      const set = (p: any) => setRows((rs) => rs.map((x) => (x.id === r.id ? { ...x, ...p } : x)));
      return <tr key={r.id} className="border-b border-line"><td className="td min-w-44"><span className="code">{r.code}</span><div className="text-sm text-muted">{r.product}</div></td><td className="td"><input aria-label={`Quantity of ${r.code}`} type="number" className="field w-24 text-right" value={r.qty} onChange={(e) => set({ qty: e.target.value })} /></td>{extra?.(r, set)}<td className="td text-right"><button type="button" aria-label={`Remove ${r.code}`} className="rounded p-1.5 text-muted hover:text-bad" onClick={() => setRows((rs) => rs.filter((x) => x.id !== r.id))}><Trash2 size={16} /></button></td></tr>;
    })}</tbody></table></div>}
  </div>;
}
