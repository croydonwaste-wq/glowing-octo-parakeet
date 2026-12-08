import type { Business, BusinessProfile } from "./types.ts";
import type { PricingRule } from "./quotation.ts";

/**
 * Business details supplied by the owner. Everything here was given by the owner in writing;
 * fields the owner left blank or that need confirming stay empty. Mirrored in the migration
 * supabase/migrations/20261208000001_croydon_waste_profile.sql (a test keeps them identical).
 *
 * Croydon Waste — supplied and confirmed by the owner on 8 Dec 2026.
 * Not yet supplied: the waste carrier registration number, and the amount of the late-cancellation fee.
 */
export const CROYDON_WASTE_PROFILE: BusinessProfile = {
  tradingName: "Croydon Waste",
  registeredName: "London Rubbish Clearances LTD",
  companyNumber: "16430434",
  registeredOffice: "566 Streatham High Road, London SW16 3QQ",
  vatStatus: "registered",
  vatNumber: "531 5366 05",
  vatRateBp: 2000,
  phone: "0203 488 4529",
  whatsapp: "07760 212996",
  website: "www.croydonwaste.co.uk",
  operatingHours: "24 hours a day, 7 days a week",
  serviceArea: "Postcode areas SW, KT, TW, CR, SE, TN, E, W, N and NW",
  servicesOffered: [
    "Rubbish removal",
    "House clearance",
    "Garden waste removal",
    "Office clearance",
    "Builders' waste removal",
    "Christmas tree collection",
    "Other non-hazardous waste clearance within the scope of these services",
  ],
  servicesNotOffered: ["Asbestos", "Hazardous waste", "Sharps"],
  paymentTerms: "Payment is due on receipt of invoice.",
  cancellationPolicy: "Customers must give at least 24 hours' notice to cancel a booking. Cancellations with less than 24 hours' notice incur a cancellation fee.",
  accreditations: [],
  // Waste is carried under London Rubbish Clearances LTD's registration (the company that trades as
  // Croydon Waste). The registration number has not been supplied, so none is stated.
  licences: [],
  insurance: "Public liability cover is held. Only mention it if the customer asks about insurance.",
  customerServicePolicy: "Waste is carried under the waste carrier registration held by London Rubbish Clearances LTD, the company that trades as Croydon Waste. If a customer asks for the registration number, say the team will send it.",
  writingStyle: "Friendly, professional and concise.",
  signature: "Kind regards,\nCroydon Waste\n0203 488 4529 | WhatsApp 07760 212996\nwww.croydonwaste.co.uk\n\nCroydon Waste is a trading name of London Rubbish Clearances LTD. Registered in England and Wales, company number 16430434. Registered office: 566 Streatham High Road, London SW16 3QQ. VAT number 531 5366 05.",
};

/**
 * Prices published on www.croydonwaste.co.uk (site source: src/data/pricing.ts, "confirmed by the
 * owner" 10 and 24 Nov 2026). Loaded as PROPOSALS: approved = false, so they are never used until
 * the owner approves each one in the dashboard. VAT is added on top (confirmed by the owner 8 Dec 2026).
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
      vatTreatment: "exclusive",
      minimumChargePence: 5000,
      bands: [
        { code: "min", label: "Single item", pricePence: 5000 },
        { code: "quarter", label: "Quarter van", pricePence: 15000 },
        { code: "half", label: "Half van", pricePence: 22000 },
        { code: "three_quarter", label: "Three-quarter van", pricePence: 29000 },
        { code: "full", label: "Full van", pricePence: 40000 },
      ],
      internalNote: "From the website (shown there as 'From £50/£150/£220/£290', 'Up to £400' for a full van). Owner confirmed 8 Dec 2026: VAT is added on top.",
    },
    {
      ...base,
      id: "6b0c3a52-6a5f-4c55-9f3e-0c9a1d2e7b02",
      serviceKey: "christmas_tree_collection",
      label: "Christmas tree collection (kerbside, ready for collection)",
      kind: "starting_from",
      vatTreatment: "exclusive",
      amountPence: 3000,
      internalNote: "From the website: from £30 at the kerbside. Collection from inside is priced by access. Owner confirmed 8 Dec 2026: VAT is added on top.",
    },
  ];
}

/** Apply owner-supplied details to the seeded register (used by the demo; the database uses the migration). */
export function applyOwnerSupplied(businesses: Business[]): Business[] {
  return businesses.map((b) => (b.slug === "croydon-waste" ? { ...b, profile: { ...CROYDON_WASTE_PROFILE } } : b));
}
