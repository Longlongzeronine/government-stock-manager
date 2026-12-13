import { createFileRoute } from "@tanstack/react-router";
import { createPortal } from "react-dom";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { format } from "date-fns";
import {
  Boxes,
  Building2,
  Download,
  FileCheck2,
  FileSpreadsheet,
  FileText,
  LayoutPanelLeft,
  PackageCheck,
  Plus,
  Printer,
  Save,
  Send,
  Trash2,
  X,
  ZoomIn,
  ZoomOut,
} from "lucide-react";
import { toast } from "sonner";
import QRCode from "qrcode";
import { PageHeader } from "@/components/layout/AppShell";
import { SummaryActions } from "@/components/common/SummaryActions";
import { FUND_CLUSTER_OPTIONS, FundClusterControl } from "@/components/common/FundClusterControl";
import { ItemDialog } from "@/components/inventory/ItemDialog";
import { PpeDocumentFlow, type PpeDocumentType } from "@/components/forms/PpeDocumentFlow";
import { propertyRemarks, type PropertyUnit } from "@/lib/property-units";
import { exportCSV } from "@/lib/export";
import { displayItemName } from "@/lib/item-display";
import { useAuth } from "@/contexts/AuthContext";
import { supabase } from "@/integrations/supabase/client";
import {
  postIar,
  postPropertyRis,
  createIcsForm,
  createIcsItem,
  listAccountabilityEvents,
  listPpeDocuments,
  listParForms,
  listIcsForms,
  createFormsFlowBackup,
  createParForm,
  createParItem,
  createRisForm,
  createRisItem,
  createTransaction,
  getNextIarNumberFromHistory,
  getNextRisNumberFromHistory,
  getRisFormDetails,
  getRisFormStatus,
  listRisForms,
  getIarFormDetails,
  listIarForms,
  listRecentIarReceiptItems,
  listIarLineRemarks,
  listFormPersonnelMemory,
  listItems,
  listPropertyUnits,
  listCategories,
  listTransactionsAsc,
  rememberFormPersonnel,
  reserveNextFormNumber,
} from "@/lib/data.functions";
import { FORM_ACCESS_KEYS, FORM_DEFINITIONS } from "@/lib/form-definitions";

export const Route = createFileRoute("/_app/forms")({
  head: () => ({ meta: [{ title: "Forms Flow - Supplify" }] }),
  component: FormsFlow,
});
type FlowTab = "iar" | "stock-card" | "ris" | "ics" | "rsmi" | "rpci" | "rspi" | "regspi" | PpeDocumentType;
type PropertyFlow = "supplies" | "semi-expendable" | "ppe";
type ViewMode = "preview" | "split";
type Orientation = "portrait" | "landscape";
type Item = {
  id: string;
  name: string;
  stock_number?: string | null;
  barcode_value?: string | null;
  qr_code_value?: string | null;
  category?: { id: string; name: string } | null;
  description?: string | null;
  item_type?: "supply" | "material";
  quantity: number;
  unit: string;
  acquisition_cost?: number;
  price_balances?: { id: string; iar_no: string; unit_cost: number; quantity: number }[];
  inventory_classification?:
    | "expendable_supply"
    | "semi_expendable_property"
    | "ppe";
  semi_expendable_tier?: "low_value" | "high_value" | null;
};

type Transaction = {
  id: string;
  item_id: string;
  type: "IN" | "OUT";
  quantity: number;
  staff_name: string | null;
  remarks: string | null;
  created_at: string;
  source_form_type?: "IAR" | "RIS" | string | null;
  source_form_id?: string | null;
  source_line_id?: string | null;
  property_unit_ids?: string[] | null;
  product_description?: string | null;
  item?: Item;
  display_status?: string;
};

type IarFormRecord = {
  id: string;
  iar_no?: string | null;
  fund_cluster?: string | null;
  form_data?: { fund_cluster?: string | null } | null;
};

type IarFormDetails = IarFormRecord & {
  supplier?: string | null;
  invoice_no?: string | null;
  accepted_by?: string | null;
  form_data?: {
    entity_name?: string | null;
    fund_cluster?: string | null;
    po_no_date?: string | null;
    requisitioning_office?: string | null;
    responsibility_center?: string | null;
    iar_date?: string | null;
    invoice_date?: string | null;
    date_inspected?: string | null;
    date_received?: string | null;
    inspection_officer?: string | null;
    receipt_description?: string | null;
  } | null;
  lines?: Array<{
    id?: string;
    item_id: string;
    quantity: number | string;
    unit_cost: number | string;
    product_description?: string | null;
    remarks?: string | null;
  }>;
};

type IarLineRemark = {
  item_id: string;
  remarks?: string | null;
  created_at?: string | null;
};

type IcsFormRecord = {
  id: string;
  ics_no: string;
  ris_id?: string | null;
  office?: string | null;
  custodian_name?: string | null;
  lines?: Array<{ item_id: string; quantity: number | string; remarks?: string | null }>;
};

type RegspiAccountabilityEvent = {
  id: string;
  item_id: string;
  property_unit_id?: string | null;
  event_type: string;
  reference_no?: string | null;
  reported_by?: string | null;
  from_custodian?: string | null;
  to_custodian?: string | null;
  notes?: string | null;
  created_at: string;
  quantity?: number | string | null;
  ris_form_id?: string | null;
  item_name?: string | null;
  item_description?: string | null;
  stock_number?: string | null;
  unit?: string | null;
  acquisition_cost?: number | string | null;
  inventory_classification?: Item["inventory_classification"];
};

type RisFormDetails = {
  id: string;
  ris_no?: string | null;
  office?: string | null;
  physical_location?: string | null;
  purpose?: string | null;
  requested_by?: string | null;
  approved_by?: string | null;
  issued_by?: string | null;
  received_by?: string | null;
  approved_date?: string | null;
  issued_date?: string | null;
  verification_token?: string | null;
  verification_code?: string | null;
  verification_status?: string | null;
  verification_published_at?: string | null;
  status?: string | null;
  property_flow?: PropertyFlow | null;
  created_at?: string | null;
  fund_cluster?: string | null;
  lines?: Array<{
    id?: string;
    item_id: string;
    quantity: number | string;
    unit_cost?: number | string;
    property_unit_ids?: string[] | null;
    remarks?: string | null;
    item?: Pick<Item, "id" | "name" | "description" | "unit" | "stock_number" | "acquisition_cost"> | null;
  }>;
};

type StockRow = Transaction & { balance: number };

type Line = {
  id: string;
  item_id: string;
  quantity: string;
  unitCost: string;
  remarks: string;
  productDescription?: string;
  priceLotId?: string;
  priceLotIds?: string[];
  propertyUnitIds?: string[];
  propertyUnitNumbers?: string[];
};

type IarState = {
  iarNo: string;
  entityName: string;
  fundCluster: string;
  supplier: string;
  poNoDate: string;
  requisitioningOffice: string;
  responsibilityCenter: string;
  invoiceNo: string;
  iarDate: string;
  invoiceDate: string;
  dateInspected: string;
  dateReceived: string;
  inspectionOfficer: string;
  acceptedBy: string;
  receiptDescription: string;
};

type RisState = {
  risNo: string;
  office: string;
  physicalLocation: string;
  purpose: string;
  requestedBy: string;
  approvedBy: string;
  issuedBy: string;
  receivedBy: string;
  requestedDesignation: string;
  approvedDesignation: string;
  issuedDesignation: string;
  receivedDesignation: string;
  requestedDate: string;
  approvedDate: string;
  issuedDate: string;
  receivedDate: string;
  verificationToken: string;
  verificationCode: string;
  verificationStatus: "draft" | "issued" | "verified";
  approvalStatus: "pending" | "approved" | "rejected";
  issuedAt: string;
};

type IcsState = {
  icsNo: string;
  risNo: string;
  office: string;
  custodianName: string;
  receivedFrom: string;
  receivedFromDesignation: string;
  receivedBy: string;
  receivedByDesignation: string;
  receiveDate: string;
};

type PersonnelRole =
  | "iar_accepted_by"
  | "ris_requested_by"
  | "ris_approved_by"
  | "ris_issued_by"
  | "ris_received_by";

type PersonnelMemory = {
  role: PersonnelRole;
  person_name: string;
  last_used_at: string;
};

type RpciEntry = { onHand: string; remarks: string };

type RpciRow = {
  id: string;
  article: string;
  description: string;
  stockNo: string;
  unit: string;
  unitValue: number;
  cardBalance: number;
  onHand: number;
  varianceQuantity: number;
  varianceValue: number;
  remarks: string;
};

const FORM_DEFAULTS = {
  entityName: "PROVINCIAL TRAINING CENTER - DAVAO DEL NORTE",
  fundCluster: "06-SSP",
  responsibilityCenter: "16 009 3 00011 07",
  risResponsibilityCenter: "16 009 03 0001 07",
  inspectionOfficer: "JOHN EARVIN C. GONZALES",
  custodian: "ENGR. JENY E. BUSCANO",
  requestedBy: "JOHN EARVIN C. GONZALES",
  requestedDesignation: "TESD Specialist II",
  approvedBy: "ENGR. ALBERT N. MANINGO",
  approvedDesignation: "Head of Procuring Entity / Center Administrator",
  issuedBy: "ENGR. JENY E. BUSCANO",
  issuedDesignation: "Sr. TESDS / Supply Officer",
  receivedBy: "JOHN EARVIN C. GONZALES",
  receivedDesignation: "TESD Specialist II",
  accountingStaff: "MAYSHEENA S. MANILA",
  accountingDesignation: "Administrative Officer IV",
};

function FormsFlow() {
  const { canWrite: hasAnyWrite, user, developerMode, isAdmin } = useAuth();
  const queryClient = useQueryClient();
  const userName = user?.user_metadata?.full_name || user?.email || "";
  const today = new Date().toISOString().slice(0, 10);
  const initialVerification = useRef(createVerificationIdentity());

  const [propertyFlow, setPropertyFlow] = useState<PropertyFlow>("supplies");
  const [tab, setTab] = useState<FlowTab>("iar");
  const { data: permittedForms = [], isFetched: accessLoaded } = useQuery({
    queryKey: ["form-access", user?.id],
    enabled: Boolean(user?.id),
    queryFn: async () => {
      const results = await Promise.all(FORM_ACCESS_KEYS.map(async (formKey) => {
        const { data, error } = await supabase.rpc("user_can_access_form", { _user_id: user!.id, _form_key: formKey });
        if (error) throw error;
        return data ? formKey : null;
      }));
      return results.filter((key): key is string => Boolean(key));
    },
  });
  const effectivePermittedForms = developerMode ? FORM_ACCESS_KEYS : permittedForms;
  const activeSection = propertyFlow === "supplies" ? "Supplies" : propertyFlow === "semi-expendable" ? "Semi-Expendable Property" : "PPE";
  const activeFormKey = FORM_DEFINITIONS.find((definition) => definition.section === activeSection && FORM_KEY_BY_TAB[definition.formKey] === tab)?.formKey;
  const canWrite = hasAnyWrite || (tab === "ris" && Boolean(activeFormKey && effectivePermittedForms.includes(activeFormKey)));
  const [viewMode, setViewMode] = useState<ViewMode>("split");
  const [orientation, setOrientation] = useState<Orientation>("portrait");
  useEffect(() => {
    if ((!accessLoaded && !developerMode) || !activeFormKey || developerMode) return;
    if (!effectivePermittedForms.includes(activeFormKey)) return;
    void supabase.rpc("check_and_log_form_access", { _form_key: activeFormKey, _action: "open" });
  }, [accessLoaded, activeFormKey, effectivePermittedForms, developerMode]);
  useEffect(() => {
    if ((!accessLoaded && !developerMode) || !activeFormKey || developerMode || effectivePermittedForms.includes(activeFormKey)) return;
    const permittedTab = FORM_DEFINITIONS
      .filter((definition) => definition.section === activeSection && effectivePermittedForms.includes(definition.formKey))
      .map((definition) => FORM_KEY_BY_TAB[definition.formKey] as FlowTab | undefined)
      .find((candidate): candidate is FlowTab => Boolean(candidate));
    setSelectedItemId("");
    if (permittedTab) setTab(permittedTab);
  }, [accessLoaded, activeFormKey, effectivePermittedForms, developerMode, activeSection]);
  useEffect(() => {
    if (["regspi", "ppe-ledger", "splc", "rpcppe", "rpcsp", "iirup"].includes(tab)) setOrientation("landscape");
    else if (["par", "ptr", "itr", "rlsddp", "rrpe"].includes(tab)) setOrientation("portrait");
  }, [tab]);
  const [zoom, setZoom] = useState(1);
  const [selectedItemId, setSelectedItemId] = useState("");
  const [loadingIarReceiptId, setLoadingIarReceiptId] = useState("");

    // When navigated from the Inventory page with a pending form item, pre-select it.
    useEffect(() => {
      try {
        const raw = sessionStorage.getItem("app-cse-pending-form-item");
        if (!raw) return;
        const pending = JSON.parse(raw);
        const now = Date.now();
        if (!pending || !pending.itemId || now - (pending.timestamp || 0) > 5 * 60 * 1000) {
          sessionStorage.removeItem("app-cse-pending-form-item");
          return;
        }
        setSelectedItemId(pending.itemId);
        sessionStorage.removeItem("app-cse-pending-form-item");
        toast.success(`Ready to add "${pending.itemName}" to a new ${pending.formType.toUpperCase()}.`);
      } catch {}
    }, []);
  const [loadingRisIssueId, setLoadingRisIssueId] = useState("");
  const [loadedRisId, setLoadedRisId] = useState("");
  const [risDropdownOpen, setRisDropdownOpen] = useState(false);
  const formPreviewRef = useRef<HTMLDivElement | null>(null);
  const [reportMonth, setReportMonth] = useState(today.slice(0, 7));
  const [rpciStartDate, setRpciStartDate] = useState(`${today.slice(0, 4)}-01-01`);
  const [rpciEndDate, setRpciEndDate] = useState(today);
  const [activeFundCluster, setActiveFundCluster] = useState(FORM_DEFAULTS.fundCluster);
  const stockCardFundCluster = activeFundCluster;
  const risFundCluster = activeFundCluster;
  const icsFundCluster = activeFundCluster;
  const rsmiFundCluster = activeFundCluster;
  const rpciFundCluster = activeFundCluster;
  const [rpciEntries, setRpciEntries] = useState<Record<string, RpciEntry>>({});
  const [iar, setIar] = useState<IarState>({
    iarNo: makeFormNumber("IAR", today),
    entityName: FORM_DEFAULTS.entityName,
    fundCluster: FORM_DEFAULTS.fundCluster,
    supplier: "",
    poNoDate: "",
    requisitioningOffice: "",
    responsibilityCenter: FORM_DEFAULTS.responsibilityCenter,
    invoiceNo: "",
    iarDate: today,
    invoiceDate: today,
    dateInspected: today,
    dateReceived: today,
    inspectionOfficer: FORM_DEFAULTS.inspectionOfficer,
    acceptedBy: FORM_DEFAULTS.custodian,
    receiptDescription: "",
  });
  function setFormsFundCluster(value: string) {
    setActiveFundCluster(value);
    setIar((current) => current.fundCluster === value ? current : { ...current, fundCluster: value });
    const clusterItemIds = getIarItemIdsForCluster(transactions, iarForms, value, stockBalanceItems);
    if (!clusterItemIds.has(selectedItemId)) {
      setSelectedItemId(pickerItems.find((item) => clusterItemIds.has(item.id))?.id || "");
    }
  }
  function setIarAndFundCluster(next: IarState) {
    setIar(next);
    if (next.fundCluster !== activeFundCluster) setFormsFundCluster(next.fundCluster);
  }
  const [iarLines, setIarLines] = useState<Line[]>(
    Array.from({ length: 4 }, blankLine),
  );
  const [ris, setRis] = useState<RisState>({
    risNo: makeFormNumber("RIS", today),
    office: "",
    physicalLocation: "",
    purpose: "",
    requestedBy: FORM_DEFAULTS.requestedBy,
    approvedBy: FORM_DEFAULTS.approvedBy,
    issuedBy: FORM_DEFAULTS.issuedBy,
    receivedBy: FORM_DEFAULTS.receivedBy,
    requestedDesignation: FORM_DEFAULTS.requestedDesignation,
    approvedDesignation: FORM_DEFAULTS.approvedDesignation,
    issuedDesignation: FORM_DEFAULTS.issuedDesignation,
    receivedDesignation: FORM_DEFAULTS.receivedDesignation,
    requestedDate: today,
    approvedDate: today,
    issuedDate: today,
    receivedDate: today,
    verificationToken: initialVerification.current.token,
    verificationCode: initialVerification.current.code,
    verificationStatus: "draft",
    approvalStatus: "pending",
    issuedAt: "",
  });
  const risStateRef = useRef(ris);
  risStateRef.current = ris;
  const [risLines, setRisLines] = useState<Line[]>([blankLine()]);
  const [risValidationAttempted, setRisValidationAttempted] = useState(false);
  const [savedRisId, setSavedRisId] = useState<string | null>(null);
  const [ics, setIcs] = useState<IcsState>({
    icsNo: "",
    risNo: "",
    office: FORM_DEFAULTS.issuedBy,
    custodianName: FORM_DEFAULTS.custodian,
    receivedFrom: FORM_DEFAULTS.custodian,
    receivedFromDesignation: "Sr. TESDS / Supply Officer",
    receivedBy: FORM_DEFAULTS.receivedBy,
    receivedByDesignation: FORM_DEFAULTS.receivedDesignation,
    receiveDate: today,
  });
  useEffect(() => {
    let cancelled = false;
    void reserveNextIcsNumber(today).then((nextIcsNo) => {
      if (!cancelled && nextIcsNo) {
        setIcs((current) => current.icsNo ? current : { ...current, icsNo: nextIcsNo });
      }
    });
    return () => { cancelled = true; };
  }, [today]);
  const [icsLines, setIcsLines] = useState<Line[]>(Array.from({ length: 3 }, (_, i) => {
    const initialItem = i === 0 ? selectedItemId : "";
    return {
      id: createId(),
      item_id: initialItem,
      quantity: "",
      unitCost: "",
      remarks: "",
      productDescription: "",
    };
  }));
  const [icsValidationAttempted, setIcsValidationAttempted] = useState(false);
  const [iarValidationAttempted, setIarValidationAttempted] = useState(false);
  const [saving, setSaving] = useState(false);
  const postingIar = useRef(false);
  const draftHydrated = useRef(false);
  const draftWriteReady = useRef(false);
  const draftRestored = useRef(false);
  const initializedPersonnel = useRef(false);
  const initializedRisNumber = useRef(false);
  const initializedIarNumber = useRef(false);

  // Forms Flow route unmounts during page navigation. Keep drafts in this
  // browser session so switching to Inventory/Stock Card cannot erase input.
  useEffect(() => {
    try {
      const raw = sessionStorage.getItem("forms-flow-draft-v1");
      if (raw) {
        const draft = JSON.parse(raw);
        draftRestored.current = true;
        if (draft.iar) {
          setIar(draft.iar);
          setActiveFundCluster(draft.iar.fundCluster || FORM_DEFAULTS.fundCluster);
        }
        if (Array.isArray(draft.iarLines)) setIarLines(draft.iarLines);
        if (draft.ris) setRis(draft.ris);
        if (Array.isArray(draft.risLines)) setRisLines(draft.risLines);
        if (draft.ics) setIcs({ ...draft.ics, icsNo: "" });
        if (Array.isArray(draft.icsLines)) setIcsLines(draft.icsLines);
        if (draft.loadedRisId) setLoadedRisId(draft.loadedRisId);
        if (draft.savedRisId) setSavedRisId(draft.savedRisId);
        if (draft.propertyFlow) setPropertyFlow(draft.propertyFlow);
        if (draft.tab) setTab(draft.tab);
        if (draft.selectedItemId) setSelectedItemId(draft.selectedItemId);
      }
    } catch { /* Ignore stale or blocked browser storage. */ }
    draftHydrated.current = true;
  }, []);

  useEffect(() => {
    if (!draftHydrated.current) return;
    // Hydration effect schedules state updates in same commit. Skip that commit
    // so default state cannot overwrite the saved draft before restored render.
    if (!draftWriteReady.current) {
      draftWriteReady.current = true;
      return;
    }
    try {
      sessionStorage.setItem("forms-flow-draft-v1", JSON.stringify({
        iar, iarLines, ris, risLines, ics: { ...ics, icsNo: "" }, icsLines, propertyFlow, tab, selectedItemId, loadedRisId, savedRisId,
      }));
    } catch { /* Browser storage may be unavailable. */ }
  }, [iar, iarLines, ris, risLines, ics, icsLines, propertyFlow, tab, selectedItemId, loadedRisId, savedRisId]);

  const { data: semiExRisForms = [], isFetching: isFetchingSemiExRis, refetch: refetchSemiExRis } = useQuery({
    queryKey: ["ris-forms", "semi-expendable"],
    queryFn: () => listRisForms({ data: { property_flow: "semi-expendable" } }),
    enabled: tab === "ics" && propertyFlow === "semi-expendable",
    refetchInterval: tab === "ics" && propertyFlow === "semi-expendable" ? 15_000 : false,
  });
  const risOptions = useMemo(
    () => semiExRisForms
      .filter((form: any) => ["pending", "approved", "issued", "verified"].includes(String(form.status || "").toLowerCase()))
      .map((form: any) => ({ id: String(form.id), risNo: String(form.ris_no || "") })),
    [semiExRisForms],
  );

  // Refresh after form saves; avoid polling during editing so picker input and
  // form state stay stable while user types.
  const { data: items = [] } = useQuery({
    queryKey: ["items"],
    queryFn: () => listItems() as Promise<Item[]>,
    staleTime: 30_000,
    refetchOnWindowFocus: false,
  });

  const { data: transactions = [] } = useQuery({
    queryKey: ["transactions", "forms-flow"],
    queryFn: () => listTransactionsAsc() as Promise<Transaction[]>,
    staleTime: 30_000,
    refetchOnWindowFocus: false,
  });

  const {
    data: risFormRecords = [],
    isLoading: isLoadingRisFormRecords,
    error: risFormRecordsError,
  } = useQuery({
    queryKey: ["risForms", "history", user?.id],
    queryFn: () => listRisForms({ data: { created_by: user?.id } }),
    enabled: Boolean(user?.id),
    staleTime: 30_000,
    refetchInterval: 30_000,
    refetchOnWindowFocus: true,
    refetchOnMount: "always",
  });

  const {
    data: iarReceiptItems = [],
    isLoading: isLoadingIarReceiptItems,
    error: iarReceiptItemsError,
  } = useQuery({
    queryKey: ["iar-receipt-items", "forms-flow"],
    queryFn: () => listRecentIarReceiptItems(),
    staleTime: 30_000,
    refetchOnWindowFocus: false,
  });

  const { data: iarForms = [] } = useQuery({
    queryKey: ["iar-forms"],
    queryFn: () => listIarForms() as Promise<IarFormRecord[]>,
    staleTime: 30_000,
    refetchOnWindowFocus: false,
  });

  // Remarks typed on IAR receipt lines, newest first, keyed by inventory item so
  // a RIS line can show what the item was received with.
  const { data: iarLineRemarks = [] } = useQuery({
    queryKey: ["iar-line-remarks"],
    queryFn: () => listIarLineRemarks() as Promise<IarLineRemark[]>,
    staleTime: 30_000,
    refetchOnWindowFocus: false,
  });
  const risRemarksByItem = useMemo(() => {
    const map: Record<string, string> = {};
    for (const row of iarLineRemarks) {
      const remark = String(row.remarks || "").trim();
      if (row.item_id && remark && !map[row.item_id]) map[row.item_id] = remark;
    }
    return map;
  }, [iarLineRemarks]);

  // Fill RIS rows that already have an item but no remark of their own (restored
  // drafts, refreshed data) with the remark recorded when the item was received.
  useEffect(() => {
    if (loadedRisId) return;
    setRisLines((current) => {
      let changed = false;
      const next = current.map((line) => {
        const inherited = line.item_id ? risRemarksByItem[line.item_id] : "";
        if (!inherited || line.remarks.trim()) return line;
        changed = true;
        return { ...line, remarks: inherited };
      });
      return changed ? next : current;
    });
  }, [risRemarksByItem, loadedRisId]);
  const iarFundClusterOptions = useMemo(
    () => [...new Set([
      ...FUND_CLUSTER_OPTIONS,
      ...iarForms
        .map((form) => String(form.fund_cluster || form.form_data?.fund_cluster || "").trim())
        .filter(Boolean),
    ])],
    [iarForms],
  );

  const { data: personnelMemory = [] } = useQuery({
    queryKey: ["form-personnel-memory"],
    queryFn: () =>
      listFormPersonnelMemory() as Promise<PersonnelMemory[]>,
  });

  const personnelOptions = useMemo(
    () => groupPersonnelMemory(personnelMemory as PersonnelMemory[]),
    [personnelMemory],
  );
  useEffect(() => {
    if (draftRestored.current) return;
    if (initializedPersonnel.current || personnelMemory.length === 0) return;
    initializedPersonnel.current = true;
    const latest = groupPersonnelMemory(personnelMemory as PersonnelMemory[]);
    setIar((current) => ({
      ...current,
      acceptedBy: latest.iar_accepted_by?.[0] || current.acceptedBy,
    }));
    setRis((current) => ({
      ...current,
      requestedBy: latest.ris_requested_by?.[0] || current.requestedBy,
      approvedBy: latest.ris_approved_by?.[0] || current.approvedBy,
      issuedBy: latest.ris_issued_by?.[0] || current.issuedBy,
      receivedBy: latest.ris_received_by?.[0] || current.receivedBy,
    }));
  }, [personnelMemory]);

  useEffect(() => {
    if (draftRestored.current || initializedIarNumber.current) return;
    initializedIarNumber.current = true;
    void getNextIarNumberFromHistory({ data: { date: today } })
      .then((iarNo) => {
        if (iarNo) setIar((current) => ({ ...current, iarNo }));
      })
      .catch((error) => console.error("Unable to sync IAR number from history:", errorMessage(error)));
  }, [today]);

  useEffect(() => {
    if (initializedRisNumber.current) return;
    initializedRisNumber.current = true;
    void getNextRisNumberFromHistory({ data: { date: today } })
      .then((risNo) => {
        if (!risNo) return;
        const current = risStateRef.current;
        if (current.verificationStatus === "verified") {
          const verification = createVerificationIdentity();
          setRis({
            ...current,
            risNo,
            office: "",
            purpose: "",
            verificationToken: verification.token,
            verificationCode: verification.code,
            verificationStatus: "draft",
            approvalStatus: "pending",
            issuedAt: "",
          });
          setRisLines([blankLine()]);
          setRisValidationAttempted(false);
        } else {
          setRis((latest) => ({ ...latest, risNo }));
        }
      })
      .catch((error) => console.error("Unable to sync RIS number from history:", errorMessage(error)));
  }, [today]);

  const flowItems = useMemo(
    () => items.filter((item) => itemMatchesPropertyFlow(item, propertyFlow)),
    [items, propertyFlow],
  );
  // Forms Flow item pickers only show items matching the current property flow
  // so a Semi-Expendable item cannot be picked in a Supplies IAR, and vice versa.
  const pickerItems = useMemo(() => flowItems, [flowItems]);
  // Use the Stock Card ledger balance as the available quantity throughout
  // the issue and RPCI forms. Keep item identity and descriptive fields from
  // Inventory, but replace quantity with the balance shown on Stock Card.
  const stockBalanceItems = useMemo(
    () => pickerItems.map((item) => ({
      ...item,
      quantity: getStockRows(item, transactions, activeFundCluster, iarForms).at(-1)?.balance ?? (Number(item.quantity) || 0),
    })),
    [pickerItems, transactions, activeFundCluster, iarForms],
  );
  const clusterItemIds = useMemo(
    () => getIarItemIdsForCluster(transactions, iarForms, activeFundCluster, stockBalanceItems),
    [transactions, iarForms, activeFundCluster, stockBalanceItems],
  );
  const risItemClusters = useMemo(
    () => getIarItemClusters(transactions, iarForms, stockBalanceItems),
    [transactions, iarForms, stockBalanceItems],
  );
  // Keep the RIS Fund Cluster in sync with the inventory fund cluster of the
  // items selected on the RIS lines (e.g. inventory 01-MOOE => form shows 01-MOOE).
  useEffect(() => {
    const validRisLines = risLines.filter(
      (line) => line.item_id && Number(line.quantity) > 0,
    );
    if (validRisLines.length === 0) return;
    const resolvedCluster = resolveRisClusterFromLines(
      validRisLines,
      risItemClusters,
    );
    if (!resolvedCluster) return;
    if (
      normalizeFundCluster(risFundCluster) !==
      normalizeFundCluster(resolvedCluster)
    ) {
      setFormsFundCluster(resolvedCluster);
    }
  }, [risLines, risItemClusters, risFundCluster]);

  // Block manual Fund Cluster picks that conflict with the inventory fund
  // cluster of the selected RIS line items (e.g. inventory 01-MOOE must not be
  // switched to 06-SSP, and vice versa).
  function setRisFundCluster(value: string) {
    const validRisLines = risLines.filter(
      (line) => line.item_id && Number(line.quantity) > 0,
    );
    const resolvedCluster =
      validRisLines.length > 0
        ? resolveRisClusterFromLines(validRisLines, risItemClusters)
        : "";
    if (
      resolvedCluster &&
      normalizeFundCluster(value) !== normalizeFundCluster(resolvedCluster)
    ) {
      toast.error(
        `Fund cluster cannot be "${value}"; the selected inventory items are "${resolvedCluster}".`,
      );
      return;
    }
    setFormsFundCluster(value);
  }
  const { data: propertyUnits = [], refetch: refetchPropertyUnits } = useQuery({
    queryKey: ["property-units"],
    queryFn: () => listPropertyUnits() as Promise<PropertyUnit[]>,
    enabled: propertyFlow !== "supplies",
  });
  const acceptedStockItems = useMemo(
    () => getAcceptedStockItems(stockBalanceItems.map((item) => {
      if (item.inventory_classification === "expendable_supply") return item;
      const availableUnits = propertyUnits.filter((unit) => unit.item_id === item.id &&
        !unit.needs_review && ["available", "returned"].includes(unit.status));
      const lots = new Map<string, { id: string; iar_no: string; unit_cost: number; quantity: number }>();
      for (const unit of availableUnits) {
        if (!unit.iar_item_id) continue;
        const lot = lots.get(unit.iar_item_id) || { id: unit.iar_item_id, iar_no: unit.iar_no || "",
          unit_cost: Number(unit.unit_cost), quantity: 0 };
        lot.quantity += 1;
        lots.set(unit.iar_item_id, lot);
      }
      return { ...item, quantity: [...lots.values()].reduce((sum, lot) => sum + lot.quantity, 0),
        price_balances: [...lots.values()] };
    }), transactions).filter((item) => clusterItemIds.has(item.id)),
    [stockBalanceItems, transactions, clusterItemIds, propertyUnits],
  );
  const stockCardItems = useMemo(
    () => getStockCardItems(stockBalanceItems, transactions).filter((item) => clusterItemIds.has(item.id)),
    [stockBalanceItems, transactions, clusterItemIds],
  );
  useEffect(() => {
    // Keep an explicitly cleared Stock Card item empty. Only replace a prior
    // selection when filtering removes that selected inventory item.
    if (
      selectedItemId &&
      stockCardItems.length &&
      !stockCardItems.some((item) => item.id === selectedItemId)
    ) {
      setSelectedItemId(stockCardItems[0].id);
    }
  }, [stockCardItems, selectedItemId]);
  const selectedItem = stockCardItems.find(
    (item: Item) => item.id === selectedItemId,
  );
  const stockRows = useMemo(
    () => getStockRows(selectedItem, transactions, activeFundCluster, iarForms),
    [selectedItem, transactions, activeFundCluster, iarForms],
  );
  useEffect(() => {
    if (!selectedItem || icsLines.length === 0) return;
    const firstLine = icsLines[0];
    if (firstLine && firstLine.item_id === selectedItemId) {
      setIcsLines((prev) => [
        { ...prev[0], unitCost: String(Number(selectedItem.acquisition_cost || 0)), productDescription: selectedItem.description || "" },
        ...prev.slice(1),
      ]);
    }
  }, [selectedItem, selectedItemId]);
  async function loadIarReceipt(transaction: Transaction) {
    const reference = extractReference(transaction.remarks).replace(/^IAR\s*/i, "").trim();
    const listedForm = iarForms.find((form) => form.id === transaction.source_form_id)
      || iarForms.find((form) => String(form.iar_no || "").trim() === reference);
    if (!listedForm?.id) {
      toast.error("Could not find saved IAR for this receipt.");
      return;
    }

    setLoadingIarReceiptId(transaction.id);
    try {
      const form = await getIarFormDetails({ data: { id: listedForm.id } }) as IarFormDetails | null;
      if (!form) throw new Error("Saved IAR was not found.");
      const details = form.form_data || {};
      const nextIar: IarState = {
        iarNo: form.iar_no || reference,
        entityName: details.entity_name || FORM_DEFAULTS.entityName,
        fundCluster: details.fund_cluster || FORM_DEFAULTS.fundCluster,
        supplier: form.supplier || "",
        poNoDate: details.po_no_date || "",
        requisitioningOffice: details.requisitioning_office || "",
        responsibilityCenter: details.responsibility_center || FORM_DEFAULTS.responsibilityCenter,
        invoiceNo: form.invoice_no || "",
        iarDate: details.iar_date || today,
        invoiceDate: details.invoice_date || today,
        dateInspected: details.date_inspected || today,
        dateReceived: details.date_received || today,
        inspectionOfficer: details.inspection_officer || FORM_DEFAULTS.inspectionOfficer,
        acceptedBy: form.accepted_by || "",
        receiptDescription: details.receipt_description || "",
      };
      const savedLines = form.lines?.length ? form.lines : [{
        id: transaction.id,
        item_id: transaction.item_id,
        quantity: transaction.quantity,
        unit_cost: extractUnitCost(transaction.remarks),
        product_description: transaction.product_description || transaction.item?.description || "",
        remarks: "",
      }];
      const lines: Line[] = savedLines.map((line) => ({
        id: line.id || createId(),
        item_id: line.item_id,
        quantity: String(line.quantity),
        unitCost: String(line.unit_cost),
        remarks: line.remarks || "",
        productDescription: line.product_description || "",
      }));

      setIarAndFundCluster(nextIar);
      setIarLines(lines.length ? lines : [blankLine()]);
      setLoadedRisId("");
      setTab("iar");
      requestAnimationFrame(() => {
        formPreviewRef.current?.scrollIntoView({ behavior: "smooth", block: "start" });
      });
      toast.success(`Loaded saved IAR ${nextIar.iarNo}.`);
    } catch (error) {
      toast.error(`Could not load IAR: ${errorMessage(error)}`);
    } finally {
      setLoadingIarReceiptId("");
    }
  }
  async function loadRisIssue(transaction: Transaction) {
    const reference = extractReference(transaction.remarks).replace(/^RIS\s*/i, "").trim();
    setLoadingRisIssueId(transaction.id);
    try {
      let form = await getRisFormDetails({
        data: transaction.source_form_id
          ? { id: transaction.source_form_id }
          : { ris_no: reference },
      }) as RisFormDetails | null;
      if (!form && transaction.source_form_id) {
        form = await getRisFormDetails({ data: { ris_no: reference } }) as RisFormDetails | null;
      }
      if (!form) throw new Error("Saved RIS was not found.");

      const status = String(form.status || "pending").toLowerCase();
      const verificationStatus = String(form.verification_status || "draft").toLowerCase();
      const transactionDate = format(new Date(transaction.created_at), "yyyy-MM-dd");
      const createdDate = form.created_at?.slice(0, 10) || transactionDate || today;
      const nextRis: RisState = {
        risNo: form.ris_no || reference,
        office: form.office || "",
        physicalLocation: form.physical_location || "",
        purpose: form.purpose || "",
        requestedBy: form.requested_by || "",
        approvedBy: form.approved_by || "",
        issuedBy: form.issued_by || "",
        receivedBy: form.received_by || "",
        requestedDesignation: FORM_DEFAULTS.requestedDesignation,
        approvedDesignation: FORM_DEFAULTS.approvedDesignation,
        issuedDesignation: FORM_DEFAULTS.issuedDesignation,
        receivedDesignation: FORM_DEFAULTS.receivedDesignation,
        requestedDate: createdDate,
        approvedDate: form.approved_date || createdDate,
        issuedDate: form.issued_date || transactionDate || createdDate,
        receivedDate: transactionDate || createdDate,
        verificationToken: form.verification_token || "",
        verificationCode: form.verification_code || "",
        verificationStatus: verificationStatus === "verified"
          ? "verified"
          : verificationStatus === "issued" ? "issued" : "draft",
        approvalStatus: status === "approved" ? "approved" : status === "rejected" ? "rejected" : "pending",
        issuedAt: form.verification_published_at || "",
      };
      const fundCluster = extractFundCluster(transaction.remarks) || form.fund_cluster || "";
      if (fundCluster) setFormsFundCluster(fundCluster);
      const savedLines = form.lines?.length ? form.lines : [{
        id: transaction.id,
        item_id: transaction.item_id,
        quantity: transaction.quantity,
        remarks: transaction.remarks || "",
        item: transaction.item,
      }];
      const lines: Line[] = savedLines.map((line) => ({
        id: line.id || createId(),
        item_id: line.item_id,
        quantity: String(line.quantity),
        propertyUnitIds: line.property_unit_ids || [],
        propertyUnitNumbers: (line.property_unit_ids || []).map((id: string) => propertyUnits.find((unit) => unit.id === id)?.property_number || id),
        unitCost: "",
        remarks: line.remarks || "",
        productDescription: line.item?.description || "",
      }));

      setRis(nextRis);
      setRisLines(lines.length ? lines : [blankLine()]);
      setLoadedRisId(form.id);
      setTab("ris");
      requestAnimationFrame(() => {
        formPreviewRef.current?.scrollIntoView({ behavior: "smooth", block: "start" });
      });
      toast.success(`Loaded saved RIS ${nextRis.risNo}.`);
    } catch (error) {
      toast.error(`Could not load RIS: ${errorMessage(error)}`);
    } finally {
      setLoadingRisIssueId("");
    }
  }

  async function handleRisSelect(risNo: string, risId: string) {
    try {
      // Fetch full RIS form details including line items
      const risForm = await getRisFormDetails({ data: { id: risId } });
      if (!risForm) {
        setRisDropdownOpen(false);
        return toast.error("Failed to load RIS form details.");
      }

      // Populate ICS header fields from RIS
      setIcs((current) => ({
        ...current,
        risNo: risForm.ris_no || risNo,
        office: risForm.office || "",
        custodianName: risForm.received_by || risForm.requested_by || "",
        receivedFrom: risForm.issued_by || "",
        receiveDate: risForm.issued_date || today,
      }));

      // Convert RIS line items to ICS lines
      const risLines = Array.isArray(risForm.lines) ? risForm.lines : [];
      const icsLines: Line[] = risLines.map((line: any) => ({
        id: createId(),
        item_id: line.item_id || "",
        quantity: String(line.quantity || ""),
        propertyUnitIds: line.property_unit_ids || [],
        propertyUnitNumbers: (line.property_unit_ids || []).map((id: string) => propertyUnits.find((unit) => unit.id === id)?.property_number || id),
        unitCost: String(line.unit_cost ?? line.item?.acquisition_cost ?? ""),
        remarks: line.remarks || "",
        productDescription: line.item?.description || line.item?.name || "",
      }));

      setIcsLines(icsLines.length ? icsLines : [blankLine()]);
      setLoadedRisId(risId);
      setSavedRisId(risId);
      setRisDropdownOpen(false);
      toast.success(`RIS ${risNo} loaded into ICS.`);
    } catch (error) {
      setRisDropdownOpen(false);
      toast.error(`Failed to load RIS: ${errorMessage(error)}`);
    }
  }
  const rsmiRows = useMemo(
    () => getRsmiRows(transactions, reportMonth, activeFundCluster, iarForms),
    [transactions, reportMonth, activeFundCluster, iarForms],
  );
  const { data: regspiIcsForms = [] } = useQuery({
    queryKey: ["ics-forms", "regspi"],
    queryFn: () => listIcsForms() as Promise<IcsFormRecord[]>,
    enabled: tab === "regspi",
  });
  const { data: regspiEvents = [] } = useQuery({
    queryKey: ["accountability-events", "regspi"],
    queryFn: () => listAccountabilityEvents() as Promise<RegspiAccountabilityEvent[]>,
    enabled: tab === "regspi",
  });
  const { data: ppeDocuments = [], refetch: refetchPpeDocuments } = useQuery({
    queryKey: ["ppe-documents"],
    queryFn: () => listPpeDocuments() as Promise<any[]>,
    enabled: propertyFlow === "ppe" || propertyFlow === "semi-expendable",
  });
  const { data: ppeParForms = [], refetch: refetchPpeParForms } = useQuery({
    queryKey: ["par-forms"],
    queryFn: () => listParForms() as Promise<any[]>,
    enabled: propertyFlow === "ppe" && tab === "par",
  });
  const semiExRows = useMemo(
    () => {
      const propertyById = new Map(propertyUnits.map((unit) => [unit.id, unit]));
      const transactionsById = new Map(transactions.map((tx) => [tx.id, tx]));
      const eventUnitsById = new Map(regspiEvents.map((event) => [event.id, event.property_unit_id]));
      return [
      ...rsmiRows,
      ...getRegspiReissueRows(transactions, reportMonth, activeFundCluster, iarForms),
      ...getRegspiAccountabilityRows(regspiEvents, reportMonth, activeFundCluster, transactions, iarForms),
    ]
      .filter((row) => row.inventoryClassification === "semi_expendable_property")
      .map((row) => {
        const linkedIcs = regspiIcsForms.find((form) =>
          form.ris_id === row.risFormId &&
          form.lines?.some((line) => line.item_id === row.itemId),
        );
        const linkedIcsLine = linkedIcs?.lines?.find((line) => line.item_id === row.itemId);
        const transactionUnitIds = transactionsById.get(row.id)?.property_unit_ids || [];
        const unitIds = transactionUnitIds.length ? transactionUnitIds :
          eventUnitsById.get(row.id) ? [eventUnitsById.get(row.id)!] : [];
        const numbers = unitIds.map((id) => propertyById.get(id)?.property_number || id);
        const currentAssignments = unitIds.map((id) => propertyById.get(id)).filter((unit): unit is PropertyUnit => Boolean(unit))
          .map((unit) => `${unit.property_number}: ${propertyRemarks(unit)}`);
        return {
          ...row,
          stockNo: numbers.length === 1 ? numbers[0] : row.stockNo,
          remarks: [row.remarks, numbers.length ? `Property Nos: ${numbers.join(", ")}` : "",
            currentAssignments.length ? `Current assignment: ${currentAssignments.join("; ")}` : ""].filter(Boolean).join(" | "),
          icsNo: row.icsNo || linkedIcs?.ics_no || row.risNo,
          usefulLife: linkedIcsLine?.remarks?.trim() || "",
          office: linkedIcs?.office || row.office,
          officer: linkedIcs?.custodian_name || row.officer || "",
        };
      });
    },
    [rsmiRows, transactions, reportMonth, activeFundCluster, iarForms, regspiIcsForms, regspiEvents, propertyUnits],
  );
  const rpciRows = useMemo(
    () =>
      getRpciRows(
        stockBalanceItems,
        transactions,
        rpciStartDate,
        rpciEndDate,
        rpciEntries,
        rpciFundCluster,
        iarForms,
      ),
    [stockBalanceItems, transactions, rpciStartDate, rpciEndDate, rpciEntries, rpciFundCluster, iarForms],
  );
  const flowStats = useMemo(
    () => getFlowStats(iarReceiptItems.length, risFormRecords, today.slice(0, 7), tab),
    [iarReceiptItems.length, risFormRecords, today, tab],
  );

  async function refreshFlow() {
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: ["items"] }),
      queryClient.invalidateQueries({ queryKey: ["transactions"] }),
      queryClient.invalidateQueries({ queryKey: ["transactions", "forms-flow"] }),
      queryClient.invalidateQueries({ queryKey: ["iar-forms"] }),
      queryClient.invalidateQueries({ queryKey: ["iar-receipt-items", "forms-flow"] }),
      queryClient.invalidateQueries({ queryKey: ["iar-line-remarks"] }),
      queryClient.invalidateQueries({ queryKey: ["property-units"] }),
      queryClient.invalidateQueries({ queryKey: ["ics-forms"] }),
      queryClient.invalidateQueries({ queryKey: ["par-forms"] }),
      queryClient.invalidateQueries({ queryKey: ["ppe-documents"] }),
    ]);
  }

  async function saveIar() {
    if (postingIar.current) return;
    const attemptedLines = iarLines.filter((line) =>
      line.item_id || line.quantity.trim() || line.unitCost.trim() || line.productDescription?.trim(),
    );
    const validLines = attemptedLines.filter((line) =>
      line.item_id && Number.isFinite(Number(line.quantity)) && Number(line.quantity) > 0
      && Number.isFinite(Number(line.unitCost || 0)) && Number(line.unitCost || 0) >= 0,
    );
    if (!iar.iarNo.trim()) return toast.error("IAR number is required.");
    // Supplier and Invoice / DR No. identify the delivery being accepted, so the
    // IAR cannot be posted without them.
    const missingHeader = [
      !iar.supplier.trim() ? "Supplier" : "",
      !iar.invoiceNo.trim() ? "Invoice / DR No." : "",
    ].filter(Boolean);
    if (missingHeader.length) {
      setIarValidationAttempted(true);
      return toast.error(
        `Complete the IAR header: ${missingHeader.join(" and ")} ${missingHeader.length > 1 ? "are" : "is"} required before posting.`,
      );
    }
    setIarValidationAttempted(false);
    if (validLines.length === 0)
      return toast.error("Add at least one accepted item.");
    if (validLines.length !== attemptedLines.length)
      return toast.error("Complete each started item row with an item, positive quantity, and nonnegative unit cost.");

    postingIar.current = true;
    setSaving(true);
    const postedIarNo = await reserveNextIarNumber(today);
    if (!postedIarNo) {
      postingIar.current = false;
      setSaving(false);
      return toast.error("Could not reserve the next IAR number. Try again.");
    }
    try {
      await postIar({ data: {
        iar_no: postedIarNo, property_flow: propertyFlow, supplier: iar.supplier || null,
        invoice_no: iar.invoiceNo || null, accepted_by: iar.acceptedBy || null,
        created_by: user?.id, created_by_name: userName,
        form_data: {
          entity_name: iar.entityName, fund_cluster: iar.fundCluster,
          po_no_date: iar.poNoDate, requisitioning_office: iar.requisitioningOffice,
          responsibility_center: iar.responsibilityCenter, iar_date: iar.iarDate,
          invoice_date: iar.invoiceDate, date_inspected: iar.dateInspected,
          date_received: iar.dateReceived, inspection_officer: iar.inspectionOfficer,
          receipt_description: iar.receiptDescription,
        },
        lines: validLines.map((line) => {
          const item = items.find((candidate) => candidate.id === line.item_id);
          const unitCost = line.unitCost.trim() === ""
            ? Number(item?.acquisition_cost || 0)
            : Number(line.unitCost);
          return {
            item_id: line.item_id,
            quantity: Number(line.quantity),
            unit_cost: unitCost,
            remarks: line.remarks || null,
            product_description: line.productDescription?.trim() || item?.description || null,
          };
        }),
      } });
    } catch (error) {
      postingIar.current = false;
      if (isUniqueViolation(error as { code?: string; message?: string })) {
        const nextIarNo = (await getNextIarNumberFromHistory({ data: { date: today } })) || makeFormNumber("IAR", today);
        setIar({ ...iar, iarNo: nextIarNo });
        setSaving(false);
        return toast.error(
          `IAR No. ${iar.iarNo} already exists. I prepared ${nextIarNo}; try posting again.`,
        );
      }
      setSaving(false);
      return toast.error(errorMessage(error));
    }

    postingIar.current = false;
    await rememberPersonnel("iar_accepted_by", iar.acceptedBy);
    setSaving(false);
    toast.success("IAR posted. Stock card receipts were added.");
    setIarValidationAttempted(false);
    await refreshFlow();
    setFormsFundCluster(iar.fundCluster);
    setSelectedItemId(validLines[0]?.item_id || "");
    setIar({
      ...iar,
      iarNo: (await getNextIarNumberFromHistory({ data: { date: today } })) || makeFormNumber("IAR", today),
      supplier: "",
      poNoDate: "",
      invoiceNo: "",
    });
    setIarLines(Array.from({ length: 4 }, blankLine));
    setTab(propertyFlow === "semi-expendable" ? "iar" : "stock-card");
  }

  async function saveRis() {
    if (ris.verificationStatus === "verified") {
      const nextRisNo =
        (await getNextRisNumberFromHistory({ data: { date: today } })) ||
        incrementRisNumber(ris.risNo, today);
      const verification = createVerificationIdentity();
      setRis((current) => ({
        ...current,
        risNo: nextRisNo,
        office: "",
        physicalLocation: "",
        purpose: "",
        requestedDate: today,
        approvedDate: today,
        issuedDate: today,
        receivedDate: today,
        verificationToken: verification.token,
        verificationCode: verification.code,
        verificationStatus: "draft",
        approvalStatus: "pending",
        issuedAt: "",
      }));
      setRisLines([blankLine()]);
      setRisValidationAttempted(false);
      setLoadedRisId("");
      toast.info(`New RIS ready: ${nextRisNo}. Add items and issue it.`);
      return;
    }
    const attemptedLines = risLines.filter((line) =>
      line.item_id || line.quantity.trim() || line.remarks.trim(),
    );
    const validLines = attemptedLines.filter(
      (line) => line.item_id && Number(line.quantity) > 0,
    );
    setRisValidationAttempted(true);
    if (
      !ris.risNo.trim() || !ris.office.trim() || !ris.requestedBy.trim() ||
      !ris.purpose.trim() || !ris.approvedBy.trim() || !ris.issuedBy.trim() ||
      !ris.receivedBy.trim()
    ) return;
    if (validLines.length !== attemptedLines.length)
      return toast.error("Complete each started item row with an item and positive quantity.");
    if (validLines.length === 0)
      return toast.error("Add at least one item to issue.");

    // Check repeated RIS lines against each selected IAR price identity.
    const requestedByLot = new Map<string, { item: Item; quantity: number; available: number }>();
    for (const line of validLines) {
      const item = acceptedStockItems.find((candidate: Item) => candidate.id === line.item_id);
      const lots = selectedPriceLots(item, line);
      if (item && lots.length) {
        const costKey = Math.round(Number(lots[0].unit_cost) * 100);
        const key = `${item.id}:${costKey}`;
        const prev = requestedByLot.get(key);
        requestedByLot.set(key, { item, quantity: (prev?.quantity || 0) + Number(line.quantity), available: lots.reduce((sum, lot) => sum + Number(lot.quantity || 0), 0) });
      } else if (item) {
        const key = `item:${item.id}`;
        const prev = requestedByLot.get(key);
        requestedByLot.set(key, { item, quantity: (prev?.quantity || 0) + Number(line.quantity), available: Number(item.quantity) || 0 });
      }
    }
    for (const line of validLines) {
      if (!acceptedStockItems.some((candidate: Item) => candidate.id === line.item_id)) {
        return toast.error("RIS can only issue items that were accepted through IAR and still have stock.");
      }
    }
    const risInventoryCluster = resolveRisClusterFromLines(validLines, risItemClusters);
    if (
      risInventoryCluster &&
      normalizeFundCluster(risInventoryCluster) !== normalizeFundCluster(risFundCluster)
    ) {
      return toast.error(
        `Fund cluster must be "${risInventoryCluster}" to match the selected inventory items before issuing.`,
      );
    }
    for (const { item, quantity: requestedQuantity, available } of requestedByLot.values()) {
      if (Number(item.quantity) <= 0) {
        return toast.error(`${displayItemName(item.name)} is out of stock.`);
      }
      if (requestedQuantity > available) {
        return toast.error(
          `${displayItemName(item.name)} has only ${available} ${item.unit} available at selected price.`,
        );
      }
    }
    const selectedPhysicalIds = new Set<string>();
    for (const line of validLines) {
      const item = acceptedStockItems.find((candidate: Item) => candidate.id === line.item_id);
      if (!item || item.inventory_classification === "expendable_supply") continue;
      const ids = line.propertyUnitIds || [];
      const lots = selectedPriceLots(item, line);
      if (!Number.isInteger(Number(line.quantity)) || ids.length !== Number(line.quantity))
        return toast.error(`Select ${line.quantity} distinct physical properties for ${displayItemName(item.name)}.`);
      for (const id of ids) {
        const unit = propertyUnits.find((entry) => entry.id === id);
        if (!unit || unit.item_id !== item.id || !["available", "returned"].includes(unit.status) || unit.needs_review
          || (lots.length > 0 && !lots.some((lot) => lot.id === unit.iar_item_id)) || selectedPhysicalIds.has(id))
          return toast.error("A selected property is unavailable, from a different IAR lot, or selected twice.");
        selectedPhysicalIds.add(id);
      }
    }

    setSaving(true);
    let risRecord: any;
    const postedRisNo = await reserveNextRisNumber(today);
    if (!postedRisNo) {
      setSaving(false);
      return toast.error("Could not reserve the next RIS number. Try again.");
    }
    const risPayload = {
      ris_no: postedRisNo, fund_cluster: risFundCluster, office: ris.office,
      physical_location: ris.physicalLocation || null, purpose: ris.purpose || null,
      requested_by: ris.requestedBy || null, approved_by: ris.approvedBy || null,
      issued_by: ris.issuedBy || null, received_by: ris.receivedBy || null,
      approved_date: ris.approvedDate || null, issued_date: ris.issuedDate || null,
      verification_token: ris.verificationToken, verification_code: ris.verificationCode,
      document_version: 1, verification_status: "issued", property_flow: propertyFlow,
      status: "pending", verification_published_at: new Date().toISOString(),
      created_by: user?.id, created_by_name: userName,
    };
    try {
      if (propertyFlow === "supplies") risRecord = await createRisForm({ data: risPayload });
      else {
        const segments = validLines.flatMap((line) => {
          const item = acceptedStockItems.find((candidate: Item) => candidate.id === line.item_id);
          return selectedPriceLots(item, line).flatMap((lot) => {
            const ids = (line.propertyUnitIds || []).filter((id) => propertyUnits.some((unit) => unit.id === id && unit.iar_item_id === lot.id));
            return ids.length ? [{ item_id: line.item_id, quantity: ids.length, unit_cost: Number(lot.unit_cost),
              source_line_id: lot.id, property_unit_ids: ids, remarks: line.remarks || null }] : [];
          });
        });
        if (segments.reduce((sum, line) => sum + line.quantity, 0) !== validLines.reduce((sum, line) => sum + Number(line.quantity), 0))
          throw new Error("Select the IAR price lot for every physical property.");
        risRecord = await postPropertyRis({ data: { property_flow: propertyFlow, form: risPayload, segments } });
      }
    } catch (error) {
      if (isUniqueViolation(error as { code?: string; message?: string })) {
        const nextRisNo =
          (await reserveNextRisNumber(today)) || makeFormNumber("RIS", today);
        setRis({ ...ris, risNo: nextRisNo });
        setSaving(false);
        return toast.error(
          `RIS No. ${ris.risNo} already exists. I prepared ${nextRisNo}; try saving again.`,
        );
      }
      setSaving(false);
      return toast.error(errorMessage(error));
    }

    if (propertyFlow === "supplies") {
    const issuedLines: Array<Line & { item?: Item }> = [];

    for (const line of validLines) {
      const item =
        acceptedStockItems.find(
          (candidate: Item) => candidate.id === line.item_id,
        ) ?? items.find((candidate: Item) => candidate.id === line.item_id);
      try {
        const selectedLots = selectedPriceLots(item, line);
        const lotsToIssue = selectedLots.length ? selectedLots : item?.price_balances?.length ? [item.price_balances[0]] : [null];
        const isProperty = item?.inventory_classification !== "expendable_supply";
        let remainingQty = Number(line.quantity);
        for (const lot of lotsToIssue) {
          if (remainingQty <= 0) break;
          const unitIds = isProperty ? (line.propertyUnitIds || []).filter((id) =>
            propertyUnits.some((unit) => unit.id === id && unit.iar_item_id === lot?.id)) : [];
          const issuedQty = isProperty ? unitIds.length : lot ? Math.min(remainingQty, Number(lot.quantity) || 0) : remainingQty;
          if (issuedQty <= 0) continue;
          const tx = await createTransaction({ data: {
            item_id: line.item_id,
            type: "OUT",
            quantity: issuedQty,
            staff_id: user?.id,
            staff_name: userName,
            source_form_type: "RIS",
            property_flow: propertyFlow,
            source_form_id: risRecord.id,
            source_line_id: lot?.id || null,
            property_unit_ids: isProperty ? unitIds : null,
            remarks: [
            `RIS ${postedRisNo}`,
            `Fund Cluster: ${risFundCluster}`,
            `Office: ${ris.office}`,
            "Responsibility Center: 16 009 03 0001 07",
            ris.purpose ? `Purpose: ${ris.purpose}` : "",
            line.remarks,
          ]
            .filter(Boolean)
            .join(" | "),
          } });
          await createRisItem({ data: {
            ris_id: risRecord.id,
            property_flow: propertyFlow,
            item_id: line.item_id,
            quantity: issuedQty,
            unit_cost: Number(lot?.unit_cost ?? item?.acquisition_cost ?? 0),
            remarks: line.remarks || null,
            transaction_id: tx.id,
            property_unit_ids: isProperty ? unitIds : null,
          } });
          remainingQty -= issuedQty;
        }
        if (remainingQty > 0) throw new Error(`Selected price has only ${Number(line.quantity) - remainingQty} units available.`);
      } catch (error) {
        setSaving(false);
        return toast.error(errorMessage(error));
      }

      issuedLines.push({ ...line, item });
    }

    const accountabilityError = await createAccountabilityDocuments({
      risId: risRecord.id,
      risNo: postedRisNo,
      office: ris.office,
      custodian: ris.receivedBy || ris.requestedBy || userName,
      userId: user?.id,
      userName,
      lines: issuedLines,
    });

    if (accountabilityError) {
      setSaving(false);
      return toast.error(accountabilityError);
    }
    }

    await Promise.all([
      rememberPersonnel("ris_requested_by", ris.requestedBy),
      rememberPersonnel("ris_approved_by", ris.approvedBy),
      rememberPersonnel("ris_issued_by", ris.issuedBy),
      rememberPersonnel("ris_received_by", ris.receivedBy),
    ]);
    await queryClient.invalidateQueries({ queryKey: ["ris-forms", "semi-expendable"] });
    await queryClient.invalidateQueries({ queryKey: ["risForms", "history"] });
    const nextRisNo =
      (await getNextRisNumberFromHistory({ data: { date: today } })) || incrementRisNumber(postedRisNo, today);
    const nextVerification = createVerificationIdentity();
    setSaving(false);
    toast.success(`RIS issued. Next RIS No.: ${nextRisNo}`);
    setSavedRisId(risRecord.id);
    refreshFlow();
    setRis({
      ...ris,
      risNo: nextRisNo,
      office: "",
      physicalLocation: "",
      purpose: "",
      requestedDate: today,
      approvedDate: today,
      issuedDate: today,
      receivedDate: today,
      verificationToken: nextVerification.token,
      verificationCode: nextVerification.code,
      verificationStatus: "draft",
      approvalStatus: "pending",
      issuedAt: "",
    });
    setRisLines([blankLine()]);
    setRisValidationAttempted(false);
  }

  async function saveIcs() {
    setIcsValidationAttempted(true);
    if (!ics.icsNo.trim()) return toast.error("ICS number is required.");
    const validLines = icsLines.filter((line) => line.item_id && Number(line.quantity) > 0);
    if (propertyFlow === "semi-expendable" && validLines.some((line) =>
      (line.propertyUnitIds || []).length !== Number(line.quantity)))
      return toast.error("Load an issued RIS so each ICS line includes its physical property numbers.");
    if (validLines.length === 0) return toast.error("Add at least one item to the ICS.");
    if (validLines.length !== icsLines.length) {
      const startedButEmpty = icsLines.filter((line) => line.item_id || line.quantity.trim() || line.unitCost.trim());
      if (startedButEmpty.length > validLines.length) {
        return toast.error("Complete each started item row with an item and positive quantity.");
      }
    }
    setSaving(true);
    const savedIcsNo = ics.icsNo;
    try {
      const icsRecord = await createIcsForm({ data: {
        ics_no: ics.icsNo,
        ris_id: savedRisId || null,
        custodian_name: ics.custodianName || null,
        office: ics.office || null,
        created_by: user?.id,
        created_by_name: userName,
        property_flow: propertyFlow,
      } });
      for (const line of validLines) {
        await createIcsItem({ data: {
          ics_id: icsRecord.id,
          item_id: line.item_id,
          quantity: Number(line.quantity),
          unit_cost: Number(line.unitCost || 0),
          remarks: line.remarks || null,
          property_unit_ids: line.propertyUnitIds || null,
        } });
      }
    } catch (error) {
      setSaving(false);
      if (isUniqueViolation(error as { code?: string; message?: string })) {
        const nextIcsNo = await reserveNextIcsNumber(today) || incrementIcsNumber(savedIcsNo, today);
        setIcs((current) => ({ ...current, icsNo: nextIcsNo }));
        return toast.error(
          `ICS No. ${ics.icsNo} already exists. I prepared ${nextIcsNo}; try saving again.`,
        );
      }
      return toast.error(errorMessage(error));
    }
    setSaving(false);
    const nextIcsNo = await reserveNextIcsNumber(today) || incrementIcsNumber(savedIcsNo, today);
    setIcs((current) => ({ ...current, icsNo: nextIcsNo }));
    toast.success(`ICS ${savedIcsNo} saved. Next ICS No.: ${nextIcsNo}`);
    setIcsValidationAttempted(false);
    await refreshFlow();
  }

  async function resetActiveForm() {
    if (!window.confirm(`Clear the current ${activeStageLabel(tab)} input?`))
      return;
    if (tab === "iar") {
      setFormsFundCluster(FORM_DEFAULTS.fundCluster);
      setIar({
        iarNo: (await getNextIarNumberFromHistory({ data: { date: today } })) || makeFormNumber("IAR", today),
        entityName: FORM_DEFAULTS.entityName,
        fundCluster: FORM_DEFAULTS.fundCluster,
        supplier: "",
        poNoDate: "",
        requisitioningOffice: "",
        responsibilityCenter: FORM_DEFAULTS.responsibilityCenter,
        invoiceNo: "",
        iarDate: today,
        invoiceDate: today,
        dateInspected: today,
        dateReceived: today,
        inspectionOfficer: FORM_DEFAULTS.inspectionOfficer,
        acceptedBy: FORM_DEFAULTS.custodian,
        receiptDescription: "",
      });
      setIarLines(Array.from({ length: 4 }, blankLine));
    } else if (tab === "ris") {
      setLoadedRisId("");
      const verification = createVerificationIdentity();
      const nextRisNo =
        (await getNextRisNumberFromHistory({ data: { date: today } })) || makeFormNumber("RIS", today);
      setRis({
        risNo: nextRisNo,
        office: "",
        physicalLocation: "",
        purpose: "",
        requestedBy: FORM_DEFAULTS.requestedBy,
        approvedBy: FORM_DEFAULTS.approvedBy,
        issuedBy: FORM_DEFAULTS.issuedBy,
        receivedBy: FORM_DEFAULTS.receivedBy,
        requestedDesignation: FORM_DEFAULTS.requestedDesignation,
        approvedDesignation: FORM_DEFAULTS.approvedDesignation,
        issuedDesignation: FORM_DEFAULTS.issuedDesignation,
        receivedDesignation: FORM_DEFAULTS.receivedDesignation,
        requestedDate: today,
        approvedDate: today,
        issuedDate: today,
        receivedDate: today,
        verificationToken: verification.token,
        verificationCode: verification.code,
        verificationStatus: "draft",
        approvalStatus: "pending",
        issuedAt: "",
      });
      setRisLines([blankLine()]);
      setRisValidationAttempted(false);
    } else if (tab === "ics") {
      const nextIcsNo = await reserveNextIcsNumber(today) || incrementIcsNumber(ics.icsNo, today);
      setIcs({
        icsNo: nextIcsNo,
        risNo: "",
        office: FORM_DEFAULTS.issuedBy,
        custodianName: FORM_DEFAULTS.custodian,
        receivedFrom: FORM_DEFAULTS.custodian,
        receivedFromDesignation: "Sr. TESDS / Supply Officer",
        receivedBy: FORM_DEFAULTS.receivedBy,
        receivedByDesignation: FORM_DEFAULTS.receivedDesignation,
        receiveDate: today,
      });
      setIcsLines(Array.from({ length: 3 }, (_, i) => ({
        id: createId(),
        item_id: i === 0 && selectedItemId ? selectedItemId : "",
        quantity: "",
        unitCost: i === 0 && selectedItem?.acquisition_cost ? String(Number(selectedItem.acquisition_cost)) : "",
        remarks: "",
        productDescription: i === 0 ? selectedItem?.description || "" : "",
      })));
      setIcsValidationAttempted(false);
    }
  }

  function printActiveForm() {
    const paper = document.querySelector(".flow-paper");
    if (!paper) return toast.error("No form preview available to print.");

    document.querySelector(".forms-print-root")?.remove();
    const printRoot = document.createElement("div");
    printRoot.className = "forms-print-root";
    const printPaper = paper.cloneNode(true) as HTMLElement;
    normalizePrintControls(printPaper);
    printRoot.appendChild(printPaper);
    document.body.appendChild(printRoot);
    document.body.classList.add("printing-form");

    const cleanupPrint = () => {
      document.body.classList.remove("printing-form");
      printRoot.remove();
      window.removeEventListener("afterprint", cleanupPrint);
    };

    window.addEventListener("afterprint", cleanupPrint);
    window.print();
    window.setTimeout(cleanupPrint, 1000);
  }

  return (
    <div>
      <PageHeader
        title="Forms Flow"
        subtitle="Manage forms by inventory and property classification"
      />

      <div className="space-y-4 p-4 sm:p-6 lg:p-8">
        <PropertyFlowSwitcher
          active={propertyFlow}
          onChange={(nextFlow) => {
            setPropertyFlow(nextFlow);
            setTab("iar");
            setSelectedItemId("");
          }}
        />

        {propertyFlow === "supplies" ? (
          <WorkflowStepper active={tab} onChange={setTab} permittedForms={effectivePermittedForms} canWrite={hasAnyWrite} />
        ) : (
          <FoundationStepper
            propertyFlow={propertyFlow}
            active={tab}
            onChange={setTab}
            permittedForms={effectivePermittedForms}
            canWrite={hasAnyWrite}
          />
        )}

        <div
          className={`flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between ${
            viewMode === "split"
              ? "xl:grid xl:grid-cols-[minmax(430px,0.85fr)_minmax(560px,1.15fr)] xl:items-center xl:gap-4"
              : ""
          }`}
        >
          <div className="grid h-10 grid-cols-2 overflow-hidden rounded-md border border-border bg-card p-1 sm:inline-flex xl:col-start-1 xl:row-start-1 xl:justify-self-start">
            {[
              { value: "preview", label: "Form Preview", icon: FileText },
              { value: "split", label: "Split View", icon: LayoutPanelLeft },
            ].map((option) => {
              const Icon = option.icon;
              return (
                <button
                  key={option.value}
                  onClick={() => setViewMode(option.value as ViewMode)}
                  className={`flex h-full items-center justify-center gap-2 rounded px-3 text-sm font-medium ${
                    viewMode === option.value
                      ? "bg-primary text-primary-foreground"
                      : "text-muted-foreground hover:bg-accent hover:text-accent-foreground"
                  }`}
                >
                  <Icon className="h-4 w-4" />
                  {option.label}
                </button>
              );
            })}
          </div>

          <div className="flex flex-1 flex-wrap items-center justify-center gap-2 lg:justify-between xl:col-start-2 xl:row-start-1">
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={printActiveForm}
                className="flow-header-btn h-10"
              >
                <Printer className="h-4 w-4" /> Print Form
              </button>
              <button
                type="button"
                onClick={resetActiveForm}
                disabled={
                  tab === "stock-card" ||
                  tab === "rsmi" ||
                  tab === "rpci" ||
                  tab === "rspi" ||
                  tab === "regspi" ||
                  isPpeDocumentTab(tab)
                }
                className="flow-header-btn h-10"
              >
                <X className="h-4 w-4" /> Cancel
              </button>
            </div>

            <div className="grid h-10 grid-cols-2 overflow-hidden rounded-md border border-border bg-card p-1 sm:inline-flex">
              {(["portrait", "landscape"] as Orientation[]).map((option) => (
                <button
                  key={option}
                  onClick={() => setOrientation(option)}
                  className={`h-full rounded px-3 text-sm font-medium capitalize ${
                    orientation === option
                      ? "bg-primary text-primary-foreground"
                      : "text-muted-foreground hover:bg-accent hover:text-accent-foreground"
                  }`}
                >
                  {option}
                </button>
              ))}
            </div>
            <div className="inline-flex h-10 items-center gap-1 rounded-md border border-border bg-card p-1">
              <button
                className="flow-icon h-full aspect-square"
                title="Zoom out"
                onClick={() =>
                  setZoom(Math.max(0.6, Number((zoom - 0.1).toFixed(1))))
                }
              >
                <ZoomOut className="h-4 w-4" />
              </button>
              <span className="w-12 text-center text-sm font-semibold tabular-nums">
                {Math.round(zoom * 100)}%
              </span>
              <button
                className="flow-icon h-full aspect-square"
                title="Zoom in"
                onClick={() =>
                  setZoom(Math.min(1.4, Number((zoom + 0.1).toFixed(1))))
                }
              >
                <ZoomIn className="h-4 w-4" />
              </button>
              <button
                className="h-full rounded px-2 text-sm font-semibold text-muted-foreground hover:bg-accent"
                onClick={() => setZoom(1)}
              >
                Reset
              </button>
            </div>
          </div>
        </div>

        <div
          className={
            viewMode === "split"
              ? "space-y-4"
              : "grid gap-4 xl:grid-cols-[minmax(0,1040px)_minmax(380px,1fr)] xl:items-start"
          }
        >
          <main className="min-w-0">
            {activeFormKey && !accessLoaded && !developerMode ? <div className="rounded-lg border border-border bg-card p-8 text-sm text-muted-foreground">Checking form access…</div>
              : activeFormKey && !effectivePermittedForms.includes(activeFormKey) ? <div className="rounded-lg border border-border bg-card p-8 text-sm text-muted-foreground">No forms assigned to this role in this section.</div>
              : <>
            {isPpeDocumentTab(tab) && (propertyFlow === "ppe" || (propertyFlow === "semi-expendable" && ["splc", "itr", "iirup", "rlsddp", "rrpe", "rpcsp"].includes(tab))) ? (
              <PpeDocumentFlow
                key={tab}
                type={tab}
                propertyFlow={propertyFlow}
                orientation={orientation}
                zoom={zoom}
                items={items}
                propertyUnits={propertyUnits}
                movements={transactions}
                iarForms={iarForms}
                fundClusterOptions={iarFundClusterOptions.length ? iarFundClusterOptions : undefined}
                documents={ppeDocuments}
                parForms={ppeParForms}
                canWrite={canWrite}
                userId={user?.id}
                userName={userName}
                onRefresh={() => {
                  void refetchPpeDocuments();
                  void refetchPpeParForms();
                  void refetchPropertyUnits();
                  void refreshFlow();
                }}
              />
            ) : viewMode === "split" && tab === "rsmi" ? (
              <div className="flex flex-col gap-4">
                <EntryPanel
                  tab={tab}
                  inventoryItems={pickerItems}
                  risItems={acceptedStockItems}
                  stockCardItems={stockCardItems}
                  canWrite={canWrite}
                  savedRisLoaded={false}
                  saving={saving}
                  iar={iar}
                  setIar={setIarAndFundCluster}
                  iarLines={iarLines}
                  setIarLines={setIarLines}
                  ris={ris}
                  setRis={setRis}
                  risLines={risLines}
                  setRisLines={setRisLines}
                  selectedItemId={selectedItemId}
                  setSelectedItemId={setSelectedItemId}
                  reportMonth={reportMonth}
                  setReportMonth={setReportMonth}
                  rpciStartDate={rpciStartDate}
                  setRpciStartDate={setRpciStartDate}
                  rpciEndDate={rpciEndDate}
                  setRpciEndDate={setRpciEndDate}
                  rsmiFundCluster={rsmiFundCluster}
                  setRsmiFundCluster={setFormsFundCluster}
                  rsmiFundClusterOptions={iarFundClusterOptions.length ? iarFundClusterOptions : undefined}
                  onClearIar={() => {
                    setIar((current) => ({ ...current, supplier: "" }));
                    setIarLines(Array.from({ length: 4 }, blankLine));
                    setIarValidationAttempted(false);
                  }}
                  onSaveIar={saveIar}
                  onSaveRis={saveRis}
                  risValidationAttempted={risValidationAttempted}
                  iarValidationAttempted={iarValidationAttempted}
                  risRemarksByItem={risRemarksByItem}
                  personnelOptions={personnelOptions}
                  ics={ics}
                  setIcs={setIcs}
                  icsLines={icsLines}
                  setIcsLines={setIcsLines}
                  icsFundCluster={icsFundCluster}
                  setIcsFundCluster={setFormsFundCluster}
                  icsValidationAttempted={icsValidationAttempted}
                  setIcsValidationAttempted={setIcsValidationAttempted}
                  saveIcs={saveIcs}
                  today={today}
                  propertyFlow={propertyFlow}
                  risDropdownOpen={risDropdownOpen}
                  setRisDropdownOpen={setRisDropdownOpen}
                  risOptions={risOptions}
                  handleRisSelect={handleRisSelect}
                  isFetchingSemiExRis={isFetchingSemiExRis}
                  refetchSemiExRis={refetchSemiExRis}
                />
                <div ref={formPreviewRef} className="scroll-mt-4">
                  <PaperPreview
                    tab={tab}
                    orientation={orientation}
                    zoom={zoom}
                    editable
                    inventoryItems={pickerItems}
                    risItems={acceptedStockItems}
                    stockCardItems={stockCardItems}
                    iar={iar}
                    setIar={setIarAndFundCluster}
                    iarLines={iarLines}
                    setIarLines={setIarLines}
                    ris={ris}
                    setRis={setRis}
                    risLines={risLines}
                    setRisLines={setRisLines}
                    selectedItem={selectedItem}
                    stockCardFundCluster={stockCardFundCluster}
                    setStockCardFundCluster={setFormsFundCluster}
                    risFundCluster={risFundCluster}
                    setRisFundCluster={setRisFundCluster}
                    selectedItemId={selectedItemId}
                    setSelectedItemId={setSelectedItemId}
                    stockRows={stockRows}
                    reportMonth={reportMonth}
                    setReportMonth={setReportMonth}
                    rsmiRows={rsmiRows}
                    semiExRows={semiExRows}
                    rpciStartDate={rpciStartDate}
                    setRpciStartDate={setRpciStartDate}
                    rpciEndDate={rpciEndDate}
                    setRpciEndDate={setRpciEndDate}
                    rsmiFundCluster={rsmiFundCluster}
                    setRsmiFundCluster={setFormsFundCluster}
                    rsmiFundClusterOptions={iarFundClusterOptions.length ? iarFundClusterOptions : undefined}
                    rpciFundCluster={rpciFundCluster}
                    setRpciFundCluster={setFormsFundCluster}
                    rpciRows={rpciRows}
                    rpciEntries={rpciEntries}
                    setRpciEntries={setRpciEntries}
                    personnelOptions={personnelOptions}
                    ics={ics}
                    setIcs={setIcs}
                    icsLines={icsLines}
                    setIcsLines={setIcsLines}
                    icsFundCluster={icsFundCluster}
                    setIcsFundCluster={setFormsFundCluster}
                    today={today}
                    propertyFlow={propertyFlow}
                  />
                </div>
              </div>
            ) : (
              <div
                className={
                  viewMode === "split"
                    ? "grid gap-4 xl:grid-cols-[minmax(430px,0.85fr)_minmax(560px,1.15fr)]"
                    : ""
                }
              >
                {viewMode === "split" && (
                  <EntryPanel
                    tab={tab}
                    inventoryItems={pickerItems}
                    risItems={acceptedStockItems}
                    stockCardItems={stockCardItems}
                    canWrite={canWrite && !(tab === "ris" && Boolean(loadedRisId))}
                    savedRisLoaded={tab === "ris" && Boolean(loadedRisId)}
                    saving={saving}
                    iar={iar}
                    setIar={setIarAndFundCluster}
                    iarLines={iarLines}
                    setIarLines={setIarLines}
                    ris={ris}
                    setRis={setRis}
                    risLines={risLines}
                    setRisLines={setRisLines}
                    selectedItemId={selectedItemId}
                    setSelectedItemId={setSelectedItemId}
                    reportMonth={reportMonth}
                    setReportMonth={setReportMonth}
                    rpciStartDate={rpciStartDate}
                    setRpciStartDate={setRpciStartDate}
                    rpciEndDate={rpciEndDate}
                    setRpciEndDate={setRpciEndDate}
                    rsmiFundCluster={rsmiFundCluster}
                    setRsmiFundCluster={setFormsFundCluster}
                    rsmiFundClusterOptions={iarFundClusterOptions.length ? iarFundClusterOptions : undefined}
                    onClearIar={() => {
                      setIar((current) => ({ ...current, supplier: "" }));
                      setIarLines(Array.from({ length: 4 }, blankLine));
                      setIarValidationAttempted(false);
                    }}
                    onSaveIar={saveIar}
                    onSaveRis={saveRis}
                    risValidationAttempted={risValidationAttempted}
                    iarValidationAttempted={iarValidationAttempted}
                    risRemarksByItem={risRemarksByItem}
                    personnelOptions={personnelOptions}
                    ics={ics}
                    setIcs={setIcs}
                    icsLines={icsLines}
                    setIcsLines={setIcsLines}
                    icsFundCluster={icsFundCluster}
                    setIcsFundCluster={setFormsFundCluster}
                    icsValidationAttempted={icsValidationAttempted}
                    setIcsValidationAttempted={setIcsValidationAttempted}
                    saveIcs={saveIcs}
                    today={today}
                    propertyFlow={propertyFlow}
                    risDropdownOpen={risDropdownOpen}
                    setRisDropdownOpen={setRisDropdownOpen}
                    risOptions={risOptions}
                    handleRisSelect={handleRisSelect}
                    isFetchingSemiExRis={isFetchingSemiExRis}
                    refetchSemiExRis={refetchSemiExRis}
                  />
                )}

                <div ref={formPreviewRef} className="scroll-mt-4">
                  <PaperPreview
                    tab={tab}
                    orientation={orientation}
                    zoom={zoom}
                    editable
                    inventoryItems={pickerItems}
                    risItems={acceptedStockItems}
                    stockCardItems={stockCardItems}
                    iar={iar}
                    setIar={setIarAndFundCluster}
                    iarLines={iarLines}
                    setIarLines={setIarLines}
                    ris={ris}
                    setRis={setRis}
                    risLines={risLines}
                    setRisLines={setRisLines}
                    selectedItem={selectedItem}
                    stockCardFundCluster={stockCardFundCluster}
                    setStockCardFundCluster={setFormsFundCluster}
                    risFundCluster={risFundCluster}
                    setRisFundCluster={setRisFundCluster}
                    selectedItemId={selectedItemId}
                    setSelectedItemId={setSelectedItemId}
                    stockRows={stockRows}
                    reportMonth={reportMonth}
                    setReportMonth={setReportMonth}
                    rsmiRows={rsmiRows}
                    semiExRows={semiExRows}
                    rpciStartDate={rpciStartDate}
                    setRpciStartDate={setRpciStartDate}
                    rpciEndDate={rpciEndDate}
                    setRpciEndDate={setRpciEndDate}
                    rsmiFundCluster={rsmiFundCluster}
                    setRsmiFundCluster={setFormsFundCluster}
                    rsmiFundClusterOptions={iarFundClusterOptions.length ? iarFundClusterOptions : undefined}
                    rpciFundCluster={rpciFundCluster}
                    setRpciFundCluster={setFormsFundCluster}
                    rpciRows={rpciRows}
                    rpciEntries={rpciEntries}
                    setRpciEntries={setRpciEntries}
                    personnelOptions={personnelOptions}
                    ics={ics}
                    setIcs={setIcs}
                    icsLines={icsLines}
                    setIcsLines={setIcsLines}
                    icsFundCluster={icsFundCluster}
                    setIcsFundCluster={setFormsFundCluster}
                    today={today}
                    propertyFlow={propertyFlow}
                  />
                </div>
              </div>
            )}
              </>}
          </main>

          <FlowSupportPanel
            placement={viewMode === "split" ? "bottom" : "side"}
            stats={flowStats}
            inventoryItems={flowItems}
            iarReceiptItems={iarReceiptItems}
            isLoadingIarReceiptItems={isLoadingIarReceiptItems}
            iarReceiptItemsError={iarReceiptItemsError ? errorMessage(iarReceiptItemsError) : undefined}
            risFormRecords={risFormRecords}
            isLoadingRisFormRecords={isLoadingRisFormRecords}
            risFormRecordsError={risFormRecordsError ? errorMessage(risFormRecordsError) : undefined}
            reportMonth={reportMonth}
            onSelectIarReceipt={loadIarReceipt}
            loadingIarReceiptId={loadingIarReceiptId}
            onSelectRisIssue={loadRisIssue}
            loadingRisIssueId={loadingRisIssueId}
            onBackup={createFormsFlowBackup}
            canBackup={isAdmin}
          />
        </div>
      </div>
      <style>{flowStyles}</style>
    </div>
  );
}

const PROPERTY_FLOWS: {
  value: PropertyFlow;
  label: string;
  shortLabel: string;
  detail: string;
  icon: any;
}[] = [
  {
    value: "supplies",
    label: "Supplies & Materials",
    shortLabel: "Supplies",
    detail: "Consumable and expendable inventory",
    icon: Boxes,
  },
  {
    value: "semi-expendable",
    label: "Semi-Expendable Property",
    shortLabel: "Semi-Expendable",
    detail: "Property below the PPE capitalization threshold",
    icon: PackageCheck,
  },
  {
    value: "ppe",
    label: "Property, Plant & Equipment",
    shortLabel: "PPE",
    detail: "Capitalized property and equipment",
    icon: Building2,
  },
];

function PropertyFlowSwitcher({
  active,
  onChange,
}: {
  active: PropertyFlow;
  onChange: (flow: PropertyFlow) => void;
}) {
  return (
    <section className="rounded-xl border border-border bg-card p-2 shadow-sm">
      <div className="grid gap-2 lg:grid-cols-3">
        {PROPERTY_FLOWS.map((flow) => {
          const Icon = flow.icon;
          const isActive = active === flow.value;
          return (
            <button
              key={flow.value}
              type="button"
              onClick={() => onChange(flow.value)}
              aria-pressed={isActive}
              className={`flex items-center gap-3 rounded-lg border px-4 py-3 text-left transition-colors ${
                isActive
                  ? "border-primary bg-primary text-primary-foreground shadow-sm"
                  : "border-transparent hover:border-border hover:bg-accent"
              }`}
            >
              <span
                className={`grid h-10 w-10 shrink-0 place-items-center rounded-lg ${
                  isActive ? "bg-white/15" : "bg-muted text-foreground"
                }`}
              >
                <Icon className="h-5 w-5" />
              </span>
              <span className="min-w-0">
                <span className="block text-sm font-semibold sm:hidden">
                  {flow.shortLabel}
                </span>
                <span className="hidden text-sm font-semibold sm:block">
                  {flow.label}
                </span>
                <span
                  className={`mt-0.5 block truncate text-xs ${
                    isActive
                      ? "text-primary-foreground/75"
                      : "text-muted-foreground"
                  }`}
                >
                  {flow.detail}
                </span>
              </span>
            </button>
          );
        })}
      </div>
    </section>
  );
}

const TAB_ICONS: Record<string, any> = {
  iar: PackageCheck,
  "stock-card": FileSpreadsheet,
  splc: FileSpreadsheet,
  ris: Send,
  ics: FileCheck2,
  itr: Send,
  rspi: FileSpreadsheet,
  regspi: FileSpreadsheet,
  iirup: FileText,
  rlsddp: FileText,
  rrpe: FileCheck2,
  rpcsp: FileSpreadsheet,
  "ppe-ledger": FileSpreadsheet,
  par: FileCheck2,
  ptr: Send,
  rpcppe: FileSpreadsheet,
};

const TAB_DETAILS: Record<string, string> = {
  iar: "Inspection and acceptance",
  "stock-card": "Property card",
  splc: "Semi-expendable property ledger card",
  ris: "Property issuance request",
  ics: "Inventory Custodian Slip",
  itr: "Inventory Transfer Report",
  rspi: "Registry of Semi-Expendable Property Issued",
  regspi: "Registry of Semi-Expendable Property",
  iirup: "Unserviceable property report",
  rlsddp: "Lost/damaged property report",
  rrpe: "Return/receipt of property",
  rpcsp: "Physical count of semi-expendable property",
  "ppe-ledger": "PPE ledger card",
  par: "Property acknowledgment receipt",
  ptr: "Property transfer report",
  rpcppe: "Physical count report",
};

const FORM_KEY_BY_TAB: Record<string, string> = {
  "supplies_iar": "iar",
  "supplies_stock_card": "stock-card",
  "supplies_ris": "ris",
  "supplies_rsmi": "rsmi",
  "supplies_rpci": "rpci",
  "semi_iar": "iar",
  "semi_splc": "splc",
  "semi_spc": "stock-card",
  "semi_ris": "ris",
  "semi_ics": "ics",
  "semi_itr": "itr",
  "semi_rspi": "rspi",
  "semi_regspi": "regspi",
  "semi_iirup": "iirup",
  "semi_rlsddp": "rlsddp",
  "semi_rrpe": "rrpe",
  "semi_rpcsp": "rpcsp",
  "ppe_iar": "iar",
  "ppe_ppelc": "ppe-ledger",
  "ppe_pc": "stock-card",
  "ppe_ris": "ris",
  "ppe_par": "par",
  "ppe_ptr": "ptr",
  "ppe_rpcppe": "rpcppe",
  "ppe_iirup": "iirup",
  "ppe_rlsddp": "rlsddp",
  "ppe_rrpe": "rrpe",
};

function FoundationStepper({
  propertyFlow,
  active,
  onChange,
  permittedForms,
  canWrite,
}: {
  propertyFlow: Exclude<PropertyFlow, "supplies">;
  active: FlowTab;
  onChange: (tab: FlowTab) => void;
  permittedForms: string[];
  canWrite: boolean;
}) {
  const isSemiExpendable = propertyFlow === "semi-expendable";
  const title = isSemiExpendable
    ? "Semi-Expendable Property"
    : "Property, Plant & Equipment";
  const section = isSemiExpendable ? "Semi-Expendable Property" : "PPE";
  const stageDefs = FORM_DEFINITIONS.filter((def) => def.section === section).sort((a, b) => a.sortOrder - b.sortOrder);

  interface StageDef {
    label: string;
    detail: string;
    tab: FlowTab | undefined;
    icon: any;
  }

  const stages: StageDef[] = stageDefs.map((def): StageDef => {
    const tab = FORM_KEY_BY_TAB[def.formKey] as FlowTab | undefined;
    return {
      label: def.label,
      detail: TAB_DETAILS[tab ?? ""] ?? "",
      tab,
      icon: TAB_ICONS[tab ?? ""],
    };
  });
  // Reverse lookup: tab -> form key, scoped to the current property flow.
  const formKeys: Partial<Record<FlowTab, string>> = {};
  for (const def of stageDefs) {
    const tab = FORM_KEY_BY_TAB[def.formKey];
    if (tab) formKeys[tab as FlowTab] = def.formKey;
  }
  const visibleStages = stages.filter((stage) => {
    if (!stage.tab) return canWrite;
    const key = formKeys[stage.tab];
    // Staff/admin (canWrite) can always open a stage; otherwise the form key
    // must be in the user's permitted form set.
    return key ? permittedForms.includes(key) : canWrite;
  });

  return (
    <section className="rounded-xl border border-border bg-card p-2 shadow-sm">
      <div className={`grid gap-2 ${propertyFlow === "ppe" ? "md:grid-cols-5 xl:grid-cols-10" : "lg:grid-cols-6"}`}>
        {visibleStages.map((stage) => {
          const Icon = stage.icon;
          const isActive = stage.tab === active;
          const enabled = Boolean(stage.tab);
          return (
            <button
              key={stage.label}
              type="button"
              disabled={!enabled}
              onClick={() => stage.tab && onChange(stage.tab)}
              className={`flex min-w-0 items-center gap-3 rounded-md px-3 py-3 text-left ${
                isActive
                  ? "bg-primary text-primary-foreground shadow-sm"
                  : "hover:bg-accent"
              }`}
            >
              {Icon && (
                <span
                  className={`grid h-8 w-8 shrink-0 place-items-center rounded-md ${
                    isActive ? "bg-white/15" : "bg-muted text-foreground"
                  }`}
                >
                  <Icon className="h-4 w-4" />
                </span>
              )}
              <span className="min-w-0">
                <span className="block text-sm font-semibold">{stage.label}</span>
              </span>
            </button>
          );
        })}
      </div>
    </section>
  );
}

function WorkflowStepper({
  active,
  onChange,
  permittedForms,
  canWrite,
}: {
  active: FlowTab;
  onChange: (tab: FlowTab) => void;
  permittedForms: string[];
  canWrite: boolean;
}) {
  const steps: { value: FlowTab; label: string; detail: string; icon: any }[] =
    [
      {
        value: "iar",
        label: "IAR",
        detail: "Acceptance report",
        icon: PackageCheck,
      },
      {
        value: "stock-card",
        label: "Stock Card",
        detail: "Item ledger",
        icon: FileSpreadsheet,
      },
      { value: "ris", label: "RIS", detail: "Issue slip", icon: Send },
      {
        value: "rsmi",
        label: "RSMI",
        detail: "Monthly report",
        icon: FileCheck2,
      },
      {
        value: "rpci",
        label: "RPCI",
        detail: "Annual physical count",
        icon: FileSpreadsheet,
      },
    ];

  return (
    <div className="grid gap-2 rounded-lg border border-border bg-card p-2 md:grid-cols-5">
      {steps.filter((step) => {
        const key = ({ iar: "supplies_iar", "stock-card": "supplies_stock_card", ris: "supplies_ris", rsmi: "supplies_rsmi", rpci: "supplies_rpci" } as Partial<Record<FlowTab, string>>)[step.value];
        return key ? permittedForms.includes(key) : canWrite;
      }).map((step) => {
        const Icon = step.icon;
        const isActive = active === step.value;
        return (
          <button
            key={step.value}
            onClick={() => onChange(step.value)}
            className={`flex min-w-0 items-center gap-3 rounded-md px-3 py-3 text-left ${
              isActive
                ? "bg-primary text-primary-foreground"
                : "hover:bg-accent"
            }`}
          >
            <span
              className={`grid h-8 w-8 shrink-0 place-items-center rounded-md ${isActive ? "bg-white/15" : "bg-muted"}`}
            >
              <Icon className="h-4 w-4" />
            </span>
            <span className="min-w-0">
              <span className="block text-sm font-semibold">{step.label}</span>
            </span>
          </button>
        );
      })}
    </div>
  );
}

function EntryPanel({
  tab,
  inventoryItems,
  risItems,
  stockCardItems,
  canWrite,
  savedRisLoaded,
  saving,
  iar,
  setIar,
  iarLines,
  setIarLines,
  ris,
  setRis,
  risLines,
  setRisLines,
  selectedItemId,
  setSelectedItemId,
  reportMonth,
  setReportMonth,
  rpciStartDate,
  setRpciStartDate,
  rpciEndDate,
  setRpciEndDate,
  rsmiFundCluster,
  setRsmiFundCluster,
  rsmiFundClusterOptions,
  onClearIar,
  onSaveIar,
  onSaveRis,
  risValidationAttempted,
  iarValidationAttempted,
  risRemarksByItem,
  personnelOptions,
  ics,
  setIcs,
  icsLines,
  setIcsLines,
  icsFundCluster,
  setIcsFundCluster,
  icsValidationAttempted,
  setIcsValidationAttempted,
  saveIcs,
  today,
  propertyFlow,
  risDropdownOpen,
  setRisDropdownOpen,
  risOptions,
  handleRisSelect,
  isFetchingSemiExRis,
  refetchSemiExRis,
}: {
  tab: FlowTab;
  inventoryItems: Item[];
  risItems: Item[];
  stockCardItems: Item[];
  canWrite: boolean;
  savedRisLoaded: boolean;
  saving: boolean;
  iar: IarState;
  setIar: (state: IarState) => void;
  iarLines: Line[];
  setIarLines: (lines: Line[]) => void;
  ris: RisState;
  setRis: (state: RisState) => void;
  risDropdownOpen: boolean;
  setRisDropdownOpen: (open: boolean) => void;
  risOptions: Array<{ id: string; risNo: string }>;
  handleRisSelect: (risNo: string, risId: string) => void;
  isFetchingSemiExRis: boolean;
  refetchSemiExRis: () => Promise<unknown>;
  risLines: Line[];
  setRisLines: (lines: Line[]) => void;
  ics: IcsState;
  setIcs: React.Dispatch<React.SetStateAction<IcsState>>;
  icsLines: Line[];
  setIcsLines: (lines: Line[]) => void;
  icsFundCluster: string;
  setIcsFundCluster: (value: string) => void;
  selectedItemId: string;
  setSelectedItemId: (id: string) => void;
  reportMonth: string;
  setReportMonth: (month: string) => void;
  rpciStartDate: string;
  setRpciStartDate: (date: string) => void;
  rpciEndDate: string;
  setRpciEndDate: (date: string) => void;
  rsmiFundCluster: string;
  setRsmiFundCluster: (value: string) => void;
  rsmiFundClusterOptions?: readonly string[];
  onClearIar: () => void;
  onSaveIar: () => void;
  onSaveRis: () => void;
  risValidationAttempted: boolean;
  iarValidationAttempted: boolean;
  icsValidationAttempted: boolean;
  setIcsValidationAttempted: (value: boolean) => void;
  risRemarksByItem: Record<string, string>;
  personnelOptions: Partial<Record<PersonnelRole, string[]>>;
  saveIcs: () => void;
  today: string;
  propertyFlow: PropertyFlow;
}) {
  if (tab === "iar") {
    return (
      <section className="rounded-lg border border-border bg-card p-4">
        <FlowOptionsRow
          title="IAR Input"
          subtitle="Accepted deliveries become Stock Card receipt entries."
          options={
            <div className="flow-options-form-inner">
              <FlowField label="IAR No.">
                <input
                  className="flow-input"
                  placeholder="e.g. IAR-2026-07-10-143005123"
                  value={iar.iarNo}
                  onChange={(e) => setIar({ ...iar, iarNo: e.target.value })}
                />
              </FlowField>
              <FlowField label="Supplier">
                <input
                  className={`flow-input ${iarValidationAttempted && !iar.supplier.trim() ? "border-red-500 ring-1 ring-red-500 focus:border-red-500 focus:ring-red-500" : ""}`}
                  placeholder="e.g. Davao Citihardware Inc."
                  value={iar.supplier}
                  required
                  aria-invalid={Boolean(iarValidationAttempted && !iar.supplier.trim())}
                  onChange={(e) => setIar({ ...iar, supplier: e.target.value })}
                />
              </FlowField>
              <FlowField label="Invoice / DR No.">
                <input
                  className={`flow-input ${iarValidationAttempted && !iar.invoiceNo.trim() ? "border-red-500 ring-1 ring-red-500 focus:border-red-500 focus:ring-red-500" : ""}`}
                  placeholder="e.g. 250876 / DR-0001"
                  value={iar.invoiceNo}
                  required
                  aria-invalid={Boolean(iarValidationAttempted && !iar.invoiceNo.trim())}
                  onChange={(e) => setIar({ ...iar, invoiceNo: e.target.value })}
                />
              </FlowField>
              <FlowField label="Accepted By">
                <PersonnelInput
                  className="flow-input"
                  placeholder={FORM_DEFAULTS.custodian}
                  value={iar.acceptedBy}
                  options={personnelOptions.iar_accepted_by}
                  onChange={(value) => setIar({ ...iar, acceptedBy: value })}
                />
              </FlowField>
            </div>
          }
        />
        <LineEditor
          items={inventoryItems}
          lines={iarLines}
          onLines={setIarLines}
          showCost
          showProductDescription
          allowAddItem={canWrite}
          propertyFlow={propertyFlow}
        />
        <FlowActions>
          <button
            type="button"
            disabled={saving}
            onClick={onClearIar}
            className="flow-header-btn"
          >
            Clear
          </button>
          <button
            disabled={!canWrite || saving}
            onClick={onSaveIar}
            className="flow-primary"
          >
            <Save className="h-4 w-4" /> {saving ? "Posting..." : "Post IAR"}
          </button>
        </FlowActions>
      </section>
    );
  }

  if (tab === "ris") {
    return (
      <section className="rounded-lg border border-border bg-card p-4">
        <FlowOptionsRow
          title="RIS Input"
          subtitle={savedRisLoaded
            ? "Saved RIS loaded for review. Use Cancel to start a new form."
            : "Issued items become Stock Card issue entries and RSMI rows."}
          options={
            <div className="flow-options-form-inner">
            <FlowField label="RIS No.">
              <input
                className={`flow-input ${risValidationAttempted && !ris.risNo.trim() ? "border-red-500 ring-1 ring-red-500 focus:border-red-500 focus:ring-red-500" : ""}`}
                placeholder="e.g. RIS-2026-07-10-143005123"
                value={ris.risNo}
                required
                aria-invalid={risValidationAttempted && !ris.risNo.trim()}
                onChange={(e) => setRis({ ...ris, risNo: e.target.value })}
              />
            </FlowField>
            <FlowField label="Requesting Office">
              <input
                className={`flow-input ${risValidationAttempted && !ris.office.trim() ? "border-red-500 ring-1 ring-red-500 focus:border-red-500 focus:ring-red-500" : ""}`}
                placeholder="e.g. Training and Assessment"
                value={ris.office}
                required
                aria-invalid={risValidationAttempted && !ris.office.trim()}
                onChange={(e) => setRis({ ...ris, office: e.target.value })}
              />
            </FlowField>
            {propertyFlow !== "supplies" && <FlowField label="Physical location / room">
              <input className="flow-input" placeholder="e.g. Accounting Office, Room 203"
                value={ris.physicalLocation} onChange={(event) => setRis({ ...ris, physicalLocation: event.target.value })} />
            </FlowField>}
            <FlowField label="Requested By">
              <PersonnelInput
                className="flow-input"
                placeholder={FORM_DEFAULTS.requestedBy}
                value={ris.requestedBy}
                options={personnelOptions.ris_requested_by}
                required
                invalid={risValidationAttempted && !ris.requestedBy.trim()}
                onChange={(value) => setRis({ ...ris, requestedBy: value })}
              />
            </FlowField>
            <FlowField label="Purpose">
              <input
                className={`flow-input ${risValidationAttempted && !ris.purpose.trim() ? "border-red-500 ring-1 ring-red-500 focus:border-red-500 focus:ring-red-500" : ""}`}
                placeholder="e.g. For official supplies and maintenance"
                value={ris.purpose}
                required
                aria-invalid={risValidationAttempted && !ris.purpose.trim()}
                onChange={(e) => setRis({ ...ris, purpose: e.target.value })}
              />
            </FlowField>
            <FlowField label="Approved By">
              <PersonnelInput
                className="flow-input"
                placeholder={FORM_DEFAULTS.approvedBy}
                value={ris.approvedBy}
                options={personnelOptions.ris_approved_by}
                required
                invalid={risValidationAttempted && !ris.approvedBy.trim()}
                onChange={(value) => setRis({ ...ris, approvedBy: value })}
              />
            </FlowField>
            <FlowField label="Issued By">
              <PersonnelInput
                className="flow-input"
                placeholder={FORM_DEFAULTS.issuedBy}
                value={ris.issuedBy}
                options={personnelOptions.ris_issued_by}
                required
                invalid={risValidationAttempted && !ris.issuedBy.trim()}
                onChange={(value) => setRis({ ...ris, issuedBy: value })}
              />
            </FlowField>
            <FlowField label="Received By">
              <PersonnelInput
                className="flow-input"
                placeholder={FORM_DEFAULTS.receivedBy}
                value={ris.receivedBy}
                options={personnelOptions.ris_received_by}
                required
                invalid={risValidationAttempted && !ris.receivedBy.trim()}
                onChange={(value) => setRis({ ...ris, receivedBy: value })}
              />
            </FlowField>
          </div>
          }
        />
        <LineEditor
          items={risItems}
          lines={risLines}
          onLines={setRisLines}
          checkStock
          propertyFlow={propertyFlow}
          remarksByItem={risRemarksByItem}
          emptyMessage="Post an IAR receipt first before issuing items through RIS."
        />
        <FlowActions>
          <button
            disabled={!canWrite || saving}
            onClick={onSaveRis}
            className="flow-primary"
          >
            <Send className="h-4 w-4" />{" "}
            {saving
              ? "Issuing..."
              : savedRisLoaded
                ? "Saved RIS Loaded"
              : ris.verificationStatus === "verified"
                ? "RIS Verified"
                : ris.verificationStatus === "issued"
                  ? "Verify RIS"
                  : "Issue RIS"}
          </button>
        </FlowActions>
      </section>
    );

  }

  if (tab === "stock-card") {
    return (
      <section className="rounded-lg border border-border bg-card">
        <FormTitle
          title="Stock Card Options"
          subtitle="Select an item to preview its ledger."
        />
        <div className="p-4">
          <FlowField label="Item">
            <ItemLookup
              items={stockCardItems}
              value={selectedItemId}
              onChange={setSelectedItemId}
              className="flow-input"
              displayNameOnly
              searchOnly
              placeholder={
                stockCardItems.length > 0
                  ? "Type any word from the item name or description"
                  : "No stock card items available"
              }
            />
          </FlowField>
        </div>
      </section>
    );
  }

  if (tab === "ics") {
    return (
      <section className="rounded-lg border border-border bg-card p-4">
        <FlowOptionsRow
          title="ICS Input"
          subtitle="Inventory Custodian Slip for semi-expendable property issued through RIS."
          options={
            <div className="flow-options-form-inner">
              <FlowField label="ICS No.">
                <input
                  className={`flow-input ${icsValidationAttempted && !ics.icsNo.trim() ? "border-red-500 ring-1 ring-red-500 focus:border-red-500 focus:ring-red-500" : ""}`}
                  placeholder="Reserving next ICS number…"
                  value={ics.icsNo}
                  required
                  aria-invalid={icsValidationAttempted && !ics.icsNo.trim()}
                  onChange={(e) => setIcs({ ...ics, icsNo: e.target.value })}
                />
              </FlowField>
              <FlowField label="RIS No. · Semi-Expendable RIS">
                <div className="relative">
                  <input
                    className="flow-input"
                    value={ics.risNo}
                    onFocus={() => setRisDropdownOpen(true)}
                    onBlur={() => setTimeout(() => setRisDropdownOpen(false), 200)}
                    readOnly
                  />
                  {risDropdownOpen && (
                    <div className="absolute z-10 mt-1 w-full border border-border bg-card rounded-md shadow-lg max-h-60 overflow-y-auto">
                      <button
                        type="button"
                        className="w-full px-3 py-2 text-left text-xs text-muted-foreground border-b border-border hover:bg-accent"
                        onMouseDown={(event) => event.preventDefault()}
                        onClick={() => void refetchSemiExRis()}
                      >
                        {isFetchingSemiExRis ? "Refreshing RIS list…" : "Refresh semi-expendable RIS list"}
                      </button>
                      {risOptions.map((option) => (
                        <div
                          key={option.id}
                          className="px-3 py-2 text-sm cursor-pointer hover:bg-accent hover:text-accent-foreground border-b border-border/50 last:border-b-0"
                          onClick={() => handleRisSelect(option.risNo, option.id)}
                        >
                          <div className="font-medium text-foreground">{option.risNo}</div>
                          <div className="text-xs text-muted-foreground">Semi-expendable property</div>
                        </div>
                      ))}
                      {risOptions.length === 0 && (
                        <div className="p-2 text-xs text-muted-foreground">
                          {isFetchingSemiExRis ? "Loading semi-expendable RIS forms…" : "No semi-expendable RIS forms available."}
                        </div>
                      )}
                    </div>
                  )}
                </div>
              </FlowField>
              <FlowField label="Office">
                <input
                  className="flow-input"
                  placeholder="e.g. Supplies and Materials Management"
                  value={ics.office}
                  onChange={(e) => setIcs({ ...ics, office: e.target.value })}
                />
              </FlowField>
              <FlowField label="Receive Date">
                <input
                  className="flow-input"
                  type="date"
                  value={ics.receiveDate}
                  onChange={(e) => setIcs({ ...ics, receiveDate: e.target.value })}
                />
              </FlowField>
            </div>
          }
        />
        <div className="space-y-4">
          <div className="border-t border-border pt-4">
            <div className="text-sm font-semibold mb-3">Receipt Signatures</div>
            <div className="grid gap-4 sm:grid-cols-2">
              <div>
                <label className="block text-xs font-semibold uppercase text-muted-foreground mb-1">Recieve from</label>
                <div className="grid gap-2">
                  <input
                    className="flow-input"
                    placeholder={FORM_DEFAULTS.custodian}
                    value={ics.receivedFrom}
                    onChange={(e) => setIcs({ ...ics, receivedFrom: e.target.value })}
                  />
                  <input
                    className="flow-input"
                    placeholder="e.g. Sr. TESDS / Supply Officer"
                    value={ics.receivedFromDesignation}
                    onChange={(e) => setIcs({ ...ics, receivedFromDesignation: e.target.value })}
                  />
                </div>
              </div>
              <div>
                <label className="block text-xs font-semibold uppercase text-muted-foreground mb-1">Recieve by</label>
                <div className="grid gap-2">
                  <input
                    className="flow-input"
                    placeholder={FORM_DEFAULTS.receivedBy}
                    value={ics.receivedBy}
                    onChange={(e) => setIcs({ ...ics, receivedBy: e.target.value })}
                  />
                  <input
                    className="flow-input"
                    placeholder="e.g. TESD Specialist II"
                    value={ics.receivedByDesignation}
                    onChange={(e) => setIcs({ ...ics, receivedByDesignation: e.target.value })}
                  />
                </div>
              </div>
            </div>
          </div>
          <div className="border-t border-border pt-4">
            <div className="text-sm font-semibold mb-3">Items Received</div>
            <table className="w-full text-sm">
              <thead>
                <tr className="border-b border-border">
                  <th className="text-left py-2 px-2 font-semibold">Item</th>
                  <th className="text-right py-2 px-2 font-semibold">Quantity</th>
                  <th className="text-right py-2 px-2 font-semibold">Unit Cost</th>
                  <th className="text-right py-2 px-2 font-semibold">Total Cost</th>
                  <th className="text-left py-2 px-2 font-semibold">Estimated Useful Life</th>
                </tr>
              </thead>
              <tbody>
                {icsLines.map((line, index) => {
                  const icsItem = inventoryItems.find((i) => i.id === line.item_id);
                  return (
                  <tr key={line.id} className="border-b border-border/50">
                    <td className="py-2 px-2">{icsItem?.name || "Item placeholder"}</td>
                    <td className="py-2 px-2 text-right">{line.quantity}</td>
                    <td className="py-2 px-2 text-right">{line.unitCost}</td>
                    <td className="py-2 px-2 text-right font-medium">{(Number(line.quantity||0)*Number(line.unitCost||0)).toFixed(2)}</td>
                    <td className="py-2 px-2">{line.remarks}</td>
                  </tr>
                )})}
              </tbody>
            </table>
            {/* add-row-skip */}
          </div>
          <FlowActions>
            <button
              type="button"
              disabled={saving}
              onClick={async () => {
                const nextIcsNo = await reserveNextIcsNumber(today) || incrementIcsNumber(ics.icsNo, today);
                setIcs((current) => ({ ...current, icsNo: nextIcsNo, risNo: "" }));
                setIcsLines(Array.from({ length: 3 }, blankLine));
                setIcsValidationAttempted(false);
              }}
              className="flow-header-btn"
            >
              Clear
            </button>
            <button
              disabled={!canWrite || saving}
              onClick={saveIcs}
              className="flow-primary"
            >
              <Save className="h-4 w-4" /> {saving ? "Saving..." : "Save ICS"}
            </button>
          </FlowActions>
        </div>
      </section>
    );
}

  if (tab === "rsmi") return (
    <section className="rounded-lg border border-border bg-card p-4">
      <FlowOptionsRow
        title="RSMI Options"
        subtitle="Select month to generate the report."
        options={
          <div className="flow-options-form-inner">
            <FlowField label="Report Month">
              <input
                className="flow-input"
                type="month"
                value={reportMonth}
                onChange={(e) => setReportMonth(e.target.value)}
              />
            </FlowField>
            <FlowField label="Fund Cluster">
              <FundClusterControl value={rsmiFundCluster} onChange={setRsmiFundCluster} options={rsmiFundClusterOptions} className="flow-input" />
            </FlowField>
          </div>
        }
      />
      {/* RSMI paper is rendered once by the main preview shell below. */}
    </section>
  );

  if (tab === "regspi") return (
    <section className="rounded-lg border border-border bg-card p-4">
      <FlowOptionsRow
        title="RegSPI Options"
        subtitle="Semi-expendable property issues for selected month and fund cluster."
        options={
          <div className="flow-options-form-inner">
            <FlowField label="Report Month">
              <input
                className="flow-input"
                type="month"
                value={reportMonth}
                onChange={(event) => setReportMonth(event.target.value)}
              />
            </FlowField>
            <FlowField label="Fund Cluster">
              <FundClusterControl value={rsmiFundCluster} onChange={setRsmiFundCluster} options={rsmiFundClusterOptions} className="flow-input" />
            </FlowField>
          </div>
        }
      />
    </section>
  );



  return (
    <section className="rounded-lg border border-border bg-card">
      <FlowOptionsRow
        title="RPCI Options"
        subtitle="Generate the annual Appendix 66 physical count for supplies."
        options={
          <div className="flow-options-form-inner">
            <FlowField label="Start Date">
              <input
                className="flow-input"
                type="date"
                value={rpciStartDate}
                max={rpciEndDate}
                onChange={(event) => setRpciStartDate(event.target.value)}
              />
            </FlowField>
            <FlowField label="End Date">
              <input
                className="flow-input"
                type="date"
                value={rpciEndDate}
                min={rpciStartDate}
                onChange={(event) => setRpciEndDate(event.target.value)}
              />
            </FlowField>
            <FlowField label="Fund Cluster">
              <FundClusterControl
                value={rsmiFundCluster}
                onChange={setRsmiFundCluster}
                options={rsmiFundClusterOptions}
                className="flow-input"
              />
            </FlowField>
          </div>
        }
      />
    </section>
  );
}

function PaperPreview({
  tab,
  orientation,
  zoom,
  editable,
  inventoryItems,
  risItems,
  stockCardItems,
  iar,
  setIar,
  iarLines,
  setIarLines,
  ris,
  setRis,
  risLines,
  setRisLines,
  selectedItem,
  selectedItemId,
  setSelectedItemId,
  stockRows,
  reportMonth,
  setReportMonth,
  rsmiRows,
  semiExRows,
  rsmiFundCluster,
  setRsmiFundCluster,
  rsmiFundClusterOptions,
  stockCardFundCluster,
  setStockCardFundCluster,
  risFundCluster,
  setRisFundCluster,
  rpciStartDate,
  setRpciStartDate,
  rpciEndDate,
  setRpciEndDate,
  rpciFundCluster,
  setRpciFundCluster,
  rpciRows,
  rpciEntries,
  setRpciEntries,
  personnelOptions,
  ics,
  setIcs,
  icsLines,
  setIcsLines,
  icsFundCluster,
  setIcsFundCluster,
  today,
  propertyFlow,
}: {
  tab: FlowTab;
  orientation: Orientation;
  zoom: number;
  editable: boolean;
  inventoryItems: Item[];
  risItems: Item[];
  stockCardItems: Item[];
  iar: IarState;
  setIar: (state: IarState) => void;
  iarLines: Line[];
  setIarLines: (lines: Line[]) => void;
  ris: RisState;
  setRis: (state: RisState) => void;
  risLines: Line[];
  setRisLines: (lines: Line[]) => void;
  selectedItem?: Item;
  selectedItemId: string;
  setSelectedItemId: (id: string) => void;
  stockRows: StockRow[];
  reportMonth: string;
  setReportMonth: (month: string) => void;
  rsmiRows: RsmiRow[];
  semiExRows: RsmiRow[];
  rsmiFundCluster: string;
  setRsmiFundCluster: (value: string) => void;
  rsmiFundClusterOptions?: readonly string[];
  stockCardFundCluster: string;
  setStockCardFundCluster: (value: string) => void;
  risFundCluster: string;
  setRisFundCluster: (value: string) => void;
  rpciStartDate: string;
  setRpciStartDate: (date: string) => void;
  rpciEndDate: string;
  setRpciEndDate: (date: string) => void;
  rpciFundCluster: string;
  setRpciFundCluster: (value: string) => void;
  rpciRows: RpciRow[];
  rpciEntries: Record<string, RpciEntry>;
  setRpciEntries: (entries: Record<string, RpciEntry>) => void;
  personnelOptions: Partial<Record<PersonnelRole, string[]>>;
  ics: IcsState;
  setIcs: (state: IcsState) => void;
  icsLines: Line[];
  setIcsLines: (lines: Line[]) => void;
  icsFundCluster: string;
  setIcsFundCluster: (value: string) => void;
  today: string;
  propertyFlow: PropertyFlow;
}) {
  return (
    <section className="flow-preview-shell">
      <div className="flow-preview-bg">
        <div
          className="flow-preview-zoom"
          style={{ transform: `scale(${zoom})`, width: `${100 / zoom}%` }}
        >
          {tab === "iar" && (
            <IarPaper
              orientation={orientation}
              items={inventoryItems}
              form={iar}
              onForm={setIar}
              lines={iarLines}
              onLines={setIarLines}
              editable={editable}
              personnelOptions={personnelOptions}
            />
          )}
          {tab === "stock-card" && (
            <StockCardPaper
              orientation={orientation}
              isSemiExpendable={propertyFlow === "semi-expendable"}
              isPpe={propertyFlow === "ppe"}
              items={stockCardItems}
              item={selectedItem ?? stockCardItems[0]}
              fundCluster={stockCardFundCluster}
              onFundCluster={setStockCardFundCluster}
              selectedItemId={selectedItemId}
              onSelectedItemId={setSelectedItemId}
              rows={stockRows}
              editable={editable}
            />
          )}
          {tab === "ris" && (
            <RisPaper
              orientation={orientation}
              items={risItems}
              form={ris}
              fundCluster={risFundCluster}
              onFundCluster={setRisFundCluster}
              onForm={setRis}
              lines={risLines}
              onLines={setRisLines}
              editable={editable}
              personnelOptions={personnelOptions}
            />
          )}
          {tab === "ics" && (
            <IcsPaper
              orientation={orientation}
              items={inventoryItems}
              form={ics}
              fundCluster={icsFundCluster}
              onFundCluster={setIcsFundCluster}
              onForm={setIcs}
              lines={icsLines}
              onLines={setIcsLines}
              editable={editable}
              personnelOptions={personnelOptions}
            />
          )}
          {tab === "rsmi" && (
            <RsmiPaper
              orientation={orientation}
              reportMonth={reportMonth}
              onReportMonth={setReportMonth}
              fundCluster={rsmiFundCluster}
              onFundCluster={setRsmiFundCluster}
              fundClusterOptions={rsmiFundClusterOptions}
              rows={rsmiRows}
              editable={editable}
            />
          )}
          {tab === "rpci" && (
            <RpciPaper
              orientation={orientation}
              startDate={rpciStartDate}
              onStartDate={setRpciStartDate}
              endDate={rpciEndDate}
              onEndDate={setRpciEndDate}
              fundCluster={rpciFundCluster}
              onFundCluster={setRpciFundCluster}
              fundClusterOptions={rsmiFundClusterOptions}
              rows={rpciRows}
              entries={rpciEntries}
              onEntries={setRpciEntries}
              editable={editable}
            />
          )}
          {tab === "rspi" && (
            <RspiPaper
              orientation={orientation}
              fundCluster={rsmiFundCluster}
              onFundCluster={setRsmiFundCluster}
              rows={semiExRows}
              editable={editable}
            />
          )}
          {tab === "regspi" && (
            <RegSPiPaper
              orientation={orientation}
              fundCluster={rsmiFundCluster}
              onFundCluster={setRsmiFundCluster}
              rows={semiExRows}
              editable={editable}
            />
          )}
        </div>
      </div>
    </section>
  );
}

function IarPaper({
  orientation,
  items,
  form,
  onForm,
  lines,
  onLines,
  editable,
  personnelOptions,
}: {
  orientation: Orientation;
  items: Item[];
  form: IarState;
  onForm: (form: IarState) => void;
  lines: Line[];
  onLines: (lines: Line[]) => void;
  editable: boolean;
  personnelOptions: Partial<Record<PersonnelRole, string[]>>;
}) {
  const validLines = getPreviewLines(items, lines);
  const displayCount = Math.max(6, lines.length);
  const displayLines = editable
    ? Array.from({ length: displayCount }, (_, index) => lines[index] ?? null)
    : padRows(validLines, 6);

  function updateLineAt(index: number, patch: Partial<Line>) {
    const nextLines = [...lines];
    while (nextLines.length <= index) nextLines.push(blankLine());
    nextLines[index] = { ...nextLines[index], ...patch };
    onLines(nextLines);
  }

  function addLine() {
    onLines([...lines, blankLine()]);
  }

  function removeLine(id: string) {
    onLines(lines.length > 1 ? lines.filter((line) => line.id !== id) : [blankLine()]);
  }

  return (
    <div className={`flow-paper ${orientation} iar-paper`}>
      <div className="iar-title">Inspection and Acceptance Report</div>
      <table className="paper-grid iar-meta-grid">
        <tbody>
          <tr>
            <td colSpan={2}>
              <strong>Entity Name :</strong>{" "}
              {editable ? (
                <input
                  className="paper-inline-control strong"
                  placeholder={FORM_DEFAULTS.entityName}
                  value={form.entityName}
                  onChange={(event) =>
                    onForm({ ...form, entityName: event.target.value })
                  }
                />
              ) : (
                form.entityName
              )}
            </td>
            <td>
              <strong>Fund Cluster :</strong>{" "}
              <FundClusterControl value={form.fundCluster} onChange={(value) => onForm({ ...form, fundCluster: value })} editable={editable} className="paper-inline-control strong" />
            </td>
          </tr>
          <tr>
            <td>
              <strong>Supplier :</strong>{" "}
              {editable ? (
                <input
                  className="paper-inline-control strong"
                  placeholder="e.g. DAVAO CITIHARDWARE INC."
                  value={form.supplier}
                  onChange={(event) =>
                    onForm({ ...form, supplier: event.target.value })
                  }
                />
              ) : (
                form.supplier
              )}
            </td>
            <td>
              <strong>IAR No. :</strong>{" "}
              {editable ? (
                <input
                  className="paper-inline-control strong"
                  placeholder="e.g. IAR-2026-07-10-143005123"
                  value={form.iarNo}
                  onChange={(event) =>
                    onForm({ ...form, iarNo: event.target.value })
                  }
                />
              ) : (
                form.iarNo
              )}
            </td>
            <td>
              <strong>Date :</strong>{" "}
              {editable ? (
                <input
                  className="paper-inline-control strong"
                  type="date"
                  value={form.iarDate}
                  onChange={(event) =>
                    onForm({ ...form, iarDate: event.target.value })
                  }
                />
              ) : (
                shortDate(form.iarDate)
              )}
            </td>
          </tr>
          <tr>
            <td>
              <strong>PO No. / Date :</strong>{" "}
              {editable ? (
                <input
                  className="paper-inline-control strong"
                  placeholder="e.g. 2025-02-0006 / 02/14/2025"
                  value={form.poNoDate}
                  onChange={(event) =>
                    onForm({ ...form, poNoDate: event.target.value })
                  }
                />
              ) : (
                form.poNoDate
              )}
            </td>
            <td>
              <strong>Invoice No. :</strong>{" "}
              {editable ? (
                <input
                  className="paper-inline-control strong"
                  placeholder="e.g. 250876"
                  value={form.invoiceNo}
                  onChange={(event) =>
                    onForm({ ...form, invoiceNo: event.target.value })
                  }
                />
              ) : (
                form.invoiceNo
              )}
            </td>
            <td>
              <strong>Date :</strong>{" "}
              {editable ? (
                <input
                  className="paper-inline-control strong"
                  type="date"
                  value={form.invoiceDate}
                  onChange={(event) =>
                    onForm({ ...form, invoiceDate: event.target.value })
                  }
                />
              ) : (
                shortDate(form.invoiceDate)
              )}
            </td>
          </tr>
          <tr>
            <td>
              <strong>Requisitioning Office/Dept. :</strong>{" "}
              {editable ? (
                <input
                  className="paper-inline-control strong"
                  placeholder="e.g. Training and Assessment"
                  value={form.requisitioningOffice}
                  onChange={(event) =>
                    onForm({
                      ...form,
                      requisitioningOffice: event.target.value,
                    })
                  }
                />
              ) : (
                form.requisitioningOffice
              )}
            </td>
            <td colSpan={2}>
              <strong>Responsibility Center Code :</strong>{" "}
              {editable ? (
                <input
                  className="paper-inline-control strong"
                  placeholder={FORM_DEFAULTS.responsibilityCenter}
                  value={form.responsibilityCenter}
                  onChange={(event) =>
                    onForm({ ...form, responsibilityCenter: event.target.value })
                  }
                />
              ) : (
                form.responsibilityCenter
              )}
            </td>
          </tr>
        </tbody>
      </table>
      <table className="paper-grid iar-items-grid">
        <thead>
          <tr>
            <th className="stock-no-col">Stock/<br />Property No.</th>
            <th className="item-col">Description</th>
            <th>Unit</th>
            <th className="qty-col">Quantity</th>
            {editable && <th className="action-col print-hidden"></th>}
          </tr>
        </thead>
        <tbody>
          {displayLines.map((line, index) => {
            const sourceLine = editable ? (line as Line | null) : null;
            const previewLine = editable
              ? getPreviewLine(items, sourceLine)
              : (line as PreviewLine | null);
            return (
              <tr key={sourceLine?.id || previewLine?.id || index}>
                <td>{previewLine?.item?.stock_number || ""}</td>
                <td>
                  {editable ? (
                    <div className="grid gap-1">
                      <ItemLookup
                        items={items}
                        className="paper-cell-control"
                        displayNameOnly
                        value={sourceLine?.item_id || ""}
                        onChange={(itemId) => {
                          const selected = items.find((candidate) => candidate.id === itemId);
                          updateLineAt(index, {
                            item_id: itemId,
                            productDescription: selected?.description || "",
                            unitCost: selected ? String(Number(selected.acquisition_cost || 0)) : "",
                          });
                        }}
                      />
                      <AutoResizeTextarea
                        className="paper-cell-control product-description-control"
                        rows={2}
                        value={sourceLine?.productDescription ?? previewLine?.item?.description ?? ""}
                        onChange={(value) => updateLineAt(index, { productDescription: value })}
                      />
                    </div>
                  ) : (
                    <div className="grid gap-1">
                      <span>{previewLine?.item?.name || ""}</span>
                      <small className="whitespace-pre-wrap">{previewLine?.productDescription || previewLine?.item?.description || ""}</small>
                    </div>
                  )}
                </td>
                <td>{previewLine?.item?.unit || ""}</td>
                <td className="right">
                  {editable ? (
                    <input
                      className="paper-cell-control right"
                      type="number"
                      min={1}
                      placeholder="Qty."
                      value={sourceLine?.quantity || ""}
                      onChange={(e) =>
                        updateLineAt(index, { quantity: e.target.value })
                      }
                    />
                  ) : (
                    previewLine?.quantity || ""
                  )}
                </td>
                {editable && (
                  <td className="center print-hidden">
                    {sourceLine && (
                      <button
                        className="flow-icon text-destructive"
                        onClick={() => removeLine(sourceLine.id)}
                        title="Remove row"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    )}
                  </td>
                )}
              </tr>
            );
          })}
        </tbody>
      </table>
      {editable && (
        <button className="flow-secondary mt-3" onClick={addLine}>
          <Plus className="h-4 w-4" /> Add Row
        </button>
      )}
      <div className="paper-purpose">
        <strong>Receipt Purpose / Coverage:</strong>{" "}
        {editable ? (
          <input
            className="paper-inline-control"
            placeholder="Purpose of supplies or what this receipt covers"
            value={form.receiptDescription}
            onChange={(event) => onForm({ ...form, receiptDescription: event.target.value })}
          />
        ) : form.receiptDescription}
      </div>
      <table className="paper-grid iar-signoff-grid">
        <tbody>
          <tr>
            <th>Inspection</th>
            <th>Acceptance</th>
          </tr>
          <tr>
            <td>
              <strong>Date Inspected :</strong>{" "}
              {editable ? (
                <input
                  className="paper-inline-control strong"
                  type="date"
                  value={form.dateInspected}
                  onChange={(event) =>
                    onForm({ ...form, dateInspected: event.target.value })
                  }
                />
              ) : (
                shortDate(form.dateInspected)
              )}
              <div className="iar-checkbox-line">
                <span className="paper-checkbox" /> Inspected, verified and
                found in order as to quantity and specifications
              </div>
            </td>
            <td>
              <strong>Date Received :</strong>{" "}
              {editable ? (
                <input
                  className="paper-inline-control strong"
                  type="date"
                  value={form.dateReceived}
                  onChange={(event) =>
                    onForm({ ...form, dateReceived: event.target.value })
                  }
                />
              ) : (
                shortDate(form.dateReceived)
              )}
              <div className="iar-checkbox-line">
                <span className="paper-checkbox" /> Complete
              </div>
              <div className="iar-checkbox-line">
                <span className="paper-checkbox" /> Partial (pls. specify
                quantity)
              </div>
            </td>
          </tr>
          <tr>
            <td className="center strong">
              {editable ? (
                <input
                  className="paper-cell-control center strong"
                  placeholder={FORM_DEFAULTS.inspectionOfficer}
                  value={form.inspectionOfficer}
                  onChange={(event) =>
                    onForm({ ...form, inspectionOfficer: event.target.value })
                  }
                />
              ) : (
                form.inspectionOfficer
              )}
              <div className="signature-label normal-case">
                Inspection Officer/Inspection Committee
              </div>
            </td>
            <td className="center strong">
              {editable ? (
                <PersonnelInput
                  className="paper-cell-control center strong"
                  placeholder={FORM_DEFAULTS.custodian}
                  value={form.acceptedBy}
                  options={personnelOptions.iar_accepted_by}
                  onChange={(value) =>
                    onForm({ ...form, acceptedBy: value })
                  }
                />
              ) : (
                form.acceptedBy
              )}
              <div className="signature-label normal-case">
                Supply and/or Property Custodian
              </div>
            </td>
          </tr>
        </tbody>
      </table>
    </div>
  );
}

function StockCardPaper({
  orientation,
  items,
  item,
  fundCluster,
  onFundCluster,
  selectedItemId,
  onSelectedItemId,
  rows,
  editable,
  isSemiExpendable,
  isPpe,
}: {
  orientation: Orientation;
  items: Item[];
  item?: Item;
  fundCluster: string;
  onFundCluster: (value: string) => void;
  selectedItemId: string;
  onSelectedItemId: (id: string) => void;
  rows: StockRow[];
  editable: boolean;
  isSemiExpendable: boolean;
  isPpe: boolean;
}) {
  const title = isPpe ? "Property Card" : isSemiExpendable ? "Semi-Expendable Property Card" : "Stock Card";
  return (
    <div className={`flow-paper ${orientation} stock-paper`}>
      <div className="paper-title-dark">{title}</div>
      <table className="paper-grid official-meta-grid stock-meta-grid">
        <tbody>
          <tr>
            <td colSpan={6}>
              <strong>Entity Name :</strong>{" "}
              <span className="strong">
                PROVINCIAL TRAINING CENTER - DAVAO DEL NORTE
              </span>
            </td>
            <td>
              <strong>Fund Cluster :</strong>{" "}
              <FundClusterControl value={fundCluster} onChange={onFundCluster} editable={editable} className="paper-inline-control strong" />
            </td>
          </tr>
          {isSemiExpendable ? (
            <>
              <tr>
                <td colSpan={5}>
                  <strong>Semi-Expendable Property:</strong>{" "}
                  {editable ? (
                    <ItemLookup
                      items={items}
                      className="paper-inline-control strong"
                      displayNameOnly
                      searchOnly
                      value={selectedItemId}
                      onChange={onSelectedItemId}
                      placeholder={
                        items.length > 0
                          ? "Type any word from the item name or description"
                          : "No stock card items available"
                      }
                    />
                  ) : (
                    <span className="strong">{item?.name || ""}</span>
                  )}
                </td>
                <td colSpan={2}>
                  <strong>Semi-Expendable Property Number :</strong>{" "}
                  <span className="strong">{item?.stock_number || ""}</span>
                </td>
              </tr>
              <tr>
                <td colSpan={7}>
                  <strong>Description :</strong>{" "}
                  <span className="strong">{itemDescription(item)}</span>
                </td>
              </tr>
            </>
          ) : (
            <>
              <tr>
                <td colSpan={5}>
                  <strong>{isPpe ? "Property :" : "Item :"}</strong>{" "}
                  {editable ? (
                    <ItemLookup
                      items={items}
                      className="paper-inline-control strong"
                      displayNameOnly
                      searchOnly
                      value={selectedItemId}
                      onChange={onSelectedItemId}
                      placeholder={
                        items.length > 0
                          ? "Type any word from the item name or description"
                          : "No stock card items available"
                      }
                    />
                  ) : (
                    <span className="strong">{item?.name || ""}</span>
                  )}
                </td>
                <td>
                  <strong>{isPpe ? "Property No. :" : "Stock No. :"}</strong>{" "}
                  <span className="strong">{item?.stock_number || ""}</span>
                </td>
                <td>
                  <strong>Available Balance :</strong>{" "}
                  <span className="strong">
                    {item ? `${item.quantity ?? 0} ${item.unit || ""}`.trim() : ""}
                  </span>
                </td>
              </tr>
              <tr>
                <td colSpan={5}>
                  <strong>Description :</strong>{" "}
                  <span className="strong">{itemDescription(item)}</span>
                </td>
                <td colSpan={2}>
                  <strong>Unit of Measurement :</strong>{" "}
                  <span className="strong">{item?.unit || ""}</span>
                </td>
              </tr>
            </>
          )}
        </tbody>
      </table>
      <table className={`paper-grid ${isSemiExpendable ? "semi-expendable-card" : "stock-card"}`}>
        <thead>
          <tr>
            <th rowSpan={2}>Date</th>
            <th rowSpan={2}>Reference</th>
            {isSemiExpendable ? (
              <>
                <th colSpan={3}>Receipt</th>
                <th colSpan={3}>Issue/Transfer/Disposal</th>
              </>
            ) : (
              <>
                <th colSpan={2}>Receipt</th>
                <th colSpan={2}>Issue</th>
              </>
            )}
            {isSemiExpendable ? (
              <>
                <th>Balance</th>
                <th rowSpan={2}>Amount</th>
                <th rowSpan={2}>Remarks</th>
              </>
            ) : (
              <>
                <th>Balance</th>
                <th rowSpan={2}>No. of Days to Consume</th>
              </>
            )}
          </tr>
          <tr>
            {isSemiExpendable ? (
              <>
                <th>Qty.</th>
                <th>Unit Cost</th>
                <th>Total Cost</th>
                <th>Item No.</th>
                <th>Qty.</th>
                <th>Office/Officer</th>
                <th>Qty.</th>
              </>
            ) : (
              <>
                <th>Qty.</th>
                <th>Quantity</th>
                <th>Qty.</th>
                <th>Office</th>
                <th>Qty.</th>
              </>
            )}
          </tr>
        </thead>
        <tbody>
          {padRows(rows, 12).map((row, index) => (
            <tr key={row?.id || index}>
              <td>
                {row ? format(new Date(row.created_at), "MM/dd/yyyy") : ""}
              </td>
              <td>
                {displayTransactionReference(row?.remarks)}
              </td>
              {isSemiExpendable ? (
                <>
                  <td className="right">
                    {row?.type === "IN" ? row.quantity : ""}
                  </td>
                  <td className="right">
                    {row?.type === "IN" && row?.item?.acquisition_cost ? Number(row.item.acquisition_cost).toFixed(2) : ""}
                  </td>
                  <td className="right">
                    {row?.type === "IN" && row?.item?.acquisition_cost && Number(row.quantity) ? (Number(row.quantity) * Number(row.item.acquisition_cost)).toFixed(2) : ""}
                  </td>
                  <td>
                    {row?.type === "OUT" && row.item?.stock_number ? row.item.stock_number : ""}
                  </td>
                  <td className="right">
                    {row?.type === "OUT" ? row.quantity : ""}
                  </td>
                  <td>{extractOffice(row?.remarks)}</td>
                  <td className="right">{row?.balance ?? ""}</td>
                  <td className="right">
                    {row?.type === "OUT" && item ? ((Number(row.quantity) * Number(item.acquisition_cost || 0)) || "").toString() : ""}
                  </td>
                  <td>{row?.remarks || ""}</td>
                </>
              ) : (
                <>
                  <td className="right">
                    {row?.type === "IN" ? row.quantity : ""}
                  </td>
                  <td></td>
                  <td className="right">
                    {row?.type === "OUT" ? row.quantity : ""}
                  </td>
                  <td>{extractOffice(row?.remarks)}</td>
                  <td className="right">{row?.balance ?? ""}</td>
                  <td></td>
                </>
              )}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function IcsPaper({
  orientation,
  items,
  form,
  fundCluster,
  onFundCluster,
  onForm,
  lines,
  onLines,
  editable,
  personnelOptions,
}: {
  orientation: Orientation;
  items: Item[];
  form: IcsState;
  fundCluster: string;
  onFundCluster: (value: string) => void;
  onForm: (form: IcsState) => void;
  lines: Line[];
  onLines: (lines: Line[]) => void;
  editable: boolean;
  personnelOptions: Partial<Record<PersonnelRole, string[]>>;
}) {
  const displayLines = editable
    ? padRows(lines, Math.max(12, lines.length))
    : padRows(lines.filter((line) => line.item_id || line.quantity.trim()), 12);

  function updateLine(id: string, patch: Partial<Line>) {
    onLines(
      lines.map((line) => (line.id === id ? { ...line, ...patch } : line)),
    );
  }

  function addLine() {
    onLines([...lines, blankLine()]);
  }

  function removeLine(id: string) {
    onLines(lines.length > 1 ? lines.filter((line) => line.id !== id) : [blankLine()]);
  }

  return (
    <div className={`flow-paper ${orientation} ics-paper official-paper`}>
      <div className="paper-title-dark">INVENTORY CUSTODIAN SLIP</div>
      <table className="paper-grid ics-header-grid">
        <tbody>
          <tr>
            <td colSpan={2}>
              <strong>Entity Name :</strong>{" "}
              <span className="strong">
                PROVINCIAL TRAINING CENTER - DAVAO DEL NORTE
              </span>
            </td>
            <td colSpan={2}>
              <strong>Fund Cluster :</strong>{" "}
              <FundClusterControl value={fundCluster} onChange={onFundCluster} editable={editable} className="paper-inline-control strong" />
            </td>
          </tr>
          <tr>
            <td colSpan={2}>
              <strong>ICS No. :</strong>{" "}
              {editable ? (
                <input
                  className="paper-inline-control strong"
                  placeholder="e.g. ICS-2026-11-05-0000001"
                  value={form.icsNo}
                  onChange={(event) => onForm({ ...form, icsNo: event.target.value })}
                />
              ) : (
                <span className="strong">{form.icsNo}</span>
              )}
            </td>
            <td colSpan={2}>
              <strong>RIS No. :</strong>{" "}
              {editable ? (
                <input
                  className="paper-inline-control strong"
                  placeholder="e.g. RIS-2026-11-05-0000083"
                  value={form.risNo}
                  onChange={(event) => onForm({ ...form, risNo: event.target.value })}
                />
              ) : (
                <span className="strong">{form.risNo || "-"}</span>
              )}
            </td>
          </tr>
        </tbody>
      </table>
      <table className="paper-grid ics-items-grid">
        <thead>
          <tr>
            <th className="ics-qty-col">Quantity</th>
            <th className="ics-unit-col">Unit</th>
            <th colSpan={2} className="ics-amount-col">Amount</th>
            <th className="ics-desc-col">Description</th>
            <th className="ics-itemno-col">Item No.</th>
            <th className="ics-life-col">Estimated Useful Life</th>
            {editable && <th rowSpan={2} className="ics-action-col print-hidden" aria-label="Row actions" />}
          </tr>
          <tr>
            <th></th>
            <th></th>
            <th className="ics-unitcost-col">Unit Cost</th>
            <th className="ics-totalcost-col">Total Cost</th>
            <th></th>
            <th></th>
            <th></th>
          </tr>
        </thead>
        <tbody>
          {displayLines.map((line, index) => {
            const sourceLine = editable ? (line as Line | null) : null;
            const previewLine = getPreviewLine(items, line);
            const item = previewLine?.item;
            const quantity = Number(previewLine?.quantity || 0);
            const unitCost = Number(previewLine?.unitCost || item?.acquisition_cost || 0);
            const totalCost = quantity * unitCost;
            return (
              <tr key={sourceLine?.id || previewLine?.id || index}>
                <td className="right">
                  {editable ? (
                    <input
                      className="paper-cell-control right ics-qty-input"
                      type="number"
                      min={1}
                      placeholder="Qty."
                      value={sourceLine?.quantity || ""}
                      onChange={(e) => updateLine(sourceLine!.id, { quantity: e.target.value })}
                    />
                  ) : (
                    quantity || ""
                  )}
                </td>
                <td>{item?.unit || ""}</td>
                <td className="right">
                  {editable ? (
                    <input
                      className="paper-cell-control right"
                      type="text"
                      inputMode="decimal"
                      placeholder="0.00"
                      value={sourceLine?.unitCost || ""}
                      onChange={(e) => updateLine(sourceLine!.id, { unitCost: e.target.value })}
                    />
                  ) : (
                    unitCost.toFixed(2)
                  )}
                </td>
                <td className="right">
                  {totalCost.toFixed(2)}
                </td>
                <td>
                  {editable ? (
                    <div className="grid gap-1">
                      <ItemLookup
                        items={items}
                        className="paper-cell-control"
                        displayNameOnly
                        value={sourceLine?.item_id || ""}
                        onChange={(itemId) => {
                          const selected = items.find((candidate) => candidate.id === itemId);
                          updateLine(sourceLine!.id, {
                            item_id: itemId,
                            productDescription: selected?.description || "",
                            unitCost: selected ? String(Number(selected.acquisition_cost || 0)) : "",
                          });
                        }}
                      />
                      <AutoResizeTextarea
                        className="paper-cell-control product-description-control"
                        rows={2}
                        value={sourceLine?.productDescription ?? item?.description ?? ""}
                        onChange={(value) => updateLine(sourceLine!.id, { productDescription: value })}
                      />
                    </div>
                  ) : (
                    <div className="grid gap-1">
                      <span>{item?.name || ""}</span>
                      <small className="whitespace-pre-wrap">{item?.description || previewLine?.productDescription || ""}</small>
                    </div>
                  )}
                </td>
                <td>{previewLine?.propertyUnitNumbers?.length ? previewLine.propertyUnitNumbers.join(", ") : item?.stock_number || ""}</td>
                <td>
                  {editable ? (
                    <input
                      className="paper-cell-control"
                      placeholder="e.g. 3 years"
                      value={sourceLine?.remarks || ""}
                      onChange={(e) => updateLine(sourceLine!.id, { remarks: e.target.value })}
                    />
                  ) : (
                    sourceLine?.remarks || ""
                  )}
                </td>
                {editable && (
                  <td className="center print-hidden">
                    {sourceLine && (
                      <button
                        className="flow-icon text-destructive"
                        onClick={() => removeLine(sourceLine.id)}
                        title="Remove row"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    )}
                  </td>
                )}
              </tr>
            );
          })}
        </tbody>
      </table>
      {editable && (
        <button className="flow-secondary mt-3" onClick={addLine}>
          <Plus className="h-4 w-4" /> Add Row
        </button>
      )}
      <table className="paper-grid ics-signatures-grid">
        <tbody>
          <tr>
            <td colSpan={2}>
              <div className="signature-block-cell">
                <div className="signature-label-small">Recieve from:</div>
                <div className="signature-name">{form.receivedFrom}</div>
                <div className="signature-subtitle">Signature Over Printed Name</div>
                <div className="signature-title">{form.receivedFromDesignation}</div>
                <div className="signature-subtitle">Position/Office</div>
                <div className="signature-date">{shortDate(form.receiveDate)}</div>
                <div className="signature-subtitle">Date</div>
              </div>
            </td>
            <td colSpan={2}>
              <div className="signature-block-cell">
                <div className="signature-label-small">Recieve by:</div>
                <div className="signature-name">{form.receivedBy}</div>
                <div className="signature-subtitle">Signature Over Printed Name</div>
                <div className="signature-title">{form.receivedByDesignation}</div>
                <div className="signature-subtitle">Position/Office</div>
                <div className="signature-date">{shortDate(form.receiveDate)}</div>
                <div className="signature-subtitle">Date</div>
              </div>
            </td>
          </tr>
        </tbody>
      </table>
    </div>
  );
}

function RisPaper({
  orientation,
  items,
  form,
  fundCluster,
  onFundCluster,
  onForm,
  lines,
  onLines,
  editable,
  personnelOptions,
}: {
  orientation: Orientation;
  items: Item[];
  form: RisState;
  fundCluster: string;
  onFundCluster: (value: string) => void;
  onForm: (form: RisState) => void;
  lines: Line[];
  onLines: (lines: Line[]) => void;
  editable: boolean;
  personnelOptions: Partial<Record<PersonnelRole, string[]>>;
}) {
  const validLines = getPreviewLines(items, lines);
  const displayLines = editable
    ? padRows(lines, Math.max(10, lines.length))
    : padRows(validLines, 10);

  function updateLine(id: string, patch: Partial<Line>) {
    onLines(
      lines.map((line) => (line.id === id ? { ...line, ...patch } : line)),
    );
  }

  function addLine() {
    onLines([...lines, blankLine()]);
  }

  function removeLine(id: string) {
    onLines(lines.length > 1 ? lines.filter((line) => line.id !== id) : [blankLine()]);
  }

  return (
    <div className={`flow-paper ${orientation} ris-paper official-paper`}>
      <div className="paper-title-dark">Requisition and Issue Slip</div>
      <table className="paper-grid official-meta-grid">
        <tbody>
          <tr>
            <td colSpan={2}>
              <strong>Entity Name :</strong>{" "}
              <span className="strong">
                PROVINCIAL TRAINING CENTER - DAVAO DEL NORTE
              </span>
            </td>
            <td>
              <strong>Fund Cluster :</strong>{" "}
              <FundClusterControl value={fundCluster} onChange={onFundCluster} editable={editable} className="paper-inline-control strong" />
            </td>
          </tr>
          <tr>
            <td>
              <strong>Division :</strong>{" "}
              {editable ? (
                <input
                  className="paper-inline-control strong"
                  placeholder="e.g. Training and Assessment"
                  value={form.office}
                  onChange={(event) =>
                    onForm({ ...form, office: event.target.value })
                  }
                />
              ) : (
                <span className="strong">{form.office}</span>
              )}
            </td>
            <td>
              <strong>Responsibility Center Code :</strong>{" "}
              <span className="strong">{FORM_DEFAULTS.risResponsibilityCenter}</span>
            </td>
            <td>
              <strong>RIS No. :</strong>{" "}
              {editable ? (
                <input
                  className="paper-inline-control strong"
                  placeholder="e.g. RIS-2026-07-10-143005123"
                  value={form.risNo}
                  onChange={(event) =>
                    onForm({ ...form, risNo: event.target.value })
                  }
                />
              ) : (
                <span className="strong">{form.risNo}</span>
              )}
            </td>
          </tr>
          <tr>
            <td colSpan={3}>
              <strong>Office :</strong>{" "}
              {editable ? (
                <input
                  className="paper-inline-control strong"
                  placeholder="e.g. Supplies and Materials Management"
                  value={form.office || "Supplies and Materials Management"}
                  onChange={(event) =>
                    onForm({ ...form, office: event.target.value })
                  }
                />
              ) : (
                <span className="strong">
                  {form.office || "Supplies and Materials Management"}
                </span>
              )}
            </td>
          </tr>
        </tbody>
      </table>
      <table className="paper-grid ris-grid">
        <thead>
          <tr>
            <th colSpan={4}>Requisition</th>
            <th colSpan={2}>Stock Available?</th>
            <th colSpan={2}>Issue</th>
            {editable && <th rowSpan={2} className="action-col print-hidden" aria-label="Row actions" />}
          </tr>
          <tr>
            <th className="stock-no-col">Stock No.</th>
            <th>Unit</th>
            <th className="item-col">Description</th>
            <th className="qty-col">Qty.</th>
            <th>Yes</th>
            <th>No</th>
            <th className="qty-col">Qty.</th>
            <th>Remarks</th>
          </tr>
        </thead>
        <tbody>
          {displayLines.map((line, index) => {
            const sourceLine = editable ? (line as Line | null) : null;
            const previewLine = editable
              ? getPreviewLine(items, sourceLine)
              : (line as PreviewLine | null);
            const requested = Number(previewLine?.quantity || 0);
            const available = previewLine?.item
              ? previewLine.item.quantity >= requested
              : false;
            return (
              <tr key={sourceLine?.id || previewLine?.id || index}>
                <td>{previewLine?.item?.stock_number || ""}</td>
                <td>{previewLine?.item?.unit || ""}</td>
                <td>
                  {editable && sourceLine ? (
                    <>
                      <span>{previewLine?.item?.name || ""}</span>
                      {previewLine?.item?.description && (
                        ` — ${previewLine.item.description}`
                      )}
                    </>
                  ) : (
                    combinedItemDescription(previewLine?.item)
                  )}
                </td>
                <td className="right">
                  {editable && sourceLine ? (
                    <input
                      className="paper-cell-control right"
                      type="number"
                      min={1}
                      placeholder="Qty."
                      value={sourceLine.quantity}
                      onChange={(e) =>
                        updateLine(sourceLine.id, { quantity: e.target.value })
                      }
                    />
                  ) : (
                    previewLine?.quantity || ""
                  )}
                </td>
                <td className="center">
                  {previewLine ? (available ? "/" : "") : ""}
                </td>
                <td className="center">
                  {previewLine ? (!available ? "/" : "") : ""}
                </td>
                <td className="right">
                  {available ? previewLine?.quantity : ""}
                </td>
                <td>
                  {editable && sourceLine ? (
                    <>
                      {sourceLine.propertyUnitNumbers?.length ? <small>Property Nos: {sourceLine.propertyUnitNumbers.join(", ")}</small> : null}
                      <input
                        className="paper-cell-control"
                        value={sourceLine.remarks}
                        onChange={(e) => updateLine(sourceLine.id, { remarks: e.target.value })}
                      />
                    </>
                  ) : (
                    [previewLine?.propertyUnitNumbers?.length ? `Property Nos: ${previewLine.propertyUnitNumbers.join(", ")}` : "",
                      previewLine?.remarks || (previewLine ? "For issuance" : "")].filter(Boolean).join(" | ")
                  )}
                </td>
                {editable && (
                  <td className="center print-hidden">
                    {sourceLine && (
                      <button
                        className="flow-icon text-destructive"
                        onClick={() => removeLine(sourceLine.id)}
                        title="Remove row"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    )}
                  </td>
                )}
              </tr>
            );
          })}
        </tbody>
      </table>
      {editable && (
        <button className="flow-secondary mt-3" onClick={addLine}>
          <Plus className="h-4 w-4" /> Add Row
        </button>
      )}
      <div className="paper-purpose">
        <strong>Purpose:</strong>{" "}
        {editable ? (
          <input
            className="paper-inline-control"
            placeholder="e.g. For official supplies, maintenance, or project use"
            value={form.purpose}
            onChange={(event) =>
              onForm({ ...form, purpose: event.target.value })
            }
          />
        ) : (
          form.purpose
        )}
      </div>
      <table className="signature-table">
        <tbody>
          <tr>
            <td>Signature</td>
            <td>Requested by:</td>
            <td>Approved by:</td>
            <td>Issued by:</td>
            <td>Received by:</td>
          </tr>
          <tr>
            <td>Printed Name</td>
            <td>
              {editable ? (
                <PersonnelInput
                  className="paper-cell-control center"
                  placeholder={FORM_DEFAULTS.requestedBy}
                  value={form.requestedBy}
                  options={personnelOptions.ris_requested_by}
                  onChange={(value) =>
                    onForm({ ...form, requestedBy: value })
                  }
                />
              ) : (
                form.requestedBy
              )}
            </td>
            <td>
              {editable ? (
                <PersonnelInput
                  className="paper-cell-control center"
                  placeholder={FORM_DEFAULTS.approvedBy}
                  value={form.approvedBy}
                  options={personnelOptions.ris_approved_by}
                  onChange={(value) =>
                    onForm({ ...form, approvedBy: value })
                  }
                />
              ) : (
                form.approvedBy
              )}
            </td>
            <td>
              {editable ? (
                <PersonnelInput
                  className="paper-cell-control center"
                  placeholder={FORM_DEFAULTS.issuedBy}
                  value={form.issuedBy}
                  options={personnelOptions.ris_issued_by}
                  onChange={(value) =>
                    onForm({ ...form, issuedBy: value })
                  }
                />
              ) : (
                form.issuedBy
              )}
            </td>
            <td>
              {editable ? (
                <PersonnelInput
                  className="paper-cell-control center"
                  placeholder={FORM_DEFAULTS.receivedBy}
                  value={form.receivedBy}
                  options={personnelOptions.ris_received_by}
                  onChange={(value) =>
                    onForm({ ...form, receivedBy: value })
                  }
                />
              ) : (
                form.receivedBy
              )}
            </td>
          </tr>
          <tr>
            <td>Designation</td>
            <td>
              {editable ? (
                <input
                  className="paper-cell-control center"
                  placeholder={FORM_DEFAULTS.requestedDesignation}
                  value={form.requestedDesignation}
                  onChange={(e) =>
                    onForm({ ...form, requestedDesignation: e.target.value })
                  }
                />
              ) : (
                form.requestedDesignation
              )}
            </td>
            <td>
              {editable ? (
                <input
                  className="paper-cell-control center"
                  placeholder={FORM_DEFAULTS.approvedDesignation}
                  value={form.approvedDesignation}
                  onChange={(e) =>
                    onForm({ ...form, approvedDesignation: e.target.value })
                  }
                />
              ) : (
                form.approvedDesignation
              )}
            </td>
            <td>
              {editable ? (
                <input
                  className="paper-cell-control center"
                  placeholder={FORM_DEFAULTS.issuedDesignation}
                  value={form.issuedDesignation}
                  onChange={(e) =>
                    onForm({ ...form, issuedDesignation: e.target.value })
                  }
                />
              ) : (
                form.issuedDesignation
              )}
            </td>
            <td>
              {editable ? (
                <input
                  className="paper-cell-control center"
                  placeholder={FORM_DEFAULTS.receivedDesignation}
                  value={form.receivedDesignation}
                  onChange={(e) =>
                    onForm({ ...form, receivedDesignation: e.target.value })
                  }
                />
              ) : (
                form.receivedDesignation
              )}
            </td>
          </tr>
          <tr>
            <td>Date</td>
            <td>
              {editable ? (
                <input
                  className="paper-cell-control center"
                  type="date"
                  value={form.requestedDate}
                  onChange={(e) =>
                    onForm({ ...form, requestedDate: e.target.value })
                  }
                />
              ) : (
                shortDate(form.requestedDate)
              )}
            </td>
            <td>
              {editable ? (
                <input
                  className="paper-cell-control center"
                  type="date"
                  value={form.approvedDate}
                  onChange={(e) =>
                    onForm({ ...form, approvedDate: e.target.value })
                  }
                />
              ) : (
                shortDate(form.approvedDate)
              )}
            </td>
            <td>
              {editable ? (
                <input
                  className="paper-cell-control center"
                  type="date"
                  value={form.issuedDate}
                  onChange={(e) =>
                    onForm({ ...form, issuedDate: e.target.value })
                  }
                />
              ) : (
                shortDate(form.issuedDate)
              )}
            </td>
            <td>
              {editable ? (
                <input
                  className="paper-cell-control center"
                  type="date"
                  value={form.receivedDate}
                  onChange={(e) =>
                    onForm({ ...form, receivedDate: e.target.value })
                  }
                />
              ) : (
                shortDate(form.receivedDate)
              )}
            </td>
          </tr>
        </tbody>
      </table>
      <RisVerificationReceipt form={form} />
    </div>
  );
}

function RisVerificationReceipt({ form }: { form: RisState }) {
  const [qrDataUrl, setQrDataUrl] = useState("");
  const url = verificationUrl(form.verificationToken);
  const { data: persistedStatus } = useQuery({
    queryKey: ["risFormStatus", form.risNo],
    queryFn: () => getRisFormStatus({ data: { ris_no: form.risNo } }),
    enabled: Boolean(form.risNo),
    refetchInterval: 5000,
  });
  const status =
    persistedStatus === "approved" || persistedStatus === "issued"
      ? "approved"
      : persistedStatus === "rejected" || persistedStatus === "cancelled"
        ? "rejected"
        : "pending";
  const statusConfig = {
    approved: {
      label: "APPROVED",
      className: "ris-status-approved",
    },
    rejected: {
      label: "REJECTED",
      className: "ris-status-rejected",
    },
    pending: {
      label: "PENDING APPROVAL",
      className: "ris-status-pending",
    },
  }[status];

  useEffect(() => {
    let active = true;
    void QRCode.toDataURL(url, {
      width: 180,
      margin: 1,
      errorCorrectionLevel: "M",
    }).then((dataUrl) => {
      if (active) setQrDataUrl(dataUrl);
    });
    return () => {
      active = false;
    };
  }, [url]);

  return (
    <div className="ris-verification-receipt">
      <div className={`ris-verification-status ${statusConfig.className}`}>
        {statusConfig.label}
      </div>
      <div className="ris-verification-body">
        <div className="ris-verification-copy">
          <div className="strong">
            {status === "approved" && form.verificationStatus === "verified"
              ? "PUBLIC VERIFICATION ACTIVE"
              : status === "rejected"
                ? "REQUEST REJECTED"
                : "VERIFICATION ACTIVATES AFTER APPROVAL"}
          </div>
          <div>
            Scan this QR code to confirm this RIS through the official Supplify
            verification page. An authorized account is required.
          </div>
          <div className="strong">
            Verification Code: {form.verificationCode}
          </div>
          <div>Document Version: 1</div>
        </div>
        {qrDataUrl && (
          <img
            className="ris-verification-qr"
            src={qrDataUrl}
            alt={`Verification QR for ${form.risNo}`}
          />
        )}
      </div>
    </div>
  );
}

function RsmiPaper({
  orientation,
  reportMonth,
  onReportMonth,
  fundCluster,
  onFundCluster,
  fundClusterOptions,
  rows,
  editable,
}: {
  orientation: Orientation;
  reportMonth: string;
  onReportMonth: (month: string) => void;
  fundCluster: string;
  onFundCluster: (value: string) => void;
  fundClusterOptions?: readonly string[];
  rows: RsmiRow[];
  editable: boolean;
}) {
  const recapRows = getRsmiRecapRows(rows);
  return (
    <div className={`flow-paper ${orientation} rsmi-paper official-paper`}>
      <div className="paper-title-dark">
        Report of Supplies and Materials Issued
      </div>
      <table className="paper-grid official-meta-grid">
        <tbody>
          <tr>
            <td colSpan={2}>
              <strong>Entity Name :</strong>{" "}
              <span className="strong">
                PROVINCIAL TRAINING CENTER - DAVAO DEL NORTE
              </span>
            </td>
            <td>
              <strong>Fund Cluster :</strong>{" "}
              <FundClusterControl value={fundCluster} onChange={onFundCluster} options={fundClusterOptions} editable={editable} className="paper-inline-control strong" />
            </td>
          </tr>
          <tr>
            <td>
              <strong>Report Month :</strong>{" "}
              {editable ? (
                <input
                  className="paper-inline-control strong"
                  type="month"
                  value={reportMonth}
                  onChange={(event) => onReportMonth(event.target.value)}
                />
              ) : (
                <span className="strong">{reportMonth}</span>
              )}
            </td>
            <td colSpan={2}>
              <strong>Prepared By :</strong>{" "}
              <span className="strong">Supply and Property Division Unit</span>
            </td>
          </tr>
        </tbody>
      </table>
      <table className="paper-grid">
        <thead>
          <tr>
            <th colSpan={6}>
              To be filled up by the Supply and/or Property Division Unit
            </th>
            <th colSpan={2}>To be filled up by the Accounting Division Unit</th>
          </tr>
          <tr>
            <th>RIS No.</th>
            <th>Responsibility Center Code</th>
            <th>Stock No.</th>
            <th>Item</th>
            <th>Unit</th>
            <th>Quantity Issued</th>
            <th>Unit Cost</th>
            <th>Amount</th>
          </tr>
        </thead>
        <tbody>
          {padRows(rows, 12).map((row, index) => (
            <tr key={row?.id || index}>
              <td>{row?.icsNo || row?.risNo || ""}</td>
              <td>{row?.responsibilityCenterCode || ""}</td>
              <td>{row?.stockNo || ""}</td>
              <td>{row?.item || ""}</td>
              <td>{row?.unit || ""}</td>
              <td className="right">{row?.quantity || ""}</td>
              <td className="right">
                {row?.unitCost ? peso(row.unitCost) : ""}
              </td>
              <td className="right">{row?.amount ? peso(row.amount) : ""}</td>
            </tr>
          ))}
        </tbody>
      </table>

      <table className="paper-grid rsmi-recap">
        <thead>
          <tr>
            <th colSpan={2}>Recapitulation</th>
            <th colSpan={3}>Recapitulation</th>
          </tr>
          <tr>
            <th>Stock No.</th>
            <th>Quantity</th>
            <th>Unit Cost</th>
            <th>Total Cost</th>
            <th>UACS Object Code</th>
          </tr>
        </thead>
        <tbody>
          {padRows(recapRows, 8).map((row, index) => (
            <tr key={row?.stockNo || index}>
              <td>{row?.stockNo || ""}</td>
              <td className="right">{row?.quantity || ""}</td>
              <td className="right">
                {row?.unitCost ? peso(row.unitCost) : ""}
              </td>
              <td className="right">
                {row?.totalCost ? peso(row.totalCost) : ""}
              </td>
              <td>{row?.uacsObjectCode || ""}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <SignatureBlock
        labels={["Certified Correct", "Posted By"]}
        values={[
          `${FORM_DEFAULTS.custodian}\nTESD Specialist II`,
          `${FORM_DEFAULTS.accountingStaff}\n${FORM_DEFAULTS.accountingDesignation}`,
        ]}
      />
    </div>
  );
}

function RspiPaper({
  orientation,
  fundCluster,
  onFundCluster,
  rows,
  editable,
}: {
  orientation: Orientation;
  fundCluster: string;
  onFundCluster: (value: string) => void;
  rows: RsmiRow[];
  editable: boolean;
}) {
  const [serialNo, setSerialNo] = useState("");
  const [dateIssued, setDateIssued] = useState("");
  return (
    <div className={`flow-paper ${orientation} rspi-paper official-paper`}>
      <div className="paper-title-dark">REPORT OF SEMI-EXPENDABLE PROPERTY ISSUED</div>
      <table className="paper-grid official-meta-grid">
        <tbody>
          <tr>
            <td colSpan={6}>
              <strong>Entity Name :</strong>{" "}
              <span className="strong">
                PROVINCIAL TRAINING CENTER - DAVAO DEL NORTE
              </span>
            </td>
            <td colSpan={2}>
              <strong>Serial No:</strong>{" "}
              {editable ? (
                <input
                  className="paper-inline-control strong"
                  value={serialNo}
                  onChange={(event) => setSerialNo(event.target.value)}
                />
              ) : (
                <span className="strong">{serialNo || ""}</span>
              )}
            </td>
          </tr>
          <tr>
            <td colSpan={6}>
              <strong>Fund Cluster:</strong>{" "}
              <FundClusterControl
                value={fundCluster}
                onChange={onFundCluster}
                editable={editable}
                className="paper-inline-control strong"
              />
            </td>
            <td colSpan={2}>
              <strong>Date:</strong>{" "}
              {editable ? (
                <input
                  className="paper-inline-control strong"
                  type="date"
                  value={dateIssued}
                  onChange={(event) => setDateIssued(event.target.value)}
                />
              ) : (
                <span className="strong">{dateIssued || ""}</span>
              )}
            </td>
          </tr>
        </tbody>
      </table>
      <table className="paper-grid rspi-grid">
        <colgroup>
          <col style={{ width: "8%" }} /><col style={{ width: "11%" }} />
          <col style={{ width: "12%" }} /><col style={{ width: "18%" }} />
          <col style={{ width: "9%" }} /><col style={{ width: "9%" }} />
          <col style={{ width: "14%" }} /><col style={{ width: "19%" }} />
        </colgroup>
        <thead>
          <tr>
            <th colSpan={6}>
              To be filled out by the Property and/or Supply Division Unit
            </th>
            <th colSpan={2}>
              To be filled out by the Accounting Division Unit
            </th>
          </tr>
          <tr>
            <th>ICS No.</th>
            <th>Responsibility Center Code</th>
            <th>Semi-Expendable Property No.</th>
            <th>Item Description</th>
            <th>Unit</th>
            <th>Quantity Issued</th>
            <th>Unit Cost</th>
            <th>Amount</th>
          </tr>
        </thead>
        <tbody>
          {padRows(rows, 22).map((row, index) => (
            <tr key={row?.id || index}>
              <td>{row?.risNo || ""}</td>
              <td>{row?.responsibilityCenterCode || ""}</td>
              <td>{row?.stockNo || ""}</td>
              <td>{row?.item || ""}</td>
              <td>{row?.unit || ""}</td>
              <td className="right">{row?.quantity || ""}</td>
              <td className="right">{row?.unitCost ? peso(row.unitCost) : ""}</td>
              <td className="right">{row?.amount ? peso(row.amount) : ""}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <table className="paper-grid rspi-grid rspi-footer">
        <colgroup>
          <col style={{ width: "8%" }} /><col style={{ width: "11%" }} />
          <col style={{ width: "12%" }} /><col style={{ width: "18%" }} />
          <col style={{ width: "9%" }} /><col style={{ width: "9%" }} />
          <col style={{ width: "14%" }} /><col style={{ width: "19%" }} />
        </colgroup>
        <tbody>
          <tr>
            <td colSpan={5}>
              <div className="rspi-certification">I hereby certify to the correctness of the above information</div>
              <div className="rspi-signature-name">ENGR. JENY E. BUSCANO</div>
              <div className="rspi-signature-caption">
                Signature over Printed Name of Property and/or Supply Custodian
              </div>
            </td>
            <td colSpan={3}>
              <div className="rspi-posted-by">Posted by:</div>
              <div className="rspi-signature-name">ERICK VINCENT L. FERMIL</div>
              <div className="rspi-signature-caption">
                Signature over Printed Name of Designated Accounting Staff
              </div>
            </td>
          </tr>
        </tbody>
      </table>
    </div>
  );
}

function RegSPiPaper({
  orientation,
  fundCluster,
  onFundCluster,
  rows,
  editable,
}: {
  orientation: Orientation;
  fundCluster: string;
  onFundCluster: (value: string) => void;
  rows: RsmiRow[];
  editable: boolean;
}) {
  const [serialNo, setSerialNo] = useState("");
  const [dateIssued, setDateIssued] = useState("");
  return (
    <div className={`flow-paper ${orientation} regspi-paper official-paper`}>
      <div className="paper-title-dark">
        REGISTRY OF SEMI-EXPENDABLE PROPERTY ISSUED
      </div>
      <table className="paper-grid official-meta-grid">
        <tbody>
          <tr>
            <td colSpan={7}>
              <strong>Entity Name :</strong>{" "}
              <span className="strong">
                PROVINCIAL TRAINING CENTER - DAVAO DEL NORTE
              </span>
            </td>
            <td colSpan={8}>
              <strong>Fund Cluster:</strong>{" "}
              <FundClusterControl
                value={fundCluster}
                onChange={onFundCluster}
                editable={editable}
                className="paper-inline-control strong"
              />
            </td>
          </tr>
        </tbody>
      </table>
      <table className="paper-grid regspi-grid">
        <colgroup>
          <col style={{ width: "7%" }} /><col style={{ width: "11%" }} />
          <col style={{ width: "8%" }} /><col style={{ width: "12%" }} />
          <col style={{ width: "6%" }} /><col style={{ width: "3%" }} />
          <col style={{ width: "8%" }} /><col style={{ width: "3%" }} />
          <col style={{ width: "8%" }} /><col style={{ width: "3%" }} />
          <col style={{ width: "8%" }} /><col style={{ width: "5%" }} />
          <col style={{ width: "4%" }} /><col style={{ width: "6%" }} />
          <col style={{ width: "8%" }} />
        </colgroup>
        <thead>
          <tr>
            <th rowSpan={2}>DATE</th>
            <th colSpan={2}>Reference</th>
            <th rowSpan={2}>Item Description</th>
            <th rowSpan={2}>Estimated Useful Life</th>
            <th colSpan={2}>Issued</th>
            <th colSpan={2}>Returned</th>
            <th colSpan={2}>Re-issued</th>
            <th rowSpan={2}>Disposed</th>
            <th colSpan={2}>Balance</th>
            <th rowSpan={2}>Remarks</th>
          </tr>
          <tr>
            <th>ICS No./RSPP No.</th>
            <th>Item/Property No.</th>
            <th>Qty.</th>
            <th>Office/Officer</th>
            <th>Qty.</th>
            <th>Office/Officer</th>
            <th>Qty.</th>
            <th>Office/Officer</th>
            <th>Qty.</th>
            <th>Amount</th>
          </tr>
        </thead>
        <tbody>
          {padRows(rows, 12).map((row, index) => (
            <tr key={row?.id || index}>
              <td><span className="regspi-cell-text">{row?.date ? format(new Date(row.date), "MM/dd/yyyy") : ""}</span></td>
              <td><span className="regspi-cell-text" title={row?.icsNo || row?.risNo || ""}>{row?.icsNo || row?.risNo || ""}</span></td>
              <td><span className="regspi-cell-text" title={row?.stockNo || ""}>{row?.stockNo || ""}</span></td>
              <td><span className="regspi-cell-text" title={row?.item || ""}>{row?.item || ""}</span></td>
              <td><span className="regspi-cell-text" title={row?.usefulLife || ""}>{row?.usefulLife || ""}</span></td>
              <td className="right">{row?.movement === "issued" ? row.quantity || "" : ""}</td>
              <td><span className="regspi-cell-text" title={row?.movement === "issued" ? [row.office, row.officer].filter(Boolean).join(" / ") : ""}>{row?.movement === "issued" ? [row.office, row.officer].filter(Boolean).join(" / ") : ""}</span></td>
              <td className="right">{row?.movement === "returned" ? row.quantity || "" : ""}</td>
              <td><span className="regspi-cell-text" title={row?.movement === "returned" ? [row.office, row.officer].filter(Boolean).join(" / ") : ""}>{row?.movement === "returned" ? [row.office, row.officer].filter(Boolean).join(" / ") : ""}</span></td>
              <td className="right">{row?.movement === "reissued" ? row.quantity || "" : ""}</td>
              <td><span className="regspi-cell-text" title={row?.movement === "reissued" ? [row.office, row.officer].filter(Boolean).join(" / ") : ""}>{row?.movement === "reissued" ? [row.office, row.officer].filter(Boolean).join(" / ") : ""}</span></td>
              <td className="right">{row?.movement === "disposed" ? row.quantity || "" : ""}</td>
              <td className="right">{row?.quantity || ""}</td>
              <td className="right">{row?.amount ? peso(row.amount) : ""}</td>
              <td><span className="regspi-cell-text" title={row?.remarks || ""}>{row?.remarks || ""}</span></td>
            </tr>
          ))}
        </tbody>
      </table>
      <table className="paper-grid regspi-signatures-grid">
        <tbody>
          <tr>
            <td colSpan={8}>
              <div className="regspi-signature-top regspi-certification">I hereby certify to the correctness of the above information</div>
              <div className="regspi-signature-name">ENGR. JENY E. BUSCANO</div>
              <div className="regspi-signature-caption">
                Signature over Printed Name of Property and/or Supply Custodian
              </div>
            </td>
            <td colSpan={7}>
              <div className="regspi-signature-top regspi-posted-by">Posted by:</div>
              <div className="regspi-signature-name">ERICK VINCENT L. FERMIL</div>
              <div className="regspi-signature-caption">
                Signature over Printed Name of Designated Accounting Staff
              </div>
            </td>
          </tr>
        </tbody>
      </table>
    </div>
  );
}

function RpciPaper({
  orientation,
  startDate,
  onStartDate,
  endDate,
  onEndDate,
  fundCluster,
  onFundCluster,
  fundClusterOptions,
  rows,
  entries,
  onEntries,
  editable,
}: {
  orientation: Orientation;
  startDate: string;
  onStartDate: (date: string) => void;
  endDate: string;
  onEndDate: (date: string) => void;
  fundCluster: string;
  onFundCluster: (value: string) => void;
  fundClusterOptions?: readonly string[];
  rows: RpciRow[];
  entries: Record<string, RpciEntry>;
  onEntries: (entries: Record<string, RpciEntry>) => void;
  editable: boolean;
}) {
  function updateEntry(id: string, patch: Partial<RpciEntry>) {
    onEntries({
      ...entries,
      [id]: {
        onHand: entries[id]?.onHand ?? "",
        remarks: entries[id]?.remarks ?? "",
        ...patch,
      },
    });
  }

  return (
    <div className={`flow-paper ${orientation} rpci-paper official-paper`}>
      <div className="center strong text-[15px]">REPORT ON THE PHYSICAL COUNT OF INVENTORIES</div>
      <div className="center strong mt-1">Common-use Supplies and Equipment</div>
      <div className="center text-[9px]">(Type of Inventory Item)</div>
      <div className="center strong mt-1">
        As at{" "}
        {editable ? (
          <input
            className="paper-inline-control strong center"
            type="date"
            value={endDate}
            min={startDate}
            onChange={(event) => onEndDate(event.target.value)}
          />
        ) : shortDate(endDate)}
      </div>
      <div className="center text-[9px]">
        Coverage period: {editable ? (
          <>
            <input
              className="paper-inline-control center"
              type="date"
              value={startDate}
              max={endDate}
              onChange={(event) => onStartDate(event.target.value)}
            />{" "}-{" "}
            <span>{shortDate(endDate)}</span>
          </>
        ) : `${shortDate(startDate)} - ${shortDate(endDate)}`}
      </div>
      <div className="mt-3 text-[10px]">
        Fund Cluster:{" "}
        <FundClusterControl value={fundCluster} onChange={onFundCluster} options={fundClusterOptions} editable={editable} className="paper-inline-control strong" />
      </div>
      <div className="mt-2 text-[9px]">
        For which <span className="strong">{FORM_DEFAULTS.custodian}</span>, Provincial Training Center - Davao del Norte, is accountable.
      </div>

      <table className="paper-grid rpci-grid mt-3">
        <thead>
          <tr>
            <th rowSpan={2}>Article</th>
            <th rowSpan={2}>Description</th>
            <th rowSpan={2}>Stock Number</th>
            <th rowSpan={2}>Unit of Measure</th>
            <th rowSpan={2}>Unit Value</th>
            <th rowSpan={2}>Balance Per Card<br />(Quantity)</th>
            <th rowSpan={2}>On Hand Per Count<br />(Quantity)</th>
            <th colSpan={2}>Shortage / Overage</th>
            <th rowSpan={2}>Remarks</th>
          </tr>
          <tr><th>Quantity</th><th>Value</th></tr>
        </thead>
        <tbody>
          {padRows(rows, 18).map((row, index) => (
            <tr key={row?.id || index}>
              <td>{row?.article || ""}</td>
              <td>{row?.description || ""}</td>
              <td className="center">{row?.stockNo || ""}</td>
              <td className="center">{row?.unit || ""}</td>
              <td className="right">{row ? peso(row.unitValue) : ""}</td>
              <td className="right">{row?.cardBalance ?? ""}</td>
              <td className="right">
                {row && editable ? (
                  <input
                    className="paper-cell-control right"
                    type="number"
                    min="0"
                    value={entries[row.id]?.onHand ?? String(row.cardBalance)}
                    onChange={(event) => updateEntry(row.id, { onHand: event.target.value })}
                  />
                ) : row?.onHand ?? ""}
              </td>
              <td className="right">{row && row.varianceQuantity !== 0 ? row.varianceQuantity : ""}</td>
              <td className="right">{row && row.varianceValue !== 0 ? peso(row.varianceValue) : ""}</td>
              <td>
                {row && editable ? (
                  <input className="paper-cell-control" value={entries[row.id]?.remarks ?? ""} onChange={(event) => updateEntry(row.id, { remarks: event.target.value })} />
                ) : row?.remarks || ""}
              </td>
            </tr>
          ))}
        </tbody>
      </table>

      <div className="rpci-signatures">
        <RpcSignatory label="Certified Correct by:" name={FORM_DEFAULTS.custodian} detail="Inventory Committee Chair and Members" />
        <RpcSignatory label="Approved by:" name={FORM_DEFAULTS.approvedBy} detail="Head of Agency/Authorized Representative" />
        <RpcSignatory label="Verified by:" name="" detail="COA Representative" />
      </div>
    </div>
  );
}

function RpcSignatory({ label, name, detail }: { label: string; name: string; detail: string }) {
  return (
    <div>
      <div className="text-left text-[9px]">{label}</div>
      <div className="mt-8 border-b border-black pb-1 center strong">{name}</div>
      <div className="mt-1 center text-[8px]">{detail}</div>
    </div>
  );
}

function LineEditor({
  items,
  lines,
  onLines,
  showCost = false,
  showProductDescription = false,
  checkStock = false,
  allowAddItem = false,
  emptyMessage = "No items available.",
  remarksByItem,
  propertyFlow,
}: {
  items: Item[];
  lines: Line[];
  onLines: (lines: Line[]) => void;
  showCost?: boolean;
  showProductDescription?: boolean;
  // Remarks already recorded for the item on its IAR receipt. Filled into the
  // line when the item is picked so the RIS Remarks column inherits them.
  remarksByItem?: Record<string, string>;
  // true where the form consumes stock (RIS issuance) so the entered quantity is
  // capped and flagged against the live on-hand quantity from Inventory.
  checkStock?: boolean;
  allowAddItem?: boolean;
  emptyMessage?: string;
  propertyFlow?: PropertyFlow;
}) {
  const queryClient = useQueryClient();
  const { data: propertyUnits = [] } = useQuery({
    queryKey: ["property-units"],
    queryFn: () => listPropertyUnits() as Promise<PropertyUnit[]>,
    enabled: checkStock && propertyFlow !== "supplies",
  });
  const [itemToAdd, setItemToAdd] = useState<{ lineId: string; name: string; description: string } | null>(null);
  const { data: categories = [] } = useQuery({
    queryKey: ["categories"],
    queryFn: () => listCategories() as Promise<any[]>,
    enabled: allowAddItem,
  });

  function updateLine(id: string, patch: Partial<Line>) {
    onLines(
      lines.map((line) => (line.id === id ? { ...line, ...patch } : line)),
    );
  }

  function removeLine(id: string) {
    onLines(lines.length > 1 ? lines.filter((line) => line.id !== id) : [blankLine()]);
  }

  function remarksForItemChange(line: Line, itemId: string) {
    if (!remarksByItem) return line.remarks;
    const inherited = line.item_id ? remarksByItem[line.item_id] || "" : "";
    // Keep anything the user typed themselves; replace a remark that was only
    // inherited from the previously selected item.
    if (line.remarks.trim() && line.remarks.trim() !== inherited) return line.remarks;
    return remarksByItem[itemId] || "";
  }

  return (
    <div className="flow-scroll">
      <table className={`flow-table line-editor-table min-w-[800px] ${showProductDescription && showCost ? "has-product-description has-unit-cost min-w-[1100px]" : ""}`}>
        <thead>
          <tr>
            <th>Item</th>
            {showProductDescription && <th>Product Description</th>}
            <th className="text-right">Available</th>
            <th className="text-right">Quantity</th>
            {showCost && <th className="text-right">Unit Cost</th>}
            <th>Remarks</th>
            <th></th>
          </tr>
        </thead>
        <tbody>
          {items.length === 0 && (
            <tr>
              <td colSpan={5 + Number(showCost) + Number(showProductDescription)} className="px-3 py-6 text-center text-muted-foreground">
                {emptyMessage}
              </td>
            </tr>
          )}
          {lines.map((line) => {
            const item = items.find(
              (candidate) => candidate.id === line.item_id,
            );
            // Live on-hand quantity coming straight from Inventory.
            const selectedLots = selectedPriceLots(item, line);
            const selectedGroup = (selectedLots.length ? priceGroups(item).find((group) => group.lots.some((lot) => selectedLots.some((selected) => selected.id === lot.id))) : undefined)
              || (checkStock ? priceGroups(item)[0] : undefined);
            const availableQty = item
              ? (checkStock && item.price_balances?.length
                ? Number(selectedGroup?.quantity ?? 0)
                : Number(item.quantity) || 0)
              : null;
            const lineQty = Number(line.quantity) || 0;
            // IAR receives stock, so zero on-hand is valid before posting a
            // receipt. Only stock-consuming forms (RIS) should flag it.
            const outOfStock = checkStock && availableQty !== null && availableQty <= 0;
            const exceedsStock =
              checkStock &&
              availableQty !== null &&
              lineQty > 0 &&
              lineQty > availableQty;
            return (
              <tr key={line.id}>
                <td>
                  <ItemLookup
                    items={items}
                    className="flow-input"
                    displayNameOnly
                    value={line.item_id}
                    onChange={(itemId) => {
                      const selected = items.find((candidate) => candidate.id === itemId);
                      const firstGroup = priceGroups(selected)[0];
                      updateLine(line.id, {
                        item_id: itemId,
                        propertyUnitIds: [],
                        propertyUnitNumbers: [],
                        priceLotId: firstGroup?.lots[0]?.id || "",
                        priceLotIds: firstGroup?.lots.map((lot) => lot.id) || [],
                        remarks: remarksForItemChange(line, itemId),
                        ...(showCost ? { unitCost: selected ? String(Number(selected.acquisition_cost || 0)) : "" } : {}),
                        ...(showProductDescription ? { productDescription: selected?.description || "" } : {}),
                      });
                    }}
                    onAddMissingItem={allowAddItem ? (name, description) => setItemToAdd({ lineId: line.id, name, description }) : undefined}
                    productDescription={line.productDescription || ""}
                    pricePicker={checkStock}
                    onSelectPrice={checkStock ? (itemId, lots, unitCost) => updateLine(line.id, {
                      item_id: itemId,
                      propertyUnitIds: [],
                      propertyUnitNumbers: [],
                      priceLotId: lots[0]?.id || "",
                      priceLotIds: lots.map((lot) => lot.id),
                      unitCost: String(unitCost),
                      quantity: "",
                      remarks: remarksForItemChange(line, itemId),
                    }) : undefined}
                    placeholder="Type item name or description"
                  />
                  {checkStock && item?.inventory_classification !== "expendable_supply" && item && propertyFlow !== "supplies" && (
                    <div className="mt-2 max-h-36 overflow-y-auto rounded border border-border p-2 text-xs" aria-label="Select physical properties">
                      <div className="mb-1 font-semibold">Physical properties ({line.propertyUnitIds?.length || 0} selected)</div>
                      {propertyUnits.filter((unit) => unit.item_id === item.id
                        && (!selectedLots.length || selectedLots.some((lot) => lot.id === unit.iar_item_id))
                        && ["available", "returned"].includes(unit.status)
                        && !unit.needs_review
                        && !lines.some((other) => other.id !== line.id && other.propertyUnitIds?.includes(unit.id)))
                        .map((unit) => (
                          <label key={unit.id} className="flex items-center gap-2 py-1">
                            <input type="checkbox" checked={line.propertyUnitIds?.includes(unit.id) || false}
                              onChange={(event) => {
                                const next = event.target.checked
                                  ? [...(line.propertyUnitIds || []), unit.id]
                                  : (line.propertyUnitIds || []).filter((id) => id !== unit.id);
                                updateLine(line.id, { propertyUnitIds: next,
                                  propertyUnitNumbers: next.map((id) => propertyUnits.find((entry) => entry.id === id)?.property_number || id),
                                  quantity: String(next.length) });
                              }} />
                            <span>{unit.property_number}</span>
                            <span className="text-muted-foreground">₱{Number(unit.unit_cost).toFixed(2)}</span>
                          </label>
                        ))}
                      {propertyUnits.some((unit) => unit.item_id === item.id && unit.needs_review) && (
                        <p className="mt-1 text-amber-700">Historical units must be reconciled in a property form before issuance.</p>
                      )}
                    </div>
                  )}
                </td>
                {showProductDescription && (
                  <td>
                    <AutoResizeTextarea
                      className="flow-input product-description-input"
                      rows={2}
                      label="Product Description"
                      value={line.productDescription ?? item?.description ?? ""}
                      onChange={(value) => updateLine(line.id, { productDescription: value })}
                    />
                  </td>
                )}
                <td className="text-right tabular-nums">
                  {item
                    ? outOfStock
                      ? (
                        <span className="font-semibold text-destructive">
                          Out of stock
                        </span>
                      )
                      : `${availableQty} ${item.unit}`
                    : "-"}
                </td>
                <td>
                  <input
                    className={`flow-input text-right${
                      exceedsStock
                        ? " border-destructive ring-1 ring-destructive"
                        : ""
                    }`}
                    type="number"
                    min={1}
                    max={
                      checkStock && availableQty !== null && availableQty > 0
                        ? availableQty
                        : undefined
                    }
                    placeholder="Qty."
                    aria-invalid={exceedsStock || undefined}
                    value={line.quantity}
                    onChange={(e) =>
                      updateLine(line.id, { quantity: e.target.value })
                    }
                  />
                  {exceedsStock && (
                    <p className="mt-1 text-[11px] font-medium text-destructive">
                      {outOfStock
                        ? "Out of stock"
                        : `Only ${availableQty} ${item?.unit} available`}
                    </p>
                  )}
                </td>
                {showCost && (
                  <td>
                    <input
                      className="flow-input text-right"
                      type="text"
                      inputMode="decimal"
                      autoComplete="off"
                      placeholder="0.00"
                      aria-label="Unit cost"
                      value={line.unitCost !== "" ? line.unitCost : item ? String(Number(item.acquisition_cost || 0)) : ""}
                      onChange={(e) =>
                        updateLine(line.id, { unitCost: e.target.value })
                      }
                    />
                  </td>
                )}
                <td>
                  <input
                    className="flow-input"
                    placeholder="Optional remarks"
                    value={line.remarks}
                    onChange={(e) =>
                      updateLine(line.id, { remarks: e.target.value })
                    }
                  />
                </td>
                <td className="text-right">
                  <button
                    className="flow-icon text-destructive"
                    onClick={() => removeLine(line.id)}
                    title="Remove line"
                  >
                    <Trash2 className="h-4 w-4" />
                  </button>
                </td>
              </tr>
            );
          })}
        </tbody>
        <tfoot>
          <tr>
            <td colSpan={5 + Number(showCost) + Number(showProductDescription)}>
              <button
                className="flow-secondary"
                disabled={items.length === 0}
                onClick={() => onLines([...lines, blankLine()])}
              >
                <Plus className="h-4 w-4" /> Add Item
              </button>
            </td>
          </tr>
        </tfoot>
      </table>
      {itemToAdd && allowAddItem && (
        <ItemDialog
          editing={null}
          cats={categories}
          initialName={itemToAdd.name}
          initialDescription={itemToAdd.description}
          propertyFlow={propertyFlow as "supplies" | "semi-expendable" | "ppe"}
          onClose={() => setItemToAdd(null)}
          onCategoryCreated={() => { void queryClient.invalidateQueries({ queryKey: ["categories"] }); }}
          onSaved={(createdItem) => {
            if (!createdItem?.id) throw new Error("Saved item did not return an inventory ID.");
            queryClient.setQueryData<Item[]>(["items"], (current) => current
              ? [...current.filter((item) => item.id !== createdItem.id), createdItem]
              : [createdItem]);
            onLines(lines.map((line) => line.id === itemToAdd.lineId
              ? {
                  ...line,
                  item_id: createdItem.id,
                  productDescription: createdItem.description || line.productDescription,
                  unitCost: line.unitCost.trim() || Number(createdItem.acquisition_cost) <= 0
                    ? line.unitCost
                    : String(createdItem.acquisition_cost),
                }
              : line));
            setItemToAdd(null);
            void queryClient.invalidateQueries({ queryKey: ["items"] });
          }}
        />
      )}
    </div>
  );
}

function FlowSupportPanel({
  placement,
  stats,
  inventoryItems,
  iarReceiptItems,
  isLoadingIarReceiptItems,
  iarReceiptItemsError,
  risFormRecords,
  isLoadingRisFormRecords,
  risFormRecordsError,
  reportMonth,
  onSelectIarReceipt,
  loadingIarReceiptId,
  onSelectRisIssue,
  loadingRisIssueId,
  onBackup,
  canBackup,
}: {
  placement: "side" | "bottom";
  stats: FlowStats;
  inventoryItems: Item[];
  iarReceiptItems: any[];
  isLoadingIarReceiptItems: boolean;
  iarReceiptItemsError?: string;
  risFormRecords: any[];
  isLoadingRisFormRecords: boolean;
  risFormRecordsError?: string;
  reportMonth: string;
  onSelectIarReceipt: (transaction: Transaction) => Promise<void>;
  loadingIarReceiptId: string;
  onSelectRisIssue: (transaction: Transaction) => Promise<void>;
  loadingRisIssueId: string;
  onBackup: () => Promise<Record<string, unknown[]>>;
  canBackup: boolean;
}) {
  const isBottom = placement === "bottom";
  const [backupBusy, setBackupBusy] = useState(false);
  const iarRows: Transaction[] = iarReceiptItems.slice(0, 8).map((row: any) => ({
    id: row.id,
    item_id: row.item_id,
    type: "IN",
    quantity: row.quantity,
    staff_name: null,
    remarks: `IAR ${row.iar?.iar_no || ""}`,
    created_at: row.created_at,
    source_form_type: "IAR",
    source_form_id: row.iar_id,
    product_description: row.product_description,
    item: row.item,
  }));
  const risRows: Transaction[] = risFormRecords
    .map((form: any) => ({
      id: String(form.id),
      item_id: "",
      type: "OUT" as const,
      quantity: Number(form.quantity || 0),
      staff_name: null,
      remarks: `RIS ${form.ris_no || ""}`,
      created_at: String(form.created_at || ""),
      source_form_type: "RIS",
      source_form_id: String(form.id),
      item: {
        id: "",
        name: String(form.item_name || "No item listed"),
        quantity: Number(form.quantity || 0),
        unit: String(form.unit || "pcs"),
      },
      display_status: risStatusLabel(form.status),
    }))
    .sort((a, b) => new Date(b.created_at).getTime() - new Date(a.created_at).getTime())
    .slice(0, 8);

  function exportSummary() {
    exportCSV(
      [
        { metric: "Active Stage", value: stats.activeStage },
        { metric: "IAR Receipts", value: stats.iarReceipts },
        { metric: "RIS Issues", value: stats.risIssues },
        { metric: "Issued This Month", value: stats.issuedThisMonth },
      ],
      `forms-summary-${reportMonth}`,
    );
  }

  async function downloadBackup() {
    setBackupBusy(true);
    try {
      const tables = await onBackup();
      const backup = {
        format: "supplify-forms-flow-backup",
        version: 1,
        created_at: new Date().toISOString(),
        tables,
      };
      const blob = new Blob([JSON.stringify(backup, null, 2)], { type: "application/json" });
      const url = URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = url;
      link.download = `forms-flow-backup-${new Date().toISOString().replace(/[:.]/g, "-")}.json`;
      document.body.appendChild(link);
      link.click();
      link.remove();
      window.setTimeout(() => URL.revokeObjectURL(url), 1000);
      toast.success("Forms Flow backup downloaded.");
    } catch (error) {
      toast.error(`Backup failed: ${errorMessage(error)}`);
    } finally {
      setBackupBusy(false);
    }
  }

  return (
    <aside className="space-y-4">
      <div className="flex items-center justify-between gap-3">
        <div>
          <div className="text-sm font-semibold">Flow Summary</div>
          <div className="text-xs text-muted-foreground">Quick actions for this form dashboard</div>
        </div>
        <div className="flex items-center gap-1">
          {canBackup && <button
            type="button"
            onClick={() => void downloadBackup()}
            disabled={backupBusy}
            className="inline-flex items-center gap-1 rounded-md border border-border bg-card px-2.5 py-2 text-xs font-medium text-muted-foreground hover:bg-accent hover:text-foreground disabled:opacity-50"
            title="Download Forms Flow data backup"
          >
            <Download className="h-3.5 w-3.5" /> {backupBusy ? "Backing up…" : "Backup"}
          </button>}
          <SummaryActions onExport={exportSummary} onPrint={() => window.print()} />
        </div>
      </div>
      <div
        className={`grid grid-cols-2 gap-3 ${isBottom ? "xl:grid-cols-4" : ""}`}
      >
        <SupportCard label="Active Stage" value={stats.activeStage} />
        <SupportCard label="IAR Receipts" value={stats.iarReceipts} />
        <SupportCard label="RIS Issues" value={stats.risIssues} />
        <SupportCard label="Issued This Month" value={stats.issuedThisMonth} />
      </div>

      <div className={isBottom ? "grid gap-4 xl:grid-cols-2" : "space-y-4"}>
        <SupportTable
          title="Recent IAR Receipts"
          rows={iarRows}
          onSelectRow={onSelectIarReceipt}
          loadingRowId={loadingIarReceiptId}
          actionLabel="Load IAR"
          empty="No IAR receipts posted yet."
          loading={isLoadingIarReceiptItems}
          error={iarReceiptItemsError}
        />
        <SupportTable
          title="Recent RIS Issues"
          rows={risRows}
          onSelectRow={onSelectRisIssue}
          loadingRowId={loadingRisIssueId}
          actionLabel="Load RIS"
          empty="No RIS records found."
          loading={isLoadingRisFormRecords}
          error={risFormRecordsError}
          showStatus
        />

        <section
          className={`rounded-lg border border-border bg-card ${isBottom ? "xl:col-span-2" : ""}`}
        >
          <div className="border-b border-border px-3 py-2 text-sm font-semibold">
            Inventory Items
          </div>
          <div className="flow-scroll border-0 rounded-none max-h-72">
            <table className="flow-table min-w-[560px] text-xs">
              <thead>
                <tr>
                  <th>Item</th>
                  <th>Unit</th>
                  <th className="text-right">Current Qty.</th>
                  <th>Status</th>
                </tr>
              </thead>
              <tbody>
                {inventoryItems.slice(0, 12).map((item) => (
                  <tr key={item.id}>
                    <td>{displayItemName(item.name)}</td>
                    <td>{item.unit}</td>
                    <td className="text-right tabular-nums">{item.quantity}</td>
                    <td>{item.quantity > 0 ? "Available" : "Out"}</td>
                  </tr>
                ))}
                {inventoryItems.length === 0 && (
                  <tr>
                    <td
                      colSpan={4}
                      className="px-3 py-6 text-center text-muted-foreground"
                    >
                      No inventory items found.
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        </section>
      </div>

      <div className="sr-only">Report month: {reportMonth}</div>
    </aside>
  );
}

function SupportCard({
  label,
  value,
}: {
  label: string;
  value: string | number;
}) {
  return (
    <div className="rounded-lg border border-border bg-card p-3">
      <div className="text-xs uppercase text-muted-foreground">{label}</div>
      <div className="mt-1 truncate text-lg font-semibold tabular-nums">
        {value}
      </div>
    </div>
  );
}

function SupportTable({
  title,
  rows,
  onSelectRow,
  loadingRowId,
  actionLabel,
  empty,
  loading = false,
  error,
  showStatus = false,
}: {
  title: string;
  rows: Transaction[];
  onSelectRow?: (row: Transaction) => Promise<void>;
  loadingRowId?: string;
  actionLabel?: string;
  empty: string;
  loading?: boolean;
  error?: string;
  showStatus?: boolean;
}) {
  return (
    <section className="rounded-lg border border-border bg-card">
      <div className="border-b border-border px-3 py-2 text-sm font-semibold">
        {title}
      </div>
      <div className="flow-scroll border-0 rounded-none max-h-72">
        <table className="flow-table min-w-[560px] text-xs">
          <thead>
            <tr>
              <th>Reference</th>
              <th>Item</th>
              <th className="text-right">Qty.</th>
              <th>Date</th>
              {showStatus && <th>Status</th>}
            </tr>
          </thead>
          <tbody>
            {rows.map((row) => (
              <tr
                key={row.id}
                onClick={onSelectRow ? () => void onSelectRow(row) : undefined}
                onKeyDown={onSelectRow ? (event) => {
                  if (event.key === "Enter" || event.key === " ") {
                    event.preventDefault();
                    void onSelectRow(row);
                  }
                } : undefined}
                tabIndex={onSelectRow ? 0 : undefined}
                role={onSelectRow ? "button" : undefined}
                aria-label={onSelectRow ? `${actionLabel || "Open"} ${displayTransactionReference(row.remarks)} in form` : undefined}
                aria-busy={loadingRowId === row.id}
                className={onSelectRow ? "cursor-pointer hover:bg-accent/50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-primary" : undefined}
              >
                <td>{displayTransactionReference(row.remarks)}</td>
                <td>{row.item?.name || "-"}{row.product_description && <small className="block text-muted-foreground">{row.product_description}</small>}</td>
                <td className="text-right tabular-nums">{row.quantity}</td>
                <td>{format(new Date(row.created_at), "MMM d, yyyy")}</td>
                {showStatus && (
                  <td>
                    <span className={`inline-flex rounded-md border px-2 py-1 text-[11px] font-semibold ${
                      row.display_status === "Approved"
                        ? "border-success/30 bg-success/15 text-success"
                        : row.display_status === "Rejected"
                          ? "border-destructive/30 bg-destructive/15 text-destructive"
                          : "border-warning/30 bg-warning/15 text-warning-foreground"
                    }`}>
                      {row.display_status || "Pending"}
                    </span>
                  </td>
                )}
              </tr>
            ))}
            {error && rows.length === 0 && (
              <tr>
                <td colSpan={showStatus ? 5 : 4} className="px-3 py-6 text-center text-destructive">
                  Could not load records: {error}
                </td>
              </tr>
            )}
            {loading && rows.length === 0 && !error && (
              <tr>
                <td colSpan={showStatus ? 5 : 4} className="px-3 py-6 text-center text-muted-foreground">
                  Loading records…
                </td>
              </tr>
            )}
            {rows.length === 0 && !loading && !error && (
              <tr>
                <td
                  colSpan={showStatus ? 5 : 4}
                  className="px-3 py-6 text-center text-muted-foreground"
                >
                  {empty}
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
    </section>
  );
}

function PaperHeader({
  title,
  formNo,
  editable,
  onFormNo,
}: {
  title: string;
  formNo: string;
  editable?: boolean;
  onFormNo?: (value: string) => void;
}) {
  return (
    <>
      <div className="paper-header">
        <div className="logo-box">LOGO</div>
        <div className="org-box">
          <div className="org-name">Government Stock Manager</div>
          <div className="org-address">Supplies and Materials Management</div>
        </div>
        <div className="form-no-box">
          <div className="small-label">Form No.</div>
          <div>
            {editable && onFormNo ? (
              <input
                className="paper-meta-control"
                value={formNo}
                onChange={(event) => onFormNo(event.target.value)}
              />
            ) : (
              formNo
            )}
          </div>
        </div>
      </div>
      <div className="paper-title-dark">{title}</div>
    </>
  );
}

function PaperMeta({
  label,
  value,
  editable,
  type = "text",
  onChange,
}: {
  label: string;
  value?: string;
  editable?: boolean;
  type?: string;
  onChange?: (value: string) => void;
}) {
  return (
    <div className="paper-meta-cell">
      <span>{label}:</span>{" "}
      {editable && onChange ? (
        <input
          className="paper-meta-control"
          type={type}
          placeholder={`Enter ${label.toLowerCase()}`}
          value={value || ""}
          onChange={(event) => onChange(event.target.value)}
        />
      ) : (
        value || ""
      )}
    </div>
  );
}

function SignatureBlock({
  labels,
  values,
}: {
  labels: string[];
  values: string[];
}) {
  return (
    <div
      className="signature-block"
      style={{
        gridTemplateColumns: `repeat(${labels.length}, minmax(0, 1fr))`,
      }}
    >
      {labels.map((label, index) => (
        <div key={label}>
          <div className="signature-line">{values[index] || ""}</div>
          <div className="signature-label">{label}</div>
        </div>
      ))}
    </div>
  );
}

function FormTitle({ title, subtitle }: { title: string; subtitle: string }) {
  return (
    <div className="border-b border-border px-4 py-3">
      <h2 className="text-lg font-semibold">{title}</h2>
      <p className="text-sm text-muted-foreground">{subtitle}</p>
    </div>
  );
}

function FlowOptionsRow({
  title,
  subtitle,
  options,
  maxPerRow = 3,
}: {
  title: string;
  subtitle: string;
  options: React.ReactNode;
  maxPerRow?: number;
}) {
  return (
    <div className="space-y-4">
      <FormTitle title={title} subtitle={subtitle} />
      <div className="flow-options-form">
        <div className="flow-options-form-inner">{options}</div>
      </div>
    </div>
  );
}

function FlowField({
  label,
  children,
}: {
  label: string;
  children: React.ReactNode;
}) {
  return (
    <label className="block">
      <span className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
        {label}
      </span>
      <div className="mt-1">{children}</div>
    </label>
  );
}

function AutoResizeTextarea({
  className,
  value,
  onChange,
  rows = 2,
  label,
}: {
  className: string;
  value: string;
  onChange: (value: string) => void;
  rows?: number;
  label?: string;
}) {
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);

  useLayoutEffect(() => {
    const textarea = textareaRef.current;
    if (!textarea) return;
    textarea.style.height = "auto";
    textarea.style.height = `${textarea.scrollHeight}px`;
  }, [value]);

  return (
    <textarea
      ref={textareaRef}
      className={className}
      rows={rows}
      aria-label={label}
      value={value}
      onChange={(event) => onChange(event.target.value)}
    />
  );
}

function FlowActions({ children }: { children: React.ReactNode }) {
  return (
    <div className="flex justify-end gap-2 border-t border-border pt-4">
      {children}
    </div>
  );
}

function ItemLookup({
  items,
  value,
  onChange,
  onAddMissingItem,
  productDescription = "",
  className,
  placeholder = "Type item name or description",
  displayNameOnly = false,
  searchOnly = false,
  pricePicker = false,
  onSelectPrice,
}: {
  items: Item[];
  value: string;
  onChange: (itemId: string) => void;
  onAddMissingItem?: (name: string, description: string) => void;
  productDescription?: string;
  className: string;
  placeholder?: string;
  displayNameOnly?: boolean;
  searchOnly?: boolean;
  pricePicker?: boolean;
  onSelectPrice?: (itemId: string, lots: NonNullable<Item["price_balances"]>, unitCost: number) => void;
}) {
  const listId = useRef(`item-lookup-${createId()}`).current;
  const rootRef = useRef<HTMLDivElement | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const popupRef = useRef<HTMLDivElement | null>(null);
  const isTypingRef = useRef(false);
  const selected = items.find((item) => item.id === value);
  const displayLabel = (item?: Item | null) => displayNameOnly ? displayItemName(item?.name) : itemLabel(item);
  const [text, setText] = useState(() => displayLabel(selected));
  const [open, setOpen] = useState(false);
  const [activeIndex, setActiveIndex] = useState(-1);
  const [popupPosition, setPopupPosition] = useState<{ top: number; left: number; width: number; maxHeight: number } | null>(null);

  const updatePopupPosition = () => {
    const rect = inputRef.current?.getBoundingClientRect();
    if (!rect || typeof window === "undefined") return;
    const roomBelow = window.innerHeight - rect.bottom - 8;
    const openBelow = roomBelow >= 180;
    const maxHeight = Math.max(120, Math.min(360, openBelow ? roomBelow : rect.top - 16, window.innerHeight - 24));
    const top = openBelow ? rect.bottom + 4 : Math.max(8, rect.top - maxHeight - 4);
    const width = Math.min(Math.max(rect.width, pricePicker ? 360 : 260), window.innerWidth - 16);
    const left = Math.max(8, Math.min(rect.left, window.innerWidth - width - 8));
    setPopupPosition({ top, left, width, maxHeight });
  };

  useEffect(() => {
    if (isTypingRef.current) return;
    if (value) {
      setText(displayLabel(selected));
    }
  }, [items, value, displayNameOnly]);

  useEffect(() => {
    if (!open) return;
    const closeOnOutsidePointer = (event: PointerEvent) => {
      const target = event.target as Node;
      if (!rootRef.current?.contains(target) && !popupRef.current?.contains(target)) setOpen(false);
    };
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key === "Escape") setOpen(false);
    };
    document.addEventListener("pointerdown", closeOnOutsidePointer);
    document.addEventListener("keydown", closeOnEscape);
    return () => {
      document.removeEventListener("pointerdown", closeOnOutsidePointer);
      document.removeEventListener("keydown", closeOnEscape);
    };
  }, [open]);

  useLayoutEffect(() => {
    if (!open) return;
    updatePopupPosition();
    const onScrollOrResize = () => updatePopupPosition();
    window.addEventListener("resize", onScrollOrResize);
    window.addEventListener("scroll", onScrollOrResize, true);
    return () => {
      window.removeEventListener("resize", onScrollOrResize);
      window.removeEventListener("scroll", onScrollOrResize, true);
    };
  }, [open, text, items, pricePicker]);

  function handleText(next: string) {
    setText(next);
    setActiveIndex(-1);
    setOpen(true);
    isTypingRef.current = true;
    if (searchOnly) return;
    const normalized = next.trim().toLocaleLowerCase();
    const byLabel = items.filter((item) => itemLabel(item).toLocaleLowerCase() === normalized);
    const byCode = items.filter((item) =>
      [item.stock_number, item.barcode_value, item.qr_code_value]
        .some((code) => String(code || "").toLocaleLowerCase() === normalized),
    );
    const byName = items.filter((item) => displayItemName(item.name).toLocaleLowerCase() === normalized);
    const match = byLabel.length === 1 ? byLabel[0]
      : byCode.length === 1 ? byCode[0]
        : byName.length === 1 ? byName[0] : undefined;
    // Search-only pickers keep current selection while text is incomplete.
    // Editable form rows clear stale ids so unmatched text cannot post against
    // a previous item.
    if (match && !pricePicker) {
      setText(displayLabel(match));
      setOpen(false);
      isTypingRef.current = false;
      onChange(match.id);
    } else if (!displayNameOnly) {
      onChange("");
    }
  }

  const words = text
    .toLocaleLowerCase()
    .split(/\s+/)
    .filter(Boolean);
  const matches = items.filter((item) => {
    const searchable = itemSearchText(item);
    return words.length === 0 || words.every((word) => searchable.includes(word));
  });

  const normalizedName = text.trim().toLocaleLowerCase();
  const normalizedDescription = productDescription.trim().toLocaleLowerCase();
  const exactCombinationExists = items.some((item) =>
    displayItemName(item.name).toLocaleLowerCase() === normalizedName &&
    (item.description || "").trim().toLocaleLowerCase() === normalizedDescription,
  );
  const canAddVariant = displayNameOnly && items.some((item) =>
    displayItemName(item.name).toLocaleLowerCase() === normalizedName,
  ) && !exactCombinationExists;
  const showAddItem = Boolean(onAddMissingItem && text.trim() && (matches.length === 0 || canAddVariant));

  return (
    <div ref={rootRef} className="relative min-w-0">
      <input
        ref={inputRef}
        className={className}
        value={text}
        placeholder={placeholder}
        role="combobox"
        aria-autocomplete="list"
        aria-expanded={open}
        aria-controls={listId}
        onChange={(event) => handleText(event.target.value)}
        onFocus={() => setOpen(true)}
        onKeyDown={(event) => {
          if (event.key === "ArrowDown" && matches.length > 0) {
            event.preventDefault();
            setOpen(true);
            setActiveIndex((index) => Math.min(index + 1, Math.min(matches.length, 20) - 1));
          } else if (event.key === "ArrowUp" && matches.length > 0) {
            event.preventDefault();
            setActiveIndex((index) => Math.max(index - 1, 0));
          } else if (event.key === "Enter" && open && (matches[activeIndex] || (searchOnly && matches.length === 1))) {
            event.preventDefault();
            const item = matches[activeIndex] || matches[0];
            setText(displayLabel(item));
            isTypingRef.current = false;
            onChange(item.id);
            setOpen(false);
          }
        }}
        autoComplete="off"
      />
      {open && text.trim() && (matches.length > 0 || showAddItem) && popupPosition && typeof document !== "undefined" && createPortal(
        <div ref={popupRef} id={listId} className="fixed overflow-y-auto rounded-lg border border-border bg-popover p-1 text-popover-foreground shadow-2xl ring-1 ring-black/10" style={{ top: popupPosition.top, left: popupPosition.left, width: popupPosition.width, maxHeight: popupPosition.maxHeight, zIndex: 10000 }}>
          {matches.length > 0 ? (
            <div role="listbox" aria-label="Matching inventory items" className="p-1">
              {matches.map((item, index) => (
                <div key={item.id} role="option" aria-selected={item.id === value} className={`cursor-pointer rounded px-2.5 py-2 text-left text-sm ${index === activeIndex ? "bg-accent" : ""}`}>
                  <button
                    type="button"
                    className="block w-full cursor-pointer text-left"
                    onMouseDown={(event) => event.preventDefault()}
                    onClick={() => { setText(displayLabel(item)); isTypingRef.current = false; onChange(item.id); setOpen(false); }}
                  >
                    <span className="block truncate font-medium">{displayItemName(item.name)}</span>
                    {item.description && <span className="block truncate text-xs text-muted-foreground">{item.description}</span>}
                    <span className="block truncate text-[11px] text-muted-foreground">Stock {item.stock_number || "unassigned"} · {item.unit} · {item.price_balances?.length ? `${item.price_balances.length} price identities` : peso(Number(item.acquisition_cost || 0))}</span>
                  </button>
                  {pricePicker && item.price_balances?.length ? (
                    <div className="mt-2 space-y-1 border-t border-border pt-2" aria-label={`Available prices for ${displayItemName(item.name)}`}>
                      {priceGroups(item).map((group) => (
                        <button key={Math.round(group.unit_cost * 100)} type="button" className="flex min-h-11 w-full items-center justify-between gap-4 rounded-md border border-border/70 px-3 py-2 text-left text-sm hover:bg-accent" onMouseDown={(event) => event.preventDefault()} onClick={() => {
                          setText(displayLabel(item));
                          isTypingRef.current = false;
                          onSelectPrice?.(item.id, group.lots, group.unit_cost);
                          setOpen(false);
                        }}>
                          <span>₱ {peso(group.unit_cost)}</span><strong>{group.quantity} {item.unit} available</strong>
                        </button>
                      ))}
                    </div>
                  ) : null}
                </div>
              ))}
            </div>
          ) : (
            <p className="px-3 py-2 text-xs text-muted-foreground">No matching inventory item.</p>
          )}
          {showAddItem && (
            <div className="border-t border-border p-1">
              <button
                type="button"
                className="flex w-full items-center gap-2 rounded px-2.5 py-2 text-left text-sm font-medium text-primary hover:bg-accent"
                onMouseDown={(event) => event.preventDefault()}
                onClick={() => { onAddMissingItem?.(text.trim(), productDescription.trim()); setOpen(false); }}
              >
                <Plus className="h-4 w-4" /> Add Item “{text.trim()}”
              </button>
            </div>
          )}
        </div>,
        document.body,
      )}
    </div>
  );
}

function PersonnelInput({
  value,
  onChange,
  options = [],
  className,
  placeholder,
  required = false,
  invalid = false,
}: {
  value: string;
  onChange: (value: string) => void;
  options?: string[];
  className: string;
  placeholder: string;
  required?: boolean;
  invalid?: boolean;
}) {
  const listId = useRef(`personnel-${createId()}`).current;
  return (
    <>
      <input
        className={`${className} ${invalid ? "border-red-500 ring-1 ring-red-500 focus:border-red-500 focus:ring-red-500" : ""}`}
        list={listId}
        value={value}
        placeholder={placeholder}
        required={required}
        aria-invalid={invalid}
        autoComplete="off"
        onChange={(event) => onChange(event.target.value)}
      />
      <datalist id={listId}>
        {options.map((name) => (
          <option key={name} value={name} />
        ))}
      </datalist>
    </>
  );
}

function normalizePrintControls(root: HTMLElement) {
  root.querySelectorAll("select").forEach((select) => {
    const selectedText = select.value
      ? select.options[select.selectedIndex]?.textContent?.trim() || ""
      : "";
    replaceControlWithText(select, selectedText);
  });

  root.querySelectorAll("input").forEach((input) => {
    const value =
      input.type === "date" && input.value ? shortDate(input.value) : input.value;
    replaceControlWithText(input, value || "");
  });

  root.querySelectorAll("textarea").forEach((textarea) => {
    replaceControlWithText(textarea, textarea.value || "");
  });
}

function replaceControlWithText(control: HTMLElement, value: string) {
  const span = document.createElement("span");
  span.className = `${control.className} paper-print-value`;
  span.textContent = value;
  control.replaceWith(span);
}

function blankLine(): Line {
  return {
    id: createId(),
    item_id: "",
    quantity: "",
    unitCost: "",
    remarks: "",
  };
}

function makeFormNumber(prefix: "IAR" | "RIS" | "ICS", date: string) {
  if (prefix === "RIS" || prefix === "ICS") return `${date}-0000001`;
  return `${prefix}-${date}-0000001`;
}

function incrementRisNumber(current: string, date: string) {
  const match = current.match(/^(\d{4}-\d{2}-\d{2})-(\d+)$/);
  if (!match || match[1] !== date) return `${date}-0000002`;
  return `${date}-${String(Number(match[2]) + 1).padStart(7, "0")}`;
}

function incrementIcsNumber(current: string, date: string) {
  const match = current.match(/^(?:ICS-)?(\d{4}-\d{2}-\d{2})-(\d+)$/);
  if (!match || match[1] !== date) return `${date}-0000001`;
  return `${date}-${String(Number(match[2]) + 1).padStart(7, "0")}`;
}

async function reserveNextRisNumber(date: string) {
  try {
    return await reserveNextFormNumber({
      data: { prefix: "RIS", date },
    });
  } catch (error) {
    console.error("Unable to reserve RIS number:", errorMessage(error));
    return "";
  }
}

async function reserveNextIarNumber(date: string) {
  try {
    return await reserveNextFormNumber({ data: { prefix: "IAR", date } });
  } catch (error) {
    console.error("Unable to reserve IAR number:", errorMessage(error));
    return "";
  }
}

async function reserveNextIcsNumber(date: string) {
  try {
    return await reserveNextFormNumber({
      data: { prefix: "ICS", date },
    });
  } catch (error) {
    console.error("Unable to reserve ICS number:", errorMessage(error));
    return "";
  }
}

async function rememberPersonnel(role: PersonnelRole, personName: string) {
  const person_name = personName.trim();
  if (!person_name) return;
  try {
    await rememberFormPersonnel({ data: { role, person_name } });
  } catch (error) {
    console.error("Unable to remember form personnel:", errorMessage(error));
  }
}

function createVerificationIdentity() {
  const bytes = new Uint8Array(32);
  if (typeof crypto !== "undefined") crypto.getRandomValues(bytes);
  else
    for (let index = 0; index < bytes.length; index += 1)
      bytes[index] = Math.floor(Math.random() * 256);
  const token = Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
  const code = token.slice(0, 8).toUpperCase().match(/.{1,4}/g)?.join("-") || "";
  return { token, code };
}

function verificationUrl(token: string) {
  const origin =
    typeof window !== "undefined"
      ? window.location.origin
      : "http://localhost:3000";
  return `${origin}/verify/ris/${encodeURIComponent(token)}`;
}

function errorMessage(error: unknown) {
  return error instanceof Error ? error.message : "Database operation failed.";
}

function dateKey(value: string | Date) {
  const date = value instanceof Date ? value : new Date(value);
  return Number.isNaN(date.getTime()) ? "" : date.toISOString().slice(0, 7);
}

function groupPersonnelMemory(rows: PersonnelMemory[]) {
  const grouped: Partial<Record<PersonnelRole, string[]>> = {};
  for (const row of rows) {
    const names = grouped[row.role] || [];
    if (!names.includes(row.person_name)) names.push(row.person_name);
    grouped[row.role] = names;
  }
  return grouped;
}

function itemDescription(item?: Item | null) {
  return item?.description?.trim() || "";
}

function combinedItemDescription(item?: Item | null) {
  if (!item) return "";
  return [displayItemName(item.name), item.description?.trim()].filter(Boolean).join(" — ");
}

function itemSearchText(item: Item): string {
  return [
    displayItemName(item.name),
    item.description || "",
    item.stock_number || "",
    item.barcode_value || "",
    item.qr_code_value || "",
    item.category?.name || "",
  ]
    .join(" ")
    .toLocaleLowerCase();
}

function priceGroups(item?: Item | null) {
  const grouped = new Map<number, { unit_cost: number; quantity: number; lots: NonNullable<Item["price_balances"]> }>();
  for (const lot of item?.price_balances || []) {
    const costKey = Math.round(Number(lot.unit_cost) * 100);
    const group = grouped.get(costKey) || { unit_cost: costKey / 100, quantity: 0, lots: [] };
    group.quantity += Number(lot.quantity) || 0;
    group.lots.push(lot);
    grouped.set(costKey, group);
  }
  return [...grouped.values()];
}

function selectedPriceLots(item?: Item | null, line?: Line) {
  const availableLots = item?.price_balances || [];
  const explicitlySelected = line?.priceLotIds?.length
    ? availableLots.filter((lot) => line.priceLotIds!.includes(lot.id))
    : [];
  if (explicitlySelected.length) return explicitlySelected;
  const seed = availableLots.find((lot) => lot.id === line?.priceLotId) || availableLots[0];
  return seed ? availableLots.filter((lot) => Math.round(Number(lot.unit_cost) * 100) === Math.round(Number(seed.unit_cost) * 100)) : [];
}

function itemLabel(item?: Item | null) {
  if (!item) return "";
  return item.description?.trim()
    ? `${displayItemName(item.name)} — ${item.description.trim()}`
    : displayItemName(item.name);
}

function isUniqueViolation(error: { code?: string; message?: string }) {
  return (
    error.code === "23505" ||
    error.message?.toLowerCase().includes("duplicate key value")
  );
}

function createId() {
  if (typeof crypto !== "undefined" && "randomUUID" in crypto)
    return crypto.randomUUID();
  return `id-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

function shortDate(value: string) {
  if (!value) return "";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  return format(date, "M/d/yyyy");
}

function getPreviewLines(items: Item[], lines: Line[]) {
  return lines
    .map((line) => ({
      ...line,
      item: items.find((item) => item.id === line.item_id),
    }))
    .filter((line) => line.item && Number(line.quantity) > 0);
}

type PreviewLine = Line & { item?: Item };

function getPreviewLine(
  items: Item[],
  line: Line | null | undefined,
): PreviewLine | null {
  if (!line) return null;
  return { ...line, item: items.find((item) => item.id === line.item_id) };
}

function getStockRows(
  item: Item | undefined,
  transactions: Transaction[],
  fundCluster?: string,
  iarForms: IarFormRecord[] = [],
): StockRow[] {
  if (!item) return [];
  const itemClusters = fundCluster ? getIarItemClusters(transactions, iarForms) : undefined;
  const itemTransactions = transactions.filter(
    (tx) =>
      tx.item_id === item.id &&
      (isIarTransaction(tx) || isRisTransaction(tx)) &&
      (!fundCluster || getTransactionFundCluster(tx, iarForms, itemClusters) === normalizeFundCluster(fundCluster)),
  );
  // Stock Card is a transaction ledger: start at zero and apply each receipt
  // or issue once. Using items.quantity here invents opening stock when that
  // cached balance was doubled by an older IAR database function.
  let balance = 0;
  return itemTransactions.map((tx) => {
    balance += tx.type === "IN" ? tx.quantity : -tx.quantity;
    return { ...tx, balance };
  });
}

function getTransactionFundCluster(
  tx: Transaction,
  iarForms: IarFormRecord[],
  itemClusters?: Map<string, Set<string>>,
) {
  const transactionCluster = normalizeFundCluster(extractFundCluster(tx.remarks));
  if (transactionCluster) return transactionCluster;
  if (isIarTransaction(tx)) {
    const linkedForm = tx.source_form_id
      ? iarForms.find((form) => form.id === tx.source_form_id)
      : undefined;
    const iarNo = extractReference(tx.remarks).replace(/^IAR\s*/i, "").trim();
    const byNumber = linkedForm || iarForms.find((form) => String(form.iar_no || "").trim() === iarNo);
    const formCluster = normalizeFundCluster(byNumber?.fund_cluster || byNumber?.form_data?.fund_cluster);
    if (formCluster) return formCluster;
  }
  return inferLegacyIssueCluster(itemClusters?.get(tx.item_id));
}

function getAcceptedStockItems(items: Item[], transactions: Transaction[]) {
  const acceptedItemIds = new Set(
    transactions
      .filter((tx) => tx.type === "IN" && isIarTransaction(tx))
      .map((tx) => tx.item_id),
  );

  // Hosted legacy data may have IAR receipt lots without matching transaction
  // rows. listItems derives price_balances from iar_items, so use those receipts too.
  for (const item of items) {
    if (item.price_balances?.some((lot) => Number(lot.quantity) > 0)) {
      acceptedItemIds.add(item.id);
    }
  }

  // Keep accepted items that have run down to zero so the RIS picker shows them
  // as "Out of stock" instead of silently hiding them.
  return items.filter((item) => acceptedItemIds.has(item.id));
}

function getStockCardItems(items: Item[], transactions: Transaction[]) {
  const transactionItemIds = new Set(
    transactions
      .filter((tx) => isIarTransaction(tx) || isRisTransaction(tx))
      .map((tx) => tx.item_id),
  );
  const transactionItems = items.filter((item) => transactionItemIds.has(item.id));
  return transactionItems.length > 0 ? transactionItems : items;
}

function isIarTransaction(transaction: Transaction) {
  const source = transaction.source_form_type;
  return source === "IAR" || extractReference(transaction.remarks).startsWith("IAR ");
}

function isRisTransaction(transaction: Transaction) {
  const source = transaction.source_form_type;
  return source === "RIS" || extractReference(transaction.remarks).startsWith("RIS ");
}

function risStatusLabel(value: unknown) {
  const status = String(value || "pending").toLowerCase();
  if (status === "approved" || status === "issued") return "Approved";
  if (status === "rejected" || status === "cancelled") return "Rejected";
  return "Pending";
}

type RsmiRow = {
  id: string;
  itemId: string;
  risFormId: string;
  date: string;
  risNo: string;
  icsNo?: string;
  usefulLife?: string;
  responsibilityCenterCode: string;
  stockNo: string;
  item: string;
  office: string;
  officer?: string;
  remarks: string;
  movement: "issued" | "reissued" | "returned" | "disposed";
  inventoryClassification?: Item["inventory_classification"];
  unit: string;
  quantity: number;
  unitCost: number;
  amount: number;
};

type RsmiRecapRow = {
  stockNo: string;
  quantity: number;
  unitCost: number;
  totalCost: number;
  uacsObjectCode: string;
};

type FlowStats = {
  activeStage: string;
  iarReceipts: number;
  risIssues: number;
  issuedThisMonth: number;
};

function getFlowStats(
  iarReceiptItemCount: number,
  risFormRecords: any[],
  currentMonth: string,
  tab: FlowTab,
): FlowStats {
  const issuedThisMonth = risFormRecords
    .filter((form) => {
      const status = String(form.status || "").toLowerCase();
      if (status !== "approved" && status !== "issued") return false;
      const issueDate = status === "issued"
        ? form.issued_date || form.approved_date || form.created_at
        : form.approved_date || form.issued_date || form.created_at;
      return dateKey(issueDate) === currentMonth;
    })
    .reduce((sum, form) => sum + Number(form.quantity || 0), 0);
  return {
    activeStage: activeStageLabel(tab),
    iarReceipts: iarReceiptItemCount,
    risIssues: risFormRecords.length,
    issuedThisMonth,
  };
}

function activeStageLabel(tab: FlowTab) {
  if (tab === "iar") return "IAR";
  if (tab === "stock-card") return "Stock Card";
  if (tab === "splc") return "SPLC";
  if (tab === "ris") return "RIS";
  if (tab === "ics") return "ICS";
  if (tab === "rpci") return "RPCI";
  if (tab === "rspi") return "RSPI";
  if (tab === "regspi") return "RegSPI";
  if (tab === "ppe-ledger") return "PPELC";
  if (tab === "par") return "PAR";
  if (tab === "ptr") return "PTR";
  if (tab === "rpcppe") return "RPCPPE";
  if (tab === "iirup") return "IIRUP";
  if (tab === "rlsddp") return "RLSDDP";
  if (tab === "rrpe") return "RRPE";
  if (tab === "itr") return "ITR";
  if (tab === "rpcsp") return "RPCSP";
  return "RSMI";
}

function isPpeDocumentTab(tab: FlowTab): tab is PpeDocumentType {
  return ["ppe-ledger", "par", "ptr", "rpcppe", "iirup", "rlsddp", "rrpe", "splc", "itr", "rpcsp"].includes(tab);
}

function itemMatchesPropertyFlow(item: Item, flow: PropertyFlow) {
  if (flow === "semi-expendable") {
    return item.item_type === "material" && item.inventory_classification === "semi_expendable_property";
  }
  if (flow === "ppe") {
    return item.item_type === "material" && item.inventory_classification === "ppe";
  }
  return item.item_type === "supply";
}



function getRsmiRows(
  transactions: Transaction[],
  reportMonth: string,
  fundCluster: string,
  iarForms: IarFormRecord[],
): RsmiRow[] {
  const itemClusters = getIarItemClusters(transactions, iarForms);

  return transactions
    .filter(
      (tx) =>
        tx.type === "OUT" &&
        isRisTransaction(tx) &&
        normalizeFundCluster(extractFundCluster(tx.remarks) || inferLegacyIssueCluster(itemClusters.get(tx.item_id))) === normalizeFundCluster(fundCluster) &&
        dateKey(tx.created_at) === reportMonth,
    )
    .map((tx) => {
      const unitCost =
        extractUnitCost(tx.remarks) || findLatestReceiptCost(transactions, tx);
      return {
        id: tx.id,
        itemId: tx.item_id,
        risFormId: tx.source_form_id || "",
        date: tx.created_at,
        risNo: extractReference(tx.remarks),
        responsibilityCenterCode: extractResponsibilityCenter(tx.remarks),
        stockNo: tx.item?.stock_number || "",
        item: combinedItemDescription(tx.item) || "Unknown item",
        office: extractOffice(tx.remarks),
        remarks: extractRisLineRemark(tx.remarks),
        movement: "issued",
        inventoryClassification: tx.item?.inventory_classification,
        unit: tx.item?.unit || "",
        quantity: tx.quantity,
        unitCost,
        amount: tx.quantity * unitCost,
      };
    });
}

function getRegspiReissueRows(
  transactions: Transaction[],
  reportMonth: string,
  fundCluster: string,
  iarForms: IarFormRecord[],
): RsmiRow[] {
  const itemClusters = getIarItemClusters(transactions, iarForms);
  return transactions
    .filter((tx) =>
      tx.type === "OUT" &&
      tx.source_form_type === "RSPI" &&
      tx.item?.inventory_classification === "semi_expendable_property" &&
      normalizeFundCluster(extractFundCluster(tx.remarks) || inferLegacyIssueCluster(itemClusters.get(tx.item_id))) === normalizeFundCluster(fundCluster) &&
      dateKey(tx.created_at) === reportMonth,
    )
    .map((tx) => {
      const unitCost = extractUnitCost(tx.remarks) || findLatestReceiptCost(transactions, tx);
      return {
        id: tx.id,
        itemId: tx.item_id,
        risFormId: tx.source_form_id || "",
        date: tx.created_at,
        risNo: extractReference(tx.remarks),
        icsNo: extractRemarkValue(tx.remarks, "ICS "),
        responsibilityCenterCode: extractResponsibilityCenter(tx.remarks),
        stockNo: tx.item?.stock_number || "",
        item: combinedItemDescription(tx.item) || "Unknown item",
        office: "",
        officer: extractRemarkValue(tx.remarks, "Custodian:"),
        remarks: extractRisLineRemark(tx.remarks),
        movement: "reissued",
        inventoryClassification: tx.item?.inventory_classification,
        unit: tx.item?.unit || "",
        quantity: tx.quantity,
        unitCost,
        amount: tx.quantity * unitCost,
      };
    });
}

function getRegspiAccountabilityRows(
  events: RegspiAccountabilityEvent[],
  reportMonth: string,
  fundCluster: string,
  transactions: Transaction[],
  iarForms: IarFormRecord[],
): RsmiRow[] {
  const itemClusters = getIarItemClusters(transactions, iarForms);
  const selectedCluster = normalizeFundCluster(fundCluster);
  return events
    .filter((event) =>
      (event.event_type === "returned" || event.event_type === "disposed") &&
      event.inventory_classification === "semi_expendable_property" &&
      [...(itemClusters.get(event.item_id) || [])].some((cluster) => normalizeFundCluster(cluster) === selectedCluster) &&
      dateKey(event.created_at) === reportMonth,
    )
    .map((event) => {
      const unitCost = Number(event.acquisition_cost || 0);
      return {
        id: event.id,
        itemId: event.item_id,
        risFormId: event.ris_form_id || "",
        date: event.created_at,
        risNo: event.reference_no || "",
        icsNo: "",
        responsibilityCenterCode: "",
        stockNo: event.stock_number || "",
        item: [event.item_name, event.item_description].filter(Boolean).join(" — ") || "Unknown item",
        office: event.to_custodian || event.from_custodian || "",
        officer: event.reported_by || "",
        remarks: event.notes || "",
        movement: event.event_type === "returned" ? "returned" : "disposed",
        inventoryClassification: event.inventory_classification,
        unit: event.unit || "",
        quantity: Number(event.quantity || 0),
        unitCost,
        amount: Number(event.quantity || 0) * unitCost,
      };
    });
}

function getIarItemIdsForCluster(
  transactions: Transaction[],
  iarForms: IarFormRecord[],
  fundCluster: string,
  items?: Item[],
): Set<string> {
  const selectedCluster = normalizeFundCluster(fundCluster);
  return new Set(
    [...getIarItemClusters(transactions, iarForms, items).entries()]
      .filter(([, clusters]) => [...clusters].some((cluster) => normalizeFundCluster(cluster) === selectedCluster))
      .map(([itemId]) => itemId),
  );
}

function getIarItemClusters(
  transactions: Transaction[],
  iarForms: IarFormRecord[],
  items?: Item[],
): Map<string, Set<string>> {
  const formsById = new Map<string, IarFormRecord>(
    iarForms.map((form): [string, IarFormRecord] => [form.id, form]),
  );
  const formsByNumber = new Map<string, IarFormRecord>(
    iarForms
      .filter((form) => form.iar_no)
      .map((form): [string, IarFormRecord] => [String(form.iar_no).trim(), form]),
  );
  const itemClusters = new Map<string, Set<string>>();
  transactions
    .filter((tx) => tx.type === "IN" && isIarTransaction(tx))
    .forEach((tx) => {
      const linkedForm = tx.source_form_id
        ? formsById.get(tx.source_form_id)
        : undefined;
      const iarNo = extractReference(tx.remarks).replace(/^IAR\s*/i, "").trim();
      const form = linkedForm || formsByNumber.get(iarNo);
      const cluster =
        normalizeFundCluster(form?.fund_cluster || form?.form_data?.fund_cluster) ||
        normalizeFundCluster(extractFundCluster(tx.remarks));
      if (!cluster) return;
      const clusters = itemClusters.get(tx.item_id) || new Set<string>();
      clusters.add(cluster);
      itemClusters.set(tx.item_id, clusters);
    });
  const formsByNumberNormalized = new Map(
    iarForms
      .filter((form) => form.iar_no)
      .map((form) => [String(form.iar_no).trim().toLocaleLowerCase(), form]),
  );
  for (const item of items || []) {
    for (const lot of item.price_balances || []) {
      const form = formsByNumberNormalized.get(String(lot.iar_no || "").trim().toLocaleLowerCase());
      const cluster = normalizeFundCluster(form?.fund_cluster || form?.form_data?.fund_cluster);
      if (!cluster) continue;
      const clusters = itemClusters.get(item.id) || new Set<string>();
      clusters.add(cluster);
      itemClusters.set(item.id, clusters);
    }
  }
  return itemClusters;
}

function inferLegacyIssueCluster(clusters?: Set<string>) {
  return clusters?.size === 1 ? [...clusters][0] : "";
}

function resolveRisClusterFromLines(
  lines: Line[],
  itemClusters: Map<string, Set<string>>,
): string {
  const clusters = new Set<string>();
  for (const line of lines) {
    if (!line.item_id) continue;
    const itemClusterSet = itemClusters.get(line.item_id);
    if (itemClusterSet?.size) {
      for (const cluster of itemClusterSet) clusters.add(cluster);
    }
  }
  return clusters.size === 1 ? [...clusters][0] : "";
}

function normalizeFundCluster(value: unknown) {
  return String(value || "").trim().toUpperCase().replace(/M00E/g, "MOOE");
}

function getRpciRows(
  items: Item[],
  transactions: Transaction[],
  startDate: string,
  endDate: string,
  entries: Record<string, RpciEntry>,
  fundCluster: string,
  iarForms: IarFormRecord[],
): RpciRow[] {
  const periodStart = new Date(`${startDate}T00:00:00`);
  const periodEnd = new Date(`${endDate}T23:59:59.999`);
  const rangeIsValid = !Number.isNaN(periodStart.getTime()) &&
    !Number.isNaN(periodEnd.getTime()) &&
    periodStart.getTime() <= periodEnd.getTime();
  if (!rangeIsValid) return [];

  const stockCardItemIds = new Set(
    transactions
      .filter((transaction) => isIarTransaction(transaction) || isRisTransaction(transaction))
      .map((transaction) => transaction.item_id),
  );
  const itemClusters = getIarItemClusters(transactions, iarForms);
  const selectedCluster = normalizeFundCluster(fundCluster);

  return items
    .filter(
      (item) =>
        (item.item_type === "supply" ||
          item.inventory_classification === "expendable_supply") &&
        stockCardItemIds.has(item.id) &&
        itemClusters.get(item.id)?.has(selectedCluster),
    )
    .map((item) => {
      const movementsAfterYear = transactions
        .filter(
          (transaction) =>
            transaction.item_id === item.id &&
            (isIarTransaction(transaction) || isRisTransaction(transaction)) &&
            getTransactionFundCluster(transaction, iarForms, itemClusters) === selectedCluster &&
            new Date(transaction.created_at).getTime() > periodEnd.getTime(),
        )
        .reduce(
          (sum, transaction) =>
            sum +
            (transaction.type === "IN"
              ? Number(transaction.quantity)
              : -Number(transaction.quantity)),
          0,
        );
      const currentCardBalance = getStockRows(item, transactions, fundCluster, iarForms).at(-1)?.balance ?? (Number(item.quantity) || 0);
      const cardBalance = currentCardBalance - movementsAfterYear;
      const entry = entries[item.id];
      const onHand =
        entry?.onHand === undefined || entry.onHand === ""
          ? cardBalance
          : Number(entry.onHand);
      const varianceQuantity = onHand - cardBalance;
      const receiptCost = [...transactions]
        .reverse()
        .find(
          (transaction) =>
            transaction.item_id === item.id &&
            transaction.type === "IN" &&
            new Date(transaction.created_at).getTime() <= periodEnd.getTime() &&
            extractUnitCost(transaction.remarks) > 0,
        );
      const unitValue =
        (receiptCost ? extractUnitCost(receiptCost.remarks) : 0) ||
        Number(item.acquisition_cost || 0);
      return {
        id: item.id,
        article: displayItemName(item.name),
        description: item.description || "",
        stockNo: item.stock_number || "",
        unit: item.unit.toUpperCase(),
        unitValue,
        cardBalance,
        onHand,
        varianceQuantity,
        varianceValue: varianceQuantity * unitValue,
        remarks: entry?.remarks || "",
      };
    })
    .sort((a, b) => {
      const aHasStockNumber = Boolean(a.stockNo.trim());
      const bHasStockNumber = Boolean(b.stockNo.trim());
      if (aHasStockNumber !== bHasStockNumber) return aHasStockNumber ? -1 : 1;
      return a.stockNo.localeCompare(b.stockNo, undefined, { numeric: true, sensitivity: "base" }) ||
        a.article.localeCompare(b.article);
    });
}

async function createAccountabilityDocuments({
  risId,
  risNo,
  office,
  custodian,
  userId,
  userName,
  lines,
}: {
  risId: string;
  risNo: string;
  office: string;
  custodian: string;
  userId?: string;
  userName: string;
  lines: Array<Line & { item?: Item }>;
}) {
  const semiExpendable = lines.filter(
    (line) =>
      line.item?.inventory_classification === "semi_expendable_property",
  );
  const ppe = lines.filter(
    (line) => line.item?.inventory_classification === "ppe",
  );

  if (semiExpendable.length > 0) {
    try {
      const ics = await createIcsForm({ data: {
        ics_no: `ICS-${risNo}`,
        ris_id: risId,
        custodian_name: custodian,
        office,
        created_by: userId,
        created_by_name: userName,
        property_flow: "semi-expendable",
      } });
      for (const line of semiExpendable) {
        await createIcsItem({ data: {
          ics_id: ics.id,
          item_id: line.item_id,
          quantity: Number(line.quantity),
          unit_cost: Number(line.unitCost || line.item?.acquisition_cost || 0),
          remarks: line.remarks || null,
          property_unit_ids: line.propertyUnitIds || null,
        } });
      }
    } catch (error) {
      return errorMessage(error);
    }
  }

  if (ppe.length > 0) {
    try {
      const par = await createParForm({ data: {
        par_no: `PAR-${risNo}`,
        ris_id: risId,
        accountable_person: custodian,
        office,
        created_by: userId,
        created_by_name: userName,
        property_flow: "ppe",
      } });
      for (const line of ppe) {
        await createParItem({ data: {
          par_id: par.id,
          item_id: line.item_id,
          quantity: Number(line.quantity),
          unit_cost: Number(line.unitCost || line.item?.acquisition_cost || 0),
          remarks: line.remarks || null,
          property_unit_ids: line.propertyUnitIds || null,
        } });
      }
    } catch (error) {
      return errorMessage(error);
    }
  }

  return null;
}

function findLatestReceiptCost(
  transactions: Transaction[],
  issue: Transaction,
) {
  const issueDate = new Date(issue.created_at).getTime();
  const receipt = transactions
    .filter(
      (tx) =>
        tx.type === "IN" &&
        tx.item_id === issue.item_id &&
        new Date(tx.created_at).getTime() <= issueDate,
    )
    .reverse()
    .find((tx) => extractUnitCost(tx.remarks) > 0);
  return extractUnitCost(receipt?.remarks);
}

function getRsmiRecapRows(rows: RsmiRow[]): RsmiRecapRow[] {
  const groups = new Map<string, RsmiRecapRow>();
  rows.forEach((row) => {
    const key = `${row.stockNo}-${row.unitCost}`;
    const group = groups.get(key) ?? {
      stockNo: row.stockNo,
      quantity: 0,
      unitCost: row.unitCost,
      totalCost: 0,
      uacsObjectCode: "",
    };
    group.quantity += row.quantity;
    group.totalCost += row.amount;
    groups.set(key, group);
  });
  return Array.from(groups.values());
}

function padRows<T>(rows: T[], count: number): Array<T | null> {
  return [
    ...rows,
    ...Array.from({ length: Math.max(0, count - rows.length) }, () => null),
  ];
}

function extractReference(remarks?: string | null) {
  if (!remarks) return "";
  return remarks.split("|")[0]?.trim() || "";
}

function displayTransactionReference(remarks?: string | null) {
  return extractReference(remarks).replace(/^IAR\s+IAR-/i, "IAR ");
}

function extractOffice(remarks?: string | null) {
  if (!remarks) return "";
  const office = remarks
    .split("|")
    .find((part) => part.trim().startsWith("Office:"));
  return office?.replace("Office:", "").trim() || "";
}

function extractRemarkValue(remarks: string | null | undefined, prefix: string) {
  if (!remarks) return "";
  const part = remarks.split("|").map((value) => value.trim()).find((value) => value.startsWith(prefix));
  return part?.slice(prefix.length).trim() || "";
}

function extractRisLineRemark(remarks?: string | null) {
  if (!remarks) return "";
  return remarks
    .split("|")
    .map((part) => part.trim())
    .filter((part) => !/^(RIS\s|RSPI\s|ICS\s|Fund Cluster:|Office:|Responsibility Center:|Purpose:|Custodian:)/i.test(part))
    .join(" | ");
}

function extractFundCluster(remarks?: string | null) {
  if (!remarks) return "";
  const cluster = remarks
    .split("|")
    .find((part) => part.trim().startsWith("Fund Cluster:"));
  return cluster?.replace("Fund Cluster:", "").trim() || "";
}

function extractResponsibilityCenter(remarks?: string | null) {
  if (!remarks) return "16 009 03 0001 07";
  const center = remarks
    .split("|")
    .find((part) => part.trim().startsWith("Responsibility Center:"));
  return (
    center?.replace("Responsibility Center:", "").trim() || "16 009 03 0001 07"
  );
}

function extractUnitCost(remarks?: string | null) {
  if (!remarks) return 0;
  const cost = remarks
    .split("|")
    .find((part) => part.trim().startsWith("Unit Cost:"));
  const rawValue = cost?.replace("Unit Cost:", "").replace(/[^\d.]/g, "");
  return Number(rawValue || 0);
}

function peso(value: number) {
  return new Intl.NumberFormat("en-PH", {
    style: "currency",
    currency: "PHP",
  }).format(value || 0);
}

const flowStyles = `
.flow-header-btn,.flow-header-primary{display:inline-flex;align-items:center;justify-content:center;gap:.45rem;border-radius:6px;padding:.48rem .75rem;font-size:.875rem;font-weight:600;line-height:1;border:1px solid var(--color-input)}
.flow-header-btn{background:var(--color-card);color:var(--color-foreground)}
.flow-header-btn:hover{background:var(--color-accent)}
.flow-header-btn:disabled,.flow-header-primary:disabled{opacity:.55;cursor:not-allowed}
.flow-header-primary{background:var(--color-primary);color:var(--color-primary-foreground);border-color:var(--color-primary)}
.flow-input{width:100%;border:1px solid var(--color-input);background:var(--color-card);border-radius:6px;padding:.48rem .62rem;font-size:.875rem;outline:none}
.flow-input:focus{border-color:var(--color-ring);box-shadow:0 0 0 3px color-mix(in oklab,var(--color-ring) 20%,transparent)}
.flow-scroll{overflow:auto;border:1px solid var(--color-border);border-radius:8px}
.flow-table{width:100%;border-collapse:collapse;font-size:.875rem}
.flow-options-form{display:block}
.flow-options-form-inner{display:flex;flex-direction:column;gap:1rem;text-align:left}
.flow-options-form-inner>*{break-inside:avoid;text-align:left;width:100%}
.flow-options-form-inner .flow-input{width:100%;text-align:left}
.form-grid-2{display:grid;grid-template-columns:1fr 1fr;gap:1rem}
.form-grid-2>*{width:100%;break-inside:avoid;text-align:left}
.flow-table th{background:var(--color-muted);color:var(--color-muted-foreground);font-size:.75rem;text-transform:uppercase;font-weight:700}
.flow-table th,.flow-table td{border-bottom:1px solid var(--color-border);padding:.6rem .7rem;text-align:left;vertical-align:middle}
.flow-table tfoot td{border-bottom:0;background:color-mix(in oklab,var(--color-muted) 55%,transparent)}
.flow-primary,.flow-secondary{display:inline-flex;align-items:center;justify-content:center;gap:.45rem;border-radius:6px;padding:.55rem .85rem;font-size:.875rem;font-weight:600}
.flow-primary{background:var(--color-primary);color:var(--color-primary-foreground)}
.flow-primary:disabled{opacity:.55;cursor:not-allowed}
.flow-secondary{border:1px solid var(--color-input);background:var(--color-card);color:var(--color-foreground)}
.flow-icon{display:inline-grid;place-items:center;border-radius:5px;padding:.3rem}
.flow-icon:hover,.flow-secondary:hover{background:var(--color-accent)}
.line-editor-table th:first-child,.line-editor-table td:first-child{min-width:190px;width:190px}
.line-editor-table th:nth-child(3),.line-editor-table td:nth-child(3){width:92px}
.line-editor-table:not(.has-product-description) th:nth-child(3),.line-editor-table:not(.has-product-description) td:nth-child(3){width:88px}
.line-editor-table.has-product-description.has-unit-cost{table-layout:fixed;min-width:1100px}
.line-editor-table.has-product-description th:nth-child(2),.line-editor-table.has-product-description td:nth-child(2){width:300px}
.line-editor-table.has-product-description th:nth-child(3),.line-editor-table.has-product-description td:nth-child(3){width:110px}
.line-editor-table.has-product-description th:nth-child(4),.line-editor-table.has-product-description td:nth-child(4){width:90px}
.line-editor-table.has-unit-cost th:nth-child(5),.line-editor-table.has-unit-cost td:nth-child(5){width:160px;min-width:160px}
.line-editor-table th:nth-child(6),.line-editor-table td:nth-child(6){width:170px}
.line-editor-table th:last-child,.line-editor-table td:last-child{width:52px}
.line-editor-table .product-description-input{min-height:72px;overflow:hidden;resize:none;white-space:pre-wrap}
.product-description-control{width:100%;min-height:56px;height:auto;overflow:hidden;resize:none;white-space:pre-wrap}
.flow-preview-shell{border:1px solid var(--color-border);border-radius:8px;background:var(--color-card);overflow:hidden}
.flow-preview-bg{overflow:auto;background:#e5e7eb;padding:16px}
.flow-preview-zoom{transform-origin:top center;margin:0 auto}
.forms-print-root{display:none}
.flow-paper{width:min(100%,8.5in);min-height:auto;aspect-ratio:8.5 / 13;margin:0 auto;background:white;color:#111;border:2px solid #111;padding:18px;font-family:Arial,sans-serif;font-size:11px}
.flow-paper.landscape{width:min(100%,13in);aspect-ratio:13 / 8.5}
.paper-header{display:grid;grid-template-columns:90px minmax(0,1fr) 135px;border:1px solid #111}
.logo-box{display:grid;place-items:center;min-height:70px;border-right:1px solid #111;font-weight:800}
.org-box{border-right:1px solid #111;padding:9px;text-align:center}
.org-name{font-size:15px;font-weight:800;text-transform:uppercase}
.org-address{font-size:11px;margin-top:3px}
.form-no-box{background:#e6f6ff;padding:8px;font-weight:700}
.small-label{font-size:9px;text-transform:uppercase}
.paper-title-dark{margin:10px 0;background:#0f2348;color:#fff;text-align:center;text-transform:uppercase;font-weight:800;letter-spacing:.04em;padding:7px;font-size:12px}
.official-paper,.stock-paper{border:0;padding:14px 18px;font-family:"Times New Roman",Times,serif;font-size:12px}
.official-paper .paper-title-dark,.stock-paper .paper-title-dark{background:#fff;color:#111;letter-spacing:0;padding:0;margin:0 0 18px;font-size:18px;font-family:"Times New Roman",Times,serif}
.stock-paper .paper-title-dark{font-size:16px}
.official-paper .paper-meta,.stock-paper .paper-meta{border-color:#111}
.official-paper .paper-meta-cell,.stock-paper .paper-meta-cell{min-height:28px;padding:5px;border-color:#111}
.official-paper .paper-grid th,.stock-paper .paper-grid th{background:#fff;color:#111;font-size:11px;text-transform:none;font-style:italic}
.official-paper .paper-grid td,.stock-paper .paper-grid td{height:27px}
.official-meta-grid{border-top:0;margin-bottom:0}
.official-meta-grid td{height:26px;padding:4px}
.official-meta-grid tr:first-child td{border-top:0;border-left:0;border-right:0}
.official-meta-grid tr:first-child td:first-child{border-right:0}
.official-meta-grid .paper-inline-control{font-weight:800;text-decoration:underline;text-underline-offset:2px}
.stock-paper .paper-meta.two{grid-template-columns:1.5fr 1fr}
.stock-meta-grid td:first-child{width:50%}
.stock-meta-grid tr:nth-child(2) td:first-child>div{display:inline-block;vertical-align:middle;width:calc(100% - 42px)}
.stock-meta-grid tr:nth-child(2) td:first-child>div .paper-inline-control{width:100%}
.stock-paper .stock-card th{font-size:11px}
.stock-paper .stock-card th:first-child,.stock-paper .stock-card td:first-child{width:76px}
.stock-paper .stock-card th:nth-child(2),.stock-paper .stock-card td:nth-child(2){width:110px}
.stock-paper .stock-card th:last-child,.stock-paper .stock-card td:last-child{width:116px}
.stock-paper .semi-expendable-card th,.stock-paper .semi-expendable-card td{border:1px solid #111}
.stock-paper .semi-expendable-card th:first-child,.stock-paper .semi-expendable-card td:first-child{width:64px}
.stock-paper .semi-expendable-card th:nth-child(2),.stock-paper .semi-expendable-card td:nth-child(2){width:96px}
.stock-paper .semi-expendable-card th:nth-child(4),.stock-paper .semi-expendable-card td:nth-child(4){width:64px}
.stock-paper .semi-expendable-card th:nth-child(3),.stock-paper .semi-expendable-card td:nth-child(3){width:58px}
.stock-paper .semi-expendable-card th:nth-child(4),.stock-paper .semi-expendable-card td:nth-child(4){width:64px}
.stock-paper .semi-expendable-card th:nth-child(5),.stock-paper .semi-expendable-card td:nth-child(5){width:74px}
.stock-paper .semi-expendable-card th:nth-child(6),.stock-paper .semi-expendable-card td:nth-child(6){width:84px}
.stock-paper .semi-expendable-card th:nth-child(7),.stock-paper .semi-expendable-card td:nth-child(7){width:58px}
.stock-paper .semi-expendable-card th:nth-child(8),.stock-paper .semi-expendable-card td:nth-child(8){width:92px}
.stock-paper .semi-expendable-card th:nth-child(9),.stock-paper .semi-expendable-card td:nth-child(9){width:58px}
.stock-paper .semi-expendable-card th:nth-child(10),.stock-paper .semi-expendable-card td:nth-child(10){width:74px}
.stock-paper .semi-expendable-card th:last-child,.stock-paper .semi-expendable-card td:last-child{width:110px}
.ris-paper .paper-title-dark{margin-bottom:14px}
.ris-paper .ris-grid th{font-size:10px}
.ris-paper .signature-table td{height:31px}
.rsmi-paper .paper-title-dark{font-size:16px}
.rsmi-paper .rsmi-recap{margin-top:0}
.rspi-paper{font-family:"Times New Roman",Times,serif;font-size:12px}
.rspi-paper .paper-title-dark{font-size:16px;margin-bottom:8px}
.rspi-paper .rspi-grid{table-layout:fixed;font-family:"Times New Roman",Times,serif;font-size:11px}
.rspi-paper .rspi-grid th,.rspi-paper .rspi-grid td{padding:3px;line-height:1.15;overflow-wrap:anywhere}
.rspi-paper .rspi-grid th{font-size:11px;font-weight:700}
.rspi-paper .rspi-grid tbody tr{height:19px}
.rspi-paper .rspi-grid tbody td{height:19px}
.rspi-paper .rspi-footer td{height:126px!important;vertical-align:top;padding:5px 7px}
.rspi-paper .rspi-certification{text-align:center;margin:18px 0 0}
.rspi-paper .rspi-posted-by{height:18px;border-bottom:1px solid #bbb;margin:-5px -7px 0;padding:0 7px}
.rspi-paper .rspi-signature-name{margin-top:34px;text-align:center;font-weight:700;text-decoration:underline;text-underline-offset:2px}
.rspi-paper .rspi-signature-caption{margin-top:10px;text-align:center;font-size:11px;white-space:nowrap}
.regspi-paper .paper-title-dark{font-size:16px;margin-bottom:14px}
.regspi-paper .regspi-grid{table-layout:fixed;font-size:9px}
.regspi-paper .regspi-grid th,.regspi-paper .regspi-grid td{padding:3px;line-height:1.2;white-space:normal;overflow-wrap:anywhere;word-break:normal}
.regspi-paper .regspi-grid tbody tr{height:40px}
.regspi-paper .regspi-grid tbody td{height:40px;max-height:40px;overflow:hidden}
.regspi-paper .regspi-cell-text{display:-webkit-box;-webkit-box-orient:vertical;-webkit-line-clamp:2;overflow:hidden;overflow-wrap:anywhere;line-height:1.15}
.regspi-paper .regspi-signatures-grid{table-layout:fixed;font-size:10px}
.regspi-paper .regspi-signatures-grid td{height:108px;padding:6px 8px;vertical-align:top}
.regspi-paper .regspi-signature-top{height:12px;line-height:16px}
.regspi-paper .regspi-certification{text-align:center;position:relative;top:17px}
.regspi-paper .regspi-posted-by{text-align:left;border-bottom:1px solid #bbb}
.regspi-paper .regspi-signature-name{margin-top:37px;text-align:center;font-weight:800;text-decoration:underline;text-underline-offset:2px;line-height:14px}
.regspi-paper .regspi-signature-caption{margin-top:8px;text-align:center;font-size:9px;line-height:12px}
.paper-meta{display:grid;border:1px solid #111;border-bottom:0}
.paper-meta.two{grid-template-columns:1fr 1fr}
.paper-meta.three{grid-template-columns:1fr 1fr 1fr}
.paper-meta-cell{min-height:27px;border-bottom:1px solid #111;padding:6px}
.paper-meta-cell:not(:last-child){border-right:1px solid #111}
.paper-meta-cell span{font-weight:800}
.paper-grid{width:100%;border-collapse:collapse;font-size:10px}
.paper-grid th,.paper-grid td{border:1px solid #111;padding:5px;vertical-align:middle}
.paper-grid th{background:#eef2f7;text-transform:uppercase;font-size:9px}
.paper-grid td{height:24px}
.stock-no-col{width:58px}
.qty-col{width:68px}
.cost-col{width:86px}
.action-col{width:32px}
.item-col{min-width:230px}
.paper-cell-control,.paper-meta-control,.paper-inline-control{width:100%;border:0;background:transparent;color:#111;font:inherit;outline:none}
.paper-print-value{display:inline-block;min-height:1em;white-space:pre-wrap}
.paper-cell-control{height:22px;padding:1px 2px}
.paper-meta-control{padding:0 2px;font-weight:400}
.paper-inline-control{display:inline-block;width:calc(100% - 60px);padding:0 2px}
.paper-inline-control.strong,.paper-cell-control.strong{font-weight:800;text-decoration:underline;text-underline-offset:2px}
.paper-cell-control:focus,.paper-meta-control:focus,.paper-inline-control:focus{box-shadow:inset 0 -1px 0 #0f2348;background:#f8fafc}
.iar-paper{border:0;padding:14px 18px;font-family:"Times New Roman",Times,serif;font-size:12px}
.iar-title{text-align:center;text-transform:uppercase;font-weight:800;font-size:18px;margin:0 0 22px}
.iar-meta-grid{border-top:0;margin-bottom:0}
.iar-meta-grid td{height:26px;padding:4px}
.iar-meta-grid tr:first-child td{border-top:0;border-left:0;border-right:0}
.iar-meta-grid tr:first-child td:first-child{border-right:0}
.iar-items-grid th{font-style:italic;font-size:12px;text-transform:none;background:#fff}
.iar-items-grid td{height:34px}
.iar-items-grid .stock-no-col{width:78px}
.iar-items-grid .qty-col{width:110px}
.iar-items-grid .item-col{min-width:330px}
.iar-signoff-grid{margin-top:0}
.iar-signoff-grid th{height:34px;background:#fff;font-style:italic;font-size:14px}
.iar-signoff-grid td{height:86px;vertical-align:top;padding:8px}
.iar-signoff-grid tr:last-child td{height:64px;vertical-align:bottom}
.iar-checkbox-line{display:flex;align-items:flex-start;gap:6px;margin-top:22px;line-height:1.25}
.paper-checkbox{display:inline-block;width:18px;height:18px;border:1px solid #111;background:#fff;flex:0 0 auto}
.strong{font-weight:800}
.right{text-align:right}
.center{text-align:center}
.paper-purpose{min-height:45px;border:1px solid #111;border-top:0;padding:7px}
.signature-block{display:grid;gap:20px;margin-top:54px}
.signature-line{border-bottom:1px solid #111;min-height:24px;text-align:center;white-space:pre-line}
.signature-label{text-align:center;text-transform:uppercase;font-size:9px;font-weight:800;margin-top:4px}
.signature-label.normal-case{text-transform:none}
.signature-table{width:100%;border-collapse:collapse;font-size:10px}
.signature-table td{border:1px solid #111;padding:5px;text-align:center;height:30px}
.signature-table td:first-child{width:110px;text-align:left;font-weight:800}
.ris-verification-receipt{margin-top:12px;border:1.5px solid #111;font-size:9px;line-height:1.45}
.ris-verification-status{padding:4px 10px;color:#fff;font-size:10px;font-weight:800;letter-spacing:.06em;text-align:center}
.ris-verification-body{display:flex;align-items:center;justify-content:space-between;gap:14px;padding:9px 12px}
.ris-status-approved{background:#15803d}
.ris-status-pending{background:#b45309}
.ris-status-rejected{background:#b91c1c}
.ris-verification-copy{display:grid;gap:3px}
.ris-verification-qr{width:74px;height:74px;object-fit:contain;image-rendering:crisp-edges}
.rpci-paper{font-size:9px}
.rpci-grid{table-layout:fixed}
.rpci-grid th,.rpci-grid td{padding:3px;font-size:7.5px;line-height:1.2}
.rpci-grid th:nth-child(1){width:14%}
.rpci-grid th:nth-child(2){width:15%}
.rpci-grid th:nth-child(3){width:9%}
.rpci-grid th:nth-child(4){width:8%}
.rpci-grid th:nth-child(5){width:9%}
.rpci-grid th:nth-child(6),.rpci-grid th:nth-child(7){width:8%}
.rpci-grid th:nth-child(10){width:10%}
.rpci-signatures{display:grid;grid-template-columns:repeat(3,1fr);gap:28px;margin-top:16px}
.ics-paper .paper-title-dark{margin-bottom:14px}
.ics-paper .ics-header-grid td{height:26px;padding:4px}
.ics-paper .ics-header-grid tr:first-child td{border-top:0;border-left:0;border-right:0}
.ics-paper .ics-header-grid tr:first-child td:first-child{border-right:0}
.ics-paper .ics-items-grid th{font-style:italic;font-size:10px;text-transform:none;background:#fff}
.ics-paper .ics-items-grid td{height:30px}
.ics-paper .ics-qty-col{width:64px}
.ics-paper .ics-unit-col{width:52px}
.ics-paper .ics-amount-col{width:auto}
.ics-paper .ics-unitcost-col{width:72px}
.ics-paper .ics-totalcost-col{width:78px}
.ics-paper .ics-desc-col{min-width:200px}
.ics-paper .ics-itemno-col{width:64px}
.ics-paper .ics-life-col{width:90px}
.ics-paper .ics-action-col{width:32px;min-width:32px;padding:0}
.ics-paper .ics-qty-input{width:100%;text-align:right}
.ics-paper .ics-signatures-grid td{padding:10px 15px}
.ics-paper .signature-block-cell{text-align:center}
.ics-paper .signature-label-small{font-weight:800;text-transform:uppercase;font-size:10px;margin-bottom:15px}
.ics-paper .signature-name{border-bottom:1px solid #111;min-height:20px;margin-bottom:4px;font-weight:800}
.ics-paper .signature-subtitle{font-size:9px;color:#555;margin-top:2px}
.ics-paper .signature-title{font-weight:800;font-size:10px;margin-top:8px}
.ics-paper .signature-date{border-bottom:1px solid #111;min-height:20px;margin-top:12px;font-weight:800}
@media (max-width: 760px){
  .flow-preview-bg{padding:8px}
  .flow-paper{padding:10px}
  .paper-header{grid-template-columns:70px minmax(0,1fr)}
  .form-no-box{grid-column:1 / -1;border-top:1px solid #111}
  .paper-meta.two,.paper-meta.three{grid-template-columns:1fr}
  .paper-meta-cell:not(:last-child){border-right:0}
}
@media print{
  @page{size:auto;margin:12mm}
  html,body{width:100%!important;height:auto!important;margin:0!important;background:#fff!important;overflow:visible!important}
  body.printing-form > :not(.forms-print-root){display:none!important}
  body.printing-form .forms-print-root{display:block!important;width:100%!important;margin:0!important;padding:0!important;background:#fff!important}
  body.printing-form .forms-print-root .flow-paper{display:block!important;width:100%!important;max-width:none!important;min-height:auto!important;aspect-ratio:auto!important;margin:0!important;box-shadow:none!important}
  .flow-secondary,.flow-icon,.print-hidden,.action-col{display:none!important}
  .paper-cell-control,.paper-meta-control,.paper-inline-control{appearance:none!important}
}
`;
