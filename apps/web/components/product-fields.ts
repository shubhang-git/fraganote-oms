import { type Field, opts } from './form';

export const PRODUCT_FIELDS: Field[] = [
  { key: 'name', label: 'Product name', required: true, wide: true },
  { key: 'category_id', label: 'Category', type: 'select', from: ['/categories', 'path'] }, { key: 'brand_id', label: 'Brand', type: 'select', from: ['/company/brands?f.active=true', 'name'] },
  { key: 'hsn', label: 'HSN code', hint: '4, 6 or 8 digits. Perfumes are 3303' }, { key: 'gst_bp', label: 'GST %', type: 'percent', required: true },
  { key: 'description', label: 'Description', type: 'textarea' },
];
const simple = (v: any) => v.kind === 'SIMPLE';
export const SKU_FIELDS: Field[] = [
  { key: 'code', label: 'SKU code', required: true }, { key: 'variant', label: 'Variant', placeholder: 'For example 50 ml' },
  { key: 'kind', label: 'Type', type: 'select', required: true, options: opts('SIMPLE', 'BUNDLE', 'COMBO', 'MULTIPACK', 'VIRTUAL'), hint: 'All types except Simple are recipes: their stock comes from components' },
  { key: 'stock_class', label: 'Class', type: 'select', required: true, options: opts('GOODS', 'FREEBIE', 'PACKAGING', 'CONSUMABLE') },
  { key: 'tracking', label: 'Track by', type: 'select', required: true, options: [{ value: 'NONE', label: 'Quantity only' }, { value: 'BATCH', label: 'Batch number' }, { value: 'SERIAL', label: 'Serial number' }], show: simple, hint: 'Cannot change after the first stock entry' },
  { key: 'has_expiry', label: 'Expiry date', type: 'bool', placeholder: 'Every batch must have one', show: (v) => simple(v) && v.tracking === 'BATCH' },
  { key: 'barcode', label: 'Barcode' }, { key: 'ean', label: 'EAN / UPC' },
  { key: 'mrp_paise', label: 'MRP (₹)', type: 'money' }, { key: 'price_paise', label: 'Selling price (₹)', type: 'money' }, { key: 'cost_paise', label: 'Purchase price (₹)', type: 'money', hint: 'Used to value stock' },
  { key: 'weight_g', label: 'Weight (g)', type: 'number' }, { key: 'length_mm', label: 'Length (mm)', type: 'number' }, { key: 'width_mm', label: 'Width (mm)', type: 'number' }, { key: 'height_mm', label: 'Height (mm)', type: 'number' },
];
export const SKU_NEW = { kind: 'SIMPLE', stock_class: 'GOODS', tracking: 'NONE', has_expiry: false, status: 'ACTIVE', mrp_paise: null, price_paise: null, cost_paise: null };
/** Kits have no tracking of their own, so hidden fields are reset before saving. */
export const tidySku = (v: any) => ({ ...v, tracking: v.kind === 'SIMPLE' ? v.tracking : 'NONE', has_expiry: v.kind === 'SIMPLE' && v.tracking === 'BATCH' && v.has_expiry, mrp_paise: v.mrp_paise ?? 0, price_paise: v.price_paise ?? 0, cost_paise: v.cost_paise ?? 0 });
