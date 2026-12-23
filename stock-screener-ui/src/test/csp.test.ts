// @vitest-environment node
/**
 * Guards the SPA Content-Security-Policy defined in `src/config/csp.ts`:
 * - the inline theme bootstraps in index.html are allowed by hash, not
 *   'unsafe-inline', and the hardcoded hashes still match the file;
 * - `public/_headers` (Cloudflare Pages / Netlify) ships exactly PROD_CSP;
 * - dev and prod policies stay identical except for connect-src;
 * - the lockdown directives cannot silently disappear.
 */
import { describe, expect, it } from "vitest";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { DEV_CSP, PROD_CSP, THEME_SCRIPT_HASHES } from "@/config/csp";

const read = (relative: string): string =>
  readFileSync(fileURLToPath(new URL(relative, import.meta.url)), "utf8");

const INDEX_HTML = read("../../index.html");
const HEADERS_FILE = read("../../public/_headers");

/** directive name -> source list, order-insensitive lookup. */
function directives(policy: string): Map<string, string> {
  const map = new Map<string, string>();
  for (const part of policy.split(";")) {
    const [name, ...sources] = part.trim().split(/\s+/).filter(Boolean);
    if (name) map.set(name, sources.join(" "));
  }
  return map;
}

function inlineScriptHashes(html: string): string[] {
  return [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)].map(
    (match) => `'sha256-${createHash("sha256").update(match[1], "utf8").digest("base64")}'`,
  );
}

function headersCsp(): string {
  const line = HEADERS_FILE.split("\n").find((l) => /^\s*Content-Security-Policy:/i.test(l));
  return line ? line.replace(/^\s*Content-Security-Policy:\s*/i, "").trim() : "";
}

describe("SPA content security policy", () => {
  it("allows the index.html inline bootstraps by hash, never 'unsafe-inline'", () => {
    const hashes = inlineScriptHashes(INDEX_HTML);
    expect(hashes.length).toBeGreaterThan(0);
    expect([...THEME_SCRIPT_HASHES]).toEqual(hashes);
    for (const policy of [DEV_CSP, PROD_CSP]) {
      const scriptSrc = directives(policy).get("script-src") ?? "";
      for (const hash of hashes) expect(scriptSrc).toContain(hash);
      expect(scriptSrc).not.toContain("unsafe-inline");
      expect(scriptSrc).not.toContain("unsafe-eval");
      expect(scriptSrc.split(/\s+/)).not.toContain("*");
    }
  });

  it("public/_headers ships exactly PROD_CSP", () => {
    expect(headersCsp()).toBe(PROD_CSP);
  });

  it("dev and prod differ only in connect-src", () => {
    const dev = directives(DEV_CSP);
    const prod = directives(PROD_CSP);
    expect([...dev.keys()].sort()).toEqual([...prod.keys()].sort());
    const differing = [...dev.keys()].filter((name) => dev.get(name) !== prod.get(name));
    expect(differing).toEqual(["connect-src"]);
  });

  it("keeps the mandatory lockdown directives in both policies", () => {
    for (const policy of [DEV_CSP, PROD_CSP]) {
      const d = directives(policy);
      expect(d.get("default-src")).toBe("'self'");
      expect(d.get("object-src")).toBe("'none'");
      expect(d.get("frame-ancestors")).toBe("'none'");
      expect(d.get("base-uri")).toBe("'self'");
      expect(d.get("worker-src")).toBe("'self' blob:");
      expect(d.get("style-src")).toContain("'unsafe-inline'");
      expect(d.get("img-src")).toContain("data:");
      expect(d.get("img-src")).toContain("blob:");
      expect(d.get("font-src")).toContain("https://fonts.gstatic.com");
      expect(d.get("connect-src")).toContain("'self'");
    }
  });

  it("keeps the known production API origins reachable", () => {
    const connectSrc = directives(PROD_CSP).get("connect-src") ?? "";
    for (const origin of [
      "https://alphashri-backend.onrender.com",
      "wss://alphashri-backend.onrender.com",
      "https://earner-production.up.railway.app",
      "wss://earner-production.up.railway.app",
    ]) {
      expect(connectSrc.split(/\s+/)).toContain(origin);
    }
  });
});
