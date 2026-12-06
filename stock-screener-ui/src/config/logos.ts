/** Helpers for the stored-logo endpoint. */

const LOGO_SLUG_RE = /^[A-Za-z0-9-]+$/;

/** Returns true when `logoid` is a usable stored-logo slug. */
export function hasLogo(logoid: unknown): logoid is string {
  return typeof logoid === "string" && logoid.trim() !== "" && LOGO_SLUG_RE.test(logoid.trim());
}

/** Builds the local stored-logo URL for a logoid. */
export function logoUrl(logoid: string): string {
  const slug = String(logoid).trim();
  // v= bumps bust browser caches poisoned by the immutable-placeholder era.
  return `/api/logos/${encodeURIComponent(slug)}.svg?v=2`;
}


/** Builds the local stored-logo URL for a trading symbol. */
export function symbolLogoUrl(symbol: string): string {
  const sym = String(symbol).trim().toUpperCase();
  // Keep in step with logoUrl; both URL shapes were cached as placeholders.
  return `/api/logos/symbol/${encodeURIComponent(sym)}.svg?v=2`;
}
