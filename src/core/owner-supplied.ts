import type { Business, BusinessProfile } from "./types.ts";
import type { PricingRule } from "./quotation.ts";

/**
 * Business details supplied by the owner. Everything here was given by the owner in writing;
 * fields the owner left blank or that need confirming stay empty. Mirrored in the migration
 * supabase/migrations/20261208000001_croydon_waste_profile.sql (a test keeps them identical).
 *
 * Croydon Waste — supplied 8 Dec 2026.
 * Not yet supplied/confirmed: services offered, waste carrier registration, insurance wording,
 * opening hours wording, booking & cancellation wording, registered office address, which phone
 * number to show (the website uses different numbers), and the signature.
 */
export const CROYDON_WASTE_PROFILE: BusinessProfile = {
  tradingName: "Croydon Waste",
  registeredName: "London Rubbish Clearances LTD",
  companyNumber: "16430434",
  vatStatus: "registered",
  vatNumber: "531 5366 05",
  vatRateBp: 2000,
  phone: "020 8798 2063",
  website: "www.croydonwaste.co.uk",
  serviceArea: "Postcode areas SW, KT, TW, CR, SE, TN, E, W, N and NW",
  servicesOffered: [],
  servicesNotOffered: ["Asbestos", "Hazardous waste", "Sharps"],
  paymentTerms: "Payment is due on receipt of invoice.",
  accreditations: [],
  licences: [],
  writingStyle: "Friendly, professional and concise.",
  signature: "Kind regards,\nCroydon Waste\n020 8798 2063\nwww.croydonwaste.co.uk",
};

/**
 * Prices published on www.croydonwaste.co.uk (site source: src/data/pricing.ts, "confirmed by the
 * owner" 10 and 24 Nov 2026). Loaded as PROPOSALS: approved = false, so they are never used until
 * the owner approves each one in the dashboard. VAT treatment is not stated on the website.
 */
export function croydonWasteProposedRules(businessId: string): PricingRule[] {
  const base = { businessId, version: 1, active: true, approved: false } as const;
  return [
    {
      ...base,
      id: "6b0c3a52-6a5f-4c55-9f3e-0c9a1d2e7b01",
      serviceKey: "rubbish_removal",
      label: "Rubbish removal by van load",
      kind: "load_band",
      vatTreatment: "inclusive",
      minimumChargePence: 5000,
      bands: [
        { code: "min", label: "Single item", pricePence: 5000 },
        { code: "quarter", label: "Quarter van", pricePence: 15000 },
        { code: "half", label: "Half van", pricePence: 22000 },
        { code: "three_quarter", label: "Three-quarter van", pricePence: 29000 },
        { code: "full", label: "Full van", pricePence: 40000 },
      ],
      internalNote: "From the website (shown there as 'From £50/£150/£220/£290', 'Up to £400' for a full van). VAT treatment NOT confirmed — check before approving.",
    },
    {
      ...base,
      id: "6b0c3a52-6a5f-4c55-9f3e-0c9a1d2e7b02",
      serviceKey: "christmas_tree_collection",
      label: "Christmas tree collection (kerbside, ready for collection)",
      kind: "starting_from",
      vatTreatment: "inclusive",
      amountPence: 3000,
      internalNote: "From the website: from £30 at the kerbside. Collection from inside is priced by access. VAT treatment NOT confirmed — check before approving.",
    },
  ];
}

/** Apply owner-supplied details to the seeded register (used by the demo; the database uses the migration). */
export function applyOwnerSupplied(businesses: Business[]): Business[] {
  return businesses.map((b) => (b.slug === "croydon-waste" ? { ...b, profile: { ...CROYDON_WASTE_PROFILE } } : b));
}
