import { createMemo, Show } from "solid-js";
import { Text } from "@/ui";
import * as palette from "@/ui/palette";
import { LocalCompactPanel } from "./reportBits";
import { formatNumberIN } from "@/utils/ui-helpers";
import type { NiftyReport, NiftySensex, NiftyWall } from "@/types/niftyReport";
import type { WallsPayload } from "@/api/reportNifty";
import { useNiftyReport } from "./ReportContext";
import { REPORT_FONT } from "./reportTokens";

type Side = "call" | "put";

interface LevelRead {
  strike: number;
  oi: number;
  pts: number;
  pct: number;
  tag: "AT" | "NEAR" | "WATCH" | "CLEAR";
  /** Backend-picked nearest levels are labelled NEAR, never CW/PW. */
  source: "nearest" | "derived";
}

function dedupe(walls: NiftyWall[]): NiftyWall[] {
  const byStrike = new Map<number, NiftyWall>();
  for (const wall of walls) {
    if (!wall || !Number.isFinite(wall.strike) || !Number.isFinite(wall.oi)) continue;
    const prior = byStrike.get(wall.strike);
    if (!prior || wall.oi > prior.oi) byStrike.set(wall.strike, wall);
  }
  return [...byStrike.values()];
}

function nearestLevel(
  walls: NiftyWall[] | undefined,
  near: NiftyWall[] | undefined,
  spot: number,
  side: Side,
): LevelRead | null {
  if (!Number.isFinite(spot) || spot <= 0) return null;
  const all = dedupe([...(near ?? []), ...(walls ?? [])]);
  const sideRows = all.filter((wall) =>
    side === "call" ? wall.strike > spot : wall.strike < spot,
  );
  if (!sideRows.length) return null;
  const peak = Math.max(...sideRows.map((wall) => wall.oi));
  const significant = sideRows.filter((wall) => wall.oi >= peak * 0.35);
  const pool = significant.length ? significant : sideRows;
  const wall = pool.sort(
    (a, b) => Math.abs(a.strike - spot) - Math.abs(b.strike - spot),
  )[0];
  const pts = wall.strike - spot;
  const pct = (pts / spot) * 100;
  const abs = Math.abs(pct);
  return {
    strike: wall.strike,
    oi: wall.oi,
    pts,
    pct,
    tag: abs <= 0.25 ? "AT" : abs <= 0.75 ? "NEAR" : abs <= 1.5 ? "WATCH" : "CLEAR",
    source: "derived",
  };
}

/** The wall-state payload's `nearest_call`/`nearest_put` are explicit picks,
 *  not a "call wall": they always read NEAR, whatever their distance. */
function nearestFromState(
  row: { strike: number; oi: number } | null | undefined,
  spot: number,
): LevelRead | null {
  if (!row || !Number.isFinite(row.strike) || !Number.isFinite(row.oi)) return null;
  const pts = row.strike - spot;
  return {
    strike: row.strike,
    oi: row.oi,
    pts,
    pct: (pts / spot) * 100,
    tag: "NEAR",
    source: "nearest",
  };
}

function sharedWallsSource(): WallsPayload | null {
  try {
    return useNiftyReport().walls?.data?.() ?? null;
  } catch {
    return null;
  }
}

function readIndex(
  spot: number | undefined,
  walls: { calls: NiftyWall[]; puts: NiftyWall[] } | undefined,
  near: { calls: NiftyWall[]; puts: NiftyWall[] } | undefined,
  wallState?: WallsPayload | null,
): { call: LevelRead | null; put: LevelRead | null } {
  if (spot == null) return { call: null, put: null };
  return {
    call:
      nearestFromState(wallState?.nearest_call, spot) ??
      nearestLevel(walls?.calls, near?.calls, spot, "call"),
    put:
      nearestFromState(wallState?.nearest_put, spot) ??
      nearestLevel(walls?.puts, near?.puts, spot, "put"),
  };
}

function isNear(level: LevelRead | null): boolean {
  return level != null && (level.tag === "AT" || level.tag === "NEAR");
}

function confluenceLabel(
  nifty: { call: LevelRead | null; put: LevelRead | null } | null,
  sensex: { call: LevelRead | null; put: LevelRead | null } | null,
): string {
  if (!nifty || !sensex) return "ONE INDEX";
  const nc = isNear(nifty.call);
  const np = isNear(nifty.put);
  const sc = isNear(sensex.call);
  const sp = isNear(sensex.put);
  if (nc && sc) return "DUAL RESISTANCE";
  if (np && sp) return "DUAL SUPPORT";
  if ((nc && sp) || (np && sc)) return "DIVERGENT";
  return "NO CONFLUENCE";
}

function LevelInline(props: { side: "CE" | "PE"; level: LevelRead | null; rowLabel: string }) {
  const tone = props.side === "CE" ? palette.TERM_CE : palette.TERM_PE;
  const atColor = props.side === "CE" ? palette.NEGATIVE : palette.POSITIVE;
  const atTint = props.side === "CE" ? palette.TINT_NEGATIVE : palette.TINT_POSITIVE;
  const testId = `levels-${props.side.toLowerCase()}-${props.rowLabel}`;
  if (!props.level) {
    return (
      <span
        data-testid={testId}
        class="text-ui-micro leading-none whitespace-nowrap"
        style={{ color: palette.TEXT_MUTED, "font-size": `${REPORT_FONT.xs}px` }}
      >
        {props.side} —
      </span>
    );
  }
  const dist = createMemo(() => {
    const level = props.level;
    if (!level) return "";
    return `${level.pct > 0 ? "+" : ""}${level.pct.toFixed(2)}% ${level.pts > 0 ? "+" : ""}${Math.round(level.pts)}p`;
  });
  return (
    <span
      data-testid={testId}
      data-level-source={props.level!.source}
      class="flex items-baseline gap-1 shrink-0 whitespace-nowrap"
      style={{
        "min-width": "0px",
        "flex-shrink": 0,
      }}
    >
      <span class="font-black text-ui-micro leading-none" style={{ color: tone, "font-size": `${REPORT_FONT.xs}px`, "font-weight": 800 }}>
        {props.side}
      </span>
      <span
        class="font-mono text-ui-micro font-bold leading-none"
        style={{ color: palette.TEXT, "font-size": `${REPORT_FONT.sm}px`, "font-weight": 700 }}
      >
        {formatNumberIN(Math.round(props.level!.strike))}
      </span>
      <span
        data-testid={`levels-dist-${props.rowLabel}-${props.side}`}
        class="inline-flex items-center shrink-0"
        style={{
          display: "inline-flex",
          "align-items": "center",
          height: "14px",
          "min-width": "0px",
          "flex-shrink": 0,
          "white-space": "nowrap",
          "font-family": palette.MONO,
          "font-size": `${REPORT_FONT.sm}px`,
          "font-weight": 800,
          "line-height": 1,
          color: props.level!.tag === "AT" ? atColor : tone,
          "background-color": props.level!.tag === "AT" ? atTint : palette.SURFACE_ALT,
          border: `1px solid ${props.level!.tag === "AT" ? atColor : "transparent"}`,
          "border-radius": "2px",
          padding: "0 3px",
        }}
      >
        {dist()}
      </span>
      <span
        class="text-ui-micro font-bold leading-none"
        style={{
          "font-size": `${REPORT_FONT.xs}px`,
          "font-weight": 800,
          "letter-spacing": "0.2px",
          "line-height": 1,
          color: props.level!.tag === "AT" ? atColor : props.level!.tag === "NEAR" ? tone : palette.TEXT_MUTED,
        }}
      >
        {props.level!.tag}
      </span>
      <span class="font-mono text-ui-micro leading-none" style={{ color: palette.TEXT_MUTED, "font-size": `${REPORT_FONT.xs}px` }}>
        {props.level!.oi >= 1e6 ? `${(props.level!.oi / 1e6).toFixed(1)}M` : `${Math.round(props.level!.oi / 1e3)}k`}
      </span>
    </span>
  );
}

function IndexRow(props: {
  label: string;
  spot: number;
  maxPain: number;
  read: { call: LevelRead | null; put: LevelRead | null };
}) {
  // `columnGap` is breakpoint-responsive (xs/sm) and the first row drops its
  // top border — both are expressible as Tailwind variants.
  return (
    <div
      data-testid={`levels-row-${props.label}`}
      class="flex flex-wrap items-center justify-start gap-x-[6px] sm:gap-x-2 gap-y-px py-0 min-w-0 border-t border-fin-border first-of-type:border-t-0"
    >
      <div
        data-testid={`levels-label-${props.label}`}
        class="flex items-baseline gap-[3px] shrink-0"
        style={{ "min-width": "84px" }}
      >
        <Text size="xs" fw={800} style={{ "font-size": `${REPORT_FONT.xs}px`, "letter-spacing": "0.3px", "line-height": 1 }}>
          {props.label}
        </Text>
        <Text size="xs" c="dimmed" style={{ "font-family": palette.MONO, "font-size": `${REPORT_FONT.xs}px`, "line-height": 1 }}>
          {formatNumberIN(Math.round(props.spot))}
        </Text>
      </div>
      <LevelInline side="CE" level={props.read.call} rowLabel={props.label} />
      <LevelInline side="PE" level={props.read.put} rowLabel={props.label} />
      <span
        class="font-mono text-ui-micro leading-none whitespace-nowrap shrink-0"
        style={{ color: palette.TEXT_MUTED, "font-size": `${REPORT_FONT.xs}px` }}
      >
        MP {props.maxPain > 0 ? formatNumberIN(Math.round(props.maxPain)) : "—"}
      </span>
    </div>
  );
}

interface LevelsInPlayProps {
  report: NiftyReport | null;
  sensex: NiftySensex | null;
  /** Wall-state payload passed from `store.walls.data()`. Falls back to the
   *  context store, then to the report's own board on standalone mounts. */
  walls?: WallsPayload | null;
}

function stateFor(props: LevelsInPlayProps, symbol: string): WallsPayload | null {
  const state = props.walls ?? sharedWallsSource();
  if (!state) return null;
  const isSensex = state.symbol?.toUpperCase().includes("SENSEX");
  return isSensex === (symbol === "SENSEX") ? state : null;
}

/** Just the dense rows — CE beside PE, one row per index, no panel/title/badge.
 *  Meant to be passed as `levels` to `NiftyWallsCard` (NIFTY) or rendered
 *  standalone where there is no walls card (SENSEX focus). */
export function LevelsInPlayContent(props: LevelsInPlayProps) {
  const nifty = () =>
    props.report
      ? readIndex(props.report.spot, props.report.walls, props.report.wallsNear, stateFor(props, "NIFTY"))
      : null;
  const sensexRead = () =>
    props.sensex
      ? readIndex(props.sensex.spot, props.sensex.walls, props.sensex.wallsNear, stateFor(props, "SENSEX"))
      : null;

  return (
    <div class="min-w-0">
      <Show when={props.report}>{(report) => (
        <IndexRow label="NIFTY" spot={report().spot} maxPain={report().maxPain} read={nifty() ?? { call: null, put: null }} />
      )}</Show>
      <Show when={props.sensex}>{(sensex) => (
        <IndexRow label="SENSEX" spot={sensex().spot} maxPain={sensex().maxPain} read={sensexRead() ?? { call: null, put: null }} />
      )}</Show>
    </div>
  );
}

export function LevelsInPlay(props: LevelsInPlayProps) {
  const nifty = () =>
    props.report
      ? readIndex(props.report.spot, props.report.walls, props.report.wallsNear, stateFor(props, "NIFTY"))
      : null;
  const sensexRead = () =>
    props.sensex
      ? readIndex(props.sensex.spot, props.sensex.walls, props.sensex.wallsNear, stateFor(props, "SENSEX"))
      : null;
  const badge = () => confluenceLabel(nifty(), sensexRead());

  return (
    <Show when={props.report || props.sensex}>
    <LocalCompactPanel
      title="Levels"
      testId="levels-in-play"
      flush
      action={
        <Text
          size="xs"
          fw={800}
          data-testid="levels-badge"
          style={{
            "font-size": `${REPORT_FONT.xs}px`,
            "letter-spacing": "0.35px",
            color: badge() === "DUAL RESISTANCE" ? palette.NEGATIVE : badge() === "DUAL SUPPORT" ? palette.POSITIVE : palette.TEXT_MUTED,
          }}
        >
          {badge()}
        </Text>
      }
    >
      <LevelsInPlayContent report={props.report} sensex={props.sensex} walls={props.walls} />
    </LocalCompactPanel>
    </Show>
  );
}
