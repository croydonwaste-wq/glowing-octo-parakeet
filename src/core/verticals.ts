import type { Vertical } from "./types.ts";

/**
 * What each trade needs to know before it can quote or book. The AI extracts values; code decides
 * what is missing, so the "please send us…" request only asks for what's genuinely absent.
 */
export interface FieldSpec {
  key: string;
  label: string;
  /** Required before a price can be given. */
  requiredForQuote?: boolean;
  /** Ask the customer for this if missing (otherwise only note it for the owner). */
  ask?: boolean;
}

export const VERTICAL_FIELDS: Record<Vertical, FieldSpec[]> = {
  waste_collection: [
    { key: "postcode", label: "Collection postcode", requiredForQuote: true, ask: true },
    { key: "address", label: "Collection address", ask: false },
    { key: "waste_type", label: "Type of waste", requiredForQuote: true, ask: true },
    { key: "quantity", label: "Approximate quantity", requiredForQuote: true, ask: true },
    { key: "photos", label: "Photographs", ask: true },
    { key: "access", label: "Access (stairs, floor level, lift, parking)", ask: true },
    { key: "preferred_date", label: "Preferred collection date", ask: true },
    { key: "domestic_or_commercial", label: "Domestic or commercial", ask: false },
    { key: "special_items", label: "Special items (mattresses, sofas, fridges, plasterboard, paint)", ask: false },
  ],
  commercial_waste: [
    { key: "business_name", label: "Business name", ask: true },
    { key: "postcode", label: "Premises postcode", requiredForQuote: true, ask: true },
    { key: "waste_type", label: "Waste type", requiredForQuote: true, ask: true },
    { key: "volume", label: "Bags / bin size per collection", requiredForQuote: true, ask: true },
    { key: "frequency", label: "Collection frequency", requiredForQuote: true, ask: true },
    { key: "current_arrangement", label: "Current waste arrangements", ask: false },
    { key: "access", label: "Access requirements", ask: true },
    { key: "start_date", label: "Preferred start date", ask: true },
    { key: "wtn_required", label: "Waste transfer documentation needs", ask: false },
  ],
  plumbing_heating: [
    { key: "postcode", label: "Property postcode", requiredForQuote: true, ask: true },
    { key: "problem", label: "Description of the problem", requiredForQuote: true, ask: true },
    { key: "boiler_make", label: "Boiler make", ask: true },
    { key: "boiler_model", label: "Boiler model", ask: false },
    { key: "boiler_type", label: "Boiler type (combi / system / regular)", ask: false },
    { key: "fault_code", label: "Fault code on display", ask: true },
    { key: "heating_symptoms", label: "Heating symptoms", ask: false },
    { key: "hot_water_symptoms", label: "Hot water symptoms", ask: false },
    { key: "occupier_type", label: "Homeowner, tenant or landlord", ask: false },
    { key: "preferred_date", label: "Preferred appointment", ask: true },
    { key: "photos", label: "Photographs (boiler data plate / fault display)", ask: true },
  ],
  electrical: [
    { key: "postcode", label: "Property postcode", requiredForQuote: true, ask: true },
    { key: "problem", label: "Electrical problem", requiredForQuote: true, ask: true },
    { key: "property_type", label: "Property type", ask: false },
    { key: "power_extent", label: "Power completely or partly off", ask: true },
    { key: "intermittent", label: "Intermittent or constant", ask: false },
    { key: "affected_circuits", label: "Affected circuits", ask: false },
    { key: "consumer_unit", label: "Consumer unit details", ask: false },
    { key: "photos", label: "Photographs", ask: true },
  ],
  scrap_vehicle: [
    { key: "registration", label: "Vehicle registration", requiredForQuote: true, ask: true },
    { key: "make_model", label: "Make and model", requiredForQuote: true, ask: true },
    { key: "postcode", label: "Collection postcode", requiredForQuote: true, ask: true },
    { key: "condition", label: "Condition / damage", ask: true },
    { key: "starts", label: "Does it start", ask: true },
    { key: "rolls", label: "Do the wheels roll / does it move", ask: true },
    { key: "mot_status", label: "MOT status", ask: false },
    { key: "access", label: "Access restrictions", ask: false },
    { key: "v5c", label: "V5C / proof of ownership available", ask: true },
  ],
  vehicle_recovery: [
    { key: "location", label: "Current vehicle location", requiredForQuote: true, ask: true },
    { key: "registration", label: "Vehicle registration", ask: true },
    { key: "vehicle_type", label: "Vehicle type", ask: true },
    { key: "symptoms", label: "What's wrong", ask: true },
    { key: "destination", label: "Destination", requiredForQuote: true, ask: true },
    { key: "assistance", label: "Assistance needed (jump start / transport)", ask: false },
  ],
  window_gutter_cleaning: [
    { key: "postcode", label: "Property postcode", requiredForQuote: true, ask: true },
    { key: "property_type", label: "Property type", requiredForQuote: true, ask: true },
    { key: "storeys", label: "Number of storeys", requiredForQuote: true, ask: true },
    { key: "domestic_or_commercial", label: "Domestic or commercial", ask: false },
    { key: "frequency", label: "One-off or regular", ask: true },
    { key: "internal_external", label: "Internal, external or both", ask: false },
    { key: "access", label: "Access", ask: false },
    { key: "photos", label: "Photographs", ask: true },
    { key: "preferred_date", label: "Preferred date", ask: false },
  ],
  locksmith: [
    { key: "postcode", label: "Property postcode", requiredForQuote: true, ask: true },
    { key: "problem", label: "What's happened (locked out, broken lock, burglary)", requiredForQuote: true, ask: true },
    { key: "door_type", label: "Door / lock type", ask: true },
  ],
  other: [{ key: "postcode", label: "Postcode", ask: true }],
};

export function missingFields(vertical: Vertical, extracted: Record<string, string | null | undefined>, photosAttached: boolean) {
  const specs = VERTICAL_FIELDS[vertical] ?? VERTICAL_FIELDS.other;
  const has = (k: string) => (k === "photos" ? photosAttached || !!extracted.photos : !!extracted[k]?.toString().trim());
  return {
    forQuote: specs.filter((s) => s.requiredForQuote && !has(s.key)),
    toAsk: specs.filter((s) => s.ask && !has(s.key)),
  };
}
