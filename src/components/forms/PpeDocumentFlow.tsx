import { useEffect, useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Check, Clock3, Download, Plus, Save, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { FundClusterControl } from "@/components/common/FundClusterControl";
import {
  approvePpeDocument,
  listPropertyUnitEvents,
  reserveNextFormNumber,
  savePpeDocument,
  updatePropertyUnit,
} from "@/lib/data.functions";
import { displayItemName } from "@/lib/item-display";
import { exportCSV } from "@/lib/export";
import { propertyRemarks, type PropertyUnit } from "@/lib/property-units";

export type PpeDocumentType =
  | "ppe-ledger"
  | "par"
  | "ptr"
  | "rpcppe"
  | "iirup"
  | "rlsddp"
  | "rrpe"
  | "splc"
  | "itr"
  | "rpcsp";

type PpeItem = {
  id: string;
  name: string;
  description?: string | null;
  stock_number?: string | null;
  unit: string;
  quantity: number;
  acquisition_cost?: number;
  inventory_classification?: string | null;
  accountability_status?: string | null;
};

type PpeMovement = {
  id: string;
  item_id: string;
  type: "IN" | "OUT";
  quantity: number;
  remarks?: string | null;
  created_at: string;
  source_form_type?: string | null;
  source_form_id?: string | null;
  source_form_no?: string | null;
  event_type?: string;
};

type PropertyUnitEvent = {
  id: string;
  property_unit_id: string;
  event_type: string;
  source_form_type?: string | null;
  notes?: string | null;
  created_at: string;
};

type PpeIarForm = {
  id: string;
  iar_no?: string | null;
  fund_cluster?: string | null;
  form_data?: { fund_cluster?: string | null } | null;
};

type PpeRow = {
  itemId: string;
  propertyUnitId?: string;
  quantity: string;
  physicalCount: string;
  acquiredDate: string;
  propertyNo: string;
  unitCost: string;
  accumulatedDepreciation: string;
  impairmentLoss: string;
  remarks: string;
  disposalSale: string;
  disposalTransfer: string;
  disposalDestroy: string;
  disposalOther: string;
  appraisedValue: string;
  receiptNo: string;
  saleAmount: string;
  endUser: string;
  ledgerBalance?: string;
  repairNature?: string;
  repairAmount?: string;
};

type PpeDocument = {
  id: string;
  document_type: PpeDocumentType;
  document_no: string;
  status: "draft" | "approved" | "cancelled";
  form_data: Record<string, any>;
  created_at: string;
};

type ParFormRecord = {
  id: string;
  par_no: string;
  accountable_person?: string | null;
  office?: string | null;
  status: string;
  created_at: string;
  lines: Array<{
    item_id: string;
    quantity: number | string;
    unit_cost: number | string;
    property_unit_ids?: string[] | null;
    remarks?: string | null;
    item?: PpeItem | null;
  }>;
};

const TITLES: Record<
  PpeDocumentType,
  { title: string; appendix: string; orientation: "portrait" | "landscape" }
> = {
  "ppe-ledger": {
    title: "PROPERTY, PLANT AND EQUIPMENT LEDGER CARD",
    appendix: "Appendix 70",
    orientation: "landscape",
  },
  par: {
    title: "PROPERTY ACKNOWLEDGMENT RECEIPT",
    appendix: "Appendix 71",
    orientation: "portrait",
  },
  ptr: {
    title: "PROPERTY TRANSFER REPORT",
    appendix: "Appendix 76",
    orientation: "portrait",
  },
  rpcppe: {
    title: "REPORT ON THE PHYSICAL COUNT OF PROPERTY, PLANT AND EQUIPMENT",
    appendix: "Appendix 73",
    orientation: "landscape",
  },
  iirup: {
    title: "INVENTORY AND INSPECTION REPORT OF UNSERVICEABLE PROPERTY",
    appendix: "Appendix 74",
    orientation: "landscape",
  },
  rlsddp: {
    title: "REPORT OF LOST, STOLEN, DAMAGED OR DESTROYED PROPERTY",
    appendix: "Appendix 75",
    orientation: "portrait",
  },
  rrpe: {
    title: "RETURN AND RECEIPT OF PROPERTY/EQUIPMENT",
    appendix: "Annex 28",
    orientation: "portrait",
  },
  splc: { title: "SEMI-EXPENDABLE PROPERTY LEDGER CARD", appendix: "Annex A.2", orientation: "landscape" },
  itr: { title: "INVENTORY TRANSFER REPORT", appendix: "Annex A.5", orientation: "portrait" },
  rpcsp: { title: "REPORT ON THE PHYSICAL COUNT OF SEMI-EXPENDABLE PROPERTY", appendix: "Annex A.8", orientation: "landscape" },
};

const ENTITY = "PROVINCIAL TRAINING CENTER - DAVAO DEL NORTE";
function timestampValue(value: string | Date) {
  const time = new Date(value).getTime();
  return Number.isFinite(time) ? time : 0;
}

function dateValue(value: string | Date) {
  const date = new Date(value);
  return Number.isFinite(date.getTime()) ? date.toISOString().slice(0, 10) : "";
}

function normalizeFundCluster(value: unknown) {
  return String(value || "").trim().toUpperCase().replace(/M00E/g, "MOOE");
}

const today = () => new Date().toISOString().slice(0, 10);
const numberFor = (type: PpeDocumentType, date = today()) =>
  ["ppe-ledger", "splc"].includes(type)
    ? `${type === "splc" ? "SPLC" : "PPELC"}-${date}`
    : `0001-${date.slice(5, 7)}-${date.slice(0, 4)}`;
const blankRow = (itemId = ""): PpeRow => ({
  itemId,
  propertyUnitId: "",
  quantity: "1",
  physicalCount: "",
  acquiredDate: "",
  propertyNo: "",
  unitCost: "",
  accumulatedDepreciation: "",
  impairmentLoss: "",
  remarks: "",
  endUser: "",
  disposalSale: "",
  disposalTransfer: "",
  disposalDestroy: "",
  disposalOther: "",
  appraisedValue: "",
  receiptNo: "",
  saleAmount: "",
});

const FIELD_SETS: Record<
  PpeDocumentType,
  Array<{
    key: string;
    label: string;
    kind?: "date" | "select";
    options?: string[];
  }>
> = {
  "ppe-ledger": [
    { key: "fundCluster", label: "Fund cluster" },
    { key: "objectAccountCode", label: "Object account code" },
    { key: "usefulLife", label: "Estimated useful life (years)" },
    { key: "depreciationRate", label: "Monthly depreciation rate" },
    { key: "accumulatedDepreciation", label: "Accumulated depreciation" },
    { key: "impairmentLoss", label: "Accumulated impairment losses" },
    { key: "repairNature", label: "Repair history: nature" },
    { key: "repairAmount", label: "Repair history: amount" },
  ],
  par: [
    { key: "fundCluster", label: "Fund cluster" },
    { key: "office", label: "Office" },
    { key: "accountablePerson", label: "Received by / accountable person" },
    { key: "issuedBy", label: "Issued by" },
  ],
  ptr: [
    { key: "fundCluster", label: "Fund cluster" },
    {
      key: "fromAccountableOfficer",
      label: "From accountable officer / agency / fund cluster",
    },
    { key: "previousParNo", label: "Current PAR number" },
    {
      key: "toAccountableOfficer",
      label: "To accountable officer / agency / fund cluster",
    },
    { key: "toOffice", label: "Receiving office" },
    { key: "toLocation", label: "Receiving room / site" },
    {
      key: "transferType",
      label: "Transfer type",
      kind: "select",
      options: ["Donation", "Relocate", "Reassignment", "Others"],
    },
    { key: "reasonForTransfer", label: "Reason for transfer" },
    { key: "approvedBy", label: "Approved by" },
    { key: "releasedBy", label: "Released / issued by" },
    { key: "receivedBy", label: "Received by" },
  ],
  rpcppe: [
    { key: "fundCluster", label: "Fund cluster" },
    { key: "ppeType", label: "Type of property, plant and equipment" },
    { key: "accountableOfficer", label: "Accountable officer" },
    { key: "designation", label: "Official designation" },
    { key: "station", label: "Station" },
    { key: "dateAssumption", label: "Date of assumption", kind: "date" },
    { key: "certifiedBy", label: "Certified correct by" },
    { key: "approvedBy", label: "Approved by" },
    { key: "verifiedBy", label: "Verified by (COA)" },
  ],
  iirup: [
    { key: "fundCluster", label: "Fund cluster" },
    { key: "accountableOfficer", label: "Accountable officer" },
    { key: "designation", label: "Designation" },
    { key: "station", label: "Station" },
    { key: "previousParNo", label: "Current PAR number" },
    { key: "inspectionOfficer", label: "Inspection officer" },
    { key: "approvedBy", label: "Approved by" },
    { key: "witness", label: "Disposition witnessed by" },
  ],
  rlsddp: [
    { key: "fundCluster", label: "Fund cluster" },
    { key: "departmentOffice", label: "Department / office" },
    { key: "accountableOfficer", label: "Accountable officer" },
    { key: "designation", label: "Designation" },
    { key: "parNo", label: "PAR number" },
    { key: "parDate", label: "PAR date", kind: "date" },
    {
      key: "policeNotified",
      label: "Police notified?",
      kind: "select",
      options: ["No", "Yes"],
    },
    { key: "policeStation", label: "Police station" },
    { key: "policeDate", label: "Police notification date", kind: "date" },
    {
      key: "propertyStatus",
      label: "Status of property",
      kind: "select",
      options: ["Lost", "Stolen", "Damaged", "Destroyed"],
    },
    { key: "circumstances", label: "Circumstances / incident details" },
    { key: "supervisor", label: "Noted by / immediate supervisor" },
    { key: "governmentId", label: "Government-issued ID" },
    { key: "idNumber", label: "ID number" },
    { key: "idDateIssued", label: "ID date issued", kind: "date" },
    { key: "notary", label: "Notary public" },
    { key: "docNo", label: "Notarial document number" },
  ],
  rrpe: [
    { key: "fundCluster", label: "Fund cluster" },
    { key: "parNo", label: "PAR number" },
    { key: "returnedBy", label: "Returned by / end user" },
    { key: "receivedBy", label: "Received by / property custodian" },
  ],
  splc: [
    { key: "fundCluster", label: "Fund cluster" },
    { key: "objectAccountCode", label: "UACS object code" },
    { key: "repairNature", label: "Repair history: nature" },
    { key: "repairAmount", label: "Repair history: amount" },
  ],
  itr: [
    { key: "fundCluster", label: "Fund cluster" },
    { key: "fromAccountableOfficer", label: "From accountable officer / agency / fund cluster" },
    { key: "toAccountableOfficer", label: "To accountable officer / agency / fund cluster" },
    { key: "toOffice", label: "Receiving office" },
    { key: "toLocation", label: "Receiving room / site" },
    { key: "transferType", label: "Transfer type", kind: "select", options: ["Donation", "Relocate", "Reassignment", "Others"] },
    { key: "reasonForTransfer", label: "Reason for transfer" },
    { key: "approvedBy", label: "Approved by" },
    { key: "releasedBy", label: "Released / issued by" },
    { key: "receivedBy", label: "Received by" },
  ],
  rpcsp: [
    { key: "fundCluster", label: "Fund cluster" },
    { key: "ppeType", label: "Type of semi-expendable property" },
    { key: "accountableOfficer", label: "Accountable officer" },
    { key: "designation", label: "Official designation" },
    { key: "station", label: "Station" },
    { key: "dateAssumption", label: "Date of assumption", kind: "date" },
    { key: "certifiedBy", label: "Certified correct by" },
    { key: "approvedBy", label: "Approved by" },
    { key: "verifiedBy", label: "Verified by (COA)" },
  ],
};

const COLUMNS: Record<
  PpeDocumentType,
  Array<{
    key:
      | keyof PpeRow
      | "item"
      | "amount"
      | "balance"
      | "reference"
      | "issues"
      | "repairNature"
      | "repairAmount"
      | "unit"
      | "article"
      | "description"
      | "disposalTotal"
      | "varianceValue";
    label: string;
  }>
> = {
  "ppe-ledger": [
    { key: "acquiredDate", label: "Date" },
    { key: "reference", label: "Reference" },
    { key: "quantity", label: "Receipt Qty." },
    { key: "unitCost", label: "Unit Cost" },
    { key: "amount", label: "Total Cost" },
    { key: "accumulatedDepreciation", label: "Accumulated Depreciation" },
    { key: "impairmentLoss", label: "Accumulated Impairment Losses" },
    { key: "issues", label: "Issues / Transfers / Adjustments" },
    { key: "balance", label: "Adjusted Cost" },
    { key: "repairNature", label: "Repair history" },
    { key: "repairAmount", label: "Repair amount" },
  ],
  par: [
    { key: "quantity", label: "Quantity" },
    { key: "unit", label: "Unit" },
    { key: "item", label: "Description" },
    { key: "propertyNo", label: "Property Number" },
    { key: "acquiredDate", label: "Date Acquired" },
    { key: "amount", label: "Amount" },
  ],
  ptr: [
    { key: "acquiredDate", label: "Date Acquired" },
    { key: "propertyNo", label: "Property Number" },
    { key: "item", label: "Description" },
    { key: "amount", label: "Amount" },
    { key: "remarks", label: "Condition of PPE" },
  ],
  rpcppe: [
    { key: "article", label: "Article" },
    { key: "description", label: "Description" },
    { key: "propertyNo", label: "Property Number" },
    { key: "unit", label: "Unit of Measure" },
    { key: "amount", label: "Unit Value" },
    { key: "quantity", label: "Per Property Card" },
    { key: "physicalCount", label: "Physical Count" },
    { key: "balance", label: "Shortage / Overage Qty." },
    { key: "varianceValue", label: "Shortage / Overage Value" },
    { key: "remarks", label: "Remarks" },
  ],
  iirup: [
    { key: "acquiredDate", label: "Date Acquired" },
    { key: "item", label: "Particulars / Articles" },
    { key: "propertyNo", label: "Property No." },
    { key: "quantity", label: "Qty." },
    { key: "unitCost", label: "Unit Cost" },
    { key: "amount", label: "Total Cost" },
    { key: "accumulatedDepreciation", label: "Accumulated Depreciation" },
    { key: "impairmentLoss", label: "Impairment Losses" },
    { key: "balance", label: "Carrying Amount" },
    { key: "remarks", label: "Remarks" },
    { key: "disposalSale", label: "Sale" },
    { key: "disposalTransfer", label: "Transfer" },
    { key: "disposalDestroy", label: "Destruction" },
    { key: "disposalOther", label: "Others" },
    { key: "disposalTotal", label: "Total Disposal" },
    { key: "appraisedValue", label: "Appraised Value" },
    { key: "receiptNo", label: "OR No." },
    { key: "saleAmount", label: "Sales Amount" },
  ],
  rlsddp: [
    { key: "propertyNo", label: "Property No." },
    { key: "item", label: "Property Description" },
    { key: "amount", label: "Acquisition Cost" },
  ],
  rrpe: [
    { key: "item", label: "Property / Equipment Description" },
    { key: "quantity", label: "Quantity" },
    { key: "propertyNo", label: "Property No." },
    { key: "endUser", label: "End-user" },
    { key: "remarks", label: "Remarks" },
  ],
  splc: [
    { key: "acquiredDate", label: "Date" }, { key: "reference", label: "Reference" },
    { key: "quantity", label: "Receipt Qty." }, { key: "unitCost", label: "Unit Cost" },
    { key: "amount", label: "Total Cost" }, { key: "issues", label: "Issue / Transfer / Adjustments" },
    { key: "impairmentLoss", label: "Accumulated Impairment Losses" }, { key: "balance", label: "Adjusted Cost" }, { key: "repairNature", label: "Nature of Repair" },
    { key: "repairAmount", label: "Amount" },
  ],
  itr: [
    { key: "acquiredDate", label: "Date Acquired" }, { key: "propertyNo", label: "Item No." },
    { key: "reference", label: "ICS" }, { key: "item", label: "Description" },
    { key: "amount", label: "Amount" }, { key: "endUser", label: "Condition of Inventory" },
  ],
  rpcsp: [
    { key: "article", label: "Article" }, { key: "description", label: "Description" },
    { key: "propertyNo", label: "Semi-expendable Property No." }, { key: "unit", label: "Unit of Measure" },
    { key: "amount", label: "Unit Value" }, { key: "quantity", label: "Balance per Card" },
    { key: "physicalCount", label: "On Hand per Card" }, { key: "balance", label: "Shortage / Overage Qty." },
    { key: "varianceValue", label: "Shortage / Overage Value" }, { key: "remarks", label: "Remarks" },
  ],
};

const SIGNATURES: Record<PpeDocumentType, string[]> = {
  "ppe-ledger": ["Recorded by", "Reviewed by"],
  par: ["Received by", "Issued by"],
  ptr: ["Approved by", "Released / Issued by", "Received by"],
  rpcppe: ["Certified correct by", "Approved by", "Verified by"],
  iirup: ["Requested by", "Approved by", "Inspected by", "Witness"],
  rlsddp: [
    "Accountable officer",
    "Noted by / immediate supervisor",
    "Notary public",
  ],
  rrpe: ["Returned by", "Received by"],
  splc: ["Recorded by", "Reviewed by"],
  itr: ["Approved by", "Released / Issued by", "Received by"],
  rpcsp: ["Certified correct by", "Approved by", "Witnessed by"],
};

function initialFields(type: PpeDocumentType, date: string) {
  const defaults: Record<string, string> = {
    entityName: ENTITY,
    date,
    fundCluster: "06-SSP",
  };
  if (["rpcppe", "rpcsp"].includes(type)) defaults.asAt = date;
  if (type === "iirup") defaults.asAt = date;
  if (type === "rpcsp") defaults.ppeType = "INFORMATION AND COMMUNICATION TECHNOLOGY";
  if (type === "rrpe") defaults.date = date;
  return Object.fromEntries(
    FIELD_SETS[type].map(({ key }) => [key, defaults[key] || ""]),
  );
}

export function PpeDocumentFlow({
  type,
  propertyFlow,
  orientation,
  zoom,
  items,
  propertyUnits,
  movements = [],
  iarForms = [],
  fundClusterOptions,
  documents,
  parForms = [],
  canWrite,
  userId,
  userName,
  onRefresh,
}: {
  type: PpeDocumentType;
  propertyFlow: "semi-expendable" | "ppe";
  orientation: "portrait" | "landscape";
  zoom: number;
  items: PpeItem[];
  propertyUnits: PropertyUnit[];
  movements?: PpeMovement[];
  iarForms?: PpeIarForm[];
  fundClusterOptions?: readonly string[];
  documents: PpeDocument[];
  parForms?: ParFormRecord[];
  canWrite: boolean;
  userId?: string;
  userName: string;
  onRefresh: () => void;
}) {
  const classification = propertyFlow === "semi-expendable" ? "semi_expendable_property" : "ppe";
  const classifiedItemIds = useMemo(() => new Set(propertyUnits.filter((unit) =>
    unit.inventory_classification === classification).map((unit) => unit.item_id)), [propertyUnits, classification]);
  const ppeItems = useMemo(
    () => items.filter((item) => item.inventory_classification === classification || classifiedItemIds.has(item.id)),
    [items, classifiedItemIds, classification],
  );
  const ppeUnits = useMemo(() => propertyUnits.filter((unit) => unit.inventory_classification ===
    classification), [propertyUnits, classification]);
  const itemNameById = useMemo(() => new Map(ppeItems.map((item) => [item.id, item.name])), [ppeItems]);
  const reportRows = () => ppeUnits.filter((unit) => !unit.fund_cluster ||
    normalizeFundCluster(unit.fund_cluster) === normalizeFundCluster(fields.fundCluster)).map((unit) => ({
    ...blankRow(unit.item_id), propertyUnitId: unit.id, propertyNo: unit.property_number,
    quantity: "1", unitCost: String(unit.unit_cost), acquiredDate: unit.acquired_at.slice(0, 10),
    remarks: propertyRemarks(unit),
  }));
  const [recordId, setRecordId] = useState("");
  const [docNo, setDocNo] = useState(() => numberFor(type));
  const [date, setDate] = useState(today());
  const [fields, setFields] = useState<Record<string, string>>(() =>
    initialFields(type, today()),
  );
  const itemFundClusters = useMemo(() => {
    const formsById = new Map(iarForms.map((form) => [form.id, form]));
    const clusters = new Map<string, Set<string>>();
    for (const movement of movements) {
      if (movement.type !== "IN" || (
        String(movement.source_form_type || "").toUpperCase() !== "IAR" &&
        !/^IAR\s/i.test(String(movement.remarks || ""))
      )) continue;
      const form = movement.source_form_id ? formsById.get(movement.source_form_id) : undefined;
      const reference = String(movement.remarks || "").match(/IAR\s+([^|]+)/i)?.[1]?.trim();
      const linkedForm = form || iarForms.find((entry) => entry.iar_no?.trim() === reference);
      const remarkCluster = String(movement.remarks || "")
        .split("|")
        .find((part) => /^\s*Fund Cluster:/i.test(part))
        ?.replace(/^\s*Fund Cluster:/i, "")
        .trim();
      const fundCluster =
        normalizeFundCluster(linkedForm?.fund_cluster || linkedForm?.form_data?.fund_cluster) ||
        normalizeFundCluster(remarkCluster);
      if (!fundCluster) continue;
      const itemClusters = clusters.get(movement.item_id) || new Set<string>();
      itemClusters.add(fundCluster);
      clusters.set(movement.item_id, itemClusters);
    }
    return clusters;
  }, [iarForms, movements]);
  const selectableItems = useMemo(() => {
    const fundCluster = normalizeFundCluster(fields.fundCluster);
    const unitItemIds = new Set(ppeUnits.filter((unit) => !unit.fund_cluster ||
      normalizeFundCluster(unit.fund_cluster) === fundCluster).map((unit) => unit.item_id));
    return ppeItems.filter((item) => itemFundClusters.get(item.id)?.has(fundCluster) || unitItemIds.has(item.id));
  }, [ppeItems, ppeUnits, fields.fundCluster, itemFundClusters]);

  const [rows, setRows] = useState<PpeRow[]>(() =>
    ["rpcppe", "rpcsp"].includes(type)
      ? reportRows()
      : [blankRow((type === "par" ? selectableItems[0] : ppeItems[0])?.id || "")],
  );
  const [busy, setBusy] = useState(false);
  const [editingUnitId, setEditingUnitId] = useState("");
  const [unitQuery, setUnitQuery] = useState("");
  const [unitDraft, setUnitDraft] = useState({ property_number: "", status: "available",
    custodian_name: "", office: "", physical_location: "" });
  const [savedStatus, setSavedStatus] =
    useState<PpeDocument["status"]>("draft");
  const [reserveNonce, setReserveNonce] = useState(0);
  const matchingDocs = documents.filter((doc) => doc.document_type === type);
  const title = TITLES[type];
  const isReadOnly = savedStatus !== "draft" || !canWrite;

  useEffect(() => {
    if (recordId || ppeItems.length === 0) return;
    if (["ppe-ledger", "splc"].includes(type) && !rows[0]?.itemId) {
      setRows([blankRow(ppeItems[0].id)]);
    }
  }, [type, ppeItems, recordId, rows]);

  useEffect(() => {
    if (!["rpcppe", "rpcsp"].includes(type) || recordId) return;
    setRows((current) => {
      const currentById = new Map(current.map((row) => [row.propertyUnitId, row]));
      return reportRows().map((row) => ({ ...row, physicalCount: currentById.get(row.propertyUnitId)?.physicalCount || "" }));
    });
  }, [type, ppeUnits, recordId, fields.fundCluster]);

  useEffect(() => {
    if (
      ["ppe-ledger", "splc"].includes(type) ||
      recordId ||
      savedStatus === "approved" ||
      docNo !== numberFor(type, date)
    )
      return;
    let active = true;
    void reserveNextFormNumber({
      data: { prefix: `PPE-${type.toUpperCase()}`, date },
    })
      .then((reserved) => {
        const serial = reserved.match(/-(\d+)$/)?.[1];
        if (active && serial)
          setDocNo(
            `${serial.padStart(4, "0")}-${date.slice(5, 7)}-${date.slice(0, 4)}`,
          );
      })
      .catch(() => undefined);
    return () => {
      active = false;
    };
  }, [type, date, recordId, savedStatus, docNo, reserveNonce]);

  function updateField(key: string, value: string) {
    setFields((current) => ({ ...current, [key]: value }));
  }

  // Fund cluster controls which inventory items can be selected. Let users
  // change it freely; the effect below clears rows that no longer match.
  function updateFundCluster(value: string) {
    updateField("fundCluster", value);
  }
  function updateRow(index: number, patch: Partial<PpeRow>) {
    setRows((current) => {
      if (type === "splc") {
        const next = [...current];
        while (next.length <= index) next.push(blankRow(ledgerItemId));
        next[index] = { ...next[index], ...patch };
        return next;
      }
      return current.map((row, i) => (i === index ? { ...row, ...patch } : row));
    });
  }
  function addRow() {
    setRows((current) => [...current, blankRow(selectableItems[0]?.id || "")]);
  }
  function removeRow(index: number) {
    setRows((current) =>
      current.length > 1 ? current.filter((_, i) => i !== index) : [blankRow()],
    );
  }

  function startNew() {
    const newDate = today();
    setRecordId("");
    setDocNo(numberFor(type, newDate));
    setDate(newDate);
    setFields(initialFields(type, newDate));
    setSavedStatus("draft");
    setReserveNonce((value) => value + 1);
    setRows(
      ["rpcppe", "rpcsp"].includes(type)
        ? reportRows()
        : [blankRow(ppeItems[0]?.id || "")],
    );
  }

  function loadDocument(id: string) {
    const doc = matchingDocs.find((entry) => entry.id === id);
    if (!doc) return;
    const data = doc.form_data || {};
    setRecordId(doc.id);
    setDocNo(doc.document_no);
    setDate(data.date || today());
    setSavedStatus(doc.status);
    const nextFields = initialFields(type, data.date || today());
    for (const key of Object.keys(nextFields))
      nextFields[key] = String(data[key] ?? nextFields[key] ?? "");
    setFields(nextFields);
    setRows(
      Array.isArray(data.items) && data.items.length
        ? data.items.map((row: any) => ({ ...blankRow(), ...row }))
        : [blankRow()],
    );
  }

  function loadParForm(id: string) {
    const par = parForms.find((entry) => entry.id === id);
    if (!par) return;
    const createdDate = String(par.created_at || today()).slice(0, 10);
    const nextFields = initialFields("par", createdDate);
    nextFields.accountablePerson = par.accountable_person || "";
    nextFields.office = par.office || "";
    setRecordId(`par:${par.id}`);
    setDocNo(par.par_no);
    setDate(createdDate);
    setFields(nextFields);
    setSavedStatus(par.status === "cancelled" ? "cancelled" : "approved");
    setRows(
      par.lines.flatMap((line) => (line.property_unit_ids?.length ? line.property_unit_ids : [""]).map((id) => {
        const unit = ppeUnits.find((candidate) => candidate.id === id);
        return { ...blankRow(line.item_id), propertyUnitId: id,
          quantity: id ? "1" : String(line.quantity || 1),
          unitCost: String(unit?.unit_cost || line.unit_cost || line.item?.acquisition_cost || 0),
          propertyNo: unit?.property_number || line.item?.stock_number || "",
          remarks: line.remarks || (unit ? propertyRemarks(unit) : ""),
          acquiredDate: unit?.acquired_at.slice(0, 10) || createdDate };
      })),
    );
  }

  function editUnit(unit: PropertyUnit) {
    setEditingUnitId(unit.id);
    setUnitDraft({ property_number: unit.property_number, status: unit.status,
      custodian_name: unit.custodian_name || "", office: unit.office || "",
      physical_location: unit.physical_location || "" });
  }

  async function saveUnit() {
    setBusy(true);
    try {
      await updatePropertyUnit({ data: { id: editingUnitId, ...unitDraft } });
      setEditingUnitId("");
      onRefresh();
      toast.success("Physical property updated.");
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Unable to update property.");
    } finally {
      setBusy(false);
    }
  }

  async function save(approve = false) {
    if (!canWrite)
      return toast.error("You do not have permission to change forms.");
    if (!docNo.trim()) return toast.error("Enter form number before saving.");
    const filled = rows.filter((row) => row.itemId && selectableItems.some((item) => item.id === row.itemId));
    if (["par", "ptr", "iirup", "rlsddp", "rrpe", "itr"].includes(type) &&
      filled.some((row) => !row.propertyUnitId || Number(row.quantity) !== 1))
      return toast.error("Select one specific physical property on each row.");
    if (new Set(filled.map((row) => row.propertyUnitId).filter(Boolean)).size !== filled.length)
      return toast.error("The same property cannot appear twice on this form.");
    if (
      ["par", "ptr", "iirup", "rlsddp", "rrpe", "itr"].includes(type) &&
      filled.length === 0
    )
      return toast.error("Select at least one PPE item.");
    if (["ppe-ledger", "splc"].includes(type) && !rows.some((row) => selectableUnitIds.has(row.propertyUnitId || "")))
      return toast.error("Select property item for ledger card.");
    if (["ppe-ledger", "splc"].includes(type) && !rows[0]?.propertyUnitId)
      return toast.error("Select a specific physical property for its ledger card.");
    if (type === "par" && !fields.accountablePerson?.trim())
      return toast.error("Enter accountable person before issuing PAR.");
    if (type === "ptr" && !fields.toAccountableOfficer?.trim())
      return toast.error("Enter receiving accountable officer.");
    if (type === "ptr" && !fields.previousParNo?.trim())
      return toast.error("Enter current PAR number before transfer.");
    if (type === "ptr" && !fields.fromAccountableOfficer?.trim())
      return toast.error("Enter current accountable officer before transfer.");
    if (type === "rrpe" && !fields.receivedBy?.trim())
      return toast.error("Enter receiving custodian.");
    if (type === "rrpe" && !fields.returnedBy?.trim())
      return toast.error("Enter returning end user.");
    if (type === "rlsddp" && !fields.circumstances?.trim())
      return toast.error("Enter incident circumstances.");
    if (type === "rlsddp" && !fields.propertyStatus)
      return toast.error("Choose property status.");
    if (
      type === "rlsddp" &&
      fields.policeNotified === "Yes" &&
      (!fields.policeStation?.trim() || !fields.policeDate)
    )
      return toast.error("Enter police station and notification date.");
    if (
      ["rpcppe", "rpcsp"].includes(type) &&
      rows.some((row) => row.itemId && !row.physicalCount.trim())
    )
      return toast.error(
        "Enter physical count for each PPE item before approval.",
      );
    if (["rpcppe", "rpcsp"].includes(type) && rows.some((row) => row.itemId && ![0, 1].includes(Number(row.physicalCount))))
      return toast.error("Each physical property must have a count of 0 or 1.");
    setBusy(true);
    try {
      const formData = {
        ...fields,
        date,
        items: ["rpcppe", "rpcsp", "splc"].includes(type) ? tableRows : filled,
      };
      const effectiveDocNo =
        ["ppe-ledger", "splc"].includes(type)
          ? `${type === "splc" ? "SPLC" : "PPELC"}-${tableRows[0]?.propertyUnitId || "UNSELECTED"}`
          : docNo;
      const saved = await savePpeDocument({
        data: {
          document_type: type,
          document_no: effectiveDocNo,
          property_flow: propertyFlow,
          form_data: formData,
          created_by: userId,
          created_by_name: userName,
        },
      });
      setDocNo(effectiveDocNo);
      setRecordId(saved.id);
      setSavedStatus(saved.status);
      if (approve) {
        const result = await approvePpeDocument({
          data: { id: saved.id, document_type: type, property_flow: propertyFlow, created_by: userId, created_by_name: userName },
        });
        setSavedStatus(result.status);
        toast.success("Form approved; property records updated.");
      } else toast.success("Draft saved.");
      onRefresh();
    } catch (error) {
      toast.error(
        error instanceof Error ? error.message : "Unable to save form.",
      );
    } finally {
      setBusy(false);
    }
  }

  function itemFor(row: PpeRow) {
    return ppeItems.find((item) => item.id === row.itemId);
  }
  function displayCell(row: PpeRow, key: string) {
    const item = itemFor(row);
    if (key === "item")
      return [item?.name, item?.description].filter(Boolean).join(" — ");
    if (key === "article") return item?.name || "";
    if (key === "description") return item?.description || "";
    if (key === "unit") return item?.unit || "";
    if (key === "amount")
      return ["rpcppe", "rpcsp"].includes(type)
        ? Number(row.unitCost || item?.acquisition_cost || 0).toFixed(2)
        : (
            Number(row.quantity || 0) *
            Number(row.unitCost || item?.acquisition_cost || 0)
          ).toFixed(2);
    if (key === "varianceValue")
      return row.physicalCount
        ? (
            (Number(row.physicalCount) - Number(row.quantity || 0)) *
            Number(row.unitCost || item?.acquisition_cost || 0)
          ).toFixed(2)
        : "";
    if (key === "disposalTotal")
      return (
        Number(row.disposalSale || 0) +
        Number(row.disposalTransfer || 0) +
        Number(row.disposalDestroy || 0) +
        Number(row.disposalOther || 0)
      ).toFixed(2);
    if (key === "balance") {
      if (row.ledgerBalance !== undefined) return row.ledgerBalance;
      if (["rpcppe", "rpcsp"].includes(type))
        return row.physicalCount
          ? String(Number(row.physicalCount) - Number(row.quantity || 0))
          : "";
      return (
        Number(row.quantity || 0) *
          Number(row.unitCost || item?.acquisition_cost || 0) -
        Number(row.accumulatedDepreciation || 0) -
        Number(row.impairmentLoss || 0)
      ).toFixed(2);
    }
    if (key === "reference") return (row.remarks || "").split("|")[0].trim();
    if (key === "issues") return row.disposalTransfer || "";
    if (key === "repairNature") return row.repairNature || fields.repairNature || "";
    if (key === "repairAmount") return row.repairAmount || fields.repairAmount || "";
    if (key === "propertyNo") return row.propertyNo || item?.stock_number || "";
    return String(row[key as keyof PpeRow] ?? "");
  }

  const selectableItemIds = new Set(selectableItems.map((item) => item.id));
  const selectableUnitIds = new Set(ppeUnits.filter((unit) => !unit.fund_cluster ||
    normalizeFundCluster(unit.fund_cluster) === normalizeFundCluster(fields.fundCluster)).map((unit) => unit.id));
  const tableRows = ["rpcppe", "rpcsp"].includes(type)
    ? rows.filter((row) => recordId ? selectableItemIds.has(row.itemId) : selectableUnitIds.has(row.propertyUnitId || ""))
    : ["ppe-ledger", "splc"].includes(type)
      ? rows.filter((row) => selectableUnitIds.has(row.propertyUnitId || ""))
    : rows.filter((row) => row.itemId && selectableItemIds.has(row.itemId));
  const ledgerUnitId = selectableUnitIds.has(rows[0]?.propertyUnitId || "") ? rows[0]?.propertyUnitId || "" : "";
  const ledgerUnit = ppeUnits.find((unit) => unit.id === ledgerUnitId);
  const ledgerItemId = ledgerUnit?.item_id || "";
  const ledgerItem = ppeItems.find((item) => item.id === ledgerItemId);
  const { data: ledgerEvents = [] } = useQuery({
    queryKey: ["property-unit-events", ledgerUnitId],
    queryFn: () => listPropertyUnitEvents({ data: { property_unit_id: ledgerUnitId } }) as Promise<PropertyUnitEvent[]>,
    enabled: Boolean(ledgerUnitId) && ["ppe-ledger", "splc"].includes(type),
  });
  const ledgerMoves: PpeMovement[] = ledgerEvents.map((event) => ({
    id: event.id, item_id: ledgerItemId, type: event.event_type === "received" ? "IN" as const : "OUT" as const,
    quantity: ["received", "lost", "disposed"].includes(event.event_type) ? 1 : 0,
    remarks: event.notes || event.event_type, created_at: event.created_at,
    source_form_type: event.source_form_type, event_type: event.event_type,
  })).sort((a, b) => timestampValue(a.created_at) - timestampValue(b.created_at));
  if (ledgerUnit && !ledgerMoves.some((movement) => movement.event_type === "received"))
    ledgerMoves.unshift({ id: ledgerUnit.id, item_id: ledgerItemId, type: "IN", quantity: 1,
      remarks: "Legacy acquisition; review property identity", created_at: ledgerUnit.acquired_at, event_type: "received" });
  let ledgerBalance = 0;
  const ledgerRowCount = type === "splc" ? Math.max(ledgerMoves.length, ledgerItemId ? rows.length : 0, 1) : ledgerMoves.length;
  const ledgerPaperRows = Array.from({ length: ledgerRowCount }, (_, index) => {
    const movement = ledgerMoves[index];
    const savedRow = ledgerItemId ? rows[index] : undefined;
    const unitCost = Number(ledgerUnit?.unit_cost || 0);
    const amount = movement?.event_type === "received" ? unitCost : 0;
    if (movement?.event_type === "received") ledgerBalance += unitCost;
    if (["lost", "disposed"].includes(movement?.event_type || "")) ledgerBalance -= unitCost;
    return {
      ...blankRow(ledgerItemId),
      ...savedRow,
      acquiredDate: movement ? dateValue(movement.created_at) : savedRow?.acquiredDate || "",
      quantity: movement ? (movement.event_type === "received" ? "1" : "") : savedRow?.quantity || "",
      unitCost: String(unitCost),
      remarks: movement?.remarks || savedRow?.remarks || "",
      accumulatedDepreciation:
        index === ledgerMoves.length - 1
          ? fields.accumulatedDepreciation || ""
          : "",
      impairmentLoss:
        savedRow?.impairmentLoss ?? (index === ledgerMoves.length - 1 ? fields.impairmentLoss || "" : ""),
      disposalTransfer: savedRow?.disposalTransfer ?? (["lost", "disposed"].includes(movement?.event_type || "") ? unitCost.toFixed(2) : ""),
      ledgerBalance: savedRow?.ledgerBalance ?? (
        ledgerBalance -
        (index === ledgerMoves.length - 1
          ? Number(fields.accumulatedDepreciation || 0) + Number(fields.impairmentLoss || 0)
          : 0)
      ).toFixed(2),
    };
  });
  const paperRows =
    ["ppe-ledger", "splc"].includes(type)
      ? ledgerPaperRows
      : tableRows;

  return (
    <div className="ppe-document-flow grid gap-4 xl:grid-cols-[minmax(310px,0.72fr)_minmax(0,1.28fr)]">
      <section className="rounded-lg border border-border bg-card p-4">
        <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 className="font-semibold">{title.title}</h2>
            <p className="text-xs text-muted-foreground">
              Fields follow {title.appendix} workbook and instruction sheet.
            </p>
          </div>
          <div className="flex gap-2">
            {["rpcppe", "rpcsp"].includes(type) && <button className="flow-header-btn" type="button"
              onClick={() => exportCSV(tableRows.map((row) => {
                const unit = ppeUnits.find((entry) => entry.id === row.propertyUnitId);
                const item = ppeItems.find((entry) => entry.id === row.itemId);
                return { PropertyNumber: row.propertyNo, Article: item?.name || "", Description: item?.description || "",
                  UnitValue: Number(row.unitCost || 0), Quantity: 1, PhysicalCount: row.physicalCount,
                  AccountablePerson: unit?.custodian_name || "", Office: unit?.office || "",
                  Location: unit?.physical_location || "", Remarks: row.remarks };
              }), `${type}-${date}.csv`)}>
              <Download className="h-4 w-4" /> Export CSV
            </button>}
            <button className="flow-header-btn" type="button" onClick={startNew}>New form</button>
          </div>
        </div>
        {(matchingDocs.length > 0 ||
          (type === "par" && parForms.length > 0)) && (
          <label className="mb-3 block text-xs font-medium">
            Saved forms
            <select
              className="ppe-field mt-1"
              value={recordId}
              onChange={(event) => {
                const id = event.target.value;
                if (!id) startNew();
                else if (id.startsWith("par:")) loadParForm(id.slice(4));
                else loadDocument(id);
              }}
            >
              <option value="">Start a new form</option>
              {type === "par" && (
                <optgroup label="Issued PARs">
                  {parForms.map((par) => (
                    <option key={`par:${par.id}`} value={`par:${par.id}`}>
                      {par.par_no} · {par.accountable_person || "Unassigned"} ·{" "}
                      {par.status}
                    </option>
                  ))}
                </optgroup>
              )}
              {matchingDocs.map((doc) => (
                <option key={doc.id} value={doc.id}>
                  {doc.document_no} · {doc.status}
                </option>
              ))}
            </select>
          </label>
        )}
        <div className="grid gap-3 sm:grid-cols-2">
          <label className="ppe-label">
            Form number
            <input
              className="ppe-field"
              value={docNo}
              disabled={isReadOnly && Boolean(recordId)}
              onChange={(event) => setDocNo(event.target.value)}
            />
          </label>
          <label className="ppe-label">
            Date
            <input
              className="ppe-field"
              type="date"
              value={date}
              disabled={isReadOnly || ["rpcppe", "rpcsp"].includes(type)}
              onChange={(event) => {
                setDate(event.target.value);
                updateField("date", event.target.value);
              }}
            />
            {["rpcppe", "rpcsp"].includes(type) && !recordId && <span className="text-xs text-muted-foreground">Current register snapshot</span>}
          </label>
          {FIELD_SETS[type].map((field) => (
            <label className="ppe-label" key={field.key}>
              {field.label}
              {field.key === "fundCluster" ? (
                <FundClusterControl
                  value={fields[field.key] || ""}
                  onChange={updateFundCluster}
                  editable={!isReadOnly}
                  options={fundClusterOptions}
                  className="ppe-field"
                />
              ) : field.kind === "select" ? (
                <select
                  className="ppe-field"
                  value={fields[field.key] || ""}
                  disabled={isReadOnly}
                  onChange={(event) =>
                    updateField(field.key, event.target.value)
                  }
                >
                  <option value="">Select…</option>
                  {field.options?.map((option) => (
                    <option key={option} value={option}>{option}</option>
                  ))}
                </select>
              ) : (
                <input
                  className="ppe-field"
                  type={field.kind === "date" ? "date" : "text"}
                  value={fields[field.key] || ""}
                  disabled={isReadOnly}
                  onChange={(event) =>
                    updateField(field.key, event.target.value)
                  }
                />
              )}
            </label>
          ))}
        </div>

        {!["ppe-ledger", "splc"].includes(type) && (
          <div className="mt-4">
            <div className="mb-2 flex items-center justify-between">
              <h3 className="text-sm font-semibold">Property items</h3>
              {!["rpcppe", "rpcsp"].includes(type) && (
                <button
                  className="flow-header-btn"
                  disabled={isReadOnly}
                  type="button"
                  onClick={addRow}
                >
                  <Plus className="h-4 w-4" /> Add item
                </button>
              )}
            </div>
            <div className="space-y-3">
              {rows
                .map((row, index) => ({ row, index }))
                .filter(({ row }) => ["rpcppe", "rpcsp"].includes(type)
                  ? (recordId ? selectableItemIds.has(row.itemId) : selectableUnitIds.has(row.propertyUnitId || ""))
                  : selectableItemIds.has(row.itemId))
                .map(({ row, index }) => (
                <div
                  className="grid gap-2 rounded-md border border-border p-3 sm:grid-cols-2"
                  key={`${row.itemId}-${index}`}
                >
                  {!["rpcppe", "rpcsp"].includes(type) && (
                    <label className="ppe-label sm:col-span-2">
                      {propertyFlow === "semi-expendable" ? "Semi-expendable property item" : "PPE item"}
                      <select
                        className="ppe-field"
                        value={row.itemId}
                        disabled={isReadOnly}
                        onChange={(event) => {
                          const item = ppeItems.find(
                            (entry) => entry.id === event.target.value,
                          );
                          updateRow(index, {
                            itemId: event.target.value,
                            propertyUnitId: "",
                            propertyNo: "",
                            unitCost: String(item?.acquisition_cost || 0),
                            quantity: "1",
                          });
                        }}
                      >
                        <option value="">Select PPE…</option>
                        {selectableItems.map((item) => (
                          <option key={item.id} value={item.id}>
                            {item.stock_number ? `${item.stock_number} — ` : ""}
                            {displayItemName(item.name)}
                          </option>
                        ))}
                      </select>
                    </label>
                  )}
                  {!["rpcppe", "rpcsp"].includes(type) && (
                    <label className="ppe-label sm:col-span-2">
                      Physical property
                      <select className="ppe-field" value={row.propertyUnitId || ""} disabled={isReadOnly}
                        onChange={(event) => {
                          const unit = ppeUnits.find((candidate) => candidate.id === event.target.value);
                          updateRow(index, unit ? { propertyUnitId: unit.id, itemId: unit.item_id,
                            propertyNo: unit.property_number, unitCost: String(unit.unit_cost),
                            acquiredDate: unit.acquired_at.slice(0, 10), quantity: "1",
                            endUser: unit.custodian_name || "" } : { propertyUnitId: "", propertyNo: "" });
                        }}>
                        <option value="">Select a property number</option>
                        {ppeUnits.filter((unit) => unit.item_id === row.itemId && !unit.needs_review
                          && unit.status === "issued"
                          && !rows.some((other, otherIndex) => otherIndex !== index && other.propertyUnitId === unit.id))
                          .map((unit) => <option key={unit.id} value={unit.id}>
                            {unit.property_number} · {unit.custodian_name || "Unassigned"} · {unit.physical_location || unit.office || "Location unknown"}
                          </option>)}
                      </select>
                    </label>
                  )}
                  {(["rpcppe", "rpcsp"].includes(type)
                    ? [
                        {
                          key: "physicalCount",
                          label: "Physical count quantity",
                        },
                        {
                          key: "remarks",
                          label: "Whereabouts / condition / remarks",
                        },
                      ]
                    : type === "iirup"
                      ? [
                          { key: "quantity", label: "Unserviceable quantity" },
                          {
                            key: "acquiredDate",
                            label: "Date acquired",
                            kind: "date",
                          },
                          {
                            key: "accumulatedDepreciation",
                            label: "Accumulated depreciation",
                          },
                          {
                            key: "impairmentLoss",
                            label: "Accumulated impairment losses",
                          },
                          { key: "disposalSale", label: "Sale value" },
                          { key: "disposalTransfer", label: "Transfer value" },
                          {
                            key: "disposalDestroy",
                            label: "Destruction value",
                          },
                          { key: "disposalOther", label: "Other disposal" },
                          { key: "appraisedValue", label: "Appraised value" },
                          { key: "receiptNo", label: "Official receipt no." },
                          { key: "saleAmount", label: "Sales amount" },
                          { key: "remarks", label: "Condition / remarks" },
                        ]
                      : type === "itr"
                        ? [
                            { key: "acquiredDate", label: "Date acquired", kind: "date" },
                            { key: "propertyNo", label: "Item number" },
                            { key: "remarks", label: "ICS number" },
                            { key: "unitCost", label: "Amount" },
                            { key: "endUser", label: "Condition of inventory" },
                          ]
                        : [
                          { key: "quantity", label: "Quantity" },
                          { key: "propertyNo", label: "Property number" },
                          {
                            key: "acquiredDate",
                            label: "Date acquired",
                            kind: "date",
                          },
                          { key: "unitCost", label: "Unit cost" },
                          ...(type === "rrpe"
                            ? [{ key: "endUser", label: "End-user" }]
                            : []),
                          {
                            key: "remarks",
                            label:
                              type === "ptr" ? "Condition of PPE" : "Remarks",
                          },
                        ]
                  ).map((field: any) => (
                    <label className="ppe-label" key={field.key}>
                      {field.label}
                      <input
                        className="ppe-field"
                        type={field.kind === "date" ? "date" : "text"}
                        value={(row as any)[field.key] || ""}
                        disabled={isReadOnly}
                        onChange={(event) =>
                          updateRow(index, { [field.key]: event.target.value })
                        }
                      />
                    </label>
                  ))}
                  {!["rpcppe", "rpcsp"].includes(type) && !isReadOnly && (
                    <button
                      className="flow-header-btn justify-self-start"
                      type="button"
                      onClick={() => removeRow(index)}
                    >
                      <Trash2 className="h-4 w-4" /> Remove
                    </button>
                  )}
                </div>
              ))}
            </div>
          </div>
        )}

        {["ppe-ledger", "splc"].includes(type) && (
          <label className="ppe-label mt-4">
              {type === "splc" ? "Semi-expendable property" : "PPE item"}
            <select
              className="ppe-field"
              value={ledgerUnitId}
              onChange={(event) => {
                const unit = ppeUnits.find((candidate) => candidate.id === event.target.value);
                setRows(unit ? [{ ...blankRow(unit.item_id), propertyUnitId: unit.id,
                  propertyNo: unit.property_number, unitCost: String(unit.unit_cost) }] : [blankRow()]);
              }}
            >
              <option value="">Select physical property</option>
              {ppeUnits.filter((unit) => selectableUnitIds.has(unit.id)).map((unit) => (
                <option key={unit.id} value={unit.id}>
                  {unit.property_number} — {displayItemName(ppeItems.find((item) => item.id === unit.item_id)?.name || "Property")}
                </option>
              ))}
            </select>
            <span className="text-xs font-normal text-muted-foreground">
              Movement rows come from this physical property's receipt and accountability history.
            </span>
          </label>
        )}
        <div className="mt-4 flex flex-wrap gap-2 border-t border-border pt-4">
          <button
            className="flow-header-btn"
            disabled={busy || isReadOnly}
            type="button"
            onClick={() => save(false)}
          >
            <Save className="h-4 w-4" /> Save draft
          </button>
          <button
            className="flow-primary"
            disabled={busy || isReadOnly}
            type="button"
            onClick={() => save(true)}
          >
            <Check className="h-4 w-4" />{" "}
            {busy ? "Saving…" : "Approve and post"}
          </button>
          {savedStatus === "approved" && (
            <span className="inline-flex items-center gap-1 self-center text-xs font-medium text-emerald-700">
              <Check className="h-4 w-4" /> Approved
            </span>
          )}
        </div>
        {!canWrite && (
          <p className="mt-3 text-xs text-amber-700">
            Read-only: your role cannot edit forms.
          </p>
        )}
        {["rpcppe", "rpcsp"].includes(type) && (
          <details className="mt-4 border-t border-border pt-3">
            <summary className="cursor-pointer text-sm font-semibold">Physical property register ({ppeUnits.length})</summary>
            <p className="mt-1 text-xs text-muted-foreground">Review historical units and record each property number, accountable person, office, and room/site.</p>
            <input className="ppe-field mt-2" value={unitQuery} onChange={(event) => setUnitQuery(event.target.value)}
              placeholder="Search property number, item, person, or location" />
            <div className="mt-2 max-h-72 space-y-2 overflow-y-auto">
              {ppeUnits.filter((unit) => [unit.property_number, unit.custodian_name, unit.office,
                unit.physical_location, itemNameById.get(unit.item_id)]
                .some((value) => String(value || "").toLowerCase().includes(unitQuery.toLowerCase()))).slice(0, 200).map((unit) => (
                <div key={unit.id} className="rounded border border-border p-2 text-xs">
                  <div className="flex items-start justify-between gap-2">
                    <div><strong>{unit.property_number}</strong> · {itemNameById.get(unit.item_id) || "Property"}
                      {unit.needs_review && <span className="ml-2 font-semibold text-amber-700">Needs review</span>}
                      <div className="mt-1 text-muted-foreground">{propertyRemarks(unit)}</div>
                    </div>
                    {canWrite && <button type="button" className="flow-header-btn" onClick={() => editUnit(unit)}>Edit</button>}
                  </div>
                  {editingUnitId === unit.id && canWrite && (
                    <div className="mt-2 grid gap-2 sm:grid-cols-2">
                      <label>Property number<input className="ppe-field" value={unitDraft.property_number} onChange={(event) => setUnitDraft({ ...unitDraft, property_number: event.target.value })} /></label>
                      <label>Status<select className="ppe-field" disabled={!unit.needs_review} value={unitDraft.status} onChange={(event) => setUnitDraft({ ...unitDraft, status: event.target.value })}>
                        {["available", "issued", "returned", "lost", "damaged", "disposed"].map((status) => <option key={status} value={status}>{status}</option>)}
                      </select></label>
                      <label>Accountable person<input className="ppe-field" disabled={!unit.needs_review} value={unitDraft.custodian_name} onChange={(event) => setUnitDraft({ ...unitDraft, custodian_name: event.target.value })} /></label>
                      <label>Office<input className="ppe-field" disabled={!unit.needs_review} value={unitDraft.office} onChange={(event) => setUnitDraft({ ...unitDraft, office: event.target.value })} /></label>
                      <label className="sm:col-span-2">Room / site<input className="ppe-field" value={unitDraft.physical_location} onChange={(event) => setUnitDraft({ ...unitDraft, physical_location: event.target.value })} /></label>
                      <div className="flex gap-2 sm:col-span-2">
                        <button type="button" className="flow-primary" disabled={busy} onClick={() => void saveUnit()}>Save property</button>
                        <button type="button" className="flow-header-btn" onClick={() => setEditingUnitId("")}>Cancel</button>
                      </div>
                    </div>
                  )}
                </div>
              ))}
              {ppeUnits.length > 200 && <p className="text-xs text-muted-foreground">Showing up to 200 matching properties. Refine the search to find another unit.</p>}
            </div>
          </details>
        )}
      </section>

      <section className="min-w-0 overflow-x-auto rounded-lg border border-border bg-muted/30 p-3 sm:p-5">
        <div
          className={`flow-paper ${orientation} ppe-document-paper ${type}`}
          style={{ transform: `scale(${zoom})`, transformOrigin: "top center" }}
        >
          <div className="flex justify-between text-[10px]">
            <span>
              {["ppe-ledger", "splc"].includes(type) ? (type === "splc" ? "Annex A.2" : "171") : ""}
            </span>
            <span>{title.appendix}</span>
          </div>
          <h1>{title.title}</h1>
          {["rpcppe", "rpcsp"].includes(type) && (
            <div className="text-center text-xs font-semibold">
              {fields.ppeType || (type === "rpcsp" ? "(Type of Semi-expendable Property)" : "(Type of Property, Plant and Equipment)")}
            </div>
          )}
          <div className="ppe-paper-info">
            <div>
              <b>Entity Name:</b> {fields.entityName || ENTITY}
            </div>
            <div>
              <b>Fund Cluster:</b> {fields.fundCluster || ""}
            </div>
            <div>
              <b>
                {type === "iirup"
                  ? "As at:"
                  : ["rpcppe", "rpcsp"].includes(type)
                    ? "As at:"
                    : "Date:"}
              </b>{" "}
              {date}
            </div>
            {["ppe-ledger", "splc"].includes(type) && (
              <>
                <div><b>{type === "splc" ? "Semi-Expendable Property:" : "Property, Plant and Equipment:"}</b> {ledgerItem?.name || ""}</div>
                <div>
                  <b>Property Number:</b> {ledgerUnit?.property_number || ""}
                </div>
                <div>
                  <b>Object Account Code:</b> {fields.objectAccountCode}
                </div>
                <div>
                  <b>Estimated Useful Life:</b> {fields.usefulLife}
                </div>
                <div>
                  <b>Rate of Depreciation:</b> {fields.depreciationRate}
                </div>
                <div>
                  <b>Description:</b> {ledgerItem?.description || ""}
                </div>
              </>
            )}
            {["rpcppe", "rpcsp"].includes(type) && (
              <div className="ppe-paper-wide">
                <b>Accountable officer:</b> {fields.accountableOfficer} &nbsp;{" "}
                <b>Designation:</b> {fields.designation} &nbsp; <b>Station:</b>{" "}
                {fields.station} &nbsp; <b>Date of assumption:</b>{" "}
                {fields.dateAssumption}
              </div>
            )}
            {type === "splc" && (
              <div className="ppe-paper-wide">
                <b>Semi-Expendable Property Number:</b> {ledgerUnit?.property_number || "________________________"} &nbsp;
                <b>Description:</b> {ledgerItem?.description || ledgerItem?.name || ""} &nbsp;
                <b>UACS Object Code:</b> {fields.objectAccountCode || ""}
              </div>
            )}
            {type === "rpcsp" && (
              <div className="ppe-paper-wide">
                For which <b>{fields.accountableOfficer || "________________________"}</b>, {fields.designation || ""}, {fields.station || ""} is accountable, having assumed such accountability on {fields.dateAssumption || "____________"}.
              </div>
            )}
            {type === "rlsddp" && (
              <div className="ppe-paper-wide">
                <b>Department / office:</b> {fields.departmentOffice} &nbsp;{" "}
                <b>Accountable officer:</b> {fields.accountableOfficer} &nbsp;{" "}
                <b>Designation:</b> {fields.designation} &nbsp;{" "}
                <b>PAR No./Date:</b> {fields.parNo} / {fields.parDate} &nbsp;{" "}
                <b>Police notified:</b> {fields.policeNotified} &nbsp;{" "}
                <b>Station / date:</b> {fields.policeStation} /{" "}
                {fields.policeDate} &nbsp; <b>Status:</b>{" "}
                {fields.propertyStatus}
              </div>
            )}
            {type === "ptr" && (
              <div className="ppe-paper-wide">
                <b>From accountable officer / agency / fund cluster:</b>{" "}
                {fields.fromAccountableOfficer}
                <br />
                <b>To accountable officer / agency / fund cluster:</b>{" "}
                {fields.toAccountableOfficer}
                <br />
                <b>Transfer type:</b> {fields.transferType} &nbsp;{" "}
                <b>Reason:</b> {fields.reasonForTransfer}
              </div>
            )}
            {type === "itr" && (
              <div className="ppe-paper-wide">
                <b>ITR No.:</b> {docNo} &nbsp; <b>From:</b> {fields.fromAccountableOfficer}<br />
                <b>To:</b> {fields.toAccountableOfficer}<br />
                <b>Transfer type:</b> {fields.transferType}
              </div>
            )}
            {type === "par" && (
              <div className="ppe-paper-wide">
                <b>PAR No.:</b> {docNo} &nbsp; <b>Received by:</b>{" "}
                {fields.accountablePerson} &nbsp; <b>Office:</b> {fields.office}
              </div>
            )}
            {type === "rrpe" && (
              <div className="ppe-paper-wide">
                This is to acknowledge receipt of Property/Equipment.
              </div>
            )}
            {type === "iirup" && (
              <div className="ppe-paper-wide">
                <b>Accountable officer:</b> {fields.accountableOfficer} &nbsp;{" "}
                <b>Designation:</b> {fields.designation} &nbsp; <b>Station:</b>{" "}
                {fields.station}
              </div>
            )}
          </div>
          {type === "rlsddp" && (
            <div className="ppe-paper-note">
              <b>Circumstances:</b> {fields.circumstances}
            </div>
          )}
          {type === "iirup" && (
            <div className="ppe-paper-band">
              <b>INVENTORY</b>
              <span />
              <b>INSPECTION AND DISPOSAL</b>
            </div>
          )}
          {["rpcppe", "rpcsp"].includes(type) && (
            <div className="ppe-paper-band">
              <b>ARTICLE</b>
              <span />
              <b>DESCRIPTION</b>
            </div>
          )}
          <table className="paper-grid ppe-paper-table">
            <thead>
              {["ppe-ledger", "splc"].includes(type) ? type === "splc" ? (
                <>
                  <tr>
                    <th rowSpan={2}>Date</th><th rowSpan={2}>Reference</th>
                    <th colSpan={3}>Receipt</th><th rowSpan={2}>Issue / Transfer / Adjustments</th>
                    <th rowSpan={2}>Accumulated Impairment Losses</th><th rowSpan={2}>Adjusted Cost</th>
                    <th colSpan={2}>Repair History</th>
                  </tr>
                  <tr><th>Qty.</th><th>Unit Cost</th><th>Total Cost</th><th>Nature of Repair</th><th>Amount</th></tr>
                </>
              ) : (
                <>
                  <tr>
                    <th rowSpan={2}>Date</th>
                    <th rowSpan={2}>Reference</th>
                    <th colSpan={3}>Receipt</th>
                    <th rowSpan={2}>Accumulated Depreciation</th>
                    <th rowSpan={2}>Accumulated Impairment Losses</th>
                    <th rowSpan={2}>Issues / Transfers / Adjustments</th>
                    <th rowSpan={2}>Adjusted Cost</th>
                    <th colSpan={2}>Repair History</th>
                  </tr>
                  <tr>
                    <th>Qty.</th>
                    <th>Unit Cost</th>
                    <th>Total Cost</th>
                    <th>Nature of Repair</th>
                    <th>Amount</th>
                  </tr>
                </>
              ) : (
                <tr>
                  {COLUMNS[type].map((column) => (
                    <th key={column.key}>{column.label}</th>
                  ))}
                </tr>
              )}
            </thead>
            <tbody>
              {padRows(
                paperRows,
                type === "iirup"
                  ? 18
                  : type === "par"
                    ? 35
                    : ["rpcppe", "rpcsp"].includes(type)
                      ? 20
                      : type === "ptr"
                        ? 27
                        : type === "rrpe"
                          ? 10
                          : ["ppe-ledger", "splc"].includes(type)
                            ? 20
                            : 8,
              ).map((row, index) => (
                <tr key={`${row?.itemId || "blank"}-${index}`}>
                  {COLUMNS[type].map((column) => (
                    <td key={column.key}>
                      {type === "splc" && column.key === "issues" ? (
                        <input
                          aria-label={`Issue, transfer, or adjustment, row ${index + 1}`}
                          className="splc-cell-input"
                          value={row?.disposalTransfer || ""}
                          disabled={isReadOnly}
                          onChange={(event) => updateRow(index, { disposalTransfer: event.target.value })}
                        />
                      ) : type === "splc" && column.key === "repairNature" ? (
                        <input
                          aria-label={`Nature of repair, row ${index + 1}`}
                          className="splc-cell-input"
                          value={row?.repairNature || ""}
                          disabled={isReadOnly}
                          onChange={(event) => updateRow(index, { repairNature: event.target.value })}
                        />
                      ) : type === "splc" && column.key === "repairAmount" ? (
                        <input
                          aria-label={`Repair amount, row ${index + 1}`}
                          className="splc-cell-input"
                          type="number"
                          step="0.01"
                          value={row?.repairAmount || ""}
                          disabled={isReadOnly}
                          onChange={(event) => updateRow(index, { repairAmount: event.target.value })}
                        />
                      ) : type === "splc" && column.key === "impairmentLoss" ? (
                        <input
                          aria-label={`Accumulated impairment loss, row ${index + 1}`}
                          className="splc-cell-input"
                          type="number"
                          step="0.01"
                          value={row?.impairmentLoss || ""}
                          disabled={isReadOnly}
                          onChange={(event) => updateRow(index, { impairmentLoss: event.target.value })}
                        />
                      ) : type === "splc" && column.key === "balance" ? (
                        <input
                          aria-label={`Adjusted cost, row ${index + 1}`}
                          className="splc-cell-input"
                          type="number"
                          step="0.01"
                          value={row?.ledgerBalance || ""}
                          disabled={isReadOnly}
                          onChange={(event) => updateRow(index, { ledgerBalance: event.target.value })}
                        />
                      ) : row ? displayCell(row, String(column.key)) : ""}
                    </td>
                  ))}
                </tr>
              ))}
              {type === "iirup" && (
                <tr className="ppe-total-row">
                  {COLUMNS.iirup.map((column, index) => (
                    <td key={column.key}>
                      {index === 0
                        ? "TOTAL"
                        : column.key === "amount"
                          ? paperRows
                              .reduce(
                                (sum, row) =>
                                  sum +
                                  Number(row.quantity || 0) *
                                    Number(row.unitCost || 0),
                                0,
                              )
                              .toFixed(2)
                          : column.key === "disposalTotal"
                            ? paperRows
                                .reduce(
                                  (sum, row) =>
                                    sum +
                                    Number(row.disposalSale || 0) +
                                    Number(row.disposalTransfer || 0) +
                                    Number(row.disposalDestroy || 0) +
                                    Number(row.disposalOther || 0),
                                  0,
                                )
                                .toFixed(2)
                            : ""}
                    </td>
                  ))}
                </tr>
              )}
            </tbody>
          </table>
          {type === "rrpe" && (
            <div className="ppe-paper-signatures">
              <div>
                <b>Returned by:</b>
                <br />
                {fields.returnedBy || "____________________________"}
                <br />
                End User
                <br />
                <br />
                Date: __________
              </div>
              <div>
                <b>Received by:</b>
                <br />
                {fields.receivedBy || "____________________________"}
                <br />
                Head, Property and/or Supply Division Unit
                <br />
                <br />
                Date: __________
              </div>
            </div>
          )}
          {type === "rlsddp" && (
            <div className="ppe-paper-note">
              I hereby certify that the item/s and circumstances stated above
              are true and correct.
              <br />
              <br />
              <b>Government-issued ID:</b> {fields.governmentId} &nbsp;{" "}
              <b>ID No.:</b> {fields.idNumber} &nbsp; <b>Date Issued:</b>{" "}
              {fields.idDateIssued}
            </div>
          )}
          {type === "ptr" && (
            <div className="ppe-paper-note">
              <b>Reason for Transfer:</b> {fields.reasonForTransfer}
            </div>
          )}
          {type === "itr" && (
            <div className="ppe-paper-note">
              <b>Reason/s for Transfer:</b> {fields.reasonForTransfer}
              <br /><br />
              <b>Approved by:</b> {fields.approvedBy || "________________________"} &nbsp;
              <b>Released/Issued by:</b> {fields.releasedBy || "________________________"} &nbsp;
              <b>Received by:</b> {fields.receivedBy || "________________________"}
            </div>
          )}
          <div className="ppe-paper-signatures">
            {SIGNATURES[type].map((signature) => (
              <div key={signature}>
                <b>{signature}:</b>
                <br />
                {fields[signatureKey(signature)] ||
                  "____________________________"}
                <br />
                <small>Signature over printed name / designation</small>
                <br />
                <br />
                Date: __________
              </div>
            ))}
          </div>
          <div className="ppe-paper-footer">
            {["rpcppe", "rpcsp"].includes(type)
              ? "Submit to the Auditor and Accounting Division/Unit by January 31."
              : type === "iirup"
                ? "Submit after disposal is completed; original supports accounting adjustment."
                : ""}
          </div>
        </div>
        <div className="mt-3 flex items-center gap-2 text-xs text-muted-foreground">
          <Clock3 className="h-4 w-4" />
          {savedStatus === "approved"
            ? "Approved record"
            : recordId
              ? "Saved draft"
              : "Preview updates as you edit"}
        </div>
      </section>
      <style>{PPE_PAPER_STYLES}</style>
    </div>
  );
}

function signatureKey(label: string) {
  return (
    (
      {
        "Received by": "receivedBy",
        "Issued by": "issuedBy",
        "Approved by": "approvedBy",
        "Released / Issued by": "releasedBy",
        "Certified correct by": "certifiedBy",
        "Verified by": "verifiedBy",
        "Requested by": "accountableOfficer",
        "Inspected by": "inspectionOfficer",
        Witness: "witness",
        "Accountable officer": "accountableOfficer",
        "Noted by / immediate supervisor": "supervisor",
        "Notary public": "notary",
        "Returned by": "returnedBy",
        "Recorded by": "recordedBy",
        "Reviewed by": "reviewedBy",
      } as Record<string, string>
    )[label] || ""
  );
}

function padRows<T>(rows: T[], count: number): Array<T | null> {
  return [
    ...rows,
    ...Array.from({ length: Math.max(0, count - rows.length) }, () => null),
  ];
}

const PPE_PAPER_STYLES = `
.ppe-document-flow .ppe-label{display:grid;gap:5px;font-size:12px;font-weight:600;color:hsl(var(--foreground))}
.ppe-document-flow .ppe-field{width:100%;min-height:38px;border:1px solid hsl(var(--border));border-radius:6px;background:hsl(var(--background));padding:8px 10px;font-size:13px;font-weight:400;color:hsl(var(--foreground))}
.ppe-document-flow .ppe-field:disabled{background:hsl(var(--muted));color:hsl(var(--muted-foreground))}
.ppe-document-paper{max-width:1100px;min-width:700px;padding:30px 34px!important;color:#111;background:white;box-shadow:0 1px 5px #0002;font-family:Arial,sans-serif}
.ppe-document-paper h1{text-align:center;font:bold 17px Arial;margin:18px 0 12px}
.ppe-document-paper .ppe-paper-info{display:grid;grid-template-columns:1fr 1fr;gap:7px 16px;font-size:10px;margin:12px 0}
.ppe-document-paper .ppe-paper-wide{grid-column:1/-1}
.ppe-document-paper .ppe-paper-note{font-size:10px;line-height:1.5;padding:10px 0;white-space:pre-wrap}
.ppe-document-paper .ppe-paper-band{display:flex;justify-content:space-around;background:#f3f3f3;border:1px solid #111;padding:5px;font-size:9px}
.ppe-document-paper .ppe-paper-table{width:100%;table-layout:fixed;font-size:8px}
.ppe-document-paper .ppe-paper-table th,.ppe-document-paper .ppe-paper-table td{border:1px solid #222;padding:4px;vertical-align:top;overflow-wrap:anywhere}
.ppe-document-paper .ppe-paper-table th{text-align:center;font-weight:700}
.ppe-document-paper .ppe-paper-table td{height:23px}
.ppe-document-paper .splc-cell-input{display:block;width:100%;min-width:0;border:0;background:transparent;padding:0;color:inherit;font:inherit;outline:none}
.ppe-document-paper .splc-cell-input:focus{outline:1px solid #2563eb;outline-offset:1px}
.ppe-document-paper .ppe-total-row td{font-weight:bold}
.ppe-document-paper .ppe-paper-signatures{display:grid;grid-template-columns:repeat(3,1fr);gap:24px;margin-top:36px;text-align:center;font-size:9px;break-inside:avoid}
.ppe-document-paper.rrpe .ppe-paper-signatures{grid-template-columns:1fr 1fr}
.ppe-document-paper .ppe-paper-signatures small{font-size:8px}
.ppe-document-paper .ppe-paper-footer{margin-top:16px;text-align:center;font-size:8px}
@media print{.ppe-document-flow{display:block!important}.ppe-document-paper{box-shadow:none;min-width:0;width:100%;padding:12mm!important;transform:none!important}.ppe-document-paper.landscape{width:100%;max-width:none}.ppe-document-paper.portrait{max-width:210mm}.ppe-document-paper table{break-inside:auto}.ppe-document-paper tr{break-inside:avoid;break-after:auto}}
`;
