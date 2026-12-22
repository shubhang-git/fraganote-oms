type Def = { label: string; scoped?: boolean; actions: Record<string, string> };

/** Every permission that exists. New phases add modules here, and the role editor picks them up. */
export const MODULES: Record<string, Def> = {
  company: { label: 'Company profile', actions: { view: 'View', edit: 'Edit', export: 'Export' } },
  warehouse: { label: 'Warehouses', scoped: true, actions: { view: 'View', create: 'Create', edit: 'Edit', delete: 'Delete', export: 'Export' } },
  product: { label: 'Products and SKUs', actions: { view: 'View', create: 'Create', edit: 'Edit', delete: 'Delete', import: 'Import', export: 'Export' } },
  inventory: { label: 'Inventory', scoped: true, actions: { view: 'View', create: 'Inward and outward', edit: 'Adjust', move: 'Move and hold', reserve: 'Reserve and release', import: 'Import', export: 'Export', configure: 'Set min and max' } },
  transfer: { label: 'Stock transfers', scoped: true, actions: { view: 'View', create: 'Create', approve: 'Approve or cancel', dispatch: 'Dispatch', receive: 'Receive', export: 'Export' } },
  stock_count: { label: 'Stock counts', scoped: true, actions: { view: 'View', create: 'Create', edit: 'Enter counts', approve: 'Approve or reject', export: 'Export' } },
  user: { label: 'Users', actions: { view: 'View', create: 'Create', edit: 'Edit and deactivate', export: 'Export' } },
  role: { label: 'Roles', actions: { view: 'View', create: 'Create', edit: 'Edit', delete: 'Delete', export: 'Export' } },
  audit: { label: 'Audit trail', actions: { view: 'View', export: 'Export' } },
};
export const ALL_PERMISSIONS = Object.entries(MODULES).flatMap(([m, d]) => Object.keys(d.actions).map((a) => `${m}.${a}`));
const all = (...mods: string[]) => ALL_PERMISSIONS.filter((p) => mods.includes(p.split('.')[0]));
const views = ALL_PERMISSIONS.filter((p) => p.endsWith('.view') && !['user', 'role', 'audit'].includes(p.split('.')[0]));

/** Starting points created with each company. Admins can edit or delete them. */
export const ROLE_TEMPLATES: { name: string; description: string; permissions: string[] }[] = [
  { name: 'Company Admin', description: 'Everything within the company', permissions: ALL_PERMISSIONS },
  { name: 'Operations Head', description: 'All operations and approvals, no user administration', permissions: [...all('warehouse', 'product', 'inventory', 'transfer', 'stock_count'), 'company.view', 'user.view', 'audit.view'] },
  { name: 'Warehouse Manager', description: 'Runs assigned warehouses, including approvals', permissions: [...all('inventory', 'transfer', 'stock_count'), 'warehouse.view', 'warehouse.edit', 'product.view', 'product.export', 'company.view'] },
  { name: 'Inventory Manager', description: 'Products, stock and count approvals', permissions: [...all('product', 'inventory', 'stock_count'), 'transfer.view', 'transfer.create', 'transfer.receive', 'transfer.export', 'warehouse.view', 'company.view'] },
  { name: 'Inventory Executive', description: 'Day-to-day stock entries and counting', permissions: ['product.view', 'warehouse.view', 'inventory.view', 'inventory.create', 'inventory.move', 'transfer.view', 'transfer.create', 'transfer.receive', 'stock_count.view', 'stock_count.edit'] },
  { name: 'Dispatch Manager', description: 'Dispatches transfers and manages reservations', permissions: ['product.view', 'warehouse.view', 'inventory.view', 'inventory.reserve', 'inventory.export', 'transfer.view', 'transfer.create', 'transfer.approve', 'transfer.dispatch', 'transfer.export'] },
  { name: 'Dispatch Executive', description: 'Dispatches approved transfers', permissions: ['product.view', 'warehouse.view', 'inventory.view', 'transfer.view', 'transfer.dispatch'] },
  { name: 'B2B Manager', description: 'Reserves stock for B2B customers', permissions: ['product.view', 'warehouse.view', 'inventory.view', 'inventory.reserve', 'inventory.export'] },
  { name: 'B2B Executive', description: 'Sees stock for B2B customers', permissions: ['product.view', 'warehouse.view', 'inventory.view'] },
  { name: 'Finance', description: 'Stock value, exports and company details', permissions: [...views, 'company.edit', 'product.export', 'inventory.export', 'audit.view'] },
  { name: 'Customer Support', description: 'Looks up products and availability', permissions: ['product.view', 'warehouse.view', 'inventory.view'] },
  { name: 'Auditor', description: 'Sees and exports everything, changes nothing', permissions: ALL_PERMISSIONS.filter((p) => p.endsWith('.view') || p.endsWith('.export')) },
  { name: 'Vendor', description: 'No access until vendor screens arrive in Phase 3', permissions: [] },
];
