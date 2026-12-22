'use client';
import { useState } from 'react';
import { Button, Card, Notice, Page, Tabs, useAction } from '@/components/ui';
import { api, fmt, newKey } from '@/lib/api';
import { useSession } from '@/lib/session';

function Import({ path, template, help, summary }: { path: string; template: string; help: React.ReactNode; summary: (r: any) => string }) {
  const { busy, run } = useAction();
  const [file, setFile] = useState<File | null>(null), [r, setR] = useState<any>(null), [key, setKey] = useState(newKey);
  const send = (dry: boolean) => run(async () => { const f = new FormData(); f.append('file', file!); const x = await api.post(`${path}${dry ? '?dry_run=true' : ''}`, f, dry ? undefined : key); setR(x); if (x.saved) { setFile(null); setKey(newKey()); } });
  return <div className="grid items-start gap-4 xl:grid-cols-[1fr_380px]">
    <Card title="Upload"><div className="grid gap-4">
      <label className="grid cursor-pointer place-items-center rounded border-2 border-dashed border-line-strong p-8 text-center hover:bg-raised has-focus-visible:outline-2" onDragOver={(e) => e.preventDefault()} onDrop={(e) => { e.preventDefault(); setFile(e.dataTransfer.files[0] ?? null); setR(null); }}><input type="file" accept=".csv,.xlsx" className="sr-only" onChange={(e) => { setFile(e.target.files?.[0] ?? null); setR(null); e.target.value = ''; }} />{file ? <><strong>{file.name}</strong><span className="text-muted">{fmt.int(Math.ceil(file.size / 1024))} KB. Choose another file</span></> : <><strong className="text-accent">Choose a file</strong><span className="text-muted">or drop it here. Excel or CSV, up to 5,000 rows</span></>}</label>
      {file && !r && <div className="flex justify-end"><Button kind="main" busy={busy} onClick={() => send(true)}>Check the file</Button></div>}
      {r?.saved && <Notice tone="good">{summary(r)} saved.</Notice>}
      {r && !r.saved && r.error_count === 0 && <><Notice tone="good">No problems found in {fmt.int(r.rows)} rows. {summary(r)} will be saved.</Notice><div className="flex justify-end"><Button kind="main" busy={busy} onClick={() => send(false)}>Import now</Button></div></>}
      {r?.error_count > 0 && <><Notice tone="bad">{fmt.int(r.error_count)} of {fmt.int(r.rows)} rows have a problem. Nothing was saved. Fix the sheet and upload it again.</Notice><div className="max-h-96 overflow-auto"><table className="w-full"><thead className="bg-raised"><tr><th className="th">Row</th><th className="th">Problem</th></tr></thead><tbody>{r.errors.map((e: any, i: number) => <tr key={i} className="border-b border-line"><td className="td tabular-nums">{e.line}</td><td className="td">{e.message}</td></tr>)}</tbody></table></div></>}
    </div></Card>
    <Card title="How it works" actions={<Button className="h-8" onClick={() => run(() => api.download(template))}>Download template</Button>}><div className="grid gap-2 text-sm">{help}</div></Card>
  </div>;
}
const C = ({ children }: { children: string }) => <span className="code">{children}</span>;

export default function ImportPage() {
  const { can } = useSession();
  return <Page title="Import"><Tabs tabs={[
    { key: 'skus', label: 'SKUs', show: can('product.import'), body: () => <Import path="/skus/import" template="/skus/template" summary={(r) => `${fmt.int(r.created)} new and ${fmt.int(r.updated)} updated SKUs`} help={<>
      <p>Only <C>product_name</C> and <C>sku_code</C> are required. Rows with the same product name become sizes of one product.</p><p>If the SKU code exists, it is updated. Columns you leave out, or cells you leave blank, keep their current value.</p>
      <p><C>type</C> is SIMPLE, BUNDLE, COMBO, MULTIPACK or VIRTUAL. <C>tracking</C> is NONE, BATCH or SERIAL.</p><p>For kits, write <C>components</C> as <C>SKU-A x 2, SKU-B x 1</C>.</p><p>Prices are in rupees. New categories are created for you. Brands must already exist under Company.</p></>} /> },
    { key: 'stock', label: 'Opening stock', show: can('inventory.import'), body: () => <Import path="/stock/import" template="/stock/template" summary={(r) => `${fmt.int(r.units)} units`} help={<>
      <p><C>warehouse_code</C>, <C>sku_code</C> and <C>qty</C> are required. Quantities are added to what is already there.</p><p>Leave <C>bin_code</C> blank to use the SKU’s home bin.</p><p>Batch or serial-tracked SKUs need <C>batch_or_serial</C>. Dates look like <C>2027-03-31</C>.</p><p>The whole sheet posts as one stock entry, or not at all.</p></>} /> },
  ]} /></Page>;
}
