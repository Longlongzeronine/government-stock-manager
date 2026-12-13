/**
 * Local PostgreSQL client wrapper.
 * Uses the postgres.js library (porsager/postgres).
 * Only runs on the server side (increateServerFn or server-only contexts).
 */

// @ts-ignore - postgres is ESM, but this works in TanStack Start server functions
import postgres from "postgres";
import { readFileSync } from "fs";

let sql: ReturnType<typeof postgres> | null = null;

function getDbUrl(): string {
  let url = process.env.DATABASE_URL || process.env.VITE_DATABASE_URL || "";
  let port = process.env.DB_PORT || "";

  if (!url || !port) {
    try {
      const env = readFileSync(".env", "utf8");
      if (!url) url = env.match(/^DATABASE_URL=(.+)$/m)?.[1]?.trim() || "";
      if (!port) port = env.match(/^DB_PORT=(.+)$/m)?.[1]?.trim() || "";
    } catch { /* no .env (edge runtime) — rely on process.env only */ }
  }

  if (!url) url = "postgres://postgres:postgres@localhost:5433/government_stock_manager";

  if (port) url = url.replace(/:\d+\//, `:${port}/`);
  return url;
}

export function getSql() {
  if (!sql) {
    sql = postgres(getDbUrl(), {
      max: 5,
      idle_timeout: 10,
      connect_timeout: 10,
    }) as any;
  }
  return sql as any;
}

export async function query<T = any>(
  strings: TemplateStringsArray,
  ...values: any[]
): Promise<T[]> {
  const s = getSql();
  return s(strings, ...values);
}

export async function queryRaw<T = any>(
  sqlStr: string,
  ...params: any[]
): Promise<T[]> {
  const s = getSql();
  return s.unsafe(sqlStr, params);
}

export async function ensureSchema() {
  const s = getSql();
  const migration = `
    CREATE EXTENSION IF NOT EXISTS pgcrypto;

    -- Categories
    CREATE TABLE IF NOT EXISTS categories (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      name TEXT NOT NULL,
      description TEXT DEFAULT NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT now()
    );

    -- Suppliers
    CREATE TABLE IF NOT EXISTS suppliers (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      name TEXT NOT NULL,
      contact TEXT DEFAULT NULL,
      address TEXT DEFAULT NULL,
      notes TEXT DEFAULT NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT now()
    );

    -- Item type enum
    DO $$ BEGIN
      CREATE TYPE item_type_enum AS ENUM ('supply', 'material');
    EXCEPTION WHEN duplicate_object THEN NULL;
    END $$;

    DO $$ BEGIN
      CREATE TYPE inventory_classification_enum AS ENUM ('expendable_supply', 'semi_expendable_property', 'ppe');
    EXCEPTION WHEN duplicate_object THEN NULL;
    END $$;

    DO $$ BEGIN
      CREATE TYPE semi_expendable_tier_enum AS ENUM ('low_value', 'high_value');
    EXCEPTION WHEN duplicate_object THEN NULL;
    END $$;

    DO $$ BEGIN
      CREATE TYPE accountability_status_enum AS ENUM ('available','issued','returned','lost','damaged','disposed','transferred');
    EXCEPTION WHEN duplicate_object THEN NULL;
    END $$;

    DO $$ BEGIN
      CREATE TYPE tx_type_enum AS ENUM ('IN', 'OUT');
    EXCEPTION WHEN duplicate_object THEN NULL;
    END $$;

    CREATE TABLE IF NOT EXISTS items (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      name TEXT NOT NULL,
      description TEXT DEFAULT NULL,
      category_id UUID REFERENCES categories(id) ON DELETE SET NULL,
      supplier_id UUID REFERENCES suppliers(id) ON DELETE SET NULL,
      item_type item_type_enum NOT NULL DEFAULT 'supply',
      inventory_classification inventory_classification_enum NOT NULL DEFAULT 'expendable_supply',
      semi_expendable_tier semi_expendable_tier_enum DEFAULT NULL,
      accountability_status accountability_status_enum NOT NULL DEFAULT 'available',
      quantity NUMERIC(12,2) NOT NULL DEFAULT 0,
      jan_quantity NUMERIC(12,2) NOT NULL DEFAULT 0,
      feb_quantity NUMERIC(12,2) NOT NULL DEFAULT 0,
      mar_quantity NUMERIC(12,2) NOT NULL DEFAULT 0,
      apr_quantity NUMERIC(12,2) NOT NULL DEFAULT 0,
      may_quantity NUMERIC(12,2) NOT NULL DEFAULT 0,
      jun_quantity NUMERIC(12,2) NOT NULL DEFAULT 0,
      jul_quantity NUMERIC(12,2) NOT NULL DEFAULT 0,
      aug_quantity NUMERIC(12,2) NOT NULL DEFAULT 0,
      sep_quantity NUMERIC(12,2) NOT NULL DEFAULT 0,
      oct_quantity NUMERIC(12,2) NOT NULL DEFAULT 0,
      nov_quantity NUMERIC(12,2) NOT NULL DEFAULT 0,
      dec_quantity NUMERIC(12,2) NOT NULL DEFAULT 0,
      unit TEXT NOT NULL DEFAULT 'pcs',
      reorder_level NUMERIC(12,2) NOT NULL DEFAULT 10,
      acquisition_cost NUMERIC(14,2) NOT NULL DEFAULT 0,
      barcode_value TEXT DEFAULT NULL,
      qr_code_value TEXT DEFAULT NULL,
      stock_number TEXT DEFAULT NULL,
      sort_order INTEGER DEFAULT NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
    );

    ALTER TABLE items ADD COLUMN IF NOT EXISTS jan_quantity NUMERIC(12,2) NOT NULL DEFAULT 0;
    ALTER TABLE items ADD COLUMN IF NOT EXISTS feb_quantity NUMERIC(12,2) NOT NULL DEFAULT 0;
    ALTER TABLE items ADD COLUMN IF NOT EXISTS mar_quantity NUMERIC(12,2) NOT NULL DEFAULT 0;
    ALTER TABLE items ADD COLUMN IF NOT EXISTS apr_quantity NUMERIC(12,2) NOT NULL DEFAULT 0;
    ALTER TABLE items ADD COLUMN IF NOT EXISTS may_quantity NUMERIC(12,2) NOT NULL DEFAULT 0;
    ALTER TABLE items ADD COLUMN IF NOT EXISTS jun_quantity NUMERIC(12,2) NOT NULL DEFAULT 0;
    ALTER TABLE items ADD COLUMN IF NOT EXISTS jul_quantity NUMERIC(12,2) NOT NULL DEFAULT 0;
    ALTER TABLE items ADD COLUMN IF NOT EXISTS aug_quantity NUMERIC(12,2) NOT NULL DEFAULT 0;
    ALTER TABLE items ADD COLUMN IF NOT EXISTS sep_quantity NUMERIC(12,2) NOT NULL DEFAULT 0;
    ALTER TABLE items ADD COLUMN IF NOT EXISTS oct_quantity NUMERIC(12,2) NOT NULL DEFAULT 0;
    ALTER TABLE items ADD COLUMN IF NOT EXISTS nov_quantity NUMERIC(12,2) NOT NULL DEFAULT 0;
    ALTER TABLE items ADD COLUMN IF NOT EXISTS dec_quantity NUMERIC(12,2) NOT NULL DEFAULT 0;
    ALTER TABLE items ADD COLUMN IF NOT EXISTS sort_order INTEGER DEFAULT NULL;
    ALTER TABLE items ADD COLUMN IF NOT EXISTS stock_number TEXT DEFAULT NULL;

    -- Stable, human-readable stock codes for inventory and generated forms.
    WITH missing_stock_numbers AS (
      SELECT
        id,
        LPAD((
          COALESCE((
            SELECT MAX(NULLIF(stock_number, '')::INTEGER)
            FROM items
            WHERE stock_number ~ '^[0-9]+$'
          ), 0) + ROW_NUMBER() OVER (
            ORDER BY sort_order ASC NULLS LAST, created_at ASC, id
          )
        )::TEXT, 3, '0') AS next_stock_number
      FROM items
      WHERE stock_number IS NULL OR BTRIM(stock_number) = ''
    )
    UPDATE items AS item
    SET stock_number = missing_stock_numbers.next_stock_number
    FROM missing_stock_numbers
    WHERE item.id = missing_stock_numbers.id;

    -- QR codes give existing and future inventory records stable scan values.
    -- NOTE: barcode_value is intentionally left alone — the app treats barcode_value
    -- IS NULL as "Part II (other items)". Auto-assigning id::text pushed Part II items
    -- into Part I and broke the APP-CSE Part I/Part II totals.
    UPDATE items
    SET qr_code_value = 'ITEM:' || id::text
    WHERE qr_code_value IS NULL OR btrim(qr_code_value) = '';

    CREATE OR REPLACE FUNCTION auto_classify_item()
    RETURNS TRIGGER AS $$
    BEGIN
      IF NEW.item_type = 'supply' THEN
        NEW.inventory_classification := 'expendable_supply';
        NEW.semi_expendable_tier := NULL;
      ELSIF NEW.item_type = 'material' THEN
        IF NEW.acquisition_cost >= 50000 THEN
          NEW.inventory_classification := 'ppe';
          NEW.semi_expendable_tier := NULL;
        ELSE
          NEW.inventory_classification := 'semi_expendable_property';
          NEW.semi_expendable_tier := CASE WHEN NEW.acquisition_cost >= 15000 THEN 'high_value' ELSE 'low_value' END;
        END IF;
      END IF;
      -- NOTE: barcode_value intentionally left untouched (barcode_value IS NULL = Part II).
      IF NEW.qr_code_value IS NULL OR btrim(NEW.qr_code_value) = '' THEN
        NEW.qr_code_value := 'ITEM:' || NEW.id::text;
      END IF;
      RETURN NEW;
    END;
    $$ LANGUAGE plpgsql;

    DROP TRIGGER IF EXISTS trg_auto_classify_item ON items;
    CREATE TRIGGER trg_auto_classify_item
      BEFORE INSERT OR UPDATE OF item_type, acquisition_cost ON items
      FOR EACH ROW EXECUTE FUNCTION auto_classify_item();

    CREATE OR REPLACE FUNCTION update_updated_at()
    RETURNS TRIGGER AS $$
    BEGIN NEW.updated_at = now(); RETURN NEW;
    END;
    $$ LANGUAGE plpgsql;

    DROP TRIGGER IF EXISTS trg_items_updated_at ON items;
    CREATE TRIGGER trg_items_updated_at
      BEFORE UPDATE ON items
      FOR EACH ROW EXECUTE FUNCTION update_updated_at();

    CREATE TABLE IF NOT EXISTS transactions (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      item_id UUID NOT NULL REFERENCES items(id) ON DELETE CASCADE,
      type tx_type_enum NOT NULL,
      quantity NUMERIC(12,2) NOT NULL,
      staff_id TEXT DEFAULT NULL,
      staff_name TEXT DEFAULT NULL,
      remarks TEXT DEFAULT NULL,
      product_description TEXT DEFAULT NULL,
      source_form_type TEXT DEFAULT NULL,
      source_form_id TEXT DEFAULT NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT now()
    );

    ALTER TABLE transactions
      ADD COLUMN IF NOT EXISTS source_form_type TEXT DEFAULT NULL,
      ADD COLUMN IF NOT EXISTS source_form_id TEXT DEFAULT NULL,
      ADD COLUMN IF NOT EXISTS source_line_id TEXT DEFAULT NULL,
      ADD COLUMN IF NOT EXISTS product_description TEXT DEFAULT NULL;

    CREATE OR REPLACE FUNCTION apply_stock_transaction() RETURNS TRIGGER AS $$
    BEGIN
      IF NEW.type = 'IN' THEN
        UPDATE items SET quantity = quantity + NEW.quantity WHERE id = NEW.item_id;
      ELSIF NEW.type = 'OUT' THEN
        UPDATE items SET quantity = greatest(quantity - NEW.quantity, 0) WHERE id = NEW.item_id;
      END IF;
      RETURN NEW;
    END;
    $$ LANGUAGE plpgsql;
    DROP TRIGGER IF EXISTS apply_stock_transaction_after_insert ON transactions;
    CREATE TRIGGER apply_stock_transaction_after_insert AFTER INSERT ON transactions
      FOR EACH ROW EXECUTE FUNCTION apply_stock_transaction();

    CREATE TABLE IF NOT EXISTS audit_logs (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      actor_id TEXT DEFAULT NULL,
      actor_email TEXT DEFAULT NULL,
      action TEXT NOT NULL,
      table_name TEXT NOT NULL,
      row_id TEXT DEFAULT NULL,
      payload JSONB DEFAULT NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT now()
    );

    CREATE TABLE IF NOT EXISTS accountability_events (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      item_id UUID NOT NULL REFERENCES items(id),
      quantity NUMERIC(14,2) DEFAULT NULL,
      event_type TEXT NOT NULL CHECK (event_type IN ('lost', 'damaged', 'returned', 'disposed', 'transferred')),
      reference_no TEXT DEFAULT NULL,
      reported_by TEXT DEFAULT NULL,
      from_custodian TEXT DEFAULT NULL,
      to_custodian TEXT DEFAULT NULL,
      notes TEXT DEFAULT NULL,
      created_by TEXT DEFAULT NULL,
      created_by_name TEXT DEFAULT NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT now()
    );

    CREATE TABLE IF NOT EXISTS ppe_documents (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      document_type TEXT NOT NULL CHECK (document_type IN ('ppe-ledger','par','ptr','rpcppe','iirup','rlsddp','rrpe','splc','itr','rpcsp')),
      document_no TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','approved','cancelled')),
      form_data JSONB NOT NULL DEFAULT '{}'::jsonb,
      created_by TEXT DEFAULT NULL,
      created_by_name TEXT DEFAULT NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
      UNIQUE (document_type, document_no)
    );
    ALTER TABLE ppe_documents DROP CONSTRAINT IF EXISTS ppe_documents_document_type_check;
    ALTER TABLE ppe_documents ADD CONSTRAINT ppe_documents_document_type_check
      CHECK (document_type IN ('ppe-ledger','par','ptr','rpcppe','iirup','rlsddp','rrpe','splc','itr','rpcsp'));
    ALTER TABLE items ADD COLUMN IF NOT EXISTS issued_quantity NUMERIC(14,2) NOT NULL DEFAULT 0;
    ALTER TABLE items ADD COLUMN IF NOT EXISTS returned_quantity NUMERIC(14,2) NOT NULL DEFAULT 0;
    ALTER TABLE items ADD COLUMN IF NOT EXISTS last_ics_id UUID;
    ALTER TABLE accountability_events ADD COLUMN IF NOT EXISTS quantity NUMERIC(14,2) DEFAULT NULL;

    CREATE TABLE IF NOT EXISTS iar_forms (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      iar_no TEXT NOT NULL UNIQUE,
      supplier TEXT DEFAULT NULL,
      invoice_no TEXT DEFAULT NULL,
      accepted_by TEXT DEFAULT NULL,
      form_data JSONB NOT NULL DEFAULT '{}'::jsonb,
      created_by TEXT DEFAULT NULL,
      created_by_name TEXT DEFAULT NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
      status TEXT NOT NULL DEFAULT 'pending',
      priority TEXT NOT NULL DEFAULT 'normal',
      review_notes TEXT DEFAULT NULL
    );

    ALTER TABLE iar_forms ADD COLUMN IF NOT EXISTS form_data JSONB NOT NULL DEFAULT '{}'::jsonb;

    CREATE TABLE IF NOT EXISTS iar_items (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      iar_id UUID NOT NULL REFERENCES iar_forms(id) ON DELETE CASCADE,
      item_id UUID NOT NULL REFERENCES items(id),
      quantity NUMERIC(12,2) NOT NULL,
      unit_cost NUMERIC(14,2) NOT NULL DEFAULT 0,
      amount NUMERIC(14,2) NOT NULL DEFAULT 0,
      product_description TEXT DEFAULT NULL,
      remarks TEXT DEFAULT NULL,
      transaction_id UUID DEFAULT NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT now()
    );

    ALTER TABLE iar_items
      ADD COLUMN IF NOT EXISTS amount NUMERIC(14,2) NOT NULL DEFAULT 0,
      ADD COLUMN IF NOT EXISTS product_description TEXT DEFAULT NULL;

    CREATE TABLE IF NOT EXISTS ris_forms (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      ris_no TEXT NOT NULL UNIQUE,
      office TEXT DEFAULT NULL,
      purpose TEXT DEFAULT NULL,
      requested_by TEXT DEFAULT NULL,
      approved_by TEXT DEFAULT NULL,
      issued_by TEXT DEFAULT NULL,
      received_by TEXT DEFAULT NULL,
      approved_date DATE DEFAULT NULL,
      issued_date DATE DEFAULT NULL,
      verification_token TEXT DEFAULT NULL UNIQUE,
      verification_code TEXT DEFAULT NULL UNIQUE,
      document_version INTEGER NOT NULL DEFAULT 1,
      verification_status TEXT NOT NULL DEFAULT 'draft',
      verification_published_at TIMESTAMPTZ DEFAULT NULL,
      created_by TEXT DEFAULT NULL,
      created_by_name TEXT DEFAULT NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT now()
    );

    ALTER TABLE ris_forms
      ADD COLUMN IF NOT EXISTS verification_token TEXT DEFAULT NULL,
      ADD COLUMN IF NOT EXISTS verification_code TEXT DEFAULT NULL,
      ADD COLUMN IF NOT EXISTS document_version INTEGER NOT NULL DEFAULT 1,
      ADD COLUMN IF NOT EXISTS verification_status TEXT NOT NULL DEFAULT 'draft',
      ADD COLUMN IF NOT EXISTS verification_published_at TIMESTAMPTZ DEFAULT NULL;

    ALTER TABLE ris_forms
      ADD COLUMN IF NOT EXISTS approved_date DATE DEFAULT NULL,
      ADD COLUMN IF NOT EXISTS issued_date DATE DEFAULT NULL;

    ALTER TABLE ris_forms
      ADD COLUMN IF NOT EXISTS status TEXT NOT NULL DEFAULT 'pending',
      ADD COLUMN IF NOT EXISTS priority TEXT NOT NULL DEFAULT 'normal',
      ADD COLUMN IF NOT EXISTS review_notes TEXT DEFAULT NULL,
      ADD COLUMN IF NOT EXISTS property_flow TEXT DEFAULT NULL;

    ALTER TABLE ris_forms
      DROP CONSTRAINT IF EXISTS ris_forms_property_flow_check;

    ALTER TABLE ris_forms
      ADD CONSTRAINT ris_forms_property_flow_check
      CHECK (property_flow IN ('supplies', 'semi-expendable', 'ppe'));

    ALTER TABLE ris_forms
      DROP COLUMN IF EXISTS needed_by;

    ALTER TABLE ris_forms
      DROP CONSTRAINT IF EXISTS ris_forms_status_check;

    ALTER TABLE ris_forms
      ADD CONSTRAINT ris_forms_status_check
      CHECK (status IN ('pending', 'approved', 'rejected', 'draft', 'issued', 'cancelled'));

    CREATE UNIQUE INDEX IF NOT EXISTS ris_forms_verification_token_key
      ON ris_forms (verification_token) WHERE verification_token IS NOT NULL;
    CREATE UNIQUE INDEX IF NOT EXISTS ris_forms_verification_code_key
      ON ris_forms (verification_code) WHERE verification_code IS NOT NULL;

    CREATE TABLE IF NOT EXISTS ris_items (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      ris_id UUID NOT NULL REFERENCES ris_forms(id) ON DELETE CASCADE,
      item_id UUID NOT NULL REFERENCES items(id),
      quantity NUMERIC(12,2) NOT NULL,
      unit_cost NUMERIC(14,2) NOT NULL DEFAULT 0,
      remarks TEXT DEFAULT NULL,
      transaction_id UUID DEFAULT NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT now()
    );

    ALTER TABLE ris_items
      ADD COLUMN IF NOT EXISTS unit_cost NUMERIC(14,2) NOT NULL DEFAULT 0;

    UPDATE ris_forms r
    SET property_flow = 'semi-expendable'
    WHERE (r.property_flow IS NULL OR r.property_flow = 'supplies')
      AND EXISTS (
      SELECT 1
      FROM ris_items ri
      JOIN items i ON i.id = ri.item_id
      WHERE ri.ris_id = r.id
        AND i.inventory_classification = 'semi_expendable_property'
    );

    UPDATE ris_forms
    SET property_flow = 'supplies'
    WHERE property_flow IS NULL;

    ALTER TABLE ris_forms
      ALTER COLUMN property_flow SET DEFAULT 'supplies',
      ALTER COLUMN property_flow SET NOT NULL;

    CREATE TABLE IF NOT EXISTS form_number_counters (
      form_prefix TEXT NOT NULL,
      series_year INTEGER NOT NULL,
      last_number BIGINT NOT NULL DEFAULT 0,
      PRIMARY KEY (form_prefix, series_year)
    );

    CREATE TABLE IF NOT EXISTS form_personnel_memory (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      role TEXT NOT NULL,
      person_name TEXT NOT NULL,
      last_used_at TIMESTAMPTZ NOT NULL DEFAULT now(),
      created_by TEXT DEFAULT NULL,
      UNIQUE (role, person_name)
    );

    CREATE TABLE IF NOT EXISTS ics_forms (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      ics_no TEXT NOT NULL UNIQUE,
      ris_id UUID DEFAULT NULL,
      custodian_name TEXT DEFAULT NULL,
      office TEXT DEFAULT NULL,
      created_by TEXT DEFAULT NULL,
      created_by_name TEXT DEFAULT NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT now()
    );

    CREATE TABLE IF NOT EXISTS ics_items (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      ics_id UUID NOT NULL REFERENCES ics_forms(id) ON DELETE CASCADE,
      item_id UUID NOT NULL REFERENCES items(id),
      quantity NUMERIC(12,2) NOT NULL,
      unit_cost NUMERIC(14,2) NOT NULL DEFAULT 0,
      remarks TEXT DEFAULT NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT now()
    );
    ALTER TABLE ics_forms ADD COLUMN IF NOT EXISTS status TEXT NOT NULL DEFAULT 'issued';
    ALTER TABLE ics_forms ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ NOT NULL DEFAULT now();

    CREATE TABLE IF NOT EXISTS par_forms (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      par_no TEXT NOT NULL UNIQUE,
      ris_id UUID DEFAULT NULL,
      accountable_person TEXT DEFAULT NULL,
      office TEXT DEFAULT NULL,
      created_by TEXT DEFAULT NULL,
      created_by_name TEXT DEFAULT NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT now()
    );

    CREATE TABLE IF NOT EXISTS par_items (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      par_id UUID NOT NULL REFERENCES par_forms(id) ON DELETE CASCADE,
      item_id UUID NOT NULL REFERENCES items(id),
      quantity NUMERIC(12,2) NOT NULL,
      unit_cost NUMERIC(14,2) NOT NULL DEFAULT 0,
      remarks TEXT DEFAULT NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT now()
    );
    ALTER TABLE par_forms ADD COLUMN IF NOT EXISTS status TEXT NOT NULL DEFAULT 'issued';
    ALTER TABLE par_forms ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ NOT NULL DEFAULT now();

    -- Indexes
    CREATE INDEX IF NOT EXISTS idx_items_name ON items(name);
    CREATE INDEX IF NOT EXISTS idx_items_sort_order ON items(sort_order);
    CREATE UNIQUE INDEX IF NOT EXISTS idx_items_stock_number_unique
      ON items(stock_number) WHERE stock_number IS NOT NULL;
    CREATE INDEX IF NOT EXISTS idx_items_category_id ON items(category_id);
    CREATE INDEX IF NOT EXISTS idx_items_supplier_id ON items(supplier_id);
    -- Unique scan indexes (guarded so a pre-existing duplicate can never take down every
    -- server function — getDb() caches ensureSchema and a single failure would 500 the app).
    DO $$ BEGIN
      CREATE UNIQUE INDEX IF NOT EXISTS idx_items_barcode_value_unique ON items(barcode_value);
    EXCEPTION WHEN unique_violation THEN NULL; END $$;
    DO $$ BEGIN
      CREATE UNIQUE INDEX IF NOT EXISTS idx_items_qr_code_value_unique ON items(qr_code_value);
    EXCEPTION WHEN unique_violation THEN NULL; END $$;
    CREATE INDEX IF NOT EXISTS idx_transactions_item_id ON transactions(item_id);
    CREATE INDEX IF NOT EXISTS idx_transactions_created_at ON transactions(created_at);
    CREATE INDEX IF NOT EXISTS idx_ris_forms_created_by_created_at ON ris_forms(created_by, created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_ris_items_ris_id ON ris_items(ris_id);
    CREATE INDEX IF NOT EXISTS idx_audit_logs_created_at ON audit_logs(created_at);
  `;

  await s.unsafe(migration);
  // Keep the local database on the same property schema as hosted Supabase.
  // The final RLS policies use auth.uid(), which is hosted-only.
  const propertyMigration = readFileSync(
    "supabase/migrations/20261213000000_individual_property_units.sql",
    "utf8",
  ).split("alter table public.property_units enable row level security;")[0];
  await s.unsafe(propertyMigration);
  return true;
}

let auditLogSchemaReady: Promise<void> | null = null;

export async function ensureAuditLogSchema() {
  auditLogSchemaReady ??= (async () => {
    const s = getSql();
    const [legacySchema] = await s`
      SELECT EXISTS (
        SELECT 1 FROM information_schema.columns
        WHERE table_schema = current_schema() AND table_name = 'audit_logs' AND column_name = 'entity_type'
      ) AS found
    `;
    await s.unsafe(`
      ALTER TABLE audit_logs
        ADD COLUMN IF NOT EXISTS actor_id TEXT DEFAULT NULL,
        ADD COLUMN IF NOT EXISTS actor_email TEXT DEFAULT NULL,
        ADD COLUMN IF NOT EXISTS table_name TEXT DEFAULT NULL,
        ADD COLUMN IF NOT EXISTS row_id TEXT DEFAULT NULL,
        ADD COLUMN IF NOT EXISTS payload JSONB DEFAULT NULL;

      DO $$
      BEGIN
        IF EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = current_schema() AND table_name = 'audit_logs' AND column_name = 'user_id') THEN
          EXECUTE 'UPDATE audit_logs SET actor_id = COALESCE(actor_id, user_id::text)';
          EXECUTE 'ALTER TABLE audit_logs ALTER COLUMN user_id DROP NOT NULL';
        END IF;
        IF EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = current_schema() AND table_name = 'audit_logs' AND column_name = 'entity_type') THEN
          EXECUTE 'UPDATE audit_logs SET table_name = COALESCE(table_name, entity_type)';
          EXECUTE 'ALTER TABLE audit_logs ALTER COLUMN entity_type DROP NOT NULL';
        END IF;
        IF EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = current_schema() AND table_name = 'audit_logs' AND column_name = 'entity_id') THEN
          EXECUTE 'UPDATE audit_logs SET row_id = COALESCE(row_id, entity_id)';
          EXECUTE 'ALTER TABLE audit_logs ALTER COLUMN entity_id DROP NOT NULL';
        END IF;
        IF EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = current_schema() AND table_name = 'audit_logs' AND column_name = 'details') THEN
          EXECUTE 'UPDATE audit_logs SET payload = COALESCE(payload, details), actor_email = COALESCE(actor_email, details->>''actor_email'')';
          EXECUTE 'ALTER TABLE audit_logs ALTER COLUMN details DROP NOT NULL';
        END IF;
      END $$;
    `);
    if (legacySchema?.found) {
      const [existingMarker] = await s`SELECT id FROM audit_logs WHERE action = 'audit_log_schema_repaired' LIMIT 1`;
      if (!existingMarker) {
        await s`INSERT INTO audit_logs ${s({
          actor_id: "system",
          actor_email: "system",
          action: "audit_log_schema_repaired",
          table_name: "audit_logs",
          payload: { legacy_columns_mapped: true },
        })}`;
      }
    }
  })();
  await auditLogSchemaReady;
}
