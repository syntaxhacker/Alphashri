/**
 * Sanitiser for a settings bag that crosses an untrusted boundary.
 *
 * Saved config is editable and may come from an older build. Keep only JSON
 * scalars, arrays and plain objects; strip functions, symbols, bigints,
 * NaN/Infinity, Dates, Sets, Maps, class instances and `undefined`. Depth,
 * key-count and byte budgets bound a broken bag. What is stripped is never
 * written back.
 *
 * Shared by the home window layout (`homePanels`) and the report window
 * layout (`reportWindowConfig`): both persist the same per-window settings
 * bags and must accept exactly the same values.
 */
import { isRecord } from "@/utils/isRecord";

const SETTINGS_MAX_BYTES = 2048;
const SETTINGS_MAX_DEPTH = 6;
const SETTINGS_MAX_KEYS = 48;

const isPlainObject = (value: unknown): value is Record<string, unknown> => {
  if (!isRecord(value)) return false;
  const proto = Object.getPrototypeOf(value) as unknown;
  return proto === Object.prototype || proto === null;
};

function jsonSafe(value: unknown, depth: number): unknown {
  if (depth > SETTINGS_MAX_DEPTH) return undefined;
  if (value === null || typeof value === "string" || typeof value === "boolean") return value;
  if (typeof value === "number") return Number.isFinite(value) ? value : undefined;
  if (Array.isArray(value)) {
    return value
      .slice(0, SETTINGS_MAX_KEYS)
      .map((item) => jsonSafe(item, depth + 1))
      .filter((item) => item !== undefined);
  }
  if (isPlainObject(value)) {
    const out: Record<string, unknown> = {};
    let kept = 0;
    for (const key of Object.keys(value)) {
      if (kept >= SETTINGS_MAX_KEYS) break;
      const safe = jsonSafe(value[key], depth + 1);
      if (safe !== undefined) {
        out[key] = safe;
        kept += 1;
      }
    }
    return out;
  }
  return undefined;
}

export function sanitizeSettingsBag(raw: unknown): Record<string, unknown> | undefined {
  const safe = jsonSafe(raw, 0);
  if (!isPlainObject(safe)) return undefined;
  try {
    // The budget is bytes, not UTF-16 code units: JSON.stringify(...).length
    // undercounts multibyte content by up to 4x.
    const bytes = new TextEncoder().encode(JSON.stringify(safe)).length;
    return bytes <= SETTINGS_MAX_BYTES ? safe : undefined;
  } catch {
    return undefined;
  }
}
