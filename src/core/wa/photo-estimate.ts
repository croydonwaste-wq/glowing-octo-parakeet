/**
 * Waste photograph assessment (brief, phases 12–13). The AI describes what it sees and picks a
 * volume class; code maps that class to a business's own load-band codes and decides whether the
 * estimate is firm enough to quote from. An uncertain estimate is never a guaranteed price.
 */
export const VOLUME_CLASSES = [
  "single_item",
  "small_collection",
  "quarter_load",
  "half_load",
  "three_quarter_load",
  "full_load",
  "multiple_loads",
  "insufficient_information",
] as const;
export type VolumeClass = (typeof VOLUME_CLASSES)[number];

export interface PhotoAssessment {
  volume: VolumeClass;
  items: string[];
  wasteCategories: string[];
  heavyMaterials: boolean;
  possiblyRestricted: string[]; // e.g. "paint tins", "plasterboard", "possible asbestos sheeting"
  uncertainties: string[]; // hidden items, scale unclear…
  certainty: "clear" | "partial" | "unclear";
}

/** Default mapping from volume class to the common load-band codes; owners can use other codes. */
export const DEFAULT_BAND_MAP: Partial<Record<VolumeClass, string>> = {
  single_item: "min",
  small_collection: "min",
  quarter_load: "quarter",
  half_load: "half",
  three_quarter_load: "three_quarter",
  full_load: "full",
};

export function bandFromAssessment(a: PhotoAssessment, availableCodes: string[], map = DEFAULT_BAND_MAP): { band: string | null; firm: boolean; reasons: string[] } {
  const reasons: string[] = [];
  const code = map[a.volume] ?? null;
  if (a.volume === "insufficient_information") reasons.push("Photos don't show enough to estimate the load.");
  if (a.volume === "multiple_loads") reasons.push("Looks like more than one van load — owner to price.");
  if (code && !availableCodes.includes(code)) reasons.push(`No approved price band for "${a.volume.replace(/_/g, " ")}".`);
  if (a.heavyMaterials) reasons.push("Heavy materials visible — weight may exceed the van payload.");
  if (a.possiblyRestricted.length) reasons.push(`Possibly restricted waste: ${a.possiblyRestricted.join(", ")}.`);
  if (a.certainty !== "clear") reasons.push(`Estimate is ${a.certainty} from the photos.`);
  if (a.uncertainties.length) reasons.push(...a.uncertainties.map((u) => `Uncertain: ${u}`));
  const band = code && availableCodes.includes(code) ? code : null;
  return { band, firm: band != null && reasons.length === 0, reasons };
}
