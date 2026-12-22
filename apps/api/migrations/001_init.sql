-- Organisation -------------------------------------------------------------
CREATE TABLE companies (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  code text NOT NULL UNIQUE,
  legal_name text NOT NULL,
  trade_name text,
  logo_file_id uuid,
  gstin text, pan text, cin text, email text, phone text, website text,
  fy_start_month int NOT NULL DEFAULT 4 CHECK (fy_start_month BETWEEN 1 AND 12),
  currency text NOT NULL DEFAULT 'INR',
  timezone text NOT NULL DEFAULT 'Asia/Kolkata',
  prices_include_tax boolean NOT NULL DEFAULT true,
  default_gst_bp int NOT NULL DEFAULT 1800,
  self_approval boolean NOT NULL DEFAULT false,
  active boolean NOT NULL DEFAULT true,
  created_at timestamptz(3) NOT NULL DEFAULT now(),
  updated_at timestamptz(3) NOT NULL DEFAULT now()
);

CREATE TABLE company_addresses (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES companies,
  kind text NOT NULL CHECK (kind IN ('REGISTERED','BILLING','SHIPPING','BRANCH')),
  label text NOT NULL,
  line1 text NOT NULL, line2 text, city text NOT NULL, state text NOT NULL, pincode text NOT NULL,
  gstin text, contact_name text, phone text, email text,
  is_default boolean NOT NULL DEFAULT false,
  deleted_at timestamptz(3),
  created_at timestamptz(3) NOT NULL DEFAULT now()
);

CREATE TABLE brands (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES companies,
  code text NOT NULL, name text NOT NULL,
  logo_file_id uuid,
  active boolean NOT NULL DEFAULT true,
  created_at timestamptz(3) NOT NULL DEFAULT now(),
  UNIQUE (company_id, code)
);

CREATE TABLE channels (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES companies,
  brand_id uuid REFERENCES brands,
  code text NOT NULL, name text NOT NULL,
  kind text NOT NULL,
  active boolean NOT NULL DEFAULT true,
  created_at timestamptz(3) NOT NULL DEFAULT now(),
  UNIQUE (company_id, code)
);

CREATE TABLE tax_rates (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES companies,
  name text NOT NULL,
  rate_bp int NOT NULL CHECK (rate_bp BETWEEN 0 AND 10000),
  active boolean NOT NULL DEFAULT true,
  UNIQUE (company_id, rate_bp)
);

CREATE TABLE number_series (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES companies,
  doc_type text NOT NULL,
  prefix text NOT NULL,
  include_fy boolean NOT NULL DEFAULT true,
  padding int NOT NULL DEFAULT 5 CHECK (padding BETWEEN 1 AND 10),
  next_no int NOT NULL DEFAULT 1 CHECK (next_no > 0),
  current_fy text,
  UNIQUE (company_id, doc_type)
);

-- People and access --------------------------------------------------------
CREATE TABLE users (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  email text NOT NULL,
  name text NOT NULL,
  phone text,
  password_hash text NOT NULL,
  is_super_admin boolean NOT NULL DEFAULT false,
  active boolean NOT NULL DEFAULT true,
  must_change_password boolean NOT NULL DEFAULT true,
  password_changed_at timestamptz(3) NOT NULL DEFAULT now(),
  mfa_enabled boolean NOT NULL DEFAULT false,
  mfa_secret text,
  mfa_last_step int NOT NULL DEFAULT 0,
  failed_logins int NOT NULL DEFAULT 0,
  locked_until timestamptz(3),
  last_login_at timestamptz(3),
  created_at timestamptz(3) NOT NULL DEFAULT now(),
  updated_at timestamptz(3) NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX users_email_key ON users (lower(email));

CREATE TABLE password_history (
  id bigserial PRIMARY KEY,
  user_id uuid NOT NULL REFERENCES users,
  password_hash text NOT NULL,
  created_at timestamptz(3) NOT NULL DEFAULT now()
);

CREATE TABLE sessions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES users,
  token_hash text NOT NULL UNIQUE,
  ip text, user_agent text,
  created_at timestamptz(3) NOT NULL DEFAULT now(),
  last_used_at timestamptz(3) NOT NULL DEFAULT now(),
  expires_at timestamptz(3) NOT NULL,
  revoked_at timestamptz(3)
);
CREATE INDEX sessions_user ON sessions (user_id) WHERE revoked_at IS NULL;

CREATE TABLE login_events (
  id bigserial PRIMARY KEY,
  user_id uuid REFERENCES users,
  email text NOT NULL,
  success boolean NOT NULL,
  reason text NOT NULL,
  ip text, user_agent text,
  at timestamptz(3) NOT NULL DEFAULT now()
);

CREATE TABLE company_users (
  company_id uuid NOT NULL REFERENCES companies,
  user_id uuid NOT NULL REFERENCES users,
  department text, employee_code text,
  active boolean NOT NULL DEFAULT true,
  created_at timestamptz(3) NOT NULL DEFAULT now(),
  PRIMARY KEY (company_id, user_id)
);

CREATE TABLE roles (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES companies,
  name text NOT NULL,
  description text,
  permissions text[] NOT NULL DEFAULT '{}',
  created_at timestamptz(3) NOT NULL DEFAULT now(),
  UNIQUE (company_id, name)
);

CREATE TABLE role_assignments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL,
  user_id uuid NOT NULL,
  role_id uuid NOT NULL REFERENCES roles,
  all_warehouses boolean NOT NULL DEFAULT false,
  warehouse_ids uuid[] NOT NULL DEFAULT '{}',
  created_at timestamptz(3) NOT NULL DEFAULT now(),
  UNIQUE (user_id, role_id),
  FOREIGN KEY (company_id, user_id) REFERENCES company_users
);

CREATE TABLE user_prefs (
  user_id uuid NOT NULL REFERENCES users,
  key text NOT NULL,
  value jsonb NOT NULL,
  PRIMARY KEY (user_id, key)
);

CREATE TABLE system_settings (
  key text PRIMARY KEY,
  value jsonb NOT NULL,
  updated_at timestamptz(3) NOT NULL DEFAULT now()
);

CREATE TABLE audit_logs (
  id bigserial PRIMARY KEY,
  company_id uuid REFERENCES companies,
  user_id uuid REFERENCES users,
  user_name text,
  action text NOT NULL,
  entity text NOT NULL,
  entity_id text,
  label text,
  before jsonb, after jsonb,
  ip text,
  at timestamptz(3) NOT NULL DEFAULT now()
);
CREATE INDEX audit_company_at ON audit_logs (company_id, at DESC);

CREATE TABLE files (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES companies,
  storage_key text NOT NULL, name text NOT NULL, mime text NOT NULL,
  size int NOT NULL, sha256 text NOT NULL,
  owner_type text NOT NULL, owner_id uuid,
  created_by uuid REFERENCES users,
  created_at timestamptz(3) NOT NULL DEFAULT now(),
  deleted_at timestamptz(3)
);
CREATE INDEX files_owner ON files (owner_type, owner_id) WHERE deleted_at IS NULL;

-- Warehouses ---------------------------------------------------------------
CREATE TABLE warehouses (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES companies,
  code text NOT NULL, name text NOT NULL,
  line1 text NOT NULL, line2 text, city text NOT NULL, state text NOT NULL, pincode text NOT NULL,
  gstin text, phone text, email text,
  manager_id uuid REFERENCES users,
  opens_at text NOT NULL DEFAULT '09:00', closes_at text NOT NULL DEFAULT '18:00',
  working_days int[] NOT NULL DEFAULT '{1,2,3,4,5,6}',
  capacity_units int CHECK (capacity_units >= 0),
  active boolean NOT NULL DEFAULT true,
  deleted_at timestamptz(3),
  created_at timestamptz(3) NOT NULL DEFAULT now(),
  updated_at timestamptz(3) NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX warehouses_code ON warehouses (company_id, code) WHERE deleted_at IS NULL;

CREATE TABLE warehouse_holidays (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  warehouse_id uuid NOT NULL REFERENCES warehouses,
  date date NOT NULL, name text NOT NULL,
  UNIQUE (warehouse_id, date)
);

CREATE TABLE zones (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  warehouse_id uuid NOT NULL REFERENCES warehouses,
  code text NOT NULL, name text NOT NULL,
  kind text NOT NULL CHECK (kind IN ('STORAGE','RECEIVING','QC','PACKING','DISPATCH','RETURNS','DAMAGED')),
  active boolean NOT NULL DEFAULT true,
  UNIQUE (warehouse_id, code)
);

CREATE TABLE bins (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  warehouse_id uuid NOT NULL REFERENCES warehouses,
  zone_id uuid NOT NULL REFERENCES zones,
  code text NOT NULL, rack text, shelf text,
  capacity_units int CHECK (capacity_units >= 0),
  pick_seq int NOT NULL DEFAULT 0,
  is_default boolean NOT NULL DEFAULT false,
  active boolean NOT NULL DEFAULT true,
  UNIQUE (warehouse_id, code),
  UNIQUE (id, warehouse_id)
);
CREATE UNIQUE INDEX bins_one_default ON bins (warehouse_id) WHERE is_default;

-- Products -----------------------------------------------------------------
CREATE TABLE categories (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES companies,
  parent_id uuid REFERENCES categories,
  name text NOT NULL,
  active boolean NOT NULL DEFAULT true,
  UNIQUE NULLS NOT DISTINCT (company_id, parent_id, name)
);

CREATE TABLE products (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES companies,
  name text NOT NULL,
  category_id uuid REFERENCES categories,
  brand_id uuid REFERENCES brands,
  description text,
  hsn text,
  gst_bp int NOT NULL DEFAULT 1800 CHECK (gst_bp BETWEEN 0 AND 10000),
  status text NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE','INACTIVE')),
  created_at timestamptz(3) NOT NULL DEFAULT now(),
  updated_at timestamptz(3) NOT NULL DEFAULT now()
);

CREATE TABLE skus (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES companies,
  product_id uuid NOT NULL REFERENCES products,
  code text NOT NULL,
  variant text,
  kind text NOT NULL DEFAULT 'SIMPLE' CHECK (kind IN ('SIMPLE','BUNDLE','COMBO','MULTIPACK','VIRTUAL')),
  stock_class text NOT NULL DEFAULT 'GOODS' CHECK (stock_class IN ('GOODS','FREEBIE','PACKAGING','CONSUMABLE')),
  tracking text NOT NULL DEFAULT 'NONE' CHECK (tracking IN ('NONE','BATCH','SERIAL')),
  has_expiry boolean NOT NULL DEFAULT false,
  barcode text, ean text,
  mrp_paise int NOT NULL DEFAULT 0 CHECK (mrp_paise >= 0),
  price_paise int NOT NULL DEFAULT 0 CHECK (price_paise >= 0),
  cost_paise int NOT NULL DEFAULT 0 CHECK (cost_paise >= 0),
  weight_g int CHECK (weight_g >= 0),
  length_mm int CHECK (length_mm >= 0), width_mm int CHECK (width_mm >= 0), height_mm int CHECK (height_mm >= 0),
  status text NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE','INACTIVE','DISCONTINUED')),
  created_at timestamptz(3) NOT NULL DEFAULT now(),
  updated_at timestamptz(3) NOT NULL DEFAULT now(),
  UNIQUE (company_id, code),
  CHECK (kind = 'SIMPLE' OR tracking = 'NONE'),
  CHECK (NOT has_expiry OR tracking = 'BATCH')
);
CREATE UNIQUE INDEX skus_barcode ON skus (company_id, barcode) WHERE barcode IS NOT NULL;

CREATE TABLE kit_components (
  kit_sku_id uuid NOT NULL REFERENCES skus,
  component_sku_id uuid NOT NULL REFERENCES skus,
  qty int NOT NULL CHECK (qty > 0),
  PRIMARY KEY (kit_sku_id, component_sku_id),
  CHECK (kit_sku_id <> component_sku_id)
);

CREATE TABLE sku_settings (
  sku_id uuid NOT NULL REFERENCES skus,
  warehouse_id uuid NOT NULL REFERENCES warehouses,
  default_bin_id uuid,
  min_qty int CHECK (min_qty >= 0),
  max_qty int CHECK (max_qty >= 0),
  PRIMARY KEY (sku_id, warehouse_id),
  FOREIGN KEY (default_bin_id, warehouse_id) REFERENCES bins (id, warehouse_id),
  CHECK (max_qty IS NULL OR min_qty IS NULL OR max_qty >= min_qty)
);

CREATE TABLE lots (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES companies,
  sku_id uuid NOT NULL REFERENCES skus,
  kind text NOT NULL CHECK (kind IN ('BATCH','SERIAL')),
  lot_no text NOT NULL,
  mfg_date date, exp_date date,
  created_at timestamptz(3) NOT NULL DEFAULT now(),
  UNIQUE (sku_id, lot_no),
  CHECK (exp_date IS NULL OR mfg_date IS NULL OR exp_date > mfg_date)
);

-- Stock --------------------------------------------------------------------
CREATE SEQUENCE stock_txn_no;

CREATE TABLE stock_txns (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES companies,
  txn_no text NOT NULL DEFAULT 'ST-' || lpad(nextval('stock_txn_no')::text, 7, '0'),
  type text NOT NULL,
  reason text NOT NULL,
  reference_type text,
  reference_no text,
  reference_id uuid,
  note text,
  user_id uuid REFERENCES users,
  idempotency_key text,
  at timestamptz(3) NOT NULL DEFAULT now(),
  UNIQUE (company_id, idempotency_key)
);
CREATE INDEX stock_txns_ref ON stock_txns (reference_type, reference_id);

CREATE TABLE stock_ledger (
  id bigserial PRIMARY KEY,
  txn_id uuid NOT NULL REFERENCES stock_txns,
  company_id uuid NOT NULL REFERENCES companies,
  warehouse_id uuid NOT NULL REFERENCES warehouses,
  bin_id uuid NOT NULL REFERENCES bins,
  sku_id uuid NOT NULL REFERENCES skus,
  lot_id uuid REFERENCES lots,
  bucket text NOT NULL,
  qty int NOT NULL CHECK (qty <> 0),
  qty_before int NOT NULL,
  qty_after int NOT NULL,
  at timestamptz(3) NOT NULL DEFAULT now()
);
CREATE INDEX stock_ledger_sku ON stock_ledger (sku_id, warehouse_id, id DESC);
CREATE INDEX stock_ledger_company ON stock_ledger (company_id, id DESC);
CREATE INDEX stock_ledger_txn ON stock_ledger (txn_id);

CREATE TABLE stock_balances (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES companies,
  warehouse_id uuid NOT NULL REFERENCES warehouses,
  bin_id uuid NOT NULL REFERENCES bins,
  sku_id uuid NOT NULL REFERENCES skus,
  lot_id uuid REFERENCES lots,
  bucket text NOT NULL CHECK (bucket IN ('AVAILABLE','RESERVED','ALLOCATED','PICKED','PACKED','IN_TRANSIT','ON_HOLD',
    'DAMAGED','EXPIRED','QC_PENDING','RETURN_PENDING','QUARANTINE','LOST')),
  qty int NOT NULL CONSTRAINT stock_not_negative CHECK (qty >= 0),
  updated_at timestamptz(3) NOT NULL DEFAULT now(),
  CONSTRAINT stock_balances_key UNIQUE NULLS NOT DISTINCT (warehouse_id, sku_id, bin_id, lot_id, bucket)
);
CREATE INDEX stock_balances_company ON stock_balances (company_id, sku_id) WHERE qty > 0;

CREATE TABLE reservations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES companies,
  warehouse_id uuid NOT NULL REFERENCES warehouses,
  reference_no text NOT NULL,
  note text,
  items jsonb NOT NULL,
  status text NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE','RELEASED')),
  reserve_txn_id uuid REFERENCES stock_txns,
  release_txn_id uuid REFERENCES stock_txns,
  created_by uuid REFERENCES users,
  created_at timestamptz(3) NOT NULL DEFAULT now(),
  released_at timestamptz(3)
);

CREATE TABLE transfers (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES companies,
  transfer_no text NOT NULL,
  from_warehouse_id uuid NOT NULL REFERENCES warehouses,
  to_warehouse_id uuid NOT NULL REFERENCES warehouses,
  status text NOT NULL DEFAULT 'PENDING_APPROVAL'
    CHECK (status IN ('PENDING_APPROVAL','APPROVED','IN_TRANSIT','RECEIVED','CANCELLED')),
  note text, vehicle_no text, lr_no text,
  created_by uuid REFERENCES users, created_at timestamptz(3) NOT NULL DEFAULT now(),
  approved_by uuid REFERENCES users, approved_at timestamptz(3),
  dispatched_by uuid REFERENCES users, dispatched_at timestamptz(3),
  received_by uuid REFERENCES users, received_at timestamptz(3),
  cancelled_reason text,
  UNIQUE (company_id, transfer_no),
  CHECK (from_warehouse_id <> to_warehouse_id)
);

CREATE TABLE transfer_lines (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  transfer_id uuid NOT NULL REFERENCES transfers,
  sku_id uuid NOT NULL REFERENCES skus,
  qty int NOT NULL CHECK (qty > 0),
  UNIQUE (transfer_id, sku_id)
);

CREATE TABLE transfer_allocations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  transfer_id uuid NOT NULL REFERENCES transfers,
  sku_id uuid NOT NULL REFERENCES skus,
  lot_id uuid REFERENCES lots,
  bin_id uuid NOT NULL REFERENCES bins,
  qty int NOT NULL CHECK (qty > 0),
  qty_good int, qty_damaged int, qty_short int,
  CHECK (qty_good IS NULL OR qty_good + qty_damaged + qty_short = qty)
);

CREATE TABLE stock_counts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES companies,
  count_no text NOT NULL,
  warehouse_id uuid NOT NULL REFERENCES warehouses,
  kind text NOT NULL CHECK (kind IN ('CYCLE','FULL')),
  blind boolean NOT NULL DEFAULT true,
  status text NOT NULL DEFAULT 'OPEN' CHECK (status IN ('OPEN','SUBMITTED','APPROVED','REJECTED')),
  note text,
  created_by uuid REFERENCES users, created_at timestamptz(3) NOT NULL DEFAULT now(),
  submitted_by uuid REFERENCES users, submitted_at timestamptz(3),
  decided_by uuid REFERENCES users, decided_at timestamptz(3), decision_note text,
  txn_id uuid REFERENCES stock_txns,
  UNIQUE (company_id, count_no)
);

CREATE TABLE count_lines (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  count_id uuid NOT NULL REFERENCES stock_counts,
  bin_id uuid NOT NULL REFERENCES bins,
  sku_id uuid NOT NULL REFERENCES skus,
  lot_id uuid REFERENCES lots,
  system_qty int NOT NULL,
  counted_qty int CHECK (counted_qty >= 0),
  counted_by uuid REFERENCES users, counted_at timestamptz(3),
  CONSTRAINT count_lines_key UNIQUE NULLS NOT DISTINCT (count_id, bin_id, sku_id, lot_id)
);
