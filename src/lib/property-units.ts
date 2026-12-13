export type PropertyUnit = {
  id: string;
  item_id: string;
  iar_item_id: string | null;
  iar_no?: string | null;
  unit_ordinal: number | null;
  sequence_no: number;
  property_number: string;
  unit_cost: number;
  inventory_classification: "semi_expendable_property" | "ppe";
  fund_cluster: string | null;
  status: "available" | "issued" | "returned" | "lost" | "damaged" | "disposed" | "unreconciled";
  custodian_name: string | null;
  office: string | null;
  physical_location: string | null;
  needs_review: boolean;
  acquired_at: string;
};

export function propertyRemarks(unit: PropertyUnit) {
  return [
    `Status: ${unit.status === "unreconciled" ? "Unreconciled" : unit.status}`,
    unit.physical_location && `Location: ${unit.physical_location}`,
    !unit.physical_location && "Location unrecorded",
    unit.office && unit.office !== unit.physical_location && `Office: ${unit.office}`,
    unit.custodian_name && `Accountable: ${unit.custodian_name}`,
    unit.needs_review && "Historical assignment requires review",
    unit.status === "unreconciled" && "Assignment unconfirmed",
  ].filter(Boolean).join(" | ");
}
