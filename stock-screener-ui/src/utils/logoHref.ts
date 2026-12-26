import { hasLogo, logoUrl } from "@/config/logos";

/** A throwing logos helper must never take a chart down: degrade to no logo. */
export function safeLogoid(logoid: unknown): string | null {
  try {
    return hasLogo(logoid) ? logoid.trim() : null;
  } catch {
    return null;
  }
}

/** Create a resolver with an isolated origin-and-logoid cache for one consumer. */
export function createLogoHrefResolver(): (logoid: string) => string {
  const logoHrefCache = new Map<string, string>();

  return function resolveLogoHref(logoid: string): string {
    const origin = typeof window !== "undefined" ? window.location.origin : "";
    const key = `${origin}|${logoid}`;
    const cached = logoHrefCache.get(key);
    if (cached !== undefined) return cached;
    const href = origin ? new URL(logoUrl(logoid), origin).href : logoUrl(logoid);
    logoHrefCache.set(key, href);
    return href;
  };
}
