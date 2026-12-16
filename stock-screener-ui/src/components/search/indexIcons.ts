export type IndexIconKey =
  | "trending-up"
  | "landmark"
  | "building"
  | "wallet"
  | "layers"
  | "bar-chart"
  | "activity"
  | "globe"
  | "cpu"
  | "factory"
  | "fallback";

export const INDEX_ICON_FALLBACK: IndexIconKey = "fallback";

// Leading namespace/exchange prefixes on index ids ("index:nifty500", "nse:banknifty").
// Stripped repeatedly so stacked prefixes ("index:nse:nifty500") also resolve.
const LEADING_PREFIX = /^(?:index|nse|bse|cboe|nyse|nasdaq|amex|idx|spx|tv)\s*:\s*/;

function normalize(idOrTitle: string): { text: string; compact: string } {
  let text = idOrTitle.trim().toLowerCase();
  while (LEADING_PREFIX.test(text)) {
    text = text.replace(LEADING_PREFIX, "").trimStart();
  }
  // Collapsing separators makes ids and titles match alike: "India VIX",
  // "S&P 500" and "NIFTY 500" become "indiavix" / "sp500" / "nifty500".
  return { text, compact: text.replace(/[^a-z0-9]/g, "") };
}

export function resolveIndexIconKey(idOrTitle: string | null | undefined): IndexIconKey {
  if (!idOrTitle?.trim()) return INDEX_ICON_FALLBACK;
  const { text, compact } = normalize(idOrTitle);
  if (!compact) return INDEX_ICON_FALLBACK;

  // Order matters: specific buckets run before the bare-"500" and generic
  // "nifty" fallthroughs, so NIFTY500 is bar-chart (not globe) and
  // BANKNIFTY/FINNIFTY are not trending-up.
  // Any VIX (India VIX, CBOE:VIX, bare "vix") is a volatility pulse.
  if (compact.includes("vix")) {
    return "activity";
  }
  if (
    compact.includes("banknifty") ||
    compact.includes("niftybank") ||
    compact.includes("bankex")
  ) {
    return "landmark";
  }
  if (compact.includes("finnifty")) return "wallet";
  if (
    compact.includes("midcpnifty") ||
    compact.includes("niftymidcap") ||
    compact.includes("midcapnifty")
  ) {
    return "layers";
  }
  if (
    compact.includes("nifty100") ||
    compact.includes("nifty200") ||
    compact.includes("nifty500") ||
    compact.includes("totalmkt") ||
    compact.includes("totalmarket")
  ) {
    return "bar-chart";
  }
  if (compact.includes("sensex") || compact.includes("bse")) return "building";
  // Defence -> landmark, not factory: "factory" would read as a manufacturing
  // sector index, while defence indices are sovereign/state-linked like the
  // bank landmark bucket.
  if (compact.includes("defence") || compact.includes("defense")) {
    return "landmark";
  }
  if (
    compact.includes("sp500") ||
    compact.includes("spx") ||
    compact.includes("sandp") ||
    text.includes("s&p") ||
    compact === "500"
  ) {
    return "globe";
  }
  if (compact.includes("nasdaq") || compact.includes("ndx")) return "cpu";
  if (compact.includes("dow") || compact.includes("djia")) return "factory";
  if (compact.includes("nifty")) return "trending-up";
  return INDEX_ICON_FALLBACK;
}
