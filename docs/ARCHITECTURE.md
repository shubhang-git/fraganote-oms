# Fraganote OMS + WMS: architecture

Sections 1–6 are the six design deliverables requested before development. "Phase 1" marks what is built; everything else is design.

## 1. System architecture

```mermaid
flowchart LR
  U[Browser: warehouse, ops, admin] --> W[Web app<br/>Next.js]
  W -->|/api proxied, same origin| A[API<br/>NestJS modules]
  A --> P[(PostgreSQL 16<br/>source of truth)]
  A --> R[(Redis<br/>rate limits, queues)]
  R --> J[Workers<br/>BullMQ]
  J --> P
  A --> F[File storage<br/>local volume, S3 later]
  J <-->|Phase 4| X[Shopify, marketplaces,<br/>Shiprocket, Blue Dart, EasyEcom]
  T[Third-party apps] -->|Phase 4: API keys| A
```

**A modular monolith, not microservices.** Reserving stock for an order, or posting a GRN, must update several modules in one database transaction. Splitting them across services would trade that guarantee for eventual consistency, which is how overselling happens. Modules talk through service classes, so a hot one can be split out later.

| Decision | Reason |
|---|---|
| PostgreSQL enforces stock rules with triggers and constraints | A bug in one screen, script or integration still cannot corrupt stock |
| Ledger row in, balance out | The only way to change a balance is to insert a ledger row. Direct edits are rejected by the database |
| Opaque session cookies, not JWTs | Deactivating a user or revoking a session takes effect on the next request |
| Money in integer paise, GST in basis points | No rounding drift |
| Stored in UTC, reported in the company time zone (IST) | "Today's dispatch" means the Indian day |
| Prisma for data access, hand-written SQL migrations | Triggers and partial indexes cannot be expressed in Prisma's schema language |

### How overselling is prevented

1. A posting takes a transaction-level lock on each (warehouse, SKU), always in sorted order, so two postings cannot deadlock.
2. It reads availability **after** taking the lock and picks lots by earliest expiry.
3. It inserts ledger rows. A trigger updates the balance and records before and after quantities.
4. Any balance that would go below zero aborts the whole transaction.
5. An idempotency key on each posting means a retried request or repeated webhook posts once.

## 2. Database schema

### Phase 1 (built)

```mermaid
erDiagram
  companies ||--o{ company_addresses : has
  companies ||--o{ brands : owns
  companies ||--o{ channels : "sells through"
  companies ||--o{ number_series : numbers
  companies ||--o{ warehouses : operates
  companies ||--o{ company_users : employs
  users ||--o{ company_users : "belongs to"
  users ||--o{ sessions : opens
  users ||--o{ role_assignments : holds
  roles ||--o{ role_assignments : "granted by"
  warehouses ||--o{ zones : "divided into"
  zones ||--o{ bins : contains
  warehouses ||--o{ warehouse_holidays : observes
  products ||--o{ skus : "has variants"
  categories ||--o{ products : groups
  skus ||--o{ kit_components : "is built from"
  skus ||--o{ lots : "batch or serial"
  skus ||--o{ sku_settings : "per warehouse"
  stock_txns ||--|{ stock_ledger : "posts lines"
  stock_ledger }o--|| stock_balances : "trigger updates"
  bins ||--o{ stock_balances : holds
  lots ||--o{ stock_balances : identifies
  reservations }o--|| stock_txns : "created by"
  transfers ||--|{ transfer_lines : lists
  transfer_lines ||--o{ transfer_allocations : "dispatched lots"
  stock_counts ||--|{ count_lines : checks
```

**Stock is one table with a `bucket` column**, keyed by warehouse, bin, SKU, lot and bucket. All 13 buckets are supported: AVAILABLE, RESERVED, ALLOCATED, PICKED, PACKED, IN_TRANSIT, ON_HOLD, DAMAGED, EXPIRED, QC_PENDING, RETURN_PENDING, QUARANTINE, LOST. Moving stock between buckets is two ledger lines that sum to zero.

**Kits never hold stock.** A bundle, combo, multipack or virtual SKU is a recipe. Its availability is the lowest `available ÷ quantity needed` across its components, and reserving it reserves the components.

**Serial numbers are lots with a maximum quantity of one**, so batches and serials share the same code path.

**Append-only tables:** `stock_txns`, `stock_ledger`, `audit_logs`, `login_events`. The database rejects updates and deletes. Corrections are new entries.

### Later phases

| Phase | Tables |
|---|---|
| 2 | `orders`, `order_lines`, `order_status_history`, `order_statuses`, `order_status_transitions`, `customers`, `invoices`, `invoice_lines`, `picklists`, `picklist_lines`, `packages`, `inwards`, `inward_lines`, `grns`, `grn_lines`, `qc_results`, `outwards`, `outward_lines`, `gate_passes`, `guard_register` |
| 3 | `returns`, `return_lines`, `return_qc`, `replacements`, `refunds`, `vendors`, `vendor_skus`, `vendor_documents`, `purchase_orders`, `purchase_order_lines`, `vendor_invoices` |
| 4 | `connections` (encrypted credentials, live or sandbox), `sync_runs`, `external_refs`, `channel_sku_map`, `shipments`, `shipment_events`, `ndr_cases`, `courier_rules`, `api_keys`, `api_logs`, `webhooks`, `webhook_deliveries`, `outbox_events` |
| 5 | `workflows`, `workflow_runs`, `approvals`, `notifications`, `notification_rules`, `report_definitions`, `report_schedules`, `dashboards` |

Key constraints planned: `orders UNIQUE (channel_id, external_order_id)` stops duplicate imports; order statuses are rows, each mapped to a fixed system stage, so admins can rename or add statuses without breaking stock logic.

## 3. Roadmap

Each phase ships only when its build and tests pass.

| Phase | Scope | Done when |
|---|---|---|
| **1. Foundation** | Sign-in, company, warehouses, users and roles, product master, inventory | Stock cannot go negative, be oversold or change without a ledger entry |
| 2. Operations | Orders and lifecycle, allocation, pick, pack, invoice, inward, QC, GRN, outward, gate pass | One order and one PO-less inward run end to end by barcode; nothing leaves without an approved outward |
| 3. Reverse and buying | Returns, RTO, replacements, vendors, purchase orders | Every returned unit ends in a named bucket; PO, GRN and vendor invoice reconcile |
| 4. Integrations | Shopify (many stores), Shiprocket, Blue Dart, marketplaces, public API, webhooks | Replaying the same webhook 100 times creates one order |
| 5. Insight and automation | Report builder, schedules, control tower, workflow engine, notifications | An admin builds a report and an approval flow without a developer |
| 6. Production | Security review, load test, backup restore drill, monitoring, deployment | Restore proven from backup; agreed order volume sustained |

## 4. API structure

Base path `/api/v1`. JSON, snake_case. The active company travels in the `X-Company-Id` header.

Every list endpoint takes `page`, `page_size`, `q`, `sort` (`-field` for descending), `f.<column>=a,b`, `from`, `to`, and `format=csv|xlsx`. It returns `{ rows, total, columns }`. The report builder in Phase 5 reuses this contract.

Errors are `{ code, message, details }` with 400 invalid, 401 signed out, 403 not permitted, 404 not found, 409 conflict (including `INSUFFICIENT_STOCK`), 429 too many requests.

| Area | Endpoints (Phase 1) |
|---|---|
| Setup | `GET /setup`, `POST /setup` (works once, needs the setup token) |
| Auth | `POST /auth/login`, `/auth/logout`, `/auth/password`, `/auth/mfa/start`, `/auth/mfa/enable`, `/auth/mfa/disable`; `GET /auth/me`, `/auth/sessions`; `DELETE /auth/sessions/:id` |
| Company | `/companies`, `/company`, `/company/addresses`, `/company/brands`, `/company/channels`, `/company/tax-rates`, `/company/number-series` |
| Warehouses | `/warehouses`, `/warehouses/:id/holidays`, `/zones`, `/bins`, `POST /warehouses/:id/bins/generate` |
| Access | `/users`, `/roles`, `GET /permissions` |
| Products | `/categories`, `/products`, `/skus`, `/skus/:id/components`, `/skus/:id/images`, `/skus/import` |
| Stock | `GET /stock`, `/stock/bins`, `/stock/ledger`, `/stock/low`, `/stock/ageing`, `/stock/non-moving`, `/stock/lots`, `/stock/reconcile`; `POST /stock/entries`, `/stock/moves`, `/stock/import` |
| Stock documents | `/reservations`, `/transfers` + `approve`, `dispatch`, `receive`, `cancel`; `/stock-counts` + `lines`, `submit`, `decide` |
| Oversight | `/audit-logs`, `/login-events`, `/settings/security`, `/overview`, `/search` |

Later: `/orders`, `/picklists`, `/packages`, `/inwards`, `/grns`, `/outwards`, `/gate-passes` (2); `/returns`, `/vendors`, `/purchase-orders` (3); `/connections`, `/shipments`, `/api-keys`, `/webhooks`, `/hooks/:connection` (4); `/reports`, `/workflows`, `/notifications` (5).

## 5. Integration architecture (Phase 4)

```mermaid
flowchart LR
  E[Partner webhook] --> V{Signature valid?}
  V -->|yes| S[Store raw event<br/>unique by event id] --> Q[Queue] --> M[Adapter maps to<br/>common order model] --> O[Order service]
  O --> B[Outbox row<br/>same transaction] --> D[Dispatcher] --> P[Partner API or<br/>your webhooks]
  D -->|fails| Y[Retry with back-off] --> Z[Failed list<br/>manual replay]
```

- **One adapter interface per kind.** Channels: `testConnection`, `pullOrders`, `pushInventory`, `pushFulfilment`, `cancel`. Couriers: `serviceability`, `rates`, `createShipment`, `label`, `manifest`, `pickup`, `track`, `cancel`. Adding a partner adds an adapter and leaves order logic alone.
- **Outbox pattern.** The event is saved in the same transaction as the change, so a crash cannot lose an update or announce one that never happened.
- **Polling backs up webhooks.** A scheduled reconciliation catches events the partner never delivered.
- **Rate limits are per connection.** A 429 pauses that connection only, for as long as the partner asks.
- **Sandbox is a visible property.** Each connection is `LIVE` or `SANDBOX`. Sandbox shipments are flagged in the row, the screen, the label and every report, and are never counted as live.
- **EasyEcom is an adapter too**, so stock and orders can run side by side during migration.

## 6. Permission architecture

A permission is `module.action`, for example `inventory.adjust`. A role is a set of permissions. A **role assignment** ties a user, a role and a company together, for all warehouses or a chosen list.

```
request → valid session? → member of this company? → any role grants module.action?
        → which warehouses does that role cover? → rows outside them are hidden, writes refused
```

- A user can hold several roles. Warehouse scope is evaluated **per permission**, so "Inventory Manager in Delhi" plus "Auditor everywhere" lets someone view all sites but adjust only Delhi.
- Checks run on the server. The interface hides what you cannot use, but hiding is not the control.
- Nobody can grant a permission or warehouse they do not hold themselves.
- Super Admin sits outside companies. The last one cannot be deactivated.
- 14 roles are created with each company as editable starting points.
- Transfers and counts have separate create and approve permissions, and by default the approver must be a different person from the creator.
