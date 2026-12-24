/**
 * URL hardening for links and `window.open` calls fed by API data.
 *
 * A `javascript:` (or `data:`, `vbscript:`) URL in an `href` executes when the
 * user clicks it, so untrusted URLs are only allowed through when their
 * resolved protocol is http(s). Relative paths stay valid: they resolve
 * against the current origin.
 */
export function safeExternalUrl(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const url = value.trim();
  if (!url) return null;
  try {
    const parsed = new URL(url, "http://localhost");
    return parsed.protocol === "http:" || parsed.protocol === "https:" ? url : null;
  } catch {
    return null;
  }
}
