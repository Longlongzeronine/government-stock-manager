import { createServerFn } from "@tanstack/react-start";
import { assertAuthenticatedFromRequest, assertFormAccessFromRequest, assertInventoryWriteFromRequest, getPermittedFormKeysFromRequest } from "@/lib/form-access.server";

import {
  getRestConfig,
  getRestWriteConfig,
  isWorkersRuntime,
  sbDelete,
  sbInsert,
  sbRpc,
  sbSelect,
  sbSelectService,
  sbUpdate,
} from "@/lib/supabase-rest";
import { classifyInventoryItem } from "@/lib/item-classification";

let localSchemaReady: Promise<void> | null = null;

// Helper to get local DB on the server
async function getDb() {
  const { ensureSchema, getSql } = await import("@/lib/local-db");
  localSchemaReady ??= ensureSchema().then(() => undefined);
  await localSchemaReady;
  return getSql();
}

/**
 * Run `local` (direct Postgres) first; on the deployed Worker that connection
 * fails, so fall back to hosted Supabase over HTTPS (`remote`).
 * Read handlers pass a remote fallback; write handlers too, so the online
 * site keeps working while local dev keeps using Postgres directly.
 *
 * NOTE: on Workers, skip the local attempt entirely — ensureSchema() would
 * retry a dead localhost connection for ~30s per request before the fallback
 * ever runs (that's the "still empty / timeout" behaviour).
 */
async function withDbFallback<T>(
  local: (sql: any) => Promise<T>,
  remote: () => Promise<T>,
): Promise<T> {
  if (isWorkersRuntime()) {
    return remote();
  }
  try {
    const sql = await getDb();
    return await local(sql);
  } catch (error) {
    // Do not replay writes against hosted Supabase for validation, unique, or
    // business-rule failures from a reachable local DB. Fallback only when the
    // local PostgreSQL connection itself is unavailable.
    if (!getRestConfig() || !isLocalDatabaseUnavailable(error)) throw error;
    try {
      return await remote();
    } catch (remoteError) {
      console.error(
        "local db failed, supabase fallback also failed:",
        remoteError,
      );
      throw error;
    }
  }
}

function isLocalDatabaseUnavailable(error: unknown) {
  const value = error as { code?: string; message?: string };
  return Boolean(
    value?.code && (/^08/.test(value.code) || ["ECONNREFUSED", "ECONNRESET", "ETIMEDOUT", "EHOSTUNREACH"].includes(value.code))
    || /connect(?:ion)? (?:refused|timeout|terminated)|connection closed unexpectedly|econnrefused|etimedout|ehostunreach|proxy request failed,?\s*cannot connect to the specified address/i.test(value?.message || ""),
  );
}

function stockCardBalanceMap(movements: any[]) {
  const balances = new Map<string, number>();
  for (const movement of movements) {
    const source = String(movement.source_form_type || "").toUpperCase();
    const reference = String(movement.remarks || "").split("|")[0].trim().toUpperCase();
    if (source !== "IAR" && source !== "RIS" && !reference.startsWith("IAR ") && !reference.startsWith("RIS ")) continue;
    const itemId = String(movement.item_id || "");
    if (!itemId) continue;
    const type = String(movement.type || "").toUpperCase();
    const sign = type === "IN" ? 1 : type === "OUT" ? -1 : 0;
    balances.set(itemId, (balances.get(itemId) || 0) + sign * Number(movement.quantity || 0));
  }
  return balances;
}

function withStockCardQuantity(item: any, balances: Map<string, number>) {
  return balances.has(String(item.id))
    ? { ...item, stored_quantity: item.quantity, quantity: balances.get(String(item.id)) }
    : item;
}

function buildPriceBalances(receipts: any[], issues: any[]) {
  const lots = receipts.map((row) => ({
    id: String(row.id), item_id: String(row.item_id), unit_cost: Number(row.unit_cost) || 0,
    quantity: Number(row.quantity) || 0, created_at: String(row.created_at || ""), iar_no: String(row.iar_no || ""),
  })).sort((a, b) => a.created_at.localeCompare(b.created_at));
  for (const issue of [...issues].sort((a, b) => String(a.created_at || "").localeCompare(String(b.created_at || "")))) {
    let remaining = Number(issue.quantity) || 0;
    const matched = issue.source_line_id ? lots.find((lot) => lot.id === String(issue.source_line_id)) : null;
    const targets = matched ? [matched] : lots.filter((lot) => lot.item_id === String(issue.item_id));
    for (const lot of targets) {
      const deducted = Math.min(lot.quantity, remaining);
      lot.quantity -= deducted;
      remaining -= deducted;
      if (remaining <= 0) break;
    }
  }
  return lots.filter((lot) => lot.quantity > 0).reduce((map, lot) => {
    const rows = map.get(lot.item_id) || [];
    rows.push({ id: lot.id, iar_no: lot.iar_no, unit_cost: lot.unit_cost, quantity: lot.quantity });
    map.set(lot.item_id, rows);
    return map;
  }, new Map<string, { id: string; iar_no: string; unit_cost: number; quantity: number }[]>());
}

function cleanBarcode(row: any) {
  return row?.barcode_value && String(row.barcode_value) === String(row.id)
    ? null
    : (row?.barcode_value ?? null);
}

function withCategorySupplier(row: any) {
  return {
    ...row,
    barcode_value: cleanBarcode(row),
    category: row.category?.id
      ? { id: row.category.id, name: row.category.name }
      : null,
    supplier: row.supplier?.id
      ? { id: row.supplier.id, name: row.supplier.name }
      : null,
  };
}

async function fetchCategoriesById(ids: string[]) {
  const uniq = [...new Set(ids.filter(Boolean))];
  if (uniq.length === 0) return new Map<string, any>();
  const rows = await sbSelect(
    "categories",
    `select=id,name&id=in.(${uniq.join(",")})`,
  );
  return new Map(rows.map((c: any) => [String(c.id), c]));
}

async function fetchSuppliersById(ids: string[]) {
  const uniq = [...new Set(ids.filter(Boolean))];
  if (uniq.length === 0) return new Map<string, any>();
  const rows = await sbSelect(
    "suppliers",
    `select=id,name&id=in.(${uniq.join(",")})`,
  );
  return new Map(rows.map((s: any) => [String(s.id), s]));
}

async function resolveHostedCategoryId(categoryId: unknown, categoryName: unknown) {
  const id = String(categoryId || "").trim();
  const name = String(categoryName || "").trim();
  if (id && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id)) {
    const matches = await sbSelect("categories", `select=id&id=eq.${encodeURIComponent(id)}&limit=1`);
    if (matches.length) return String(matches[0].id);
  }
  if (!name) return null;
  const matches = await sbSelect("categories", `select=id,name&name=ilike.${encodeURIComponent(name)}&limit=2000`);
  const existing = matches.find((category: any) => String(category.name || "").trim().toLocaleLowerCase() === name.toLocaleLowerCase());
  if (existing) return String(existing.id);
  try {
    const created = await sbInsert("categories", { name }, getRestWriteConfig());
    return String((created as any).id);
  } catch (error) {
    // A concurrent category creation may win between lookup and insert.
    const refreshed = await sbSelect("categories", `select=id,name&name=ilike.${encodeURIComponent(name)}&limit=2000`);
    const raced = refreshed.find((category: any) => String(category.name || "").trim().toLocaleLowerCase() === name.toLocaleLowerCase());
    if (raced) return String(raced.id);
    throw error;
  }
}

async function attachCategorySupplier(rows: any[]) {
  const cats = await fetchCategoriesById(
    rows.map((r: any) => String(r.category_id || "")),
  );
  const sups = await fetchSuppliersById(
    rows.map((r: any) => String(r.supplier_id || "")),
  );
  return rows.map((r: any) =>
    withCategorySupplier({
      ...r,
      category: r.category_id
        ? (cats.get(String(r.category_id)) ?? null)
        : null,
      supplier: r.supplier_id
        ? (sups.get(String(r.supplier_id)) ?? null)
        : null,
    }),
  );
}

async function ensureItemCodes(sql: any) {
  await sql`
    UPDATE items
    SET qr_code_value = 'ITEM:' || id::text
    WHERE qr_code_value IS NULL OR btrim(qr_code_value) = ''
  `;
}

async function nextStockNumber(sql: any) {
  const [row] = await sql`
    SELECT COALESCE(MAX(NULLIF(stock_number, '')::INTEGER), 0) + 1 AS next_number
    FROM items
    WHERE stock_number ~ '^[0-9]+$'
  `;
  return String(Number(row?.next_number || 1)).padStart(3, "0");
}

async function ensureLocalStockNumbers(sql: any) {
  await sql.begin(async (tx: any) => {
    await tx`SELECT pg_advisory_xact_lock(hashtextextended('inventory-stock-number-sequence', 0))`;
    const missing = await tx`
      SELECT id FROM items
      WHERE stock_number IS NULL OR btrim(stock_number) = ''
      ORDER BY sort_order ASC NULLS LAST, created_at ASC, id
      FOR UPDATE
    `;
    for (const item of missing) {
      const stockNumber = await nextStockNumber(tx);
      await tx`UPDATE items SET stock_number = ${stockNumber} WHERE id = ${item.id}`;
    }
  });
}

function assignMissingStockNumbers(rows: any[]) {
  const numbered = rows.map((row) => ({ ...row }));
  const highest = numbered.reduce((max, row) => {
    const value = String(row.stock_number || "").trim();
    return /^\d+$/.test(value) ? Math.max(max, Number(value)) : max;
  }, 0);
  let next = highest + 1;
  const missing = numbered
    .filter((row) => !String(row.stock_number || "").trim())
    .sort((a, b) =>
      (Number(a.sort_order ?? Number.MAX_SAFE_INTEGER) - Number(b.sort_order ?? Number.MAX_SAFE_INTEGER)) ||
      String(a.created_at || "").localeCompare(String(b.created_at || "")) ||
      String(a.id).localeCompare(String(b.id)),
    );
  for (const row of missing) {
    row.stock_number = String(next++).padStart(3, "0");
  }
  return { numbered, missing };
}

// ============================================
// ITEMS
// ============================================

function normalizeUnit(value: unknown, itemName = "") {
  const unit = String(value ?? "").trim().toLowerCase();
  const name = itemName.toLowerCase();
  if (!unit || /^\d+(\.\d+)?$/.test(unit)) {
    if (/air conditioning|air cooler/.test(name)) return "unit";
    if (/ticket/.test(name)) return "ticket";
    return "pieces";
  }
  const aliases: Record<string, string> = {
    pc: "pieces", pcs: "pieces", piece: "pieces", pieces: "pieces", each: "pieces", ea: "pieces",
    gal: "gallon", gallon: "gallon", gallons: "gallon",
    btl: "bottle", bottle: "bottle", bottles: "bottle",
    pkt: "pack", packs: "pack", box: "box", boxes: "box", set: "set", sets: "set",
    roll: "roll", rolls: "roll", ream: "ream", reams: "ream", unit: "unit", units: "unit",
    ticket: "ticket", tickets: "ticket",
  };
  return aliases[unit] || unit;
}

export const listItems = createServerFn({ method: "GET" }).handler(async () => {
  await assertAuthenticatedFromRequest();
  return withDbFallback(
    async (sql) => {
      await ensureItemCodes(sql);
      await ensureLocalStockNumbers(sql);
      const rows = await sql`
        SELECT
          i.*,
          row_to_json(c.*) AS category,
          row_to_json(s.*) AS supplier
        FROM items i
        LEFT JOIN categories c ON c.id = i.category_id
        LEFT JOIN suppliers s ON s.id = i.supplier_id
        ORDER BY i.sort_order ASC NULLS LAST, i.name ASC
      `;
      const ledgerRows = await sql`
        SELECT item_id,
          SUM(CASE WHEN type = 'IN' THEN quantity WHEN type = 'OUT' THEN -quantity ELSE 0 END) AS balance
        FROM transactions
        WHERE upper(coalesce(source_form_type, '')) IN ('IAR', 'RIS')
          OR upper(split_part(coalesce(remarks, ''), '|', 1)) LIKE 'IAR %'
          OR upper(split_part(coalesce(remarks, ''), '|', 1)) LIKE 'RIS %'
        GROUP BY item_id
      `;
      const receipts = await sql`SELECT ii.id, ii.item_id, ii.unit_cost, ii.quantity, ii.created_at, f.iar_no FROM iar_items ii JOIN iar_forms f ON f.id = ii.iar_id ORDER BY ii.created_at ASC`;
      const issues = await sql`SELECT item_id, source_line_id, quantity, created_at FROM transactions WHERE type = 'OUT' ORDER BY created_at ASC`;
      const prices = buildPriceBalances(receipts, issues);
      const balances = new Map<string, number>(
        ledgerRows.map((row: any) => [String(row.item_id), Number(row.balance) || 0]),
      );
      return rows.map((r: any) => withStockCardQuantity({
        ...r,
        price_balances: prices.get(String(r.id)) || [],
        barcode_value: r.barcode_value && String(r.barcode_value) === String(r.id) ? null : r.barcode_value,
        category: r.category?.id
          ? { id: r.category.id, name: r.category.name }
          : null,
        supplier: r.supplier?.id
          ? { id: r.supplier.id, name: r.supplier.name }
          : null,
      }, balances));
    },
    async () => {
      const rows = await sbSelect(
        "items",
        "select=*,category:categories(id,name),supplier:suppliers(id,name)&order=name.asc&limit=2000",
      );
      const { numbered, missing } = assignMissingStockNumbers(rows);
      let finalRows = numbered;
      let stockNumberColumnMissing = false;
      if (missing.length > 0) {
        try {
          await sbRpc("ensure_stock_numbers", {
            p_item_ids: missing.map((item) => item.id),
          });
          finalRows = await sbSelect(
            "items",
            "select=*,category:categories(id,name),supplier:suppliers(id,name)&order=name.asc&limit=2000",
          );
        } catch (error) {
          // Older hosted projects may not have the repair RPC yet. Fall back
          // to writing the stable generated numbers directly below.
          stockNumberColumnMissing = missingItemColumn(error) === "stock_number";
          if (!stockNumberColumnMissing) {
            console.warn("Stock number RPC unavailable; repairing item rows via REST:", error);
          }
        }
      }
      if (missing.length > 0 && finalRows === numbered && !stockNumberColumnMissing) {
        for (const item of missing) {
          try {
            await sbUpdate(
              "items",
              `id=eq.${encodeURIComponent(item.id)}`,
              { stock_number: item.stock_number },
              getRestWriteConfig(),
            );
          } catch (error) {
            // Keep generated number visible in this response even if a hosted
            // deployment has not granted the REST key permission to repair rows.
            if (missingItemColumn(error) === "stock_number") {
              stockNumberColumnMissing = true;
              console.warn("Hosted items schema lacks stock_number; generated values are response-only until migrations apply.");
              break;
            }
            console.error(`Unable to save stock number for item ${item.id}:`, error);
          }
        }
      }
      let balances = new Map<string, number>();
      try {
        const movements = await sbSelect<any>(
          "transactions",
          "select=item_id,type,quantity,source_form_type,remarks&limit=10000",
        );
        balances = stockCardBalanceMap(movements);
      } catch (error) {
        console.error("Unable to load stock card balances for inventory:", error);
      }
      let prices = new Map<string, { id: string; iar_no: string; unit_cost: number; quantity: number }[]>();
      try {
        const [receipts, issues] = await Promise.all([
          sbSelectService<any>("iar_items", "select=id,item_id,unit_cost,quantity,created_at,iar:iar_forms(iar_no)&order=created_at.asc&limit=10000"),
          sbSelectService<any>("transactions", "select=item_id,source_line_id,quantity,created_at&type=eq.OUT&order=created_at.asc&limit=10000"),
        ]);
        prices = buildPriceBalances(receipts.map((row: any) => ({ ...row, iar_no: row.iar?.iar_no })), issues);
      } catch (error) {
        console.error("Unable to load inventory cost quantities:", error);
      }
      return finalRows.map((r: any) => withStockCardQuantity({ ...withCategorySupplier(r), price_balances: prices.get(String(r.id)) || [] }, balances));
    },
  ).catch((e: any) => {
    console.error("listItems error:", e);
    return [];
  });
});

export const listPropertyUnits = createServerFn({ method: "GET" }).handler(async () => {
  await assertAuthenticatedFromRequest();
  return withDbFallback(
    async (sql) => await sql`SELECT p.*, f.iar_no FROM property_units p
      LEFT JOIN iar_items ii ON ii.id=p.iar_item_id
      LEFT JOIN iar_forms f ON f.id=ii.iar_id
      ORDER BY p.item_id, p.sequence_no`,
    async () => {
      const rows: any[] = [];
      for (let offset = 0;; offset += 1000) {
        const page = await sbSelect<any>("property_units", `select=*,iar:iar_items(iar:iar_forms(iar_no))&order=property_number.asc&limit=1000&offset=${offset}`);
        rows.push(...page.map((row: any) => ({ ...row, iar_no: row.iar?.iar?.iar_no || null, iar: undefined })));
        if (page.length < 1000) return rows;
      }
    },
  );
});

export const listPropertyUnitEvents = createServerFn({ method: "GET" })
  .inputValidator((d: { property_unit_id: string }) => d)
  .handler(async ({ data }) => {
    await assertAuthenticatedFromRequest();
    return withDbFallback(
      async (sql) => await sql`SELECT * FROM property_unit_events WHERE property_unit_id=${data.property_unit_id} ORDER BY created_at DESC`,
      async () => await sbSelect("property_unit_events", `select=*&property_unit_id=eq.${encodeURIComponent(data.property_unit_id)}&order=created_at.desc&limit=1000`),
    );
  });

export const updatePropertyUnit = createServerFn({ method: "POST" })
  .inputValidator((d: { id: string; property_number: string; status: string; custodian_name?: string | null; office?: string | null; physical_location?: string | null }) => d)
  .handler(async ({ data }) => {
    await assertInventoryWriteFromRequest();
    const propertyNumber = String(data.property_number || "").trim();
    if (!propertyNumber) throw new Error("Property number is required.");
    if (!["available", "issued", "returned", "lost", "damaged", "disposed"].includes(data.status))
      throw new Error("Choose a resolved property status.");
    if (data.status === "issued" && (!String(data.custodian_name || "").trim() || !String(data.office || "").trim()))
      throw new Error("Issued property requires an accountable person and office.");
    return withDbFallback(
      async (sql) => sql.begin(async (tx: any) => {
        const [before] = await tx`SELECT * FROM property_units WHERE id=${data.id} FOR UPDATE`;
        if (!before) throw new Error("Property record was not found.");
        if (!before.needs_review && (data.status !== before.status ||
          String(data.custodian_name || "").trim() !== String(before.custodian_name || "").trim() ||
          String(data.office || "").trim() !== String(before.office || "").trim()))
          throw new Error("Use a property issuance or transfer form to change accountability.");
        const [row] = await tx`UPDATE property_units SET property_number=${propertyNumber}, status=${data.status},
          custodian_name=${String(data.custodian_name || "").trim() || null}, office=${String(data.office || "").trim() || null},
          physical_location=${String(data.physical_location || "").trim() || null}, needs_review=false, updated_at=now()
          WHERE id=${data.id} RETURNING *`;
        await tx`UPDATE items SET quantity=greatest(coalesce(quantity,0)
            + ${["available", "returned"].includes(row.status) ? 1 : 0}
            - ${["available", "returned"].includes(before.status) ? 1 : 0},0),
          issued_quantity=(SELECT count(*) FROM property_units
            WHERE item_id=${before.item_id} AND status IN ('issued','unreconciled'))
          WHERE id=${before.item_id}`;
        await tx`INSERT INTO property_unit_events ${tx({ property_unit_id: data.id, event_type: "reconciled",
          from_custodian: before.custodian_name, to_custodian: row.custodian_name,
          from_office: before.office, to_office: row.office,
          from_location: before.physical_location, to_location: row.physical_location,
          notes: before.needs_review ? "Historical property reconciled" : "Property details updated" })}`;
        return row;
      }),
      async () => sbRpc("update_property_unit", { p_id: data.id, p_property_number: propertyNumber,
        p_status: data.status, p_custodian: data.custodian_name || null, p_office: data.office || null,
        p_location: data.physical_location || null }, getRestWriteConfig()),
    );
  });

export const getItem = createServerFn({ method: "GET" })
  .inputValidator((d: { id: string }) => d)
  .handler(async ({ data }) => {
    return withDbFallback(
      async (sql) => {
        const value = data.id.trim();
        const withoutPrefix = value.replace(/^ITEM:/i, "");
        const [row] = await sql`
          SELECT i.*,
            row_to_json(c.*) AS category,
            row_to_json(s.*) AS supplier
          FROM items i
          LEFT JOIN categories c ON c.id = i.category_id
          LEFT JOIN suppliers s ON s.id = i.supplier_id
          WHERE i.id::text = ${withoutPrefix}
             OR i.barcode_value = ${withoutPrefix}
             OR i.qr_code_value = ${value}
          LIMIT 1
        `;
        if (!row) return null;
        return {
          ...row,
          barcode_value: row.barcode_value && String(row.barcode_value) === String(row.id) ? null : row.barcode_value,
          category: row.category?.id
            ? { id: row.category.id, name: row.category.name }
            : null,
          supplier: row.supplier?.id
            ? { id: row.supplier.id, name: row.supplier.name }
            : null,
        };
      },
      async () => {
        const value = data.id.trim();
        const withoutPrefix = value.replace(/^ITEM:/i, "").replace(/'/g, "");
        const rows = await sbSelect(
          "items",
          `select=*,category:categories(id,name),supplier:suppliers(id,name)&or=(id.eq.${encodeURIComponent(withoutPrefix)},barcode_value.eq.${encodeURIComponent(withoutPrefix)},qr_code_value.eq.${encodeURIComponent(value)})&limit=1`,
        );
        if (!rows.length) return null;
        return withCategorySupplier(rows[0]);
      },
    );
  });

function itemWritePayload(data: any, extra: Record<string, unknown> = {}) {
  // Inventory is the base record: derive the classification from type + cost so
  // the Forms Flow tabs (Supplies / Semi-Expendable / PPE) stay in sync, even on
  // hosted Supabase where the auto-classify trigger may be absent.
  const classification = classifyInventoryItem(
    data.item_type,
    data.acquisition_cost,
  );
  return {
    name: data.name,
    description: data.description ?? null,
    category_id: data.category_id || null,
    supplier_id: data.supplier_id || null,
    item_type: data.item_type || "supply",
    inventory_classification:
      data.inventory_classification ?? classification.inventory_classification,
    semi_expendable_tier:
      data.semi_expendable_tier ?? classification.semi_expendable_tier,
    quantity: Number(data.quantity) || 0,
    unit: normalizeUnit(data.unit, data.name),
    reorder_level: Number(data.reorder_level) || 10,
    acquisition_cost: Number(data.acquisition_cost) || 0,
    barcode_value: data.barcode_value || null,
    qr_code_value: data.qr_code_value || null,
    stock_number: data.stock_number || null,
    jan_quantity: Number(data.jan_quantity) || 0,
    feb_quantity: Number(data.feb_quantity) || 0,
    mar_quantity: Number(data.mar_quantity) || 0,
    apr_quantity: Number(data.apr_quantity) || 0,
    may_quantity: Number(data.may_quantity) || 0,
    jun_quantity: Number(data.jun_quantity) || 0,
    jul_quantity: Number(data.jul_quantity) || 0,
    aug_quantity: Number(data.aug_quantity) || 0,
    sep_quantity: Number(data.sep_quantity) || 0,
    oct_quantity: Number(data.oct_quantity) || 0,
    nov_quantity: Number(data.nov_quantity) || 0,
    dec_quantity: Number(data.dec_quantity) || 0,
    ...extra,
  };
}

const itemMonthlyQuantityFields = [
  "jan_quantity", "feb_quantity", "mar_quantity", "apr_quantity",
  "may_quantity", "jun_quantity", "jul_quantity", "aug_quantity",
  "sep_quantity", "oct_quantity", "nov_quantity", "dec_quantity",
];

function omitItemMonthlyQuantities(payload: Record<string, unknown>) {
  const result = { ...payload };
  for (const field of itemMonthlyQuantityFields) delete result[field];
  return result;
}

function missingItemColumn(error: unknown) {
  const match = String((error as Error)?.message || error).match(
    /Could not find the '([^']+)' column/i,
  );
  return match?.[1] || null;
}

async function sbInsertWithOptionalColumns<T = any>(
  table: string,
  row: Record<string, unknown>,
  optionalColumns: readonly string[],
  writeCfg: { url: string; key: string } | null = null,
): Promise<T> {
  let payload = { ...row };
  const optional = new Set(optionalColumns);
  for (;;) {
    try {
      return await sbInsert<T>(table, payload, writeCfg);
    } catch (error) {
      const column = missingItemColumn(error);
      if (!column || !optional.delete(column)) throw error;
      delete payload[column];
    }
  }
}

function omitUnsupportedItemColumn(
  payload: Record<string, unknown>,
  column: string,
) {
  if (itemMonthlyQuantityFields.includes(column))
    return omitItemMonthlyQuantities(payload);
  const result = { ...payload };
  delete result[column];
  return result;
}

export const createItem = createServerFn({ method: "POST" })
  .inputValidator((d: any) => d)
  .handler(async ({ data }) => {
    const name = String(data.name || "").trim();
    if (!name) throw new Error("Item name is required.");
    const auditArea = String(data.audit_area || "Inventory");
    const { audit_area: _auditArea, ...itemInput } = data;
    const itemData = {
      ...itemInput,
      name,
      description: String(data.description || "").trim() || null,
    };
    const targetClass = classifyInventoryItem(itemData.item_type, itemData.acquisition_cost).inventory_classification;
    const created = await withDbFallback(
      async (sql) => {
        return sql.begin(async (tx: any) => {
          await tx`SELECT pg_advisory_xact_lock(hashtextextended(
            lower(btrim(${itemData.name})) || '|' || lower(btrim(coalesce(${itemData.description}, ''))), 0
          ))`;
          const [duplicate] = await tx`
            SELECT id FROM items
            WHERE lower(btrim(name)) = lower(btrim(${itemData.name}))
              AND lower(btrim(coalesce(description, ''))) = lower(btrim(coalesce(${itemData.description}, '')))
              AND inventory_classification = ${targetClass}
            LIMIT 1
          `;
          if (duplicate) throw new Error("Matching inventory item already exists. Select or edit the existing item to avoid a duplicate master record.");
          const [maxRow] = await tx`SELECT COALESCE(MAX(sort_order), 0) AS m FROM items`;
          const nextSort = Number(maxRow.m) + 1;
          await tx`SELECT pg_advisory_xact_lock(hashtextextended('inventory-stock-number-sequence', 0))`;
          const [row] = await tx`
            INSERT INTO items ${tx(itemWritePayload(itemData, { stock_number: itemData.stock_number || await nextStockNumber(tx), sort_order: nextSort }))}
            RETURNING *
          `;
          const [codedRow] = await tx`
            UPDATE items
            SET qr_code_value = COALESCE(NULLIF(btrim(qr_code_value), ''), 'ITEM:' || id::text)
            WHERE id = ${row.id}
            RETURNING *
          `;
          return codedRow;
        });
      },
      async () => {
        const writeCfg = getRestWriteConfig();
        const matches = await sbSelect("items", `select=id,name,description,inventory_classification&name=ilike.${encodeURIComponent(itemData.name)}&limit=2000`);
        if (matches.some((item: any) => item.inventory_classification === targetClass && String(item.name || "").trim().toLocaleLowerCase() === itemData.name.toLocaleLowerCase() && String(item.description || "").trim().toLocaleLowerCase() === String(itemData.description || "").trim().toLocaleLowerCase())) {
          throw new Error("Matching inventory item already exists. Select or edit the existing item to avoid a duplicate master record.");
        }
        const hostedCategoryId = await resolveHostedCategoryId(itemData.category_id, itemData.category_name);
        let payload: Record<string, unknown> = itemWritePayload({ ...itemData, category_id: hostedCategoryId });
        let monthlyQuantitiesSaved = true;
        let legacySchemaUsed = false;
        let created: any;
        const optionalHostedColumns = new Set([
          ...itemMonthlyQuantityFields,
          "stock_number",
          "qr_code_value",
          "inventory_classification",
          "semi_expendable_tier",
        ]);
        // Keep Add new item usable while a hosted project catches up with app
        // migrations. Each retry removes only a known optional app field.
        for (;;) {
          try {
            created = await sbInsert("items", payload, writeCfg);
            break;
          } catch (error) {
            const column = missingItemColumn(error);
            if (!column || !optionalHostedColumns.has(column)) throw error;
            if (itemMonthlyQuantityFields.includes(column))
              monthlyQuantitiesSaved = false;
            legacySchemaUsed = true;
            payload = omitUnsupportedItemColumn(payload, column);
          }
        }
        let updated: any[] = [];
        if (!("qr_code_value" in payload)) {
          const qr = (created as any).qr_code_value?.trim()
            ? (created as any).qr_code_value
            : `ITEM:${(created as any).id}`;
          updated = await sbUpdate("items", `id=eq.${(created as any).id}`, {
            qr_code_value: qr,
          }, writeCfg);
        }
        return {
          ...(updated[0] ?? created),
          monthlyQuantitiesSaved,
          legacySchemaUsed,
        };
      },
    );
    return { ...created, audit_area: auditArea };
  });

async function importItemsHosted(items: any[]) {
  if (!Array.isArray(items) || items.length > 5000) {
    throw new Error("Import must contain at most 5,000 rows.");
  }
  const existing = await sbSelect<any>(
    "items",
    "select=id,name,description,item_type,acquisition_cost,inventory_classification,barcode_value,stock_number,sort_order&order=name.asc&limit=10000",
  );
  const names = new Map<string, { id: string | null; barcode: string | null; description: string | null }>();
  const codes = new Map<string, { id: string | null; name: string; description: string | null }>();
  for (const item of existing) {
    const nameKey = `${item.inventory_classification || classifyInventoryItem(item.item_type, item.acquisition_cost).inventory_classification}|${String(item.name || "").trim().toLowerCase()}`;
    const barcode = String(item.barcode_value || "").trim();
    if (!names.has(nameKey)) names.set(nameKey, { id: item.id, barcode: barcode || null, description: item.description || null });
    if (barcode && !codes.has(barcode.toLowerCase())) codes.set(barcode.toLowerCase(), { id: item.id, name: String(item.name).trim(), description: item.description || null });
  }
  let added = 0;
  let skipped = 0;
  let updated = 0;
  let nextSort = existing.reduce((max, item) => Math.max(max, Number(item.sort_order) || 0), 0) + 1;
  let nextStock = existing.reduce((max, item) => {
    const value = String(item.stock_number || "").trim();
    return /^\d+$/.test(value) ? Math.max(max, Number(value)) : max;
  }, 0) + 1;
  const optionalColumns = new Set([...itemMonthlyQuantityFields, "stock_number"]);
  const isUuidCode = (value: string) => /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value);

  const importPayload = (item: any, name: string, barcode: string | null, categoryId: string | null, description: string | null) => ({
    name,
    description: item.description ? String(item.description).trim() : description,
    category_id: categoryId,
    item_type: item.item_type || "supply",
    quantity: Number(item.quantity) || 0,
    unit: normalizeUnit(item.unit, name),
    reorder_level: Number(item.reorder_level) || 10,
    acquisition_cost: Number(item.acquisition_cost) || 0,
    barcode_value: barcode,
    jan_quantity: Number(item.jan_quantity) || 0,
    feb_quantity: Number(item.feb_quantity) || 0,
    mar_quantity: Number(item.mar_quantity) || 0,
    apr_quantity: Number(item.apr_quantity) || 0,
    may_quantity: Number(item.may_quantity) || 0,
    jun_quantity: Number(item.jun_quantity) || 0,
    jul_quantity: Number(item.jul_quantity) || 0,
    aug_quantity: Number(item.aug_quantity) || 0,
    sep_quantity: Number(item.sep_quantity) || 0,
    oct_quantity: Number(item.oct_quantity) || 0,
    nov_quantity: Number(item.nov_quantity) || 0,
    dec_quantity: Number(item.dec_quantity) || 0,
  });

  const save = async (payload: Record<string, unknown>, id?: string) => {
    let record = { ...payload };
    for (;;) {
      try {
        if (id) {
          await sbUpdate("items", `id=eq.${encodeURIComponent(id)}`, record, getRestWriteConfig());
        } else {
          await sbInsert("items", record, getRestWriteConfig());
        }
        return;
      } catch (error) {
        const column = missingItemColumn(error);
        if (!column || !optionalColumns.has(column)) throw error;
        record = omitUnsupportedItemColumn(record, column);
      }
    }
  };

  for (const item of items) {
    const name = String(item?.name || "").trim();
    const barcode = String(item?.barcode_value || "").trim();
    const nameKey = `${classifyInventoryItem(item.item_type, item.acquisition_cost).inventory_classification}|${name.toLowerCase()}`;
    const codeKey = barcode.toLowerCase();
    if (!name) {
      skipped += 1;
      continue;
    }

    let categoryId: string | null = null;
    const categoryName = String(item.category_name || "").trim();
    if (categoryName) categoryId = await resolveHostedCategoryId(null, categoryName);

    if (codeKey) {
      const existingByCode = codes.get(codeKey);
      if (existingByCode?.id) {
        await save(importPayload(item, name, barcode, categoryId, existingByCode.description), existingByCode.id);
        updated += 1;
        continue;
      }
      if (existingByCode) {
        skipped += 1;
        continue;
      }
    } else {
      const existingMatch = names.get(nameKey);
      if (existingMatch) {
        if (existingMatch.id && (!existingMatch.barcode || isUuidCode(existingMatch.barcode))) {
          await save(importPayload(item, name, null, categoryId, existingMatch.description), existingMatch.id);
          updated += 1;
        } else {
          skipped += 1;
        }
        continue;
      }
    }

    const payload = importPayload(item, name, barcode || null, categoryId, null);
    await save({ ...payload, stock_number: String(nextStock).padStart(3, "0"), sort_order: nextSort });
    nextStock += 1;
    nextSort += 1;
    if (!names.has(nameKey)) names.set(nameKey, { id: null, barcode: barcode || null, description: item.description || null });
    if (codeKey) codes.set(codeKey, { id: null, name, description: item.description || null });
    added += 1;
  }

  for (const item of existing) {
    const barcode = String(item.barcode_value || "");
    if (barcode && barcode === String(item.id) && isUuidCode(barcode)) {
      await sbUpdate("items", `id=eq.${encodeURIComponent(item.id)}`, { barcode_value: null }, getRestWriteConfig());
    }
  }
  return { added, skipped, updated };
}

export const importItems = createServerFn({ method: "POST" })
  .inputValidator((d: { items: any[] }) => d)
  .handler(async ({ data }) => {
    return withDbFallback(async (sql) => {
    const existing = await sql`SELECT id, name, description, item_type, acquisition_cost, inventory_classification, barcode_value FROM items ORDER BY (barcode_value IS NOT NULL) DESC, name ASC`;
    const names = new Map<string, { id: string | null; barcode: string | null; description: string | null }>();
    const codes = new Map<string, { id: string | null; name: string; description: string | null }>();
    for (const item of existing as any[]) {
      const nameKey = `${item.inventory_classification || classifyInventoryItem(item.item_type, item.acquisition_cost).inventory_classification}|${String(item.name).trim().toLowerCase()}`;
      const barcode = String(item.barcode_value || "").trim();
      if (!names.has(nameKey)) names.set(nameKey, { id: item.id, barcode: barcode || null, description: item.description || null });
      if (barcode && !codes.has(barcode.toLowerCase())) codes.set(barcode.toLowerCase(), { id: item.id, name: String(item.name).trim(), description: item.description || null });
    }
    let added = 0;
    let skipped = 0;
    let updated = 0;
    let nextSort = Number((await sql`SELECT COALESCE(MAX(sort_order), 0) AS m FROM items`)[0].m) + 1;

    const payload = (item: any, name: string, barcode: string | null, categoryId: string | null, existingDescription: string | null) => ({
      name,
      description: item.description ? String(item.description).trim() : existingDescription,
      category_id: categoryId,
      item_type: item.item_type || "supply",
      quantity: Number(item.quantity) || 0,
      unit: normalizeUnit(item.unit, name),
      reorder_level: Number(item.reorder_level) || 10,
      acquisition_cost: Number(item.acquisition_cost) || 0,
      barcode_value: barcode,
      jan_quantity: Number(item.jan_quantity) || 0,
      feb_quantity: Number(item.feb_quantity) || 0,
      mar_quantity: Number(item.mar_quantity) || 0,
      apr_quantity: Number(item.apr_quantity) || 0,
      may_quantity: Number(item.may_quantity) || 0,
      jun_quantity: Number(item.jun_quantity) || 0,
      jul_quantity: Number(item.jul_quantity) || 0,
      aug_quantity: Number(item.aug_quantity) || 0,
      sep_quantity: Number(item.sep_quantity) || 0,
      oct_quantity: Number(item.oct_quantity) || 0,
      nov_quantity: Number(item.nov_quantity) || 0,
      dec_quantity: Number(item.dec_quantity) || 0,
    });
    const isUuidCode = (c: string) => /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(c);

    for (const item of data.items || []) {
      const name = String(item.name || "").trim();
      const barcode = String(item.barcode_value || "").trim();
      const nameKey = `${classifyInventoryItem(item.item_type, item.acquisition_cost).inventory_classification}|${name.toLowerCase()}`;
      const codeKey = barcode.toLowerCase();
      if (!name) {
        skipped += 1;
        continue;
      }

      let categoryId: string | null = null;
      if (item.category_name) {
        const catName = String(item.category_name).trim();
        if (catName) {
          let [cat] = await sql`SELECT id FROM categories WHERE LOWER(name) = ${catName.toLowerCase()}`;
          if (!cat) {
            [cat] = await sql`INSERT INTO categories (name) VALUES (${catName}) RETURNING id`;
          }
          categoryId = cat?.id || null;
        }
      }

      if (codeKey) {
        const existingByCode = codes.get(codeKey);
        if (existingByCode?.id) {
          await sql`UPDATE items SET ${sql(payload(item, name, barcode, categoryId, existingByCode.description))} WHERE id = ${existingByCode.id}`;
          updated += 1;
          continue;
        }
        if (existingByCode) {
          skipped += 1;
          continue;
        }
      } else {
        const existingMatch = names.get(nameKey);
        if (existingMatch) {
          if (existingMatch.id && (!existingMatch.barcode || isUuidCode(existingMatch.barcode))) {
            await sql`UPDATE items SET ${sql(payload(item, name, null, categoryId, existingMatch.description))} WHERE id = ${existingMatch.id}`;
            updated += 1;
          } else {
            skipped += 1;
          }
          continue;
        }
      }

      await sql`
        INSERT INTO items ${sql({
          ...payload(item, name, barcode || null, categoryId, null),
          stock_number: await nextStockNumber(sql),
          sort_order: nextSort,
        })}
      `;
      nextSort += 1;
      if (!names.has(nameKey)) names.set(nameKey, { id: null, barcode: barcode || null, description: item.description || null });
      if (codeKey) codes.set(codeKey, { id: null, name, description: item.description || null });
      added += 1;
    }

    await sql`
      UPDATE items SET barcode_value = NULL
      WHERE barcode_value = id::text
        AND barcode_value ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
    `;
    return { added, skipped, updated };
    }, async () => importItemsHosted(data.items));
  });

export const updateItem = createServerFn({ method: "POST" })
  .inputValidator((d: any) => d)
  .handler(async ({ data }) => {
    return withDbFallback(
      async (sql) => {
        const classification = classifyInventoryItem(
          data.item_type,
          data.acquisition_cost,
        );
        const [row] = await sql`
          UPDATE items SET ${sql({
            name: data.name,
            description: data.description ?? null,
            category_id: data.category_id || null,
            supplier_id: data.supplier_id || null,
            item_type: data.item_type || "supply",
            inventory_classification:
              data.inventory_classification ?? classification.inventory_classification,
            semi_expendable_tier:
              data.semi_expendable_tier ?? classification.semi_expendable_tier,
            quantity: Number(data.quantity) || 0,
            unit: data.unit || "pcs",
            reorder_level: Number(data.reorder_level) || 10,
            acquisition_cost: Number(data.acquisition_cost) || 0,
            barcode_value: data.barcode_value || null,
            qr_code_value: data.qr_code_value || null,
            jan_quantity: Number(data.jan_quantity) || 0,
            feb_quantity: Number(data.feb_quantity) || 0,
            mar_quantity: Number(data.mar_quantity) || 0,
            apr_quantity: Number(data.apr_quantity) || 0,
            may_quantity: Number(data.may_quantity) || 0,
            jun_quantity: Number(data.jun_quantity) || 0,
            jul_quantity: Number(data.jul_quantity) || 0,
            aug_quantity: Number(data.aug_quantity) || 0,
            sep_quantity: Number(data.sep_quantity) || 0,
            oct_quantity: Number(data.oct_quantity) || 0,
            nov_quantity: Number(data.nov_quantity) || 0,
            dec_quantity: Number(data.dec_quantity) || 0,
          })}
          WHERE id = ${data.id}
          RETURNING *
        `;
        return row;
      },
      async () => {
        const writeCfg = getRestWriteConfig();
        const classification = classifyInventoryItem(
          data.item_type,
          data.acquisition_cost,
        );
        const hostedCategoryId = await resolveHostedCategoryId(data.category_id, data.category_name);
        const payload: Record<string, unknown> = {
          name: data.name,
          description: data.description ?? null,
          category_id: hostedCategoryId,
          supplier_id: data.supplier_id || null,
          item_type: data.item_type || "supply",
          inventory_classification:
            data.inventory_classification ?? classification.inventory_classification,
          semi_expendable_tier:
            data.semi_expendable_tier ?? classification.semi_expendable_tier,
          quantity: Number(data.quantity) || 0,
          unit: data.unit || "pcs",
          reorder_level: Number(data.reorder_level) || 10,
          acquisition_cost: Number(data.acquisition_cost) || 0,
          barcode_value: data.barcode_value || null,
          qr_code_value: data.qr_code_value || null,
        };
        const optionalHostedColumns = new Set([
          "inventory_classification",
          "semi_expendable_tier",
        ]);
        for (;;) {
          try {
            const [row] = await sbUpdate(
              "items",
              `id=eq.${data.id}`,
              payload,
              writeCfg,
            );
            return row;
          } catch (error) {
            const column = missingItemColumn(error);
            if (!column || !optionalHostedColumns.has(column)) throw error;
            optionalHostedColumns.delete(column);
            delete payload[column];
          }
        }
      },
    );
  });

const monthColumns = ["jan_quantity", "feb_quantity", "mar_quantity", "apr_quantity", "may_quantity", "jun_quantity", "jul_quantity", "aug_quantity", "sep_quantity", "oct_quantity", "nov_quantity", "dec_quantity"] as const;

export const updateItemMonthlyQuantity = createServerFn({ method: "POST" })
  .inputValidator((d: { id: string; month: number; quantity: number }) => d)
  .handler(async ({ data }) => withDbFallback(async (sql) => {
    const column = monthColumns[data.month];
    if (!column) throw new Error("Invalid month");
    const [row] = await sql`
      UPDATE items SET ${sql({ [column]: Math.max(0, Number(data.quantity) || 0) })}
      WHERE id = ${data.id}
      RETURNING *
    `;
    return row;
  }, async () => {
    const column = monthColumns[data.month];
    if (!column) throw new Error("Invalid month");
    const [row] = await sbUpdate(
      "items",
      `id=eq.${encodeURIComponent(data.id)}`,
      { [column]: Math.max(0, Number(data.quantity) || 0) },
      getRestWriteConfig(),
    );
    return row;
  }));

export const deleteItem = createServerFn({ method: "POST" })
  .inputValidator((d: { id: string }) => d)
  .handler(async ({ data }) => {
    return withDbFallback(
      async (sql) => {
        return sql.begin(async (tx: any) => {
          await tx`SELECT id FROM items WHERE id = ${data.id} FOR UPDATE`;
          // SPLC is optional in older local schemas. Check its existence before
          // querying it so an absent table does not block ordinary item edits/deletes.
          const [splcTable] = await tx`SELECT to_regclass('public.splc_entries') AS table_name`;
          let hasSplcHistory = false;
          if (splcTable?.table_name) {
            const [splc] = await tx`
              SELECT EXISTS(SELECT 1 FROM splc_entries WHERE item_id = ${data.id}) AS referenced
            `;
            hasSplcHistory = Boolean(splc?.referenced);
          }
          const [refs] = await tx`
            SELECT
              EXISTS(SELECT 1 FROM transactions WHERE item_id = ${data.id})
              OR EXISTS(SELECT 1 FROM iar_items WHERE item_id = ${data.id})
              OR EXISTS(SELECT 1 FROM ris_items WHERE item_id = ${data.id})
              OR EXISTS(SELECT 1 FROM ics_items WHERE item_id = ${data.id})
              OR EXISTS(SELECT 1 FROM par_items WHERE item_id = ${data.id})
              OR EXISTS(SELECT 1 FROM accountability_events WHERE item_id = ${data.id}) AS referenced
          `;
          if (refs?.referenced || hasSplcHistory) throw new Error("Item has transaction history and cannot be deleted. Historical records are preserved.");
          await tx`DELETE FROM items WHERE id = ${data.id}`;
          return { ok: true };
        });
      },
      async () => {
        try {
          return await sbRpc("delete_unused_inventory_item", { target_item_id: data.id });
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error);
          // Older hosted projects may not have applied the RPC migration yet.
          // Fall back to FK-protected REST delete; never bypass history constraints.
          if (!/delete_unused_inventory_item.*(schema cache|could not find the function)/i.test(message)
            && !/relation ["']?splc_entries["']? does not exist/i.test(message)) {
            throw error;
          }
          await sbDelete("items", `id=eq.${encodeURIComponent(data.id)}`, getRestWriteConfig());
          return { ok: true };
        }
      },
    );
  });

// Post header, receipt lines, stock transactions and balances atomically.
export const postIar = createServerFn({ method: "POST" })
  .inputValidator((d: any) => d)
  .handler(async ({ data }) => {
    await assertFormAccessFromRequest(`${data.property_flow === "semi-expendable" ? "semi" : data.property_flow === "ppe" ? "ppe" : "supplies"}_iar`, "post");
    const posted = await withDbFallback(
    async (sql) => sql.begin(async (tx: any) => {
      const [form] = await tx`
        INSERT INTO iar_forms ${tx({
          iar_no: data.iar_no, supplier: data.supplier || null,
          invoice_no: data.invoice_no || null, accepted_by: data.accepted_by || null,
          form_data: data.form_data || {},
          created_by: data.created_by || null, created_by_name: data.created_by_name || null,
        })} RETURNING *
      `;
      for (const line of data.lines ?? []) {
        const quantity = Number(line.quantity);
        const unitCost = Number(line.unit_cost || 0);
        if (!line.item_id || !Number.isFinite(quantity) || quantity <= 0 || !Number.isFinite(unitCost) || unitCost < 0) throw new Error("Each IAR item needs an item, positive quantity, and nonnegative unit cost.");
        const [item] = await tx`SELECT id, stock_number FROM items WHERE id = ${line.item_id} FOR UPDATE`;
        if (!item) throw new Error("Selected inventory item was not found.");
        if (!String(item.stock_number || "").trim()) {
          // Serialize number allocation across concurrent IAR posts. Existing
          // numbers (including suffixes such as 001A) remain attached to item.
          await tx`SELECT pg_advisory_xact_lock(hashtextextended('inventory-stock-number-sequence', 0))`;
          const stockNumber = await nextStockNumber(tx);
          await tx`UPDATE items SET stock_number = ${stockNumber} WHERE id = ${item.id}`;
        }
        const remarks = [`IAR ${data.iar_no}`, line.product_description ? `Description: ${line.product_description}` : "", data.supplier ? `Supplier: ${data.supplier}` : "", data.invoice_no ? `Invoice: ${data.invoice_no}` : "", unitCost ? `Unit Cost: PHP ${unitCost.toFixed(2)}` : "", line.remarks || ""].filter(Boolean).join(" | ");
        const [transaction] = await tx`INSERT INTO transactions ${tx({
          item_id: line.item_id, type: "IN", quantity, staff_id: data.created_by || null,
          staff_name: data.created_by_name || null, source_form_type: "IAR", source_form_id: form.id,
          remarks, product_description: line.product_description || null,
        })} RETURNING *`;
        // The transactions AFTER INSERT trigger is the single balance writer.
        await tx`INSERT INTO iar_items ${tx({
          iar_id: form.id, item_id: line.item_id, quantity,
          product_description: line.product_description || null,
          unit_cost: unitCost, amount: quantity * unitCost,
          remarks: line.remarks || null, transaction_id: transaction.id,
        })}`;
      }
      return form;
    }),
    async () => {
      try {
        const result = await sbRpc("post_iar", { payload: data });
        const itemIds = [...new Set((data.lines ?? []).map((line: any) => String(line.item_id || "")).filter(Boolean))];
        try {
          await sbRpc("ensure_stock_numbers", { p_item_ids: itemIds });
        } catch (error) {
          // Older hosted projects may not have the repair RPC until the stock
          // number migration is applied. Do not report a posted IAR as failed.
          console.error("IAR posted, but stock number repair failed:", error);
        }
        return result;
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        if (/post_iar.*schema cache|schema cache.*post_iar/i.test(message)) {
          throw new Error(
            "IAR posting is unavailable: hosted Supabase is missing post_iar(payload). Apply supabase/migrations/20261011000000_atomic_iar_posting.sql in the Supabase SQL Editor, then reload the schema cache.",
          );
        }
        throw error;
      }
    },
    );
    return { ...posted, iar_no: posted?.iar_no || data.iar_no, property_flow: data.property_flow || "supplies" };
  });

// ============================================
// CATEGORIES
// ============================================

export const listCategories = createServerFn({ method: "GET" }).handler(
  async () => {
    return withDbFallback(
      async (sql) => await sql`SELECT * FROM categories ORDER BY name ASC`,
      async () =>
        sbSelect("categories", "select=*&order=name.asc&limit=2000"),
    ).catch(() => []);
  },
);

export const createCategory = createServerFn({ method: "POST" })
  .inputValidator((d: any) => d)
  .handler(async ({ data }) => {
    const row = await withDbFallback(
      async (sql) => {
        const [row] = await sql`
          INSERT INTO categories ${sql({ name: data.name, description: data.description || null })}
          RETURNING *
        `;
        return row;
      },
      async () => sbInsert("categories", { name: data.name, description: data.description || null }, getRestWriteConfig()),
    );
    return { ...row, audit_area: data.audit_area || "Categories" };
  });

export const updateCategory = createServerFn({ method: "POST" })
  .inputValidator((d: any) => d)
  .handler(async ({ data }) => {
    return withDbFallback(
      async (sql) => {
        const [row] = await sql`
          UPDATE categories SET ${sql({ name: data.name, description: data.description ?? null })}
          WHERE id = ${data.id}
          RETURNING *
        `;
        return row;
      },
      async () => {
        const [row] = await sbUpdate(
          "categories",
          `id=eq.${encodeURIComponent(data.id)}`,
          { name: data.name, description: data.description ?? null },
          getRestWriteConfig(),
        );
        return row;
      },
    );
  });

export const deleteCategory = createServerFn({ method: "POST" })
  .inputValidator((d: { id: string }) => d)
  .handler(async ({ data }) => {
    return withDbFallback(
      async (sql) => {
        await sql`DELETE FROM categories WHERE id = ${data.id}`;
        return { ok: true };
      },
      async () => {
        await sbDelete("categories", `id=eq.${encodeURIComponent(data.id)}`, getRestWriteConfig());
        return { ok: true };
      },
    );
  });

// ============================================
// SUPPLIERS
// ============================================

export const listSuppliers = createServerFn({ method: "GET" }).handler(
  async () => {
    return withDbFallback(
      async (sql) => await sql`SELECT * FROM suppliers ORDER BY name ASC`,
      async () =>
        sbSelect("suppliers", "select=*&order=name.asc&limit=2000"),
    ).catch(() => []);
  },
);

export const createSupplier = createServerFn({ method: "POST" })
  .inputValidator((d: any) => d)
  .handler(async ({ data }) => {
    const payload = {
      name: data.name,
      contact: data.contact || null,
      address: data.address || null,
      notes: data.notes || null,
    };
    return withDbFallback(
      async (sql) => {
        const [row] = await sql`INSERT INTO suppliers ${sql(payload)} RETURNING *`;
        return row;
      },
      async () => sbInsert("suppliers", payload, getRestWriteConfig()),
    );
  });

export const updateSupplier = createServerFn({ method: "POST" })
  .inputValidator((d: any) => d)
  .handler(async ({ data }) => {
    const payload = {
      name: data.name,
      contact: data.contact ?? null,
      address: data.address ?? null,
      notes: data.notes ?? null,
    };
    return withDbFallback(
      async (sql) => {
        const [row] = await sql`
          UPDATE suppliers SET ${sql(payload)} WHERE id = ${data.id} RETURNING *
        `;
        return row;
      },
      async () => {
        const [row] = await sbUpdate(
          "suppliers",
          `id=eq.${encodeURIComponent(data.id)}`,
          payload,
          getRestWriteConfig(),
        );
        return row;
      },
    );
  });

export const deleteSupplier = createServerFn({ method: "POST" })
  .inputValidator((d: { id: string }) => d)
  .handler(async ({ data }) => {
    return withDbFallback(
      async (sql) => {
        await sql`DELETE FROM suppliers WHERE id = ${data.id}`;
        return { ok: true };
      },
      async () => {
        await sbDelete("suppliers", `id=eq.${encodeURIComponent(data.id)}`, getRestWriteConfig());
        return { ok: true };
      },
    );
  });

export const listTransactions = createServerFn({ method: "GET" })
  .inputValidator((d: { limit?: number } | undefined) => d ?? {})
  .handler(async ({ data }) => {
    return withDbFallback(
      async (sql) => {
        const limit = data?.limit ?? 200;
        const rows = await sql`
          SELECT
            t.*,
            row_to_json(i.*) AS item
          FROM transactions t
          LEFT JOIN items i ON i.id = t.item_id
          ORDER BY t.created_at DESC
          LIMIT ${limit}
        `;
        return rows.map((r: any) => ({
          ...r,
          item: r.item?.id
            ? { id: r.item.id, name: r.item.name, unit: r.item.unit }
            : null,
        }));
      },
      async () => {
        const limit = data?.limit ?? 200;
        const rows = await sbSelect(
          "transactions",
          `select=*,item:items(id,name,unit)&order=created_at.desc&limit=${limit}`,
        );
        return rows.map((r: any) => ({
          ...r,
          item: r.item?.id
            ? { id: r.item.id, name: r.item.name, unit: r.item.unit }
            : null,
        }));
      },
    ).catch(() => []);
  });

export const listTransactionsAsc = createServerFn({ method: "GET" })
  .inputValidator((d: { limit?: number } | undefined) => d ?? {})
  .handler(async ({ data }) => {
    return withDbFallback(
      async (sql) => {
        const limit = data?.limit ?? 5000;
        const rows = await sql`
          SELECT
            t.*,
            row_to_json(i.*) AS item
          FROM transactions t
          LEFT JOIN items i ON i.id = t.item_id
          ORDER BY t.created_at ASC
          LIMIT ${limit}
        `;
        return rows.map((r: any) => ({
          ...r,
          item: r.item?.id
            ? {
                id: r.item.id,
                name: r.item.name,
                description: r.item.description,
                stock_number: r.item.stock_number,
                unit: r.item.unit,
                quantity: r.item.quantity,
                acquisition_cost: r.item.acquisition_cost,
                inventory_classification: r.item.inventory_classification,
                semi_expendable_tier: r.item.semi_expendable_tier,
              }
            : null,
        }));
      },
      async () => {
        const limit = data?.limit ?? 5000;
        try {
          const [rows, items] = await Promise.all([
            sbSelectService<any>(
              "transactions",
              `select=*&order=created_at.asc&limit=${limit}`,
            ),
            // Hosted items have authenticated-only RLS; this server-side
            // dashboard read must use service role too.
            sbSelectService<any>(
              "items",
              "select=id,name,description,stock_number,unit,quantity,acquisition_cost,inventory_classification,semi_expendable_tier&limit=10000",
            ),
          ]);
          console.info(
            `[forms-flow] read complete tables=transactions,items counts=${rows.length},${items.length}`,
          );
          const itemsById = new Map(items.map((item: any) => [String(item.id), item]));
          return rows.map((row: any) => ({
            ...row,
            item: itemsById.get(String(row.item_id)) || null,
          }));
        } catch (error) {
          console.error(
            `[forms-flow] read failed tables=transactions,items error=${error instanceof Error ? error.message : String(error)}`,
          );
          throw error;
        }
      },
    );
  });

export const createTransaction = createServerFn({ method: "POST" })
  .inputValidator((d: any) => d)
  .handler(async ({ data }) => {
    if (data.source_form_type === "RIS") {
      const prefix = data.property_flow === "semi-expendable" ? "semi" : data.property_flow === "ppe" ? "ppe" : "supplies";
      await assertFormAccessFromRequest(`${prefix}_ris`, "issue");
    } else await assertInventoryWriteFromRequest();
    const quantity = Number(data.quantity);
    const availableFromStockCard = (movements: any[]) => movements
      .filter((movement) => {
        const source = String(movement.source_form_type || "").toUpperCase();
        const reference = String(movement.remarks || "").split("|")[0].trim().toUpperCase();
        return source === "IAR" || source === "RIS" || reference.startsWith("IAR ") || reference.startsWith("RIS ");
      })
      .reduce((balance, movement) => balance + (movement.type === "IN" ? Number(movement.quantity) : -Number(movement.quantity)), 0);
    return withDbFallback(
      async (sql) => sql.begin(async (tx: any) => {
        const [item] = await tx`
          SELECT quantity, stock_number FROM items WHERE id = ${data.item_id} FOR UPDATE
        `;
        if (!item) throw new Error("Inventory item was not found.");
        const stockCardTransactions = data.type === "OUT" && data.source_form_type === "RIS"
          ? await tx`SELECT type, quantity, source_form_type, remarks FROM transactions WHERE item_id = ${data.item_id}`
          : [];
        const available = data.source_form_type === "RIS"
          ? availableFromStockCard(stockCardTransactions)
          : Number(item.quantity);
        if (data.type === "OUT" && data.source_form_type === "RIS" && data.source_line_id) {
          const receipts = await tx`SELECT ii.id, ii.item_id, ii.unit_cost, ii.quantity, ii.created_at, f.iar_no FROM iar_items ii JOIN iar_forms f ON f.id = ii.iar_id WHERE ii.item_id = ${data.item_id} ORDER BY ii.created_at ASC`;
          const issues = await tx`SELECT item_id, source_line_id, quantity, created_at FROM transactions WHERE item_id = ${data.item_id} AND type = 'OUT' ORDER BY created_at ASC`;
          const lot = buildPriceBalances(receipts, issues).get(String(data.item_id))?.find((row) => row.id === String(data.source_line_id));
          if (!lot) throw new Error("Selected IAR price identity has no available quantity.");
          const lotAvailable = Number(lot.quantity) || 0;
          if (quantity > lotAvailable) throw new Error(`Only ${lotAvailable} units remain at selected unit price.`);
        }
        if (data.type === "OUT" && available < quantity) {
          throw new Error(`Only ${available} units are available.`);
        }
        const [row] = await tx`
          INSERT INTO transactions ${tx({
            item_id: data.item_id,
            type: data.type,
            quantity,
            staff_id: data.staff_id || null,
            staff_name: data.staff_name || null,
            remarks: data.remarks || null,
            source_form_type: data.source_form_type || null,
            source_form_id: data.source_form_id || null,
            source_line_id: data.source_line_id || null,
            property_unit_ids: Array.isArray(data.property_unit_ids) ? data.property_unit_ids : null,
          })}
          RETURNING *
        `;
        // The transactions AFTER INSERT trigger is the sole balance writer.
        return { ...row, stock_number: item.stock_number };
      }),
      async () => {
        const [item] = await sbSelect<any>(
          "items",
          `select=id,quantity,stock_number&id=eq.${encodeURIComponent(data.item_id)}&limit=1`,
        );
        if (!item) throw new Error("Inventory item was not found.");
        const stockCardTransactions = data.type === "OUT" && data.source_form_type === "RIS"
          ? await sbSelect<any>(
              "transactions",
              `select=type,quantity,source_form_type,remarks&item_id=eq.${encodeURIComponent(data.item_id)}&limit=5000`,
            )
          : [];
        const available = data.source_form_type === "RIS"
          ? availableFromStockCard(stockCardTransactions)
          : Number(item.quantity);
        if (data.type === "OUT" && data.source_form_type === "RIS" && data.source_line_id) {
          const [receipts, issues] = await Promise.all([
            sbSelect<any>("iar_items", `select=id,item_id,unit_cost,quantity,created_at,iar:iar_forms(iar_no)&item_id=eq.${encodeURIComponent(data.item_id)}&order=created_at.asc&limit=10000`),
            sbSelect<any>("transactions", `select=item_id,source_line_id,quantity,created_at&item_id=eq.${encodeURIComponent(data.item_id)}&type=eq.OUT&order=created_at.asc&limit=10000`),
          ]);
          const lot = buildPriceBalances(receipts.map((row: any) => ({ ...row, iar_no: row.iar?.iar_no })), issues)
            .get(String(data.item_id))?.find((row) => row.id === String(data.source_line_id));
          const lotAvailable = Number(lot?.quantity) || 0;
          if (quantity > lotAvailable) throw new Error(`Only ${lotAvailable} units remain at selected unit price.`);
        }
        if (data.type === "OUT" && available < quantity) {
          throw new Error(`Only ${available} units are available.`);
        }
        const row = await sbInsert<any>("transactions", {
          item_id: data.item_id,
          type: data.type,
          quantity,
          staff_id: data.staff_id || null,
          staff_name: data.staff_name || null,
          remarks: data.remarks || null,
          source_form_type: data.source_form_type || null,
          source_form_id: data.source_form_id || null,
          source_line_id: data.source_line_id || null,
          property_unit_ids: Array.isArray(data.property_unit_ids) ? data.property_unit_ids : null,
        }, getRestWriteConfig());
        return { ...row, stock_number: item.stock_number };
      },
    );
  });

// ============================================
// AUDIT LOGS
// ============================================

function auditReferenceNumber(payload: unknown) {
  let value = payload;
  if (typeof value === "string") {
    try {
      value = JSON.parse(value);
    } catch {
      return null;
    }
  }
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const record = value as Record<string, unknown>;
  if (typeof record.reference_number === "string" && record.reference_number.trim()) return record.reference_number;
  const references: Array<[string, unknown]> = [
    ["IAR", record.iar_no], ["RIS", record.ris_no], ["ICS", record.ics_no], ["PAR", record.par_no],
    [String(record.document_type || "Form").toUpperCase(), record.document_no],
  ];
  for (const [prefix, candidate] of references) {
    if (typeof candidate !== "string" && typeof candidate !== "number") continue;
    const formatted = formatAuditReference(prefix, candidate);
    if (formatted) return formatted;
  }
  const reference = [record.stock_number, record.name, record.email, record.full_name, record.userId]
    .find((candidate) => typeof candidate === "string" || typeof candidate === "number");
  return reference == null ? null : String(reference);
}

function formatAuditReference(prefix: string, candidate: unknown) {
  if (typeof candidate !== "string" && typeof candidate !== "number") return null;
  const number = String(candidate).trim();
  if (!number) return null;
  const bareNumber = number.replace(new RegExp(`^${prefix}(?:\\s+|-)`, "i"), "").trim();
  return `${prefix} ${bareNumber}`;
}

function auditArea(payload: unknown, tableName: string | null | undefined) {
  let value = payload;
  if (typeof value === "string") {
    try {
      value = JSON.parse(value);
    } catch {
      value = null;
    }
  }
  const source = value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>).area
    : null;
  const area = String(source || tableName || "Unknown");
  const legacyAreas: Record<string, string> = {
    forms: "Forms Flow",
    inventory: "Inventory",
    transactions: "Stock In / Out",
    categories: "Categories",
    suppliers: "Suppliers",
    user_accounts: "Users",
  };
  return legacyAreas[area.toLowerCase()] || area;
}

async function addAuditReferenceFallback(
  rows: any[],
  fetchReferences: (type: string, ids: string[]) => Promise<any[]>,
) {
  const referenceTables: Record<string, { table: string; field: string; prefix: string }> = {
    iar: { table: "iar_forms", field: "iar_no", prefix: "IAR" },
    ris: { table: "ris_forms", field: "ris_no", prefix: "RIS" },
    ics: { table: "ics_forms", field: "ics_no", prefix: "ICS" },
    par: { table: "par_forms", field: "par_no", prefix: "PAR" },
  };
  const idsByType = new Map<string, string[]>();
  for (const row of rows) {
    if (auditReferenceNumber(row.payload)) continue;
    const type = String(row.action || "").match(/^form_(?:created|updated)_(.+)$/)?.[1];
    if (!type || !row.row_id || !/^[0-9a-f-]{36}$/i.test(String(row.row_id))) continue;
    const key = referenceTables[type] ? type : "document";
    idsByType.set(key, [...new Set([...(idsByType.get(key) || []), String(row.row_id)])]);
  }
  const references = new Map<string, { value: string; prefix: string }>();
  for (const [type, ids] of idsByType) {
    const spec = referenceTables[type] || { table: "ppe_documents", field: "document_no", prefix: "FORM" };
    const found = await fetchReferences(type, ids);
    for (const entry of found) {
      const number = String(entry[spec.field] || "").trim();
      if (entry.id && number) references.set(String(entry.id), { value: number, prefix: spec.prefix });
    }
  }
  return rows.map((row) => {
    const reference = auditReferenceNumber(row.payload) || references.get(String(row.row_id));
    if (!reference) return { ...row, reference_number: null };
    if (typeof reference === "string") return { ...row, reference_number: reference };
    return {
      ...row,
      reference_number: formatAuditReference(reference.prefix, reference.value),
    };
  });
}

export const listAuditLogs = createServerFn({ method: "GET" }).handler(
  async () => withDbFallback(
    async (sql) => {
      const { ensureAuditLogSchema } = await import("@/lib/local-db");
      await ensureAuditLogSchema();
      const rows = await sql`
        SELECT created_at, action, actor_email, table_name, row_id, payload
        FROM audit_logs
        WHERE action LIKE 'form_created_%' OR action LIKE 'form_updated_%'
          OR action LIKE 'record_created_%' OR action LIKE 'record_updated_%'
        ORDER BY created_at DESC
        LIMIT 500
      `;
      const enriched = await addAuditReferenceFallback(rows, async (type, ids) => {
        if (type === "iar") return sql`SELECT id::text AS id, iar_no FROM iar_forms WHERE id::text = ANY(${ids}::text[])`;
        if (type === "ris") return sql`SELECT id::text AS id, ris_no FROM ris_forms WHERE id::text = ANY(${ids}::text[])`;
        if (type === "ics") return sql`SELECT id::text AS id, ics_no FROM ics_forms WHERE id::text = ANY(${ids}::text[])`;
        if (type === "par") return sql`SELECT id::text AS id, par_no FROM par_forms WHERE id::text = ANY(${ids}::text[])`;
        return sql`SELECT id::text AS id, document_no FROM ppe_documents WHERE id::text = ANY(${ids}::text[])`;
      });
      return enriched.map((row: any) => ({
        created_at: row.created_at,
        action: row.action,
        actor_email: row.actor_email,
        actor_name: row.payload?.actor_name ?? null,
        reference_number: row.reference_number,
        area: auditArea(row.payload, row.table_name),
      }));
    },
    async () => {
      const rows = await sbSelect<any>("audit_logs", "select=created_at,action,actor_email,table_name,row_id,payload&or=(action.like.form_created_*,action.like.form_updated_*,action.like.record_created_*,action.like.record_updated_*)&order=created_at.desc&limit=500");
      const enriched = await addAuditReferenceFallback(rows, async (type, ids) => {
        if (type === "iar") return sbSelect("iar_forms", `select=id,iar_no&id=in.(${ids.map(encodeURIComponent).join(",")})&limit=10000`);
        if (type === "ris") return sbSelect("ris_forms", `select=id,ris_no&id=in.(${ids.map(encodeURIComponent).join(",")})&limit=10000`);
        if (type === "ics") return sbSelect("ics_forms", `select=id,ics_no&id=in.(${ids.map(encodeURIComponent).join(",")})&limit=10000`);
        if (type === "par") return sbSelect("par_forms", `select=id,par_no&id=in.(${ids.map(encodeURIComponent).join(",")})&limit=10000`);
        return sbSelect("ppe_documents", `select=id,document_no&id=in.(${ids.map(encodeURIComponent).join(",")})&limit=10000`);
      });
      return enriched.map((row: any) => ({
        created_at: row.created_at,
        action: row.action,
        actor_email: row.actor_email,
        actor_name: row.payload?.actor_name ?? null,
        reference_number: row.reference_number,
        area: auditArea(row.payload, row.table_name),
      }));
    },
  ),
);

// ============================================
// FORMS (IAR, RIS, ICS, PAR)
// ============================================

export const listIarForms = createServerFn({ method: "GET" }).handler(
  async () => {
    await getPermittedFormKeysFromRequest(["supplies_iar", "semi_iar", "ppe_iar"], "list");
    return withDbFallback(
      async (sql) => await sql`
        SELECT id, iar_no, fund_cluster, form_data FROM iar_forms ORDER BY created_at DESC
      `,
      // Hosted IAR forms have authenticated-only RLS. Forms Flow needs their
      // fund-cluster metadata to match accepted IAR stock to the active cluster.
      async () => await sbSelectService(
        "iar_forms",
        "select=id,iar_no,fund_cluster,form_data&order=created_at.desc&limit=5000",
      ),
    ).catch(() => []);
  },
);

// Flow Summary IAR rows come from receipt lines, not inferred transaction
// remarks. Read hosted Supabase directly with service role because IAR tables
// are protected by RLS for the dashboard's publishable key.
export const listRecentIarReceiptItems = createServerFn({ method: "GET" }).handler(
  async () => {
    await getPermittedFormKeysFromRequest(["supplies_iar", "semi_iar", "ppe_iar"], "list");
    try {
      const rows = await sbSelectService<any>(
        "iar_items",
        "select=id,iar_id,item_id,quantity,product_description,created_at,iar:iar_forms!inner(id,iar_no,status,iar_date,created_at),item:items!inner(id,name,description,unit)&order=created_at.desc&limit=10000",
      );
      const postedRows = rows
        .filter((row: any) => String(row.iar?.status || "").toLowerCase() === "posted")
        .map((row: any) => ({
          ...row,
          created_at: row.iar?.iar_date || row.iar?.created_at || row.created_at,
        }));
      console.info(
        `[forms-flow] read complete tables=iar_items,iar_forms,items count=${postedRows.length}`,
      );
      return postedRows;
    } catch (error) {
      console.error(
        `[forms-flow] read failed tables=iar_items,iar_forms,items error=${error instanceof Error ? error.message : String(error)}`,
      );
      throw error;
    }
  },
);

export const getIarFormDetails = createServerFn({ method: "GET" })
  .inputValidator((data: { id: string }) => data)
  .handler(async ({ data }) => {
    await getPermittedFormKeysFromRequest(["supplies_iar", "semi_iar", "ppe_iar"], "read");
    return withDbFallback(
    async (sql) => {
      const [form] = await sql`
        SELECT
          f.*,
          COALESCE(
            json_agg(json_build_object(
              'id', ii.id,
              'item_id', ii.item_id,
              'quantity', ii.quantity,
              'unit_cost', ii.unit_cost,
              'product_description', ii.product_description,
              'remarks', ii.remarks,
              'item', json_build_object(
                'id', i.id,
                'name', i.name,
                'description', i.description,
                'unit', i.unit,
                'acquisition_cost', i.acquisition_cost
              )
            )) FILTER (WHERE ii.id IS NOT NULL),
            '[]'::json
          ) AS lines
        FROM iar_forms f
        LEFT JOIN iar_items ii ON ii.iar_id = f.id
        LEFT JOIN items i ON i.id = ii.item_id
        WHERE f.id = ${data.id}
        GROUP BY f.id
      `;
      return form || null;
    },
    async () => {
      const [form] = await sbSelect<any>(
        "iar_forms",
        `select=id,iar_no,supplier,invoice_no,accepted_by,form_data&id=eq.${encodeURIComponent(data.id)}&limit=1`,
      );
      if (!form) return null;
      const lines = await sbSelect<any>(
        "iar_items",
        `select=id,item_id,quantity,unit_cost,product_description,remarks,item:items(id,name,description,unit,acquisition_cost)&iar_id=eq.${encodeURIComponent(data.id)}&order=created_at.asc&limit=1000`,
      );
      return { ...form, lines };
    },
    );
  });

// Newest non-empty line remark recorded on an IAR receipt, per item. RIS reads
// this so the receiving remark carries over to the issue slip.
export const listIarLineRemarks = createServerFn({ method: "GET" }).handler(
  async () => {
    await getPermittedFormKeysFromRequest(["supplies_iar", "semi_iar", "ppe_iar"], "list_remarks");
    return withDbFallback(
      async (sql) => await sql`
        SELECT DISTINCT ON (ii.item_id)
          ii.item_id, ii.remarks, ii.created_at
        FROM iar_items ii
        WHERE nullif(btrim(coalesce(ii.remarks, '')), '') IS NOT NULL
        ORDER BY ii.item_id, ii.created_at DESC
      `,
      async () => await sbSelect(
        "iar_items",
        "select=item_id,remarks,created_at&remarks=not.is.null&order=created_at.desc&limit=5000",
      ),
    ).catch(() => []);
  },
);

export const getRisFormDetails = createServerFn({ method: "GET" })
  .inputValidator((data: { id?: string; ris_no?: string }) => data)
  .handler(async ({ data }) => {
    if (!data.id && !data.ris_no) throw new Error("RIS ID or number is required.");
    return withDbFallback(
      async (sql) => {
        const [form] = data.id
          ? await sql`
              SELECT
                r.id, r.ris_no, r.office, r.physical_location, r.fund_cluster, r.purpose,
                r.requested_by, r.approved_by, r.issued_by, r.received_by,
                to_char(r.approved_date, 'YYYY-MM-DD') AS approved_date,
                to_char(r.issued_date, 'YYYY-MM-DD') AS issued_date,
                r.verification_token, r.verification_code,
                r.verification_status, r.verification_published_at,
                r.status, r.property_flow, r.created_at::text AS created_at,
                COALESCE(
                  json_agg(json_build_object(
                    'id', ri.id,
                    'item_id', ri.item_id,
                    'quantity', ri.quantity,
                    'unit_cost', ri.unit_cost,
                    'property_unit_ids', ri.property_unit_ids,
                    'remarks', ri.remarks,
                    'item', json_build_object(
                      'id', i.id,
                      'name', i.name,
                      'description', i.description,
                      'unit', i.unit,
                      'stock_number', i.stock_number,
                      'acquisition_cost', i.acquisition_cost
                    )
                  ) ORDER BY ri.created_at) FILTER (WHERE ri.id IS NOT NULL),
                  '[]'::json
                ) AS lines
              FROM ris_forms r
              LEFT JOIN ris_items ri ON ri.ris_id = r.id
              LEFT JOIN items i ON i.id = ri.item_id
              WHERE r.id = ${data.id}
              GROUP BY r.id
            `
          : await sql`
              SELECT
                r.id, r.ris_no, r.office, r.physical_location, r.fund_cluster, r.purpose,
                r.requested_by, r.approved_by, r.issued_by, r.received_by,
                to_char(r.approved_date, 'YYYY-MM-DD') AS approved_date,
                to_char(r.issued_date, 'YYYY-MM-DD') AS issued_date,
                r.verification_token, r.verification_code,
                r.verification_status, r.verification_published_at,
                r.status, r.property_flow, r.created_at::text AS created_at,
                COALESCE(
                  json_agg(json_build_object(
                    'id', ri.id,
                    'item_id', ri.item_id,
                    'quantity', ri.quantity,
                    'unit_cost', ri.unit_cost,
                    'property_unit_ids', ri.property_unit_ids,
                    'remarks', ri.remarks,
                    'item', json_build_object(
                      'id', i.id,
                      'name', i.name,
                      'description', i.description,
                      'unit', i.unit,
                      'stock_number', i.stock_number,
                      'acquisition_cost', i.acquisition_cost
                    )
                  ) ORDER BY ri.created_at) FILTER (WHERE ri.id IS NOT NULL),
                  '[]'::json
                ) AS lines
              FROM ris_forms r
              LEFT JOIN ris_items ri ON ri.ris_id = r.id
              LEFT JOIN items i ON i.id = ri.item_id
              WHERE r.ris_no = ${data.ris_no}
              GROUP BY r.id
            `;
        if (form) {
          const prefix = form.property_flow === "semi-expendable" ? "semi" : form.property_flow === "ppe" ? "ppe" : "supplies";
          await assertFormAccessFromRequest(`${prefix}_ris`, "read");
        }
        return form || null;
      },
      async () => {
        const [form] = await sbSelect<any>(
          "ris_forms",
          data.id
            ? `select=*&id=eq.${encodeURIComponent(data.id)}&limit=1`
            : `select=*&ris_no=eq.${encodeURIComponent(data.ris_no || "")}&limit=1`,
        );
        if (!form) return null;
        const prefix = form.property_flow === "semi-expendable" ? "semi" : form.property_flow === "ppe" ? "ppe" : "supplies";
        await assertFormAccessFromRequest(`${prefix}_ris`, "read");
        const lines = await sbSelect<any>(
          "ris_items",
          `select=id,item_id,quantity,unit_cost,remarks,property_unit_ids,item:items(id,name,description,unit,acquisition_cost)&ris_id=eq.${encodeURIComponent(form.id)}&order=created_at.asc&limit=1000`,
        );
        return {
          id: form.id,
          ris_no: form.ris_no,
          office: form.office,
          physical_location: form.physical_location ?? null,
          purpose: form.purpose,
          requested_by: form.requested_by,
          approved_by: form.approved_by,
          issued_by: form.issued_by,
          received_by: form.received_by,
          approved_date: form.approved_date ?? null,
          issued_date: form.issued_date ?? null,
          verification_token: form.verification_token ?? null,
          verification_code: form.verification_code ?? null,
          verification_status: form.verification_status ?? null,
          verification_published_at: form.verification_published_at ?? null,
          status: form.status,
          property_flow: form.property_flow ?? "supplies",
          created_at: form.created_at,
          fund_cluster: form.fund_cluster ?? null,
          lines,
        };
      },
    );
  });

// Downloadable, read-only snapshot of data used by Forms Flow. Keep table names
// static: local SQL uses these directly and hosted Supabase reads same allowlist.
export const createFormsFlowBackup = createServerFn({ method: "GET" }).handler(
  async () => {
    const tables = [
      "categories",
      "suppliers",
      "items",
      "transactions",
      "iar_forms",
      "iar_items",
      "ris_forms",
      "ris_items",
      "par_forms",
      "par_items",
      "accountability_events",
      "ppe_documents",
      "form_personnel_memory",
      "form_number_counters",
    ] as const;

    return withDbFallback(
      async (sql) => Object.fromEntries(await Promise.all(
        tables.map(async (table) => [
          table,
          await sql.unsafe(`SELECT * FROM public."${table}"`),
        ] as const),
      )),
      async () => Object.fromEntries(await Promise.all(
        tables.map(async (table) => [
          table,
          await sbSelect(table, "select=*&limit=10000"),
        ] as const),
      )),
    );
  },
);

export const createIarForm = createServerFn({ method: "POST" })
  .inputValidator((d: any) => d)
  .handler(async ({ data }) => {
    await assertFormAccessFromRequest(`${data.property_flow === "semi-expendable" ? "semi" : data.property_flow === "ppe" ? "ppe" : "supplies"}_iar`, "create");
    const payload = {
      iar_no: data.iar_no,
      supplier: data.supplier || null,
      invoice_no: data.invoice_no || null,
      accepted_by: data.accepted_by || null,
      created_by: data.created_by || null,
      created_by_name: data.created_by_name || null,
    };
    return withDbFallback(
      async (sql) => {
        const [row] = await sql`INSERT INTO iar_forms ${sql(payload)} RETURNING *`;
        return row;
      },
      async () => sbInsert("iar_forms", payload, getRestWriteConfig()),
    );
  });

export const createIarItem = createServerFn({ method: "POST" })
  .inputValidator((d: any) => d)
  .handler(async ({ data }) => {
    await assertFormAccessFromRequest(`${data.property_flow === "semi-expendable" ? "semi" : data.property_flow === "ppe" ? "ppe" : "supplies"}_iar`, "add_item");
    const payload = {
      iar_id: data.iar_id,
      item_id: data.item_id,
      quantity: Number(data.quantity),
      unit_cost: Number(data.unit_cost || 0),
      amount:
        Number(data.amount) ||
        Number(data.quantity) * Number(data.unit_cost || 0),
      remarks: data.remarks || null,
      transaction_id: data.transaction_id || null,
    };
    return withDbFallback(
      async (sql) => {
        const [row] = await sql`INSERT INTO iar_items ${sql(payload)} RETURNING *`;
        return row;
      },
      async () => sbInsert("iar_items", payload, getRestWriteConfig()),
    );
  });

export const updateIarPriceLots = createServerFn({ method: "POST" })
  .inputValidator((d: { item_id: string; lots: { id: string; unit_cost: number }[] }) => d)
  .handler(async ({ data }) => {
    await assertFormAccessFromRequest("supplies_iar", "adjust_price");
    return withDbFallback(
    async (sql) => sql.begin(async (tx: any) => {
      const updated = [];
      for (const lot of data.lots) {
        const unitCost = Number(lot.unit_cost);
        if (!Number.isFinite(unitCost) || unitCost < 0) throw new Error("Unit price must be zero or greater.");
        const [row] = await tx`UPDATE iar_items SET unit_cost = ${unitCost}, amount = quantity * ${unitCost} WHERE id = ${lot.id} AND item_id = ${data.item_id} RETURNING id, unit_cost, amount`;
        if (!row) throw new Error("IAR price identity was not found for this item.");
        updated.push(row);
      }
      return updated;
    }),
    async () => Promise.all(data.lots.map(async (lot) => {
      const unitCost = Number(lot.unit_cost);
      if (!Number.isFinite(unitCost) || unitCost < 0) throw new Error("Unit price must be zero or greater.");
      const [row] = await sbSelect<any>("iar_items", `select=quantity&id=eq.${encodeURIComponent(lot.id)}&item_id=eq.${encodeURIComponent(data.item_id)}&limit=1`);
      if (!row) throw new Error("IAR price identity was not found for this item.");
      return sbUpdate("iar_items", `id=eq.${encodeURIComponent(lot.id)}&item_id=eq.${encodeURIComponent(data.item_id)}`, { unit_cost: unitCost, amount: Number(row.quantity) * unitCost }, getRestWriteConfig());
    })),
    );
  });

export const createRisForm = createServerFn({ method: "POST" })
  .inputValidator((d: any) => d)
  .handler(async ({ data }) => {
    await assertFormAccessFromRequest(`${data.property_flow === "semi-expendable" ? "semi" : data.property_flow === "ppe" ? "ppe" : "supplies"}_ris`, "create");
    const payload = {
        ris_no: data.ris_no,
        fund_cluster: data.fund_cluster || null,
        office: data.office || null,
        physical_location: data.physical_location || null,
        purpose: data.purpose || null,
        requested_by: data.requested_by || null,
        approved_by: data.approved_by || null,
        issued_by: data.issued_by || null,
        received_by: data.received_by || null,
        approved_date: data.approved_date || null,
        issued_date: data.issued_date || null,
        verification_token: data.verification_token || null,
        verification_code: data.verification_code || null,
        document_version: Number(data.document_version || 1),
        verification_status: data.verification_status || "draft",
        verification_published_at: data.verification_published_at || null,
        created_by: data.created_by || null,
        created_by_name: data.created_by_name || null,
        status: data.status || "pending",
        priority: data.priority || "normal",
        property_flow: data.property_flow || "supplies",
    };
    return withDbFallback(
      async (sql) => {
        const [row] = await sql`INSERT INTO ris_forms ${sql(payload)} RETURNING *`;
        return row;
      },
      async () => sbInsertWithOptionalColumns(
        "ris_forms",
        payload,
        [
          "priority",
          "approved_date",
          "issued_date",
          "verification_token",
          "verification_code",
          "document_version",
          "verification_status",
          "verification_published_at",
          "property_flow",
        ],
        getRestWriteConfig(),
      ),
    );
  });

export const listRisForms = createServerFn({ method: "GET" })
  .inputValidator((d: { created_by?: string; property_flow?: string } | undefined) => d ?? {})
  .handler(async ({ data }) => {
    const formKeyForFlow: Record<string, string> = { supplies: "supplies_ris", "semi-expendable": "semi_ris", ppe: "ppe_ris" };
    const propertyFlow = data.property_flow?.trim() || null;
    const allowedFlows = propertyFlow
      ? (await assertFormAccessFromRequest(formKeyForFlow[propertyFlow] ?? "supplies_ris", "list"), [propertyFlow])
      : (await getPermittedFormKeysFromRequest(["supplies_ris", "semi_ris", "ppe_ris"], "list")).map((key) => key.replace(/_ris$/, "").replace("semi", "semi-expendable"));
    try {
      const result = await withDbFallback(
      async (sql) => {
      const createdBy = data.created_by?.trim() || null;
      return await sql`
        SELECT
          r.id,
          r.ris_no,
          r.office,
          r.purpose,
          r.requested_by,
          r.status,
          r.property_flow,
          r.priority,
          r.review_notes,
          r.approved_date::text AS approved_date,
          r.issued_date::text AS issued_date,
          r.created_at::text AS created_at,
          coalesce(string_agg(DISTINCT i.name, ', ' ORDER BY i.name), 'No item listed') AS item_name,
          coalesce(string_agg(DISTINCT c.name, ', ' ORDER BY c.name), 'Uncategorized') AS category_name,
          coalesce(sum(ri.quantity), 0) AS quantity,
          coalesce(string_agg(DISTINCT i.unit, ', ' ORDER BY i.unit), 'pcs') AS unit,
          coalesce(max(coalesce(nullif(ri.unit_cost, 0), lot.unit_cost, latest_iar.unit_cost, i.acquisition_cost)), 0) AS acquisition_cost,
          coalesce(sum(ri.quantity * coalesce(nullif(ri.unit_cost, 0), lot.unit_cost, latest_iar.unit_cost, i.acquisition_cost)), 0) AS total_amount,
          coalesce(string_agg(DISTINCT nullif(ri.remarks, ''), ' | '), r.purpose, '') AS remarks,
          coalesce(string_agg(DISTINCT s.name, ', ' ORDER BY s.name), '') AS supplier_name
        FROM ris_forms r
        LEFT JOIN ris_items ri ON ri.ris_id = r.id
        LEFT JOIN transactions ris_tx ON ris_tx.id = ri.transaction_id
        LEFT JOIN iar_items lot ON lot.id::text = ris_tx.source_line_id
        LEFT JOIN items i ON i.id = ri.item_id
        LEFT JOIN LATERAL (
          SELECT unit_cost FROM iar_items ii
          WHERE ii.item_id = i.id AND ii.unit_cost > 0
          ORDER BY ii.created_at DESC LIMIT 1
        ) latest_iar ON true
        LEFT JOIN categories c ON c.id = i.category_id
        LEFT JOIN suppliers s ON s.id = i.supplier_id
        WHERE (${createdBy}::text IS NULL OR r.created_by = ${createdBy}::text)
          AND (
            r.property_flow = ANY(${allowedFlows}::text[])
            OR (
              'semi-expendable' = ANY(${allowedFlows}::text[])
              AND EXISTS (
                SELECT 1
                FROM ris_items semi_ri
                JOIN items semi_i ON semi_i.id = semi_ri.item_id
                WHERE semi_ri.ris_id = r.id
                  AND semi_i.inventory_classification = 'semi_expendable_property'
              )
            )
          )
        GROUP BY r.id
        ORDER BY
          CASE WHEN r.status IN ('pending', 'draft') THEN 0 ELSE 1 END,
          r.created_at DESC
      `;
      },
      async () => {
        const ownerFilter = data.created_by?.trim()
          ? `&created_by=eq.${encodeURIComponent(data.created_by.trim())}`
          : "";
        const forms = await sbSelectService<any>(
          "ris_forms",
          `select=id,ris_no,office,purpose,requested_by,status,property_flow,approved_date,issued_date,created_at${ownerFilter}&order=created_at.desc&limit=1000`,
        );
        if (forms.length === 0) return [];

        const formIds = forms.map((form) => String(form.id));
        const risItems = await sbSelectService<any>(
          "ris_items",
          `select=ris_id,item_id,quantity,unit_cost,remarks,transaction_id&ris_id=in.(${formIds.map(encodeURIComponent).join(",")})&limit=10000`,
        );
        const transactionIds = [...new Set(risItems.map((line: any) => String(line.transaction_id || "")).filter(Boolean))];
        const itemIds = [...new Set(risItems.map((line) => String(line.item_id)))];
        const [linkedTransactions, items, iarItems] = await Promise.all([
          transactionIds.length
            ? sbSelectService<any>("transactions", `select=id,source_line_id&id=in.(${transactionIds.map(encodeURIComponent).join(",")})&limit=10000`)
            : Promise.resolve([]),
          itemIds.length
            ? sbSelectService<any>(
              "items",
              `select=id,name,unit,acquisition_cost,category_id,supplier_id,inventory_classification&id=in.(${itemIds.map(encodeURIComponent).join(",")})&limit=10000`,
            )
            : Promise.resolve([]),
          itemIds.length
            ? sbSelectService<any>("iar_items", "select=item_id,unit_cost,created_at&order=created_at.desc&limit=10000")
            : Promise.resolve([]),
        ]);
        const transactionsById = new Map(linkedTransactions.map((transaction: any) => [String(transaction.id), transaction]));
        const lotIds = [...new Set(linkedTransactions.map((transaction: any) => String(transaction.source_line_id || "")).filter(Boolean))];
        const categoryIds = [...new Set(items.map((item: any) => String(item.category_id || "")).filter(Boolean))];
        const supplierIds = [...new Set(items.map((item: any) => String(item.supplier_id || "")).filter(Boolean))];
        const [lots, categories, suppliers] = await Promise.all([
          lotIds.length
            ? sbSelectService<any>("iar_items", `select=id,unit_cost&id=in.(${lotIds.map(encodeURIComponent).join(",")})&limit=10000`)
            : Promise.resolve([]),
          categoryIds.length
            ? sbSelectService<any>("categories", `select=id,name&id=in.(${categoryIds.map(encodeURIComponent).join(",")})&limit=10000`)
            : Promise.resolve([]),
          supplierIds.length
            ? sbSelectService<any>("suppliers", `select=id,name&id=in.(${supplierIds.map(encodeURIComponent).join(",")})&limit=10000`)
            : Promise.resolve([]),
        ]);
        const lotCostById = new Map(lots.map((lot: any) => [String(lot.id), Number(lot.unit_cost || 0)]));
        const iarCostByItemId = new Map<string, number>();
        for (const row of (iarItems || [])) {
          const itemId = String(row.item_id);
          if (!itemId) continue;
          const cost = Number(row.unit_cost || 0);
          if (cost > 0 && !iarCostByItemId.has(itemId)) {
            iarCostByItemId.set(itemId, cost);
          }
        }
        const itemById = new Map(items.map((item) => [String(item.id), item]));
        const categoryById = new Map(categories.map((category: any) => [String(category.id), category.name]));
        const supplierById = new Map(suppliers.map((supplier: any) => [String(supplier.id), supplier.name]));
        const linesByForm = new Map<string, any[]>();
        for (const line of risItems) {
          const lines = linesByForm.get(String(line.ris_id)) || [];
          lines.push(line);
          linesByForm.set(String(line.ris_id), lines);
        }

        const flowForms = forms.filter((form) =>
          allowedFlows.includes(form.property_flow || "supplies") ||
          (allowedFlows.includes("semi-expendable") && (linesByForm.get(String(form.id)) || []).some((line) =>
            itemById.get(String(line.item_id))?.inventory_classification === "semi_expendable_property",
          )),
        );

        return flowForms.map((form) => {
          const lines = linesByForm.get(String(form.id)) || [];
          const lineItems = lines.map((line) => ({
            line,
            item: itemById.get(String(line.item_id)),
          }));
          const distinct = (values: unknown[]) => [...new Set(values
            .filter((value) => value !== null && value !== undefined && String(value).trim() !== "")
            .map(String))].sort();
          const itemNames = distinct(lineItems.map(({ item }) => item?.name));
          const categoriesForForm = distinct(lineItems.map(({ item }) => item ? categoryById.get(String(item.category_id || "")) : ""));
          const units = distinct(lineItems.map(({ item }) => item?.unit));
          const vendors = distinct(lineItems.map(({ item }) => item ? supplierById.get(String(item.supplier_id || "")) : ""));
          const quantity = lines.reduce((sum, line) => sum + Number(line.quantity || 0), 0);
          const totalAmount = lineItems.reduce((sum, { line, item }) => {
            const transaction = transactionsById.get(String(line.transaction_id || ""));
            const unitCost =
              Number(line.unit_cost || 0) ||
              lotCostById.get(String(transaction?.source_line_id || "")) ||
              iarCostByItemId.get(String(line.item_id)) ||
              Number(item?.acquisition_cost || 0);
            return sum + Number(line.quantity || 0) * unitCost;
          }, 0);
          const remarks = distinct(lines.map((line) => line.remarks));
          return {
            ...form,
            property_flow: form.property_flow === "semi-expendable" || lineItems.some(({ item }) => item?.inventory_classification === "semi_expendable_property")
              ? "semi-expendable"
              : form.property_flow,
            priority: "normal",
            review_notes: null,
            item_name: itemNames.join(", ") || "No item listed",
            category_name: categoriesForForm.join(", ") || "Uncategorized",
            quantity,
            unit: units.join(", ") || "pcs",
            acquisition_cost: quantity > 0 ? totalAmount / quantity : 0,
            total_amount: totalAmount,
            remarks: remarks.join(" | ") || form.purpose || "",
            supplier_name: vendors.join(", "),
          };
        });
      },
      );
      console.info(`[forms-flow] RIS records loaded table=ris_forms count=${result.length}`);
      return result;
    } catch (error) {
      console.error(
        `[forms-flow] RIS records read failed tables=ris_forms,ris_items,items error=${error instanceof Error ? error.message : String(error)}`,
      );
      throw error;
    }
  });

export const getRisFormStatus = createServerFn({ method: "GET" })
  .inputValidator((d: { ris_no: string }) => d)
  .handler(async ({ data }) => {
    return withDbFallback(
      async (sql) => {
        const [row] = await sql`
          SELECT status, property_flow FROM ris_forms
          WHERE ris_no = ${data.ris_no}
          ORDER BY created_at DESC LIMIT 1
        `;
        if (row) {
          const prefix = row.property_flow === "semi-expendable" ? "semi" : row.property_flow === "ppe" ? "ppe" : "supplies";
          await assertFormAccessFromRequest(`${prefix}_ris`, "read_status");
        }
        return (row?.status as string | null | undefined) ?? null;
      },
      async () => {
        const [row] = await sbSelect<any>(
          "ris_forms",
          `select=status,property_flow&ris_no=eq.${encodeURIComponent(data.ris_no)}&order=created_at.desc&limit=1`,
        );
        if (row) {
          const prefix = row.property_flow === "semi-expendable" ? "semi" : row.property_flow === "ppe" ? "ppe" : "supplies";
          await assertFormAccessFromRequest(`${prefix}_ris`, "read_status");
        }
        return (row?.status as string | null | undefined) ?? null;
      },
    );
  });

export const getInventoryTotal = createServerFn({ method: "GET" }).handler(async () => {
  return withDbFallback(
    async (sql) => {
      const [row] = await sql`
        SELECT COALESCE(SUM(acquisition_cost * quantity), 0) AS total_value
        FROM items
      `;
      return Number(row?.total_value || 0);
    },
    async () => {
      // Hosted Supabase `items.acquisition_cost` is 0 (see investigation), so
      // valuing inventory as items.acquisition_cost * items.quantity returns 0.
      // The real unit costs live in `iar_items` (IAR receipts). Value current
      // stock on hand (`items.quantity`) at the most recent IAR receipt cost per
      // item, falling back to `items.acquisition_cost` when no IAR receipt exists.
      // This counts each item once from `items` (current stock on hand) and never
      // sums released/RIS transactions, avoiding double-counting.
      const items = await sbSelectService<any>(
        "items",
        "select=id,quantity,acquisition_cost",
      );
      const iarItems = await sbSelectService<any>(
        "iar_items",
        "select=item_id,unit_cost,created_at&order=created_at.desc",
      );
      const latestCostByItem = new Map<string, number>();
      for (const row of iarItems) {
        const itemId = String(row.item_id || "");
        if (!itemId) continue;
        const cost = Number(row.unit_cost || 0);
        if (cost > 0 && !latestCostByItem.has(itemId)) {
          latestCostByItem.set(itemId, cost);
        }
      }
      let total = 0;
      for (const item of items) {
        const qty = Number(item.quantity || 0);
        if (qty <= 0) continue;
        const unitCost =
          latestCostByItem.get(String(item.id)) ?? Number(item.acquisition_cost || 0);
        total += qty * unitCost;
      }
      return total;
    },
  );
});

export const updateRisFormStatus = createServerFn({ method: "POST" })
  .inputValidator(
    (d: {
      id: string;
      status: "pending" | "approved" | "rejected" | "issued" | "cancelled";
      review_note?: string;
      property_flow?: string;
    }) => d,
  )
  .handler(async ({ data }) => {
    const prefix = data.property_flow === "semi-expendable" ? "semi" : data.property_flow === "ppe" ? "ppe" : "supplies";
    await assertFormAccessFromRequest(`${prefix}_ris`, "review");
    const status = data.status;
    return withDbFallback(
      async (sql) => {
        const [row] = await sql`
          UPDATE ris_forms
          SET
            status = ${status},
            review_notes = coalesce(nullif(btrim(${data.review_note || ""}), ''), review_notes),
            approved_date = CASE
              WHEN ${status} IN ('approved', 'issued') THEN coalesce(approved_date, current_date)
              ELSE approved_date
            END
          WHERE id = ${data.id}
            AND status IN ('pending', 'draft', 'approved', 'issued', 'rejected', 'cancelled')
          RETURNING *
        `;
        if (!row) throw new Error("RIS request was not found or could not be updated.");
        return row;
      },
      async () => {
        let payload: Record<string, unknown> = { status, review_notes: data.review_note || null };
        const optional = new Set(["review_notes", "approved_date"]);
        for (;;) {
          try {
            const rows = await sbUpdate(
              "ris_forms",
              `id=eq.${encodeURIComponent(data.id)}`,
              payload,
              getRestWriteConfig(),
            );
            if (!rows[0]) throw new Error("RIS request was not found or could not be updated.");
            return rows[0];
          } catch (error) {
            const column = missingItemColumn(error);
            if (!column || !optional.delete(column)) throw error;
            delete payload[column];
          }
        }
      },
    );
  });

export const createRisItem = createServerFn({ method: "POST" })
  .inputValidator((d: any) => d)
  .handler(async ({ data }) => {
    await assertFormAccessFromRequest(`${data.property_flow === "semi-expendable" ? "semi" : data.property_flow === "ppe" ? "ppe" : "supplies"}_ris`, "add_item");
    const payload = {
        ris_id: data.ris_id,
        item_id: data.item_id,
        quantity: Number(data.quantity),
        unit_cost: Number(data.unit_cost || 0),
        remarks: data.remarks || null,
        transaction_id: data.transaction_id || null,
        property_unit_ids: Array.isArray(data.property_unit_ids) ? data.property_unit_ids : null,
    };
    return withDbFallback(
      async (sql) => {
        const [row] = await sql`INSERT INTO ris_items ${sql(payload)} RETURNING *`;
        return row;
      },
      async () => sbInsert("ris_items", payload, getRestWriteConfig()),
    );
  });

export const postPropertyRis = createServerFn({ method: "POST" })
  .inputValidator((d: any) => d)
  .handler(async ({ data }) => {
    const flow = data.property_flow;
    if (flow !== "semi-expendable" && flow !== "ppe") throw new Error("Property flow is required.");
    await assertFormAccessFromRequest(`${flow === "ppe" ? "ppe" : "semi"}_ris`, "issue");
    if (!Array.isArray(data.segments) || !data.segments.length) throw new Error("Add physical properties to the RIS.");
    const form = data.form || {};
    const formPayload = {
      ris_no: String(form.ris_no || ""), fund_cluster: form.fund_cluster || null,
      office: form.office || null, physical_location: form.physical_location || null,
      purpose: form.purpose || null, requested_by: form.requested_by || null,
      approved_by: form.approved_by || null, issued_by: form.issued_by || null,
      received_by: form.received_by || null, approved_date: form.approved_date || null,
      issued_date: form.issued_date || null, verification_token: form.verification_token || null,
      verification_code: form.verification_code || null, document_version: Number(form.document_version || 1),
      verification_status: "issued", verification_published_at: form.verification_published_at || new Date().toISOString(),
      created_by: form.created_by || null, created_by_name: form.created_by_name || null,
      status: "pending", priority: form.priority || "normal", property_flow: flow,
    };
    if (!formPayload.ris_no || !formPayload.office || !formPayload.received_by) throw new Error("RIS number, office, and receiver are required.");
    return withDbFallback(
      async (sql) => sql.begin(async (tx: any) => {
        const [ris] = await tx`INSERT INTO ris_forms ${tx(formPayload)} RETURNING *`;
        const custodian = formPayload.received_by || formPayload.requested_by;
        const [accountability] = flow === "ppe"
          ? await tx`INSERT INTO par_forms ${tx({ par_no: `PAR-${ris.ris_no}`, ris_id: ris.id,
              accountable_person: custodian, office: ris.office,
              created_by: formPayload.created_by, created_by_name: formPayload.created_by_name })} RETURNING id`
          : await tx`INSERT INTO ics_forms ${tx({ ics_no: `ICS-${ris.ris_no}`, ris_id: ris.id,
              custodian_name: custodian, office: ris.office,
              created_by: formPayload.created_by, created_by_name: formPayload.created_by_name })} RETURNING id`;
        for (const line of data.segments) {
          const ids = Array.isArray(line.property_unit_ids) ? line.property_unit_ids : [];
          const qty = Number(line.quantity);
          if (!line.item_id || !Number.isInteger(qty) || qty <= 0 || ids.length !== qty)
            throw new Error("Each RIS property segment must identify every physical unit.");
          const remarks = [`RIS ${ris.ris_no}`, `Fund Cluster: ${ris.fund_cluster || ""}`,
            `Office: ${ris.office}`, ris.physical_location ? `Location: ${ris.physical_location}` : "",
            formPayload.purpose ? `Purpose: ${formPayload.purpose}` : "", line.remarks].filter(Boolean).join(" | ");
          const [movement] = await tx`INSERT INTO transactions ${tx({ item_id: line.item_id, type: "OUT", quantity: qty,
            staff_id: formPayload.created_by, staff_name: formPayload.created_by_name,
            source_form_type: "RIS", source_form_id: ris.id, source_line_id: line.source_line_id || null,
            property_unit_ids: ids, remarks })} RETURNING id`;
          await tx`INSERT INTO ris_items ${tx({ ris_id: ris.id, item_id: line.item_id, quantity: qty,
            unit_cost: Number(line.unit_cost), remarks: line.remarks || null,
            transaction_id: movement.id, property_unit_ids: ids })}`;
          const payload = { item_id: line.item_id, quantity: qty, unit_cost: Number(line.unit_cost),
            remarks: line.remarks || null, property_unit_ids: ids };
          if (flow === "ppe") await tx`INSERT INTO par_items ${tx({ ...payload, par_id: accountability.id })}`;
          else await tx`INSERT INTO ics_items ${tx({ ...payload, ics_id: accountability.id })}`;
        }
        return ris;
      }),
      async () => sbRpc("post_property_ris", { p_payload: { property_flow: flow, form: formPayload,
        segments: data.segments } }, getRestWriteConfig()),
    );
  });

export const getRisVerification = createServerFn({ method: "GET" })
  .inputValidator((d: { token: string }) => d)
  .handler(async ({ data }) => {
    return withDbFallback(async (sql) => {
      const [form] = await sql`
      SELECT
        r.verification_code,
        r.ris_no,
        r.verification_status AS status,
        r.office,
        r.purpose,
        r.approved_by,
        r.issued_by,
        to_char(r.approved_date, 'YYYY-MM-DD') AS approved_date,
        to_char(r.issued_date, 'YYYY-MM-DD') AS issued_date,
        r.document_version,
        r.verification_published_at::text AS published_at,
        r.created_at::text AS updated_at,
        count(ri.id)::integer AS item_count,
        coalesce(
          json_agg(
            json_build_object(
              'description', coalesce(nullif(i.description, ''), i.name),
              'quantity', ri.quantity,
              'unit', i.unit
            )
            ORDER BY ri.created_at
          ) FILTER (WHERE ri.id IS NOT NULL),
          '[]'::json
        ) AS items
      FROM ris_forms r
      LEFT JOIN ris_items ri ON ri.ris_id = r.id
      LEFT JOIN items i ON i.id = ri.item_id
      WHERE r.verification_token = ${data.token}
      GROUP BY r.id
      LIMIT 1
    `;
      return form || null;
    }, async () => {
      const result = await sbRpc<any>("verify_ris", { p_token: data.token });
      return (Array.isArray(result) ? result[0] : result) || null;
    });
  });

export const listFormPersonnelMemory = createServerFn({ method: "GET" }).handler(
  async () => {
    return withDbFallback(
      async (sql) => sql`
        SELECT role, person_name, last_used_at
        FROM form_personnel_memory
        ORDER BY last_used_at DESC
      `,
      async () => sbSelect(
        "form_personnel_memory",
        "select=role,person_name,last_used_at&order=last_used_at.desc&limit=2000",
      ),
    );
  },
);

export const rememberFormPersonnel = createServerFn({ method: "POST" })
  .inputValidator(
    (d: { role: string; person_name: string; created_by?: string }) => d,
  )
  .handler(async ({ data }) => {
    const personName = data.person_name.trim();
    return withDbFallback(
      async (sql) => {
        const [row] = await sql`
          INSERT INTO form_personnel_memory (
            role, person_name, created_by, last_used_at
          )
          VALUES (
            ${data.role}, ${personName}, ${data.created_by || null}, now()
          )
          ON CONFLICT (role, person_name)
          DO UPDATE SET last_used_at = now(), created_by = EXCLUDED.created_by
          RETURNING *
        `;
        return row;
      },
      async () => {
        const [existing] = await sbSelect<any>(
          "form_personnel_memory",
          `select=id&role=eq.${encodeURIComponent(data.role)}&person_name=eq.${encodeURIComponent(personName)}&limit=1`,
        );
        if (existing) {
          const [row] = await sbUpdate(
            "form_personnel_memory",
            `id=eq.${encodeURIComponent(existing.id)}`,
            { last_used_at: new Date().toISOString(), created_by: data.created_by || null },
            getRestWriteConfig(),
          );
          return row;
        }
        return sbInsert("form_personnel_memory", {
          role: data.role,
          person_name: personName,
          created_by: data.created_by || null,
        }, getRestWriteConfig());
      },
    );
  });

export const reserveNextFormNumber = createServerFn({ method: "POST" })
  .inputValidator((d: { prefix: string; date: string }) => d)
  .handler(async ({ data }) => {
    const date = data.date;
    const year = Number(date.slice(0, 4));
    const prefix = data.prefix.toUpperCase();
    return withDbFallback(
      async (sql) => sql.begin(async (tx: any) => {
        let historyNext = 1;
        if (prefix === "RIS") {
          const [latest] = await tx`
            SELECT COALESCE(
              MAX(NULLIF(substring(ris_no from '-([0-9]+)$'), '')::bigint),
              0
            ) AS last_number
            FROM ris_forms
            WHERE ris_no LIKE ${`${date}-%`}
          `;
          historyNext = Number(latest.last_number || 0) + 1;
        } else if (prefix === "ICS") {
          const [latest] = await tx`
            SELECT COALESCE(
              MAX(NULLIF(substring(ics_no from '-([0-9]+)$'), '')::bigint),
              0
            ) AS last_number
            FROM ics_forms
            WHERE ics_no LIKE ${`${date}-%`}
              OR ics_no LIKE ${`ICS-${date}-%`}
          `;
          historyNext = Number(latest.last_number || 0) + 1;
        } else if (prefix === "IAR") {
          const [latest] = await tx`
            SELECT count(*) AS form_count
            FROM iar_forms
            WHERE created_at >= make_date(${year}, 1, 1)
              AND created_at < make_date(${year + 1}, 1, 1)
          `;
          historyNext = Number(latest.form_count || 0) + 1;
        }
        const [counter] = await tx`
          INSERT INTO form_number_counters (form_prefix, series_year, last_number)
          VALUES (${prefix}, ${year}, ${historyNext})
          ON CONFLICT (form_prefix, series_year)
          DO UPDATE SET last_number = GREATEST(
            form_number_counters.last_number + 1,
            EXCLUDED.last_number
          )
          RETURNING last_number
        `;
        const series = String(counter.last_number).padStart(7, "0");
        return prefix === "RIS" || prefix === "ICS"
          ? `${date}-${series}`
          : `${prefix}-${date}-${series}`;
      }),
      // Hosted Worker cannot open a TCP connection to local PostgreSQL.
      // Supabase RPC performs the same atomic upsert in the hosted database.
      async () => {
        let reservedSeries = 0;
        try {
          const reserved = await sbRpc<string>("next_form_number", {
            p_form_prefix: prefix,
            p_form_date: date,
          });
          reservedSeries = Number(reserved.match(/-(\d+)$/)?.[1] || 0);
        } catch (rpcError) {
          if (prefix !== "RIS" && prefix !== "ICS") throw rpcError;
        }
        if (prefix === "ICS") {
          const history = await sbSelect<{ ics_no: string }>(
            "ics_forms",
            `select=ics_no&or=(ics_no.like.${encodeURIComponent(`${date}-%`)},ics_no.like.${encodeURIComponent(`ICS-${date}-%`)})&order=ics_no.desc&limit=10000`,
          );
          const historySeries = history.reduce((max, form) => {
            const match = form.ics_no.match(/-(\d+)$/);
            return Math.max(max, Number(match?.[1] || 0));
          }, 0);
          return `${date}-${String(Math.max(reservedSeries, historySeries + 1, 1)).padStart(7, "0")}`;
        }
        if (prefix !== "RIS") return `${prefix}-${date}-${String(reservedSeries).padStart(7, "0")}`;
        const history = await sbSelect<{ ris_no: string }>(
          "ris_forms",
          `select=ris_no&ris_no=like.${encodeURIComponent(date)}-*&order=ris_no.desc&limit=10000`,
        );
        const historySeries = history.reduce((max, form) => {
          const match = form.ris_no.match(new RegExp(`^${date}-(\\d+)$`));
          return Math.max(max, Number(match?.[1] || 0));
        }, 0);
        return `${date}-${String(Math.max(reservedSeries, historySeries + 1, 1)).padStart(7, "0")}`;
      },
    );
  });

export const getNextRisNumberFromHistory = createServerFn({ method: "GET" })
  .inputValidator((d: { date: string }) => d)
  .handler(async ({ data }) => {
    const date = data.date;
    const year = Number(date.slice(0, 4));
    return withDbFallback(
      async (sql) => {
        const [row] = await sql`
          SELECT GREATEST(
            COALESCE((
              SELECT last_number FROM form_number_counters
              WHERE form_prefix = 'RIS' AND series_year = ${year}
            ), 0),
            COALESCE((
              SELECT MAX(NULLIF(substring(ris_no from '-([0-9]+)$'), '')::bigint)
              FROM ris_forms WHERE ris_no LIKE ${`${date}-%`}
            ), 0)
          ) + 1 AS next_number
        `;
        return `${date}-${String(Number(row.next_number)).padStart(7, "0")}`;
      },
      async () => {
        const [latest] = await sbSelect<{ ris_no: string }>(
          "ris_forms",
          `select=ris_no&ris_no=like.${encodeURIComponent(date)}-*&order=ris_no.desc&limit=1`,
        );
        const historySeries = Number(latest?.ris_no?.match(/-(\d+)$/)?.[1] || 0);
        let counterSeries = 0;
        try {
          const [counter] = await sbSelect<{ last_number: number }>(
            "form_number_counters",
            `select=last_number&form_prefix=eq.RIS&series_year=eq.${year}&limit=1`,
          );
          counterSeries = Number(counter?.last_number || 0);
        } catch {
          // Older hosted projects may not have the optional counter table.
        }
        return `${date}-${String(Math.max(historySeries, counterSeries) + 1).padStart(7, "0")}`;
      },
    );
  });

export const getNextIarNumberFromHistory = createServerFn({ method: "GET" })
  .inputValidator((d: { date: string }) => d)
  .handler(async ({ data }) => {
    await getPermittedFormKeysFromRequest(["supplies_iar", "semi_iar", "ppe_iar"], "list");
    const year = Number(data.date.slice(0, 4));
    return withDbFallback(
      async (sql) => {
        const [row] = await sql`
          SELECT GREATEST(
            COALESCE((
              SELECT last_number FROM form_number_counters
              WHERE form_prefix = 'IAR' AND series_year = ${year}
            ), 0),
            COALESCE((
              SELECT count(*) FROM iar_forms
              WHERE created_at >= make_date(${year}, 1, 1)
                AND created_at < make_date(${year + 1}, 1, 1)
            ), 0)
          ) + 1 AS next_number
        `;
        return `IAR-${data.date}-${String(Number(row.next_number)).padStart(7, "0")}`;
      },
      async () => {
        const from = `${year}-01-01T00:00:00.000Z`;
        const to = `${year + 1}-01-01T00:00:00.000Z`;
        const forms = await sbSelect<any>(
          "iar_forms",
          `select=id,created_at&created_at=gte.${encodeURIComponent(from)}&created_at=lt.${encodeURIComponent(to)}&order=created_at.desc&limit=10000`,
        );
        let counterSeries = 0;
        try {
          const [counter] = await sbSelect<{ last_number: number }>(
            "form_number_counters",
            `select=last_number&form_prefix=eq.IAR&series_year=eq.${year}&limit=1`,
          );
          counterSeries = Number(counter?.last_number || 0);
        } catch {
          // Older hosted projects may not have the optional counter table.
        }
        return `IAR-${data.date}-${String(Math.max(forms.length, counterSeries) + 1).padStart(7, "0")}`;
      },
    );
  });

export const listIcsForms = createServerFn({ method: "GET" }).handler(async () =>
  withDbFallback(
    async (sql) => await sql`
      SELECT
        f.id, f.ics_no, f.ris_id, f.office, f.custodian_name,
        f.created_at::text AS created_at,
        COALESCE(
          json_agg(json_build_object(
            'item_id', ii.item_id,
            'property_unit_ids', ii.property_unit_ids,
            'quantity', ii.quantity,
            'unit_cost', ii.unit_cost,
            'remarks', ii.remarks
          ) ORDER BY ii.created_at) FILTER (WHERE ii.id IS NOT NULL),
          '[]'::json
        ) AS lines
      FROM ics_forms f
      LEFT JOIN ics_items ii ON ii.ics_id = f.id
      GROUP BY f.id
      ORDER BY f.created_at DESC
    `,
    async () => {
      const forms = await sbSelect<any>(
        "ics_forms",
        "select=id,ics_no,ris_id,office,custodian_name,created_at&order=created_at.desc&limit=10000",
      );
      if (!forms.length) return [];
      const ids = forms.map((form) => String(form.id));
      const items = await sbSelect<any>(
        "ics_items",
        `select=ics_id,item_id,quantity,unit_cost,remarks,property_unit_ids&ics_id=in.(${ids.map(encodeURIComponent).join(",")})&limit=10000`,
      );
      const linesByIcs = new Map<string, any[]>();
      for (const line of items) {
        const lines = linesByIcs.get(String(line.ics_id)) || [];
        lines.push(line);
        linesByIcs.set(String(line.ics_id), lines);
      }
      return forms.map((form) => ({
        ...form,
        lines: linesByIcs.get(String(form.id)) || [],
      }));
    },
  ),
);

export const listAccountabilityEvents = createServerFn({ method: "GET" }).handler(async () =>
  withDbFallback(
    async (sql) => await sql`
      SELECT
        e.id, e.item_id, e.event_type, e.reference_no, e.reported_by,
        e.from_custodian, e.to_custodian, e.notes,
        e.created_at::text AS created_at,
        coalesce(ri.quantity, e.quantity) AS quantity,
        rf.id AS ris_form_id,
        i.name AS item_name,
        i.description AS item_description,
        coalesce(pu.property_number, i.stock_number) AS stock_number,
        i.unit,
        i.acquisition_cost,
        i.inventory_classification
      FROM accountability_events e
      LEFT JOIN ris_forms rf
        ON rf.ris_no = regexp_replace(coalesce(e.reference_no, ''), '^RIS\\s*', '', 'i')
      LEFT JOIN ris_items ri ON ri.ris_id = rf.id AND ri.item_id = e.item_id
      LEFT JOIN items i ON i.id = e.item_id
      LEFT JOIN property_units pu ON pu.id = e.property_unit_id
      ORDER BY e.created_at ASC
    `,
    async () => {
      const events = await sbSelect<any>(
        "accountability_events",
        "select=id,item_id,property_unit_id,quantity,event_type,reference_no,reported_by,from_custodian,to_custodian,notes,created_at&order=created_at.asc&limit=10000",
      );
      if (!events.length) return [];
      const itemIds = [...new Set(events.map((event) => String(event.item_id)))];
      const items = await sbSelect<any>(
        "items",
        `select=id,name,description,stock_number,unit,acquisition_cost,inventory_classification&id=in.(${itemIds.map(encodeURIComponent).join(",")})&limit=10000`,
      );
      const refs = [...new Set(events.map((event) => String(event.reference_no || "").replace(/^RIS\s*/i, "")).filter(Boolean))];
      const forms = refs.length
        ? await sbSelect<any>("ris_forms", `select=id,ris_no&ris_no=in.(${refs.map(encodeURIComponent).join(",")})&limit=10000`)
        : [];
      const formIds = forms.map((form) => String(form.id));
      const lines = formIds.length
        ? await sbSelect<any>("ris_items", `select=ris_id,item_id,quantity&ris_id=in.(${formIds.map(encodeURIComponent).join(",")})&limit=10000`)
        : [];
      const formsByNo = new Map(forms.map((form) => [String(form.ris_no), String(form.id)]));
      const quantityByFormItem = new Map(lines.map((line) => [`${line.ris_id}:${line.item_id}`, line.quantity]));
      const itemsById = new Map(items.map((item) => [String(item.id), item]));
      const propertyIds = [...new Set(events.map((event) => String(event.property_unit_id || "")).filter(Boolean))];
      const units = propertyIds.length ? await sbSelect<any>("property_units", `select=id,property_number&id=in.(${propertyIds.map(encodeURIComponent).join(",")})&limit=10000`) : [];
      const unitsById = new Map(units.map((unit) => [String(unit.id), unit]));
      return events.map((event) => {
        const risNo = String(event.reference_no || "").replace(/^RIS\s*/i, "");
        const risId = formsByNo.get(risNo);
        const item = itemsById.get(String(event.item_id));
        return {
          ...event,
          quantity: (risId ? quantityByFormItem.get(`${risId}:${event.item_id}`) : null) ?? event.quantity ?? null,
          ris_form_id: risId || null,
          item_name: item?.name || "",
          item_description: item?.description || "",
          stock_number: unitsById.get(String(event.property_unit_id))?.property_number || item?.stock_number || "",
          unit: item?.unit || "",
          acquisition_cost: item?.acquisition_cost || 0,
          inventory_classification: item?.inventory_classification || null,
        };
      });
    },
  ),
);

export const createIcsForm = createServerFn({ method: "POST" })
  .inputValidator((d: any) => d)
  .handler(async ({ data }) => {
    const payload = {
        ics_no: data.ics_no,
        ris_id: data.ris_id || null,
        custodian_name: data.custodian_name || null,
        office: data.office || null,
        created_by: data.created_by || null,
        created_by_name: data.created_by_name || null,
    };
    const row = await withDbFallback(
      async (sql) => {
        const [row] = await sql`INSERT INTO ics_forms ${sql(payload)} RETURNING *`;
        return row;
      },
      async () => sbInsert("ics_forms", payload, getRestWriteConfig()),
    );
    return { ...row, property_flow: data.property_flow || "semi-expendable" };
  });

export const createIcsItem = createServerFn({ method: "POST" })
  .inputValidator((d: any) => d)
  .handler(async ({ data }) => {
    const payload = {
        ics_id: data.ics_id,
        item_id: data.item_id,
        quantity: Number(data.quantity),
        unit_cost: Number(data.unit_cost || 0),
        remarks: data.remarks || null,
        property_unit_ids: Array.isArray(data.property_unit_ids) ? data.property_unit_ids : null,
    };
    return withDbFallback(
      async (sql) => {
        const [row] = await sql`INSERT INTO ics_items ${sql(payload)} RETURNING *`;
        return row;
      },
      async () => sbInsert("ics_items", payload, getRestWriteConfig()),
    );
  });

export const createParForm = createServerFn({ method: "POST" })
  .inputValidator((d: any) => d)
  .handler(async ({ data }) => {
    const payload = {
        par_no: data.par_no,
        ris_id: data.ris_id || null,
        accountable_person: data.accountable_person || null,
        office: data.office || null,
        created_by: data.created_by || null,
        created_by_name: data.created_by_name || null,
    };
    const row = await withDbFallback(
      async (sql) => {
        const [row] = await sql`INSERT INTO par_forms ${sql(payload)} RETURNING *`;
        return row;
      },
      async () => sbInsert("par_forms", payload, getRestWriteConfig()),
    );
    return { ...row, property_flow: data.property_flow || "ppe" };
  });

export const createParItem = createServerFn({ method: "POST" })
  .inputValidator((d: any) => d)
  .handler(async ({ data }) => {
    const payload = {
        par_id: data.par_id,
        item_id: data.item_id,
        quantity: Number(data.quantity),
        unit_cost: Number(data.unit_cost || 0),
        remarks: data.remarks || null,
        property_unit_ids: Array.isArray(data.property_unit_ids) ? data.property_unit_ids : null,
    };
    return withDbFallback(
      async (sql) => {
        const [row] = await sql`INSERT INTO par_items ${sql(payload)} RETURNING *`;
        return row;
      },
      async () => sbInsert("par_items", payload, getRestWriteConfig()),
    );
  });

export const listPpeDocuments = createServerFn({ method: "GET" }).handler(async () =>
  withDbFallback(
    async (sql) => await sql`SELECT * FROM ppe_documents ORDER BY created_at DESC`,
    async () => await sbSelect("ppe_documents", "select=*&order=created_at.desc&limit=5000"),
  ).catch(() => []),
);

export const listParForms = createServerFn({ method: "GET" }).handler(async () =>
  withDbFallback(
    async (sql) => await sql`
      SELECT p.id, p.par_no, p.accountable_person, p.office, p.status, p.created_at,
        coalesce(json_agg(json_build_object(
          'item_id', pi.item_id, 'quantity', pi.quantity, 'unit_cost', pi.unit_cost,
          'property_unit_ids', pi.property_unit_ids,
          'remarks', pi.remarks, 'item', json_build_object('id', i.id, 'name', i.name,
          'description', i.description, 'stock_number', i.stock_number, 'unit', i.unit,
          'acquisition_cost', i.acquisition_cost)
        )) FILTER (WHERE pi.id IS NOT NULL), '[]'::json) AS lines
      FROM par_forms p LEFT JOIN par_items pi ON pi.par_id = p.id
      LEFT JOIN items i ON i.id = pi.item_id
      GROUP BY p.id ORDER BY p.created_at DESC
    `,
    async () => {
      const forms = await sbSelect<any>("par_forms", "select=id,par_no,accountable_person,office,status,created_at&order=created_at.desc&limit=5000");
      if (!forms.length) return [];
      const formIds = forms.map((form) => String(form.id));
      const lines = await sbSelect<any>("par_items", `select=par_id,item_id,quantity,unit_cost,remarks,property_unit_ids&par_id=in.(${formIds.map(encodeURIComponent).join(",")})&limit=10000`);
      const itemIds = [...new Set(lines.map((line) => String(line.item_id)))];
      const items = itemIds.length ? await sbSelect<any>("items", `select=id,name,description,stock_number,unit,acquisition_cost&id=in.(${itemIds.map(encodeURIComponent).join(",")})&limit=10000`) : [];
      const itemsById = new Map(items.map((item) => [String(item.id), item]));
      const linesByForm = new Map<string, any[]>();
      for (const line of lines) linesByForm.set(String(line.par_id), [...(linesByForm.get(String(line.par_id)) || []), { ...line, item: itemsById.get(String(line.item_id)) || null }]);
      return forms.map((form) => ({ ...form, lines: linesByForm.get(String(form.id)) || [] }));
    },
  ).catch(() => []),
);

export const savePpeDocument = createServerFn({ method: "POST" })
  .inputValidator((d: any) => d)
  .handler(async ({ data }) => {
    const type = String(data.document_type || "");
    const formKey = type === "splc" ? "semi_splc" : type === "ppe-ledger" ? "ppe_ppelc" : type === "rspi" ? "semi_rspi" : null;
    if (formKey) await assertFormAccessFromRequest(formKey, "save");
    else await assertInventoryWriteFromRequest();
    if (!["ppe-ledger", "par", "ptr", "rpcppe", "iirup", "rlsddp", "rrpe", "splc", "itr", "rpcsp"].includes(type))
      throw new Error("Unsupported property form type.");
    const number = String(data.document_no || "").trim();
    if (!number) throw new Error("Form number is required.");
    const payload = {
      document_type: type, document_no: number,
      status: data.status === "approved" ? "approved" : "draft",
      form_data: data.form_data || {}, created_by: data.created_by || null,
      created_by_name: data.created_by_name || null, updated_at: new Date().toISOString(),
    };
    const saved = await withDbFallback(
      async (sql) => {
        const [existing] = await sql`SELECT status FROM ppe_documents WHERE document_type = ${type} AND document_no = ${number} FOR UPDATE`;
        if (existing?.status === "approved") throw new Error("Approved form is locked and cannot be changed.");
        const [row] = await sql`
          INSERT INTO ppe_documents ${sql(payload)}
          ON CONFLICT (document_type, document_no) DO UPDATE SET
            form_data = EXCLUDED.form_data,
            status = CASE WHEN ppe_documents.status = 'approved' THEN ppe_documents.status ELSE EXCLUDED.status END,
            updated_at = now()
          RETURNING *
        `;
        if (!row) throw new Error("Unable to save this form.");
        return { ...row, audit_operation: existing ? "updated" : "created" };
      },
      async () => {
        const query = `select=*&document_type=eq.${encodeURIComponent(type)}&document_no=eq.${encodeURIComponent(number)}&limit=1`;
        const [existing] = await sbSelect<any>("ppe_documents", query);
        if (existing?.status === "approved") throw new Error("Approved form is locked and cannot be changed.");
        if (existing) {
          const [row] = await sbUpdate<any>("ppe_documents", `id=eq.${encodeURIComponent(existing.id)}`, payload, getRestWriteConfig());
          return { ...row, audit_operation: "updated" };
        }
        const row = await sbInsert<any>("ppe_documents", payload, getRestWriteConfig());
        return { ...row, audit_operation: "created" };
      },
    );
    return { ...saved, property_flow: data.property_flow || "ppe" };
  });

export const approvePpeDocument = createServerFn({ method: "POST" })
  .inputValidator((d: any) => d)
  .handler(async ({ data }) => {
    const id = String(data.id || "");
    if (!id) throw new Error("Save form before approval.");
    const documentType = String(data.document_type || "");
    const protectedFormKey = documentType === "splc" ? "semi_splc" : documentType === "ppe-ledger" ? "ppe_ppelc" : documentType === "rspi" ? "semi_rspi" : null;
    if (protectedFormKey) await assertFormAccessFromRequest(protectedFormKey, "approve");
    else await assertInventoryWriteFromRequest();
    const approved = await withDbFallback(
      async (sql) => sql.begin(async (tx: any) => {
        const [doc] = await tx`SELECT * FROM ppe_documents WHERE id = ${id} FOR UPDATE`;
        if (!doc) throw new Error("Form not found.");
        if (doc.status === "approved") return doc;
        const form = doc.form_data || {};
        const rows = Array.isArray(form.items) ? form.items.filter((line: any) => line.itemId) : [];
        if (["par", "ptr", "itr", "iirup", "rlsddp", "rrpe"].includes(doc.document_type) &&
          rows.some((line: any) => !line.propertyUnitId || Number(line.quantity || 1) !== 1))
          throw new Error("Each property form row must select one physical property.");
        const actorId = data.created_by || doc.created_by || null;
        const actorName = data.created_by_name || doc.created_by_name || "";
        if (doc.document_type === "par") {
          const [par] = await tx`
            INSERT INTO par_forms (par_no, accountable_person, office, created_by, created_by_name)
            VALUES (${doc.document_no}, ${form.accountablePerson || ""}, ${form.office || null}, ${actorId}, ${actorName})
            ON CONFLICT (par_no) DO UPDATE SET accountable_person = EXCLUDED.accountable_person, office = EXCLUDED.office
            RETURNING id
          `;
          for (const line of rows) {
            const [existing] = await tx`SELECT id FROM par_items WHERE par_id = ${par.id} AND property_unit_ids @> ARRAY[${line.propertyUnitId}::uuid] LIMIT 1`;
            if (!existing) {
              const quantity = Math.max(Number(line.quantity || 1), 0);
              await tx`INSERT INTO par_items (par_id,item_id,quantity,unit_cost,remarks,property_unit_ids) VALUES (${par.id}, ${line.itemId}::uuid, ${quantity}, ${Number(line.unitCost || 0)}, ${line.remarks || null}, ARRAY[${line.propertyUnitId}::uuid])`;
            }
          }
        }
        for (const line of ["ptr", "itr", "iirup", "rlsddp", "rrpe"].includes(doc.document_type) ? rows : []) {
          const itemId = String(line.itemId);
          const quantity = Math.max(Number(line.quantity || 1), 0);
          const eventType = ["ptr", "itr"].includes(doc.document_type) ? "transferred" : doc.document_type === "rrpe" ? "returned" : doc.document_type === "iirup" ? "disposed" : ({ Lost: "lost", Stolen: "lost", Damaged: "damaged", Destroyed: "disposed" } as Record<string, string>)[form.propertyStatus] || "damaged";
          const from = form.fromAccountableOfficer || form.accountableOfficer || form.returnedBy || null;
          const to = ["ptr", "itr"].includes(doc.document_type) ? form.toAccountableOfficer || null : doc.document_type === "rrpe" ? form.receivedBy || "Property Custodian" : null;
          const notes = [form.circumstances, form.reasonForTransfer, form.remarks].filter(Boolean).join(" | ") || null;
          await tx`INSERT INTO accountability_events (item_id,property_unit_id,quantity,event_type,reference_no,reported_by,from_custodian,to_custodian,to_office,to_location,notes,created_by,created_by_name) VALUES (${itemId}::uuid,${line.propertyUnitId}::uuid,${quantity},${eventType},${doc.document_no},${actorName},${from},${to},${form.toOffice || null},${form.toLocation || null},${notes},${actorId},${actorName})`;
          if (doc.document_type === "ptr") {
            if (form.previousParNo || form.parNo) await tx`UPDATE par_forms SET status='cancelled' WHERE par_no=${form.previousParNo || form.parNo} AND status='issued'`;
            else await tx`UPDATE par_forms SET status='cancelled' WHERE id IN (SELECT par_id FROM par_items WHERE property_unit_ids @> ARRAY[${line.propertyUnitId}::uuid]) AND status='issued'`;
            const newParNo = `${doc.document_no}-PAR`;
            const [newPar] = await tx`INSERT INTO par_forms (par_no,accountable_person,office,created_by,created_by_name) VALUES (${newParNo},${to || ""},${form.toOffice || null},${actorId},${actorName}) ON CONFLICT (par_no) DO UPDATE SET accountable_person=EXCLUDED.accountable_person, office=EXCLUDED.office RETURNING id`;
            const [existing] = await tx`SELECT id FROM par_items WHERE par_id=${newPar.id} AND property_unit_ids @> ARRAY[${line.propertyUnitId}::uuid] LIMIT 1`;
            if (!existing) await tx`INSERT INTO par_items (par_id,item_id,quantity,unit_cost,remarks,property_unit_ids) VALUES (${newPar.id},${itemId}::uuid,${quantity},${Number(line.unitCost || 0)},${line.remarks || null},ARRAY[${line.propertyUnitId}::uuid])`;
            await tx`UPDATE items SET accountability_status='issued' WHERE id=${itemId}::uuid`;
          } else if (doc.document_type === "rrpe") {
            if (form.parNo) await tx`UPDATE par_forms SET status='returned' WHERE par_no=${form.parNo} AND status='issued'`;
            else await tx`UPDATE par_forms SET status='returned' WHERE id IN (SELECT par_id FROM par_items WHERE property_unit_ids @> ARRAY[${line.propertyUnitId}::uuid]) AND status='issued'`;
            await tx`UPDATE items SET accountability_status='returned' WHERE id=${itemId}::uuid`;
            await tx`INSERT INTO transactions (item_id,type,quantity,staff_name,remarks,source_form_type,source_form_id) VALUES (${itemId}::uuid,'IN',${quantity},${actorName},${`RRPE ${doc.document_no} | Return from ${form.returnedBy || ""}`},'RRPE',${id}::uuid)`;
          } else {
            if (form.previousParNo || form.parNo) await tx`UPDATE par_forms SET status='cancelled' WHERE par_no=${form.previousParNo || form.parNo} AND status='issued'`;
            else await tx`UPDATE par_forms SET status='cancelled' WHERE id IN (SELECT par_id FROM par_items WHERE property_unit_ids @> ARRAY[${line.propertyUnitId}::uuid]) AND status='issued'`;
            const nextStatus = eventType === "lost" ? "lost" : eventType === "damaged" ? "damaged" : "disposed";
            await tx`UPDATE items SET accountability_status=${nextStatus} WHERE id=${itemId}::uuid`;
          }
        }
        const [approved] = await tx`UPDATE ppe_documents SET status='approved',updated_at=now() WHERE id=${id} RETURNING *`;
        return approved;
      }),
      async () => sbRpc("approve_ppe_document", { p_document_id: id, p_actor_id: data.created_by || null, p_actor_name: data.created_by_name || "" }, getRestWriteConfig()),
    );
    return { ...approved, document_type: approved?.document_type || documentType, property_flow: data.property_flow || "ppe" };
  });

// ============================================
// INVENTORY SNAPSHOT (for AI assistant)
// ============================================

export const getInventorySnapshot = createServerFn({ method: "GET" }).handler(
  async () => {
    try {
      const { items, txs } = await withDbFallback(
        async (sql) => {
          const items = await sql`
            SELECT i.name, i.quantity, i.unit, i.reorder_level,
              c.name AS category_name, s.name AS supplier_name
            FROM items i
            LEFT JOIN categories c ON c.id = i.category_id
            LEFT JOIN suppliers s ON s.id = i.supplier_id
            ORDER BY i.quantity ASC
          `;
          const txs = await sql`
            SELECT t.type, t.quantity, t.created_at, i.name AS item_name
            FROM transactions t
            LEFT JOIN items i ON i.id = t.item_id
            ORDER BY t.created_at DESC
            LIMIT 100
          `;
          return { items, txs };
        },
        async () => {
          const [items, txs] = await Promise.all([
            sbSelect<any>(
              "items",
              "select=name,quantity,unit,reorder_level,category:categories(name),supplier:suppliers(name)&order=quantity.asc&limit=5000",
            ),
            sbSelect<any>(
              "transactions",
              "select=type,quantity,created_at,item:items(name)&order=created_at.desc&limit=100",
            ),
          ]);
          return {
            items: items.map((item: any) => ({
              ...item,
              category_name: item.category?.name,
              supplier_name: item.supplier?.name,
            })),
            txs: txs.map((transaction: any) => ({
              ...transaction,
              item_name: transaction.item?.name,
            })),
          };
        },
      );

      const low = items
        .filter((i: any) => Number(i.quantity) <= Number(i.reorder_level))
        .slice(0, 25);
      return {
        total_items: items.length,
        out_of_stock: items.filter((i: any) => Number(i.quantity) === 0).length,
        low_stock_items: low.map((i: any) => ({
          name: i.name,
          qty: Number(i.quantity),
          unit: i.unit,
          reorder: Number(i.reorder_level),
          category: i.category_name,
          supplier: i.supplier_name,
        })),
        recent_transactions: txs.slice(0, 30).map((t: any) => ({
          item: t.item_name,
          type: t.type,
          qty: Number(t.quantity),
          at: t.created_at,
        })),
      };
    } catch (e) {
      console.error("getInventorySnapshot error:", e);
      return null;
    }
  },
);
// ============================================================================
// Semi-Expendable Property Workflow Rules (Rules 1-9)
// TypeScript wrappers for PL/pgSQL database functions
// ============================================================================

export const approveIar = createServerFn({ method: "POST" })
  .inputValidator((d: { form_id: string }) => d)
  .handler(async ({ data }) => withDbFallback(
    async (sql) => {
      const [result] = await sql`SELECT public.approve_iar(${data.form_id}::uuid) AS result`;
      return result?.result;
    },
    async () => sbRpc("approve_iar", { form_id: data.form_id }),
  ));

export const approveRis = createServerFn({ method: "POST" })
  .inputValidator((d: { form_id: string }) => d)
  .handler(async ({ data }) => withDbFallback(
    async (sql) => {
      const [result] = await sql`SELECT public.approve_ris(${data.form_id}::uuid) AS result`;
      return result?.result;
    },
    async () => sbRpc("approve_ris", { form_id: data.form_id }),
  ));

export const approveItr = createServerFn({ method: "POST" })
  .inputValidator((d: { form_id: string }) => d)
  .handler(async ({ data }) => withDbFallback(
    async (sql) => {
      const [result] = await sql`SELECT public.approve_itr(${data.form_id}::uuid) AS result`;
      return result?.result;
    },
    async () => sbRpc("approve_itr", { form_id: data.form_id }),
  ));

export const reportPropertyLoss = createServerFn({ method: "POST" })
  .inputValidator((d: { form_id: string; event_type: string }) => d)
  .handler(async ({ data }) => withDbFallback(
    async (sql) => {
      const [result] = await sql`SELECT public.report_property_loss(${data.form_id}::uuid, ${data.event_type}::text) AS result`;
      return result?.result;
    },
    async () => sbRpc("report_property_loss", { form_id: data.form_id, event_type: data.event_type }),
  ));

export const receiveReturnedProperty = createServerFn({ method: "POST" })
  .inputValidator((d: { form_id: string }) => d)
  .handler(async ({ data }) => withDbFallback(
    async (sql) => {
      const [result] = await sql`SELECT public.receive_returned_property(${data.form_id}::uuid) AS result`;
      return result?.result;
    },
    async () => sbRpc("receive_returned_property", { form_id: data.form_id }),
  ));

export const generateRegspi = createServerFn({ method: "POST" })
  .inputValidator((d: { form_id: string }) => d)
  .handler(async ({ data }) => withDbFallback(
    async (sql) => {
      const [result] = await sql`SELECT public.generate_regspi(${data.form_id}::uuid) AS result`;
      return result?.result;
    },
    async () => sbRpc("generate_regspi", { form_id: data.form_id }),
  ));

export const generateRspi = createServerFn({ method: "POST" })
  .inputValidator((d: { form_id: string; period_start: string; period_end: string }) => d)
  .handler(async ({ data }) => withDbFallback(
    async (sql) => {
      const [result] = await sql`SELECT public.generate_rspi(${data.form_id}::uuid, ${data.period_start}::date, ${data.period_end}::date) AS result`;
      return result?.result;
    },
    async () => sbRpc("generate_rspi", { form_id: data.form_id, period_start: data.period_start, period_end: data.period_end }),
  ));

export const generateRpcsp = createServerFn({ method: "POST" })
  .inputValidator((d: { as_of_date: string }) => d)
  .handler(async ({ data }) => withDbFallback(
    async (sql) => {
      const [result] = await sql`SELECT public.generate_rpcsp(${data.as_of_date}::date) AS result`;
      return result?.result;
    },
    async () => sbRpc("generate_rpcsp", { as_of_date: data.as_of_date }),
  ));

export const checkInventoryReconciliation = createServerFn({ method: "GET" })
  .inputValidator((d: { item_id?: string } | undefined) => d ?? {})
  .handler(async ({ data }) => withDbFallback(
    async (sql) => {
      if (data.item_id) {
        return await sql`SELECT * FROM public.check_inventory_reconciliation(${data.item_id}::uuid)`;
      }
      return await sql`SELECT * FROM public.check_inventory_reconciliation()`;
    },
    async () => {
      if (data.item_id) {
        return await sbRpc("check_inventory_reconciliation", { p_item_id: data.item_id });
      }
      return await sbRpc("check_inventory_reconciliation", {});
    },
  ));

