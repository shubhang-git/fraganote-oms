import type { Field } from './form';

export const WAREHOUSE_FIELDS: Field[] = [
  { key: 'name', label: 'Name', required: true, placeholder: 'Delhi Warehouse' }, { key: 'code', label: 'Code', required: true, placeholder: 'DEL', hint: 'Used on documents and in import sheets' },
  { key: 'line1', label: 'Address', required: true, wide: true }, { key: 'line2', label: 'Address line 2', wide: true }, { key: 'city', label: 'City', required: true }, { key: 'state', label: 'State', required: true },
  { key: 'pincode', label: 'PIN code', required: true }, { key: 'gstin', label: 'GSTIN', hint: 'Registration for this state' }, { key: 'phone', label: 'Phone' }, { key: 'email', label: 'Email', type: 'email' },
  { key: 'manager_id', label: 'Manager', type: 'select', from: ['/users?f.active=true', 'name', 'email'] }, { key: 'capacity_units', label: 'Capacity (units)', type: 'number' },
  { key: 'opens_at', label: 'Opens', type: 'time', required: true }, { key: 'closes_at', label: 'Closes', type: 'time', required: true }, { key: 'working_days', label: 'Working days', type: 'days', wide: true }, { key: 'active', label: 'Active', type: 'bool' },
];
