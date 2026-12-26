# Fraganote OMS + WMS

Phase 1 of 6: sign-in, company, warehouses, users and roles, products, and inventory. See [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) for the full design and roadmap.

## Try it in GitHub Codespaces (no card, no server)

On this repository click **Code › Codespaces › Create codespace on main**. After about 5 minutes the terminal shows the app's address and setup token. Your data stays in the codespace, which GitHub deletes after a period of inactivity, so use this for trials only.

## Try it free on Render

`render.yaml` runs the whole app and its database on Render's free plan.

1. Open `https://render.com/deploy?repo=` followed by this repository's address, and sign in.
2. Click **Apply** and wait until the service is live.
3. Open the address Render gives you. `SETUP_TOKEN` is on the service's **Environment** page.

**The free database is deleted after 30 days** (Render allows a further 14 days to upgrade). Upgrade it before then to keep your data.

This is for trying it out. It sleeps when idle, there are no automatic backups to your own storage, and the sign-in history may show the host's IP address instead of the person's.

## Start it on a server

You need a Linux server (2 CPU, 4 GB memory is enough to begin) with Docker, and a domain name pointed at it.

```sh
cp .env.example .env      # fill in every value; the file explains each one
docker compose up -d --build
```

Open your domain. The setup screen asks for `SETUP_TOKEN` and creates your company and the first Super Admin. The home screen then lists what to do next.

To try it on your own computer, set `SITE=http://localhost` and `COOKIE_SECURE=false`.

To update: replace the code, then run `docker compose up -d --build`. Database changes apply on start.

## Moving from EasyEcom

1. Create your warehouses. Keep the codes short, because import sheets use them.
2. **Products › Import**: download the template and fill it from an EasyEcom product export.
3. **Stock on hand › Import stock**: warehouse, SKU, quantity, and batch with expiry where you track it.
4. **Audit trail › Ledger check** confirms the books balance.

Both imports check the whole sheet first and save everything or nothing.

Until Phase 4 this system does not talk to EasyEcom, Shopify or couriers. Keep EasyEcom as your live system and use this one alongside it.

## Backups

The `backup` service writes the database and uploaded files to `./backups` daily and keeps 14 days. **Copy that folder off the server**, or a lost server takes its backups with it.

Restore into an empty system:

```sh
docker compose stop api web
docker compose exec -T db sh -c 'dropdb -U oms --force oms && createdb -U oms oms'
docker compose exec -T db pg_restore -U oms -d oms --no-owner --exit-on-error < backups/NAME.dump
docker compose run --rm -T --no-deps -u root --entrypoint sh api -c 'tar -xzf - -C /files && chown -R node:node /files' < backups/NAME-files.tar.gz
docker compose start api web
```

## For developers

| Path | What it is |
|---|---|
| `apps/api/migrations` | SQL migrations, the source of truth. `002_rules.sql` holds the stock rules the application cannot bypass |
| `apps/api/src/stock.ts` | The only code that posts stock |
| `apps/api/src/core.ts` | Access guard, permissions, validation, audit |
| `apps/api/src/list.ts` | Search, filter, sort, paging and export for every table |
| `apps/web/components` | Table, form and layout building blocks |

Run locally with Node 22, PostgreSQL 16 and Redis:

```sh
cd apps/api && npm ci && npm run build && npm run migrate && npm start   # needs the variables in src/env.ts
cd apps/web && npm ci && npm run dev                                     # http://localhost:3000
```

After adding a migration, run `npm run migrate && npm run schema && npm run build`. Never edit a migration that has been applied; the runner refuses it.

Tests:

```sh
cd apps/api && TEST_DATABASE_URL=postgres://…/oms_test TEST_REDIS_URL=redis://localhost:6379/9 npm test   # wipes that database
python e2e/run.py http://localhost:3000 "$SETUP_TOKEN"   # needs an empty system, and: pip install playwright
```

## Known limits in Phase 1

- Manual outward entries post without an approval step. Approved outward documents and gate passes arrive in Phase 2.
- Department is recorded on each user but does not limit access yet. Department approvals arrive with workflows in Phase 5.
- Files are stored on the server's disk. S3-compatible storage needs one class replaced, `Storage` in `apps/api/src/files.ts`.
- Stock value uses the purchase price on the SKU, not the actual cost of each receipt.
- There are no self-service password reset emails. An admin resets access from the Users screen.
