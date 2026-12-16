export type SectorIconKey =
  | "landmark"
  | "cpu"
  | "heart-pulse"
  | "fuel"
  | "shopping-bag"
  | "utensils"
  | "truck"
  | "factory"
  | "flask"
  | "plug"
  | "building"
  | "megaphone"
  | "radio"
  | "leaf"
  | "plane"
  | "hammer"
  | "wallet"
  | "chart"
  | "box"
  | "globe"
  | "fallback";

export const SECTOR_ICON_KEYS: readonly SectorIconKey[] = [
  "landmark",
  "cpu",
  "heart-pulse",
  "fuel",
  "shopping-bag",
  "utensils",
  "truck",
  "factory",
  "flask",
  "plug",
  "building",
  "megaphone",
  "radio",
  "leaf",
  "plane",
  "hammer",
  "wallet",
  "chart",
  "box",
  "globe",
  "fallback",
];

export const SECTOR_ICON_FALLBACK: SectorIconKey = "fallback";

interface SectorIconRule {
  key: SectorIconKey;
  keywords: readonly string[];
}

// First match wins, so rule order is the precedence contract:
// - airline/aviation (plane) before transport (truck)
// - non-energy (hammer) before energy/mineral (fuel)
// - health (heart-pulse) before technology (cpu): "Health Technology"
// - bank (landmark) before investment (wallet) before generic financ (landmark)
// - consumer services/food (utensils) before generic consumer goods (shopping-bag)
// - distribution (truck) before generic consumer goods (shopping-bag) and generic
//   transport (truck): "Distribution Services" otherwise falls through to fallback;
//   distribution and transportation both resolve truck, distribution checked first
// - process industries/chemicals (flask) before generic industri* (factory)
// - utilities/power (plug) before electrical/manufacturing (factory)
const SECTOR_ICON_RULES: readonly SectorIconRule[] = [
  { key: "plane", keywords: ["airline", "aviation"] },
  { key: "hammer", keywords: ["non energy", "nonenergy"] },
  { key: "heart-pulse", keywords: ["health", "pharma", "biotech", "medical"] },
  { key: "landmark", keywords: ["bank"] },
  { key: "wallet", keywords: ["investment"] },
  { key: "chart", keywords: ["capital market", "stock exchange"] },
  { key: "landmark", keywords: ["financ"] },
  {
    key: "cpu",
    keywords: ["technolog", "software", "electronic", "semiconductor", "computer"],
  },
  { key: "fuel", keywords: ["energy", "oil", "gas", "mineral"] },
  { key: "utensils", keywords: ["consumer service", "food", "restaurant"] },
  { key: "flask", keywords: ["process industr", "chemical"] },
  { key: "hammer", keywords: ["metal", "mining"] },
  { key: "flask", keywords: ["material"] },
  { key: "truck", keywords: ["distribution"] },
  { key: "shopping-bag", keywords: ["consumer", "durable", "retail", "trade"] },
  { key: "truck", keywords: ["transport", "logistics"] },
  { key: "plug", keywords: ["utilit", "power"] },
  { key: "factory", keywords: ["industr", "machinery", "electrical", "manufactur"] },
  { key: "building", keywords: ["real estate", "construction", "commercial"] },
  { key: "megaphone", keywords: ["media", "entertainment"] },
  { key: "radio", keywords: ["telecom", "communication"] },
  { key: "leaf", keywords: ["agricultur", "farm"] },
  { key: "box", keywords: ["miscellaneous", "misc"] },
  { key: "globe", keywords: ["global", "international", "world"] },
];

/**
 * Maps a free-form sector name to a stable icon key by ordered,
 * case-insensitive substring matching.
 *
 * Normalization lowercases the input and folds any separator run
 * (hyphen/underscore/unicode dashes/slash/dot/whitespace) to one space, so
 * "Non-Energy Minerals", "NON_ENERGY MINERALS" and "Non–Energy Minerals"
 * take the same path. Blank/null/undefined and names matching no rule
 * return {@link SECTOR_ICON_FALLBACK}.
 */
export function resolveSectorIconKey(sector: string | null | undefined): SectorIconKey {
  if (typeof sector !== "string") return SECTOR_ICON_FALLBACK;
  const normalized = sector.toLowerCase().replace(/[^\p{L}\p{M}\p{N}]+/gu, " ").trim();
  if (!normalized) return SECTOR_ICON_FALLBACK;

  for (const rule of SECTOR_ICON_RULES) {
    if (rule.keywords.some((keyword) => normalized.includes(keyword))) {
      return rule.key;
    }
  }
  return SECTOR_ICON_FALLBACK;
}
