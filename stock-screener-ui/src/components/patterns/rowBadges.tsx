
import { createMemo, Show, type JSX } from "solid-js";
import { Badge } from "@/ui";
import { badgeTone, componentTokenVar } from "@/ui/componentTokens";
import { formatChartTimestamp, shortMonthName } from "./datetime";
import { directionGlyph } from "./patternTone";

// `tags` is not declared on `PatternHitDTO` / `WatchRow` (shared types, owned
// elsewhere) even though the backend sets it on both, so the parameter accepts
// any row object and reads the field structurally.
export function rowTags(row: object | null | undefined): string[] {
  const tags = (row as { tags?: unknown } | null | undefined)?.tags;
  if (!Array.isArray(tags)) return [];
  return tags.filter((t): t is string => typeof t === "string");
}

/** True when the backend `tags` array carries `tag`. Never throws on missing. */
export function hasTag(row: object | null | undefined, tag: string): boolean {
  return rowTags(row).includes(tag);
}

const DATE_ONLY_RE = /^(\d{4})-(\d{2})-(\d{2})$/;

/**
 * "2026-11-05" → "5 Nov" (badge text; the year lives in the caller's tooltip).
 * Null when missing/unparseable.
 */
export function shortIstDate(iso: string | null | undefined): string | null {
  if (!iso) return null;
  const m = DATE_ONLY_RE.exec(String(iso).trim());
  if (!m) return null;
  const month = Number(m[2]);
  const day = Number(m[3]);
  if (!Number.isFinite(month) || month < 1 || month > 12) return null;
  if (!Number.isFinite(day) || day < 1 || day > 31) return null;
  return `${day} ${shortMonthName(month)}`;
}

export function fullDate(iso: string | null | undefined): string | null {
  if (!iso) return null;
  return formatChartTimestamp(String(iso));
}

export interface DirectionGlyphProps {
  direction: string | null | undefined;
  "data-testid"?: string;
  title?: string;
  className?: string;
  glyphClassName?: string;
  style?: JSX.CSSProperties;
}

/**
 * The one direction marker for every dense surface: aria-hidden glyph in the
 * tone's badge ink (AA-cleared pairing), canonical label as title and
 * sr-only text ("Bullish"/"Bearish"/"Neutral") — never the raw direction
 * string, and never aria-label on a generic element.
 */
export function DirectionGlyph(props: DirectionGlyphProps) {
  const info = () => directionGlyph(props.direction);
  return (
    <span
      data-testid={props["data-testid"]}
      title={props.title ?? info().label}
      className={props.className}
      style={{
        color: componentTokenVar(`ui-badge-${badgeTone(info().tone)}-text`),
        ...props.style,
      }}
    >
      <span class="sr-only">{info().label}</span>
      <span aria-hidden="true" className={props.glyphClassName}>
        {info().glyph}
      </span>
    </span>
  );
}

export interface PatternTagsProps {
  tags: string[] | null | undefined;
  symbol: string;
  /** Testid namespace: badges land at `${testIdPrefix}-tag-fno-${symbol}` / `${testIdPrefix}-tag-etf-${symbol}`. */
  testIdPrefix: string;
  showEtf?: boolean;
  compact?: boolean;
}

export function PatternTags(props: PatternTagsProps) {
  const list = createMemo(() => rowTags({ tags: props.tags }));
  const fno = () => list().includes("F&O");
  const etf = () => (props.showEtf ?? true) && list().includes("ETF");
  const size = () => ((props.compact ?? true) ? "xs" : "sm");
  return (
    <>
      <Show when={fno()}>
        <Badge
          color="info"
          size={size()}
          data-testid={`${props.testIdPrefix}-tag-fno-${props.symbol}`}
        >
          {"F&O"}
        </Badge>
      </Show>
      <Show when={etf()}>
        <Badge
          color="warning"
          size={size()}
          data-testid={`${props.testIdPrefix}-tag-etf-${props.symbol}`}
        >
          ETF
        </Badge>
      </Show>
    </>
  );
}
