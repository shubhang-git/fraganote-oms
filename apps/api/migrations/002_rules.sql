-- Stock rules the application cannot bypass.

-- 1. Posting a ledger row is what changes a balance.
CREATE FUNCTION stock_ledger_apply() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE s skus%ROWTYPE; l lots%ROWTYPE; total int;
BEGIN
  SELECT * INTO STRICT s FROM skus WHERE id = NEW.sku_id;
  IF s.company_id <> NEW.company_id
     OR NOT EXISTS (SELECT 1 FROM warehouses w WHERE w.id = NEW.warehouse_id AND w.company_id = NEW.company_id)
     OR NOT EXISTS (SELECT 1 FROM bins b WHERE b.id = NEW.bin_id AND b.warehouse_id = NEW.warehouse_id)
     OR NOT EXISTS (SELECT 1 FROM stock_txns t WHERE t.id = NEW.txn_id AND t.company_id = NEW.company_id) THEN
    RAISE EXCEPTION 'Stock line mixes companies or warehouses' USING ERRCODE = 'OM001';
  END IF;
  IF s.kind <> 'SIMPLE' THEN
    RAISE EXCEPTION '% is a kit. Post stock against its components', s.code USING ERRCODE = 'OM001';
  END IF;
  IF (s.tracking = 'NONE') <> (NEW.lot_id IS NULL) THEN
    RAISE EXCEPTION '% needs a % number', s.code, CASE s.tracking WHEN 'NONE' THEN 'blank batch/serial' ELSE lower(s.tracking) END
      USING ERRCODE = 'OM001';
  END IF;
  IF NEW.lot_id IS NOT NULL THEN
    SELECT * INTO STRICT l FROM lots WHERE id = NEW.lot_id;
    IF l.sku_id <> NEW.sku_id THEN
      RAISE EXCEPTION 'Batch or serial % belongs to another SKU', l.lot_no USING ERRCODE = 'OM001';
    END IF;
  END IF;

  IF NEW.qty > 0 THEN
    INSERT INTO stock_balances AS b (company_id, warehouse_id, bin_id, sku_id, lot_id, bucket, qty)
    VALUES (NEW.company_id, NEW.warehouse_id, NEW.bin_id, NEW.sku_id, NEW.lot_id, NEW.bucket, NEW.qty)
    ON CONFLICT ON CONSTRAINT stock_balances_key DO UPDATE SET qty = b.qty + EXCLUDED.qty, updated_at = now()
    RETURNING qty INTO NEW.qty_after;
  ELSE
    UPDATE stock_balances SET qty = qty + NEW.qty, updated_at = now()
    WHERE warehouse_id = NEW.warehouse_id AND sku_id = NEW.sku_id AND bin_id = NEW.bin_id
      AND lot_id IS NOT DISTINCT FROM NEW.lot_id AND bucket = NEW.bucket AND qty + NEW.qty >= 0
    RETURNING qty INTO NEW.qty_after;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'Not enough % stock of % in that bin', lower(replace(NEW.bucket,'_',' ')), s.code USING ERRCODE = 'OM002';
    END IF;
  END IF;
  NEW.qty_before := NEW.qty_after - NEW.qty;

  IF s.tracking = 'SERIAL' AND NEW.qty > 0 THEN
    SELECT sum(qty) INTO total FROM stock_balances WHERE lot_id = NEW.lot_id;
    IF total > 1 THEN
      RAISE EXCEPTION 'Serial % is already in stock', l.lot_no USING ERRCODE = 'OM001';
    END IF;
  END IF;
  RETURN NEW;
END $$;
-- On a new database Postgres has no statistics and may scan whole tables per line. A large first import would crawl.
ALTER FUNCTION stock_ledger_apply() SET enable_seqscan = off;
CREATE TRIGGER stock_ledger_apply BEFORE INSERT ON stock_ledger FOR EACH ROW EXECUTE FUNCTION stock_ledger_apply();

-- 2. Balances change only from inside that trigger.
CREATE FUNCTION stock_balance_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF pg_trigger_depth() < 2 THEN
    RAISE EXCEPTION 'Stock balances change only through the stock ledger' USING ERRCODE = 'OM003';
  END IF;
  RETURN COALESCE(NEW, OLD);
END $$;
CREATE TRIGGER stock_balance_guard BEFORE INSERT OR UPDATE OR DELETE ON stock_balances
  FOR EACH ROW EXECUTE FUNCTION stock_balance_guard();

-- 3. History is append-only.
CREATE FUNCTION append_only() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION '% is append-only', TG_TABLE_NAME USING ERRCODE = 'OM003';
END $$;
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['stock_ledger','stock_txns','audit_logs','login_events'] LOOP
    EXECUTE format('CREATE TRIGGER %I BEFORE UPDATE OR DELETE ON %I FOR EACH ROW EXECUTE FUNCTION append_only()', t||'_frozen', t);
    EXECUTE format('CREATE TRIGGER %I BEFORE TRUNCATE ON %I FOR EACH STATEMENT EXECUTE FUNCTION append_only()', t||'_no_truncate', t);
  END LOOP;
END $$;
CREATE TRIGGER stock_balances_no_truncate BEFORE TRUNCATE ON stock_balances
  FOR EACH STATEMENT EXECUTE FUNCTION append_only();

-- 4. A SKU's kind and tracking are fixed once it has stock history; kits contain only simple SKUs.
CREATE FUNCTION sku_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF (NEW.kind, NEW.tracking, NEW.company_id) IS DISTINCT FROM (OLD.kind, OLD.tracking, OLD.company_id) THEN
    IF EXISTS (SELECT 1 FROM stock_ledger WHERE sku_id = OLD.id) THEN
      RAISE EXCEPTION '% already has stock movements, so its type and tracking cannot change', OLD.code USING ERRCODE = 'OM001';
    END IF;
    IF NEW.kind <> 'SIMPLE' AND EXISTS (SELECT 1 FROM kit_components WHERE component_sku_id = OLD.id) THEN
      RAISE EXCEPTION '% is a component of a kit, so it must stay a simple SKU', OLD.code USING ERRCODE = 'OM001';
    END IF;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER sku_guard BEFORE UPDATE ON skus FOR EACH ROW EXECUTE FUNCTION sku_guard();

CREATE FUNCTION kit_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE k skus%ROWTYPE; c skus%ROWTYPE;
BEGIN
  SELECT * INTO STRICT k FROM skus WHERE id = NEW.kit_sku_id;
  SELECT * INTO STRICT c FROM skus WHERE id = NEW.component_sku_id FOR SHARE;
  IF k.kind = 'SIMPLE' THEN RAISE EXCEPTION '% is a simple SKU and cannot have components', k.code USING ERRCODE = 'OM001'; END IF;
  IF c.kind <> 'SIMPLE' THEN RAISE EXCEPTION '% is itself a kit. Add its components instead', c.code USING ERRCODE = 'OM001'; END IF;
  IF k.company_id <> c.company_id THEN RAISE EXCEPTION 'Components must belong to the same company' USING ERRCODE = 'OM001'; END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER kit_guard BEFORE INSERT OR UPDATE ON kit_components FOR EACH ROW EXECUTE FUNCTION kit_guard();
