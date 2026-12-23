/**
 * HTML escaping for the places where the app deliberately builds an HTML
 * string: ECharts tooltip formatters (ECharts sets tooltip content with
 * `innerHTML`), report fragments and downloaded blobs. JSX is escaped by the
 * framework and never needs this.
 *
 * Escape every interpolated value at the boundary; never assemble first and
 * sanitize later, because a sanitizer cannot tell our markup from injected
 * data once they are concatenated.
 */
export function escapeHtml(value: unknown): string {
  return String(value ?? "").replace(/[&<>"']/g, (char) => {
    switch (char) {
      case "&":
        return "&amp;";
      case "<":
        return "&lt;";
      case ">":
        return "&gt;";
      case '"':
        return "&quot;";
      default:
        return "&#39;";
    }
  });
}
