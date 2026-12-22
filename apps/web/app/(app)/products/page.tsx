'use client';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { FormModal } from '@/components/form';
import { type Field } from '@/components/form';
import { PRODUCT_FIELDS, SKU_FIELDS, SKU_NEW, tidySku } from '@/components/product-fields';
import { Table } from '@/components/table';
import { Button, LinkButton, Page, Tabs, useAction } from '@/components/ui';
import { api } from '@/lib/api';
import { useSession } from '@/lib/session';

function Skus({ version }: { version: number }) {
  const { can } = useSession(), { busy, run } = useAction(), [n, setN] = useState(0);
  return <Table id="skus" path="/skus" module="product" version={version + n} href={(r) => `/products/${r.id}`} empty="No SKUs yet. Import a sheet or add a product."
    choices={[{ key: 'status', label: 'Status', options: ['ACTIVE', 'INACTIVE', 'DISCONTINUED'] }, { key: 'kind', label: 'Type', options: ['SIMPLE', 'BUNDLE', 'COMBO', 'MULTIPACK', 'VIRTUAL'] }, { key: 'stock_class', label: 'Class', options: ['GOODS', 'FREEBIE', 'PACKAGING', 'CONSUMABLE'] }]}
    cells={{ code: (r) => <span className="flex items-center gap-2">{r.image_id ? <img src={`/api/v1/files/${r.image_id}`} alt="" loading="lazy" className="size-7 rounded-sm object-cover" /> : <span className="size-7 rounded-sm bg-raised ring-1 ring-inset ring-line" />}<span className="code whitespace-nowrap">{r.code}</span></span> }}
    bulk={can('product.edit') ? (ids, clear) => (['ACTIVE', 'INACTIVE', 'DISCONTINUED'] as const).map((status) => <Button key={status} busy={busy} className="h-8" onClick={() => run(async () => { await api.post('/skus/status', { ids, status }); clear(); setN((x) => x + 1); }, 'SKUs updated')}>Mark {status.toLowerCase()}</Button>) : undefined} />;
}
const CATEGORY: Field[] = [{ key: 'name', label: 'Name', required: true }, { key: 'parent_id', label: 'Inside', type: 'select', from: ['/categories', 'path'], hint: 'Leave empty for a top-level category' }, { key: 'active', label: 'Active', type: 'bool' }];

export default function Products() {
  const { can } = useSession(), router = useRouter();
  const [open, setOpen] = useState<{ kind: 'new' | 'product' | 'category'; row?: any } | null>(null), [n, setN] = useState(0);
  const close = () => setOpen(null), done = () => { close(); setN((x) => x + 1); };
  return <Page title="Products" actions={<>{can('product.import') && <LinkButton href="/inventory/import?tab=skus">Import</LinkButton>}{can('product.create') && <Button onClick={() => setOpen({ kind: 'category' })}>Add category</Button>}{can('product.create') && <Button kind="main" onClick={() => setOpen({ kind: 'new' })}>Add product</Button>}</>}>
    <Tabs tabs={[
      { key: 'skus', label: 'SKUs', body: () => <Skus version={n} /> },
      { key: 'products', label: 'Products', body: () => <Table id="products" path="/products" module="product" version={n} row={can('product.edit') ? (row) => setOpen({ kind: 'product', row }) : undefined} choices={[{ key: 'status', label: 'Status', options: ['ACTIVE', 'INACTIVE'] }]} /> },
      { key: 'categories', label: 'Categories', body: () => <Table id="categories" path="/categories" module="product" version={n} row={can('product.edit') ? (row) => setOpen({ kind: 'category', row }) : undefined} /> },
    ]} />
    {open?.kind === 'new' && <FormModal wide title="Add product" intro="This creates the product and its first SKU. Add more sizes from the SKU page." onClose={close} fields={[...PRODUCT_FIELDS, ...SKU_FIELDS]} initial={{ ...SKU_NEW, gst_bp: 1800 }} action="Create product"
      submit={async (v) => { const { name, category_id, brand_id, description, hsn, gst_bp, ...sku } = v; const r = await api.post('/products', { name, category_id, brand_id, description, hsn, gst_bp, sku: tidySku(sku) }); router.push(`/products/${r.sku.id}`); }} />}
    {open?.kind === 'product' && <FormModal wide title={open.row.name} onClose={close} initial={open.row} done="Product saved" fields={[...PRODUCT_FIELDS, { key: 'status', label: 'Status', type: 'select', required: true, options: [{ value: 'ACTIVE', label: 'Active' }, { value: 'INACTIVE', label: 'Inactive' }] }]} submit={async (v) => { await api.patch(`/products/${open.row.id}`, v); done(); }} />}
    {open?.kind === 'category' && <FormModal title={open.row ? open.row.name : 'Add category'} onClose={close} initial={open.row ?? { active: true }} fields={CATEGORY} done="Category saved" submit={async (v) => { await (open.row ? api.patch(`/categories/${open.row.id}`, v) : api.post('/categories', v)); done(); }} />}
  </Page>;
}
