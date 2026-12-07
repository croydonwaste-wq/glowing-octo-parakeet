import type { Business, BusinessProfile, Vertical } from "./types.ts";

/**
 * Initial business register from the brief. Every business starts INACTIVE: the owner must
 * confirm and activate each one. Profiles hold only the trading name — registration numbers,
 * VAT status, prices and licences are deliberately left blank until the owner enters verified values.
 *
 * identityMarkers hold domains found in the owner's own website repositories; they are used only
 * to stop one business's details leaking into another business's emails.
 */
const blankProfile = (tradingName: string): BusinessProfile => ({
  tradingName,
  vatStatus: "unknown",
  servicesOffered: [],
  servicesNotOffered: [],
  accreditations: [],
  licences: [],
  signature: `Kind regards,\n${tradingName}`,
});

const seed: [slug: string, name: string, vertical: Vertical, markers: string[]][] = [
  ["london-rubbish-clearances", "London Rubbish Clearances", "waste_collection", ["londonrubbishclearances.co.uk"]],
  ["croydon-waste", "Croydon Waste", "waste_collection", ["croydonwaste.co.uk"]],
  ["brighton-waste-clearance", "Brighton Waste Clearance", "waste_collection", ["brightonwasteclearance.co.uk"]],
  ["guildford-rubbish-removal", "Guildford Rubbish Removal", "waste_collection", ["guildfordrubbishremoval.co.uk"]],
  ["kingston-waste-clearance", "Kingston Waste Clearance", "waste_collection", []],
  ["rubbish-collection-medway", "Rubbish Collection Medway", "waste_collection", ["rubbishcollectionmedway.co.uk"]],
  ["kent-waste-collection", "Kent Waste Collection", "waste_collection", []],
  ["watford-rubbish-clearance", "Watford Rubbish Clearance", "waste_collection", ["watfordrubbishclearance.co.uk"]],
  ["scrap-my-car-brighton", "Scrap My Car Brighton", "scrap_vehicle", ["scrapmycarbrighton.co.uk"]],
  ["scrap-car-collection-hampshire", "Scrap Car Collection Hampshire", "scrap_vehicle", ["scrapcarcollectionhampshire.co.uk"]],
  ["scrap-my-car-guildford", "Scrap My Car Guildford", "scrap_vehicle", ["scrapmycarguildford.co.uk"]],
  ["london-boiler-repair-service", "London Boiler Repair Service", "plumbing_heating", ["londonboilerrepairservice.co.uk"]],
  ["the-24-hour-plumber", "The 24 Hour Plumber", "plumbing_heating", ["the24hourplumber.co.uk"]],
  ["emergency-24-hour-plumbers", "Emergency 24 Hour Plumbers", "plumbing_heating", []],
  ["kingston-heating", "Kingston Heating", "plumbing_heating", ["kingstonheating.co.uk"]],
  ["local-electricians-near-me", "Local Electricians Near Me", "electrical", []],
  ["emergency-24-hour-electrician", "Emergency 24 Hour Electrician", "electrical", ["emergency24hourelectrician.co.uk"]],
  ["rope-access-window-cleaning", "Rope Access Window Cleaning", "window_gutter_cleaning", ["ropeaccesswindowcleaning.co.uk"]],
  ["gutter-cleanings-near-me", "Gutter Cleanings Near Me", "window_gutter_cleaning", ["guttercleaningsnearme.co.uk"]],
];

export function seedBusinesses(now = new Date().toISOString()): Business[] {
  return seed.map(([slug, name, vertical, markers]) => ({
    id: slug,
    slug,
    name,
    vertical,
    active: false,
    profile: blankProfile(name),
    identityMarkers: markers,
    updatedAt: now,
  }));
}
