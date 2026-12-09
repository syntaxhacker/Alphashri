import { formatNumberIN } from "@/utils/ui-helpers";
import { createMemo, For, Show } from "solid-js";
import { Text } from "@/ui";
import * as palette from "@/ui/palette";
import { LocalCompactPanel, LocalCompactStat } from "./reportBits";
import { MiniLineChart } from "@/components/common/charts/MiniLineChart";
import type {
  MiniMarker,
  MiniSeries,
} from "@/components/common/charts/MiniLineChart";
import type {
  NiftyIvSurface,
  NiftyPremiumEdge,
  NiftyStrike,
} from "@/types/niftyReport";
import {
  IV_DELTA_BAND,
  IV_DELTA_TARGET,
  IV_MAX_PCT,
} from "./ivConventions";
import { REPORT_RADIUS } from "./reportTokens";

// Kept as this module's public name so existing callers/tests keep working;
// the value now has a single owner shared with the backend conventions.
export { IV_MAX_PCT };

/**
 * "Price × IV" panel for the Nifty report — the per-strike volatility smile.
 *
 * Why it exists: the delta ladder answers who is positioned where, and the
 * gamma profile answers where hedging will bite. The smile answers what the
 * market is *charging* for that risk: when puts trade above calls (put skew),
 * downside protection is bid and premium selling is paid; when the wings are
 * flat, the surface is not pricing a directional event.
 *
 * The backend already ships `iv` on every leg (`build_leg`), but Upstox quotes
 * greeks for a subset of strikes — mostly near the money — and the rest arrive
 * as `0.0`. Those are dropped (never plotted as a genuine 0% IV), and the
 * chart breaks its line across the gaps instead of inventing a value.
 *
 * Rendered with the dependency-free inline-SVG `MiniLineChart`, same as the
 * GEX profile: these are static monitoring visuals, not interactive charts.
 */

/** IV window (±500) — narrower than the chain/delta ±750 ladder so the wings
 *  stay readable inside the 3fr cell of the vol-surface row. */
const IV_WINDOW_PTS = 500;

export const IV_DASH = "—";

function ivOrNull(v: unknown): number | null {
  if (v === null || v === undefined || v === "") return null;
  const n = Number(v);
  return Number.isFinite(n) && n > 0 ? n : null;
}

interface IvSkewPoint {
  strike: number;
  ceIv: number | null;
  peIv: number | null;
}

export function buildIvSkewPoints(
  strikes: NiftyStrike[],
  spot: number | null | undefined,
  width: number = IV_WINDOW_PTS,
): IvSkewPoint[] {
  const rows = Array.isArray(strikes) ? strikes : [];
  const points = rows
    .map((s): IvSkewPoint => ({
      strike: Number(s?.strike),
      ceIv: ivOrNull(s?.ce?.iv),
      peIv: ivOrNull(s?.pe?.iv),
    }))
    .filter(
      (p) =>
        Number.isFinite(p.strike) &&
        p.strike > 0 &&
        (p.ceIv !== null || p.peIv !== null),
    )
    .sort((a, b) => a.strike - b.strike);

  if (!Number.isFinite(spot as number) || (spot as number) <= 0) return points;
  const near = points.filter(
    (p) => Math.abs(p.strike - (spot as number)) <= width,
  );
  return near.length > 0 ? near : points;
}

/**
 * Chart points from the backend's surface-filtered legs, when present.
 *
 * The payload already dropped dead strikes (no OI, IV outside 1..100), so the
 * frontend must not re-apply its own looser rules on top of it. Falls back to
 * an empty list so the caller can decide whether to derive from raw strikes.
 */
export function buildIvSkewPointsFromSurface(
  surface: NiftyIvSurface | null | undefined,
): IvSkewPoint[] {
  const legs = surface?.points;
  if (!Array.isArray(legs)) return [];
  return legs
    .map((p): IvSkewPoint => ({
      strike: Number(p?.strike),
      ceIv: ivOrNull(p?.ce_iv),
      peIv: ivOrNull(p?.pe_iv),
    }))
    .filter(
      (p) =>
        Number.isFinite(p.strike) &&
        p.strike > 0 &&
        (p.ceIv !== null || p.peIv !== null),
    )
    .sort((a, b) => a.strike - b.strike);
}

export function nearestIvPoint(
  points: IvSkewPoint[],
  target: number | null | undefined,
): IvSkewPoint | null {
  if (!Number.isFinite(target as number) || points.length === 0) return null;
  let best: IvSkewPoint | null = null;
  let bestDist = Infinity;
  for (const p of points) {
    const d = Math.abs(p.strike - (target as number));
    if (d < bestDist) {
      best = p;
      bestDist = d;
    }
  }
  return best;
}

function meanPresent(values: (number | null)[]): number | null {
  const present = values.filter((v): v is number => v !== null);
  if (present.length === 0) return null;
  return present.reduce((a, b) => a + b, 0) / present.length;
}

/**
 * IV at the strike whose |delta| sits closest to `target`, inside the shared
 * delta band. Uses the chain rows (not the plotted points) because delta is
 * only carried on the raw legs. A leg outside the band (or above the shared
 * IV cap) is not a 25-delta wing — naming a 0.14-delta lottery ticket printing
 * 281% mis-states the skew. Ties go to the lower strike, matching the backend.
 */
export function legIvAtDelta(
  strikes: NiftyStrike[],
  side: "ce" | "pe",
  target: number = IV_DELTA_TARGET,
  band: readonly [number, number] = IV_DELTA_BAND,
): number | null {
  const [lo, hi] = band;
  let best: { dist: number; iv: number; strike: number } | null = null;
  for (const row of strikes ?? []) {
    const leg = row?.[side];
    const delta = Math.abs(Number(leg?.delta));
    const iv = ivOrNull(leg?.iv);
    if (
      !Number.isFinite(delta) ||
      delta < lo ||
      delta > hi ||
      iv === null ||
      iv > IV_MAX_PCT
    ) {
      continue;
    }
    const dist = Math.abs(delta - target);
    const strike = Number(row?.strike);
    if (
      best === null ||
      dist < best.dist ||
      (dist === best.dist && Number.isFinite(strike) && strike < best.strike)
    ) {
      best = { dist, iv, strike };
    }
  }
  return best ? best.iv : null;
}

interface IvSkewStats {
  atmStrike: number | null;
  atmIv: number | null;
  atmCe: number | null;
  atmPe: number | null;
  put25: number | null;
  call25: number | null;
  rr25: number | null;
}

function numOrNull(value: unknown): number | null {
  if (value === null || value === undefined || value === "") return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

/**
 * 0-DTE fair value floors the vol at one session even when hours remain, so a
 * straddle/richness comparison against it would be confidently wrong. The
 * warning travels with the payload, so a stale or partial `dte` still counts.
 */
export function isExpiryDayEdge(
  edge: NiftyPremiumEdge | null | undefined,
): boolean {
  if (!edge) return false;
  return (
    edge.dte === 0 ||
    (Array.isArray(edge.warnings) && edge.warnings.includes("expiry_day"))
  );
}

/** Headline numbers straight from the backend surface block. */
function statsFromSurface(surface: NiftyIvSurface): IvSkewStats {
  const atm = surface.atm;
  const skew = surface.skew;
  const call25 = numOrNull(skew?.ce_25d_iv);
  const put25 = numOrNull(skew?.pe_25d_iv);
  const rr = numOrNull(skew?.skew_25d);
  return {
    atmStrike: numOrNull(atm?.strike),
    atmIv: numOrNull(atm?.avg_iv),
    atmCe: numOrNull(atm?.ce_iv),
    atmPe: numOrNull(atm?.pe_iv),
    put25,
    call25,
    rr25: rr ?? (call25 !== null && put25 !== null ? call25 - put25 : null),
  };
}

/**
 * ATM IV (average of the two ATM legs) and the 25-delta anchors. Every field
 * degrades to `null` independently, so a sparse greeks payload still shows the
 * parts it has.
 *
 * When `surface` is supplied, its numbers win: the backend already applied the
 * OI / IV-band gates and the delta band, so re-deriving them here would only
 * invite a second convention. A complete block skips the chain scan entirely;
 * a partial one falls back field-by-field (old snapshots carry no surface).
 */
export function ivSkewStats(
  points: IvSkewPoint[],
  strikes: NiftyStrike[],
  spot: number | null | undefined,
  surface?: NiftyIvSurface | null,
): IvSkewStats {
  const derived = (): IvSkewStats => {
    const atm = nearestIvPoint(points, spot);
    const atmCe = atm?.ceIv ?? null;
    const atmPe = atm?.peIv ?? null;
    const call25 = legIvAtDelta(strikes, "ce");
    const put25 = legIvAtDelta(strikes, "pe");
    return {
      atmStrike: atm?.strike ?? null,
      atmIv: meanPresent([atmCe, atmPe]),
      atmCe,
      atmPe,
      put25,
      call25,
      rr25: call25 !== null && put25 !== null ? call25 - put25 : null,
    };
  };

  if (!surface) return derived();
  const backend = statsFromSurface(surface);
  if (
    backend.atmStrike !== null &&
    backend.atmIv !== null &&
    backend.rr25 !== null &&
    backend.put25 !== null &&
    backend.call25 !== null
  ) {
    return backend;
  }
  const fallback = derived();
  return {
    atmStrike: backend.atmStrike ?? fallback.atmStrike,
    atmIv: backend.atmIv ?? fallback.atmIv,
    atmCe: backend.atmCe ?? fallback.atmCe,
    atmPe: backend.atmPe ?? fallback.atmPe,
    put25: backend.put25 ?? fallback.put25,
    call25: backend.call25 ?? fallback.call25,
    rr25: backend.rr25 ?? fallback.rr25,
  };
}

export function formatIv(v: number | null | undefined): string {
  if (v === null || v === undefined || !Number.isFinite(v)) return IV_DASH;
  return `${v.toFixed(1)}%`;
}

/** `+1.6 vp` / `-0.4 vp` / `0.0 vp` / `—` — vol points, signed. */
export function formatVolPts(v: number | null | undefined): string {
  if (v === null || v === undefined || !Number.isFinite(v)) return IV_DASH;
  const rounded = Math.round(v * 10) / 10;
  if (rounded === 0) return "0.0 vp";
  return `${rounded > 0 ? "+" : ""}${rounded.toFixed(1)} vp`;
}

/**
 * One dense read of the Black-76 fair-value block: fair straddle at HV30 vs
 * the traded straddle, the ATM legs' richness and the put-call-parity basis.
 * On expiry day the comparison is dropped — a one-day vol floor is not
 * comparable to hours of remaining time — leaving only the vol read, the
 * "fair comparison off" note and the parity basis. A null/absent block — or a
 * block whose anchor fields are all null — returns null so no line is shown.
 */
export function premiumEdgeFairLine(
  edge: NiftyPremiumEdge | null | undefined,
): string | null {
  if (!edge) return null;
  const hv30 = numOrNull(edge.vol?.hv30);
  const ivHv = numOrNull(edge.vol?.iv_hv);
  const fair = numOrNull(edge.atm?.straddle_fair);
  const mkt = numOrNull(edge.atm?.straddle_mkt);
  const basis = numOrNull(edge.forward?.basis_pts);
  const expiryDay = isExpiryDayEdge(edge);
  if (
    hv30 === null &&
    fair === null &&
    basis === null &&
    !(expiryDay && ivHv !== null)
  ) {
    return null;
  }

  const signedPct = (v: number): string =>
    `${v > 0 ? "+" : ""}${Math.round(v)}%`;
  // A stale block is the last live snapshot (15:29), not the official close.
  // The time is taken verbatim from `as_of` (HH:MM at slice 11:16) so the
  // reader knows exactly which tick the fair values belong to.
  const staleSegment = (): string | null => {
    if (edge.stale !== true) return null;
    const time = typeof edge.as_of === "string" ? edge.as_of.slice(11, 16) : "";
    return time ? `stale ${time}` : "stale";
  };

  if (expiryDay) {
    const expirySegments: string[] = [];
    if (hv30 !== null) expirySegments.push(`FAIR@HV30 ${hv30.toFixed(1)}`);
    if (ivHv !== null) expirySegments.push(`IV/HV ${ivHv.toFixed(2)}`);
    expirySegments.push("expiry day — fair comparison off");
    // The parity forward is a market read, not a time-to-expiry model, so it
    // survives the 0-DTE suppression; the straddle and richness fields do not.
    if (basis !== null) {
      expirySegments.push(`F−S ${basis > 0 ? "+" : ""}${basis.toFixed(1)}`);
    }
    const stale = staleSegment();
    if (stale) expirySegments.push(stale);
    return expirySegments.join(" · ");
  }

  const segments: string[] = [];
  if (hv30 !== null) segments.push(`FAIR@HV30 ${hv30.toFixed(1)}`);
  if (fair !== null && mkt !== null) {
    const rich = numOrNull(edge.atm?.straddle_rich_pct);
    segments.push(
      `straddle mkt ${formatNumberIN(Math.round(mkt))} vs fair ${formatNumberIN(
        Math.round(fair),
      )}${rich !== null ? ` (${signedPct(rich)})` : ""}`,
    );
  }
  const atmParts: string[] = [];
  const ceRich = numOrNull(edge.atm?.ce_rich_pct);
  const peRich = numOrNull(edge.atm?.pe_rich_pct);
  if (ceRich !== null) atmParts.push(`call ${signedPct(ceRich)}`);
  if (peRich !== null) atmParts.push(`put ${signedPct(peRich)}`);
  if (atmParts.length) segments.push(`ATM ${atmParts.join(" / ")}`);
  if (basis !== null) segments.push(`F−S ${basis > 0 ? "+" : ""}${basis.toFixed(1)}`);
  const stale = staleSegment();
  if (stale) segments.push(stale);
  return segments.length ? segments.join(" · ") : null;
}

/**
 * Why a rich-premium read can be a trap: spot has moved beyond a wall, so the
 * edge is a trend, not a fade. The two known conflicts name the wall; an
 * unrecognised value still warns without inventing a level.
 */
export function premiumEdgeConflictExplanation(
  edge: NiftyPremiumEdge | null | undefined,
): string | null {
  if (edge?.trend_conflict !== true) return null;
  if (edge.conflict === "spot_above_call_wall") {
    return "Rich premium, but spot is above the call wall — the edge is not a fade.";
  }
  if (edge.conflict === "spot_below_put_wall") {
    return "Rich premium, but spot is below the put wall — the edge is not a fade.";
  }
  return "Rich premium, but spot is outside the wall band — the edge is not a fade.";
}

/** Colour the risk reversal by which wing is richer (leg hue, not P&L). */
export function ivSkewTone(v: number | null | undefined): string {
  if (v === null || v === undefined || !Number.isFinite(v) || v === 0) {
    return palette.TEXT_MUTED;
  }
  return v > 0 ? palette.TERM_CE : palette.TERM_PE;
}

/** One-line read of the 25-delta skew — the panel's takeaway, or `null`. */
export function ivSkewRead(stats: IvSkewStats): string | null {
  if (stats.rr25 === null) return null;
  const d = stats.rr25;
  if (Math.abs(d) < 0.1) return "25Δ wings flat — no directional vol bid";
  return d > 0
    ? `25Δ calls ${d.toFixed(1)} vp over puts — upside calls are richer`
    : `25Δ puts ${Math.abs(d).toFixed(1)} vp over calls — downside hedging is bid`;
}

/** MiniLineChart-ready props for the smile. */
interface IvSkewChartProps {
  labels: string[];
  series: MiniSeries[];
  markers: MiniMarker[];
  /** Strikes actually plotted (OTM legs only, after the IV sanity cut). */
  band: IvSkewPoint[];
  /** Legs dropped for quoting above `IV_MAX_PCT`. */
  clipped: number;
}

/**
 * Pure chart builder — unit-testable without rendering.
 *
 * Plots the **out-of-the-money smile**: calls only at/above the ATM strike,
 * puts only at/below it. ITM legs are excluded on purpose — they mirror the
 * same OTM price, but their Black-Scholes IV is far noisier (a deep-ITM leg
 * with pennies of time value printed 466% on the 19-Oct expiry tape). Legs
 * above `IV_MAX_PCT` are dropped and counted in `clipped`.
 */
export function buildIvSkewChart(
  points: IvSkewPoint[],
  stats: IvSkewStats,
): IvSkewChartProps {
  const atm = stats.atmStrike;
  let clipped = 0;
  const masked: IvSkewPoint[] = [];
  for (const p of points) {
    const ceAllowed = atm === null || p.strike >= atm;
    const peAllowed = atm === null || p.strike <= atm;
    let ceIv = ceAllowed ? p.ceIv : null;
    let peIv = peAllowed ? p.peIv : null;
    if (ceIv !== null && ceIv > IV_MAX_PCT) {
      ceIv = null;
      clipped += 1;
    }
    if (peIv !== null && peIv > IV_MAX_PCT) {
      peIv = null;
      clipped += 1;
    }
    if (ceIv !== null || peIv !== null) {
      masked.push({ strike: p.strike, ceIv, peIv });
    }
  }

  const labels = masked.map((p) => formatNumberIN(p.strike));
  const series: MiniSeries[] = [
    {
      name: "CE IV",
      points: masked.map((p) => p.ceIv),
      color: palette.TERM_CE,
      axis: 0,
    },
    {
      name: "PE IV",
      points: masked.map((p) => p.peIv),
      color: palette.TERM_PE,
      axis: 0,
    },
  ];

  const markers: MiniMarker[] = [];
  if (atm !== null) {
    const idx = masked.findIndex((p) => p.strike === atm);
    if (idx >= 0) {
      markers.push({ index: idx, label: "ATM", color: palette.TERM_FLIP });
    }
  }

  return { labels, series, markers, band: masked, clipped };
}

interface NiftyIvSkewProps {
  strikes?: NiftyStrike[];
  spot?: number | null;
  /** Backend-computed IV surface — preferred over re-deriving from strikes. */
  ivSurface?: NiftyIvSurface | null;
  /** Fair premium at HV30 — absent/partial payloads hide the dense read. */
  premiumEdge?: NiftyPremiumEdge | null;
}

export function NiftyIvSkew(props: NiftyIvSkewProps) {
  const strikes = () => props.strikes;
  const spot = () => props.spot ?? null;
  const surface = () => props.ivSurface ?? null;
  const fairLine = createMemo(() => premiumEdgeFairLine(props.premiumEdge));
  const fairTitle = createMemo(() => {
    const base =
      "Fair value is Black-76 on the put-call parity forward at 30-session realised vol (HV30); it is a vol assumption, not a target price.";
    const expiryNote = isExpiryDayEdge(props.premiumEdge)
      ? "Expiry day (0 DTE): the fair value floors vol at one session while only hours remain, so it is not comparable and the straddle/richness comparison is suppressed."
      : "";
    const staleNote =
      props.premiumEdge?.stale === true
        ? "Stale: these are the last live fair values at the time shown, not the official close."
        : "";
    const why = premiumEdgeConflictExplanation(props.premiumEdge) ?? "";
    return [base, expiryNote, staleNote, why].filter(Boolean).join(" ");
  });
  const rows = createMemo(() => (Array.isArray(strikes()) ? strikes()! : []));
  const points = createMemo(() => {
    const backend = buildIvSkewPointsFromSurface(surface());
    return backend.length ? backend : buildIvSkewPoints(rows(), spot());
  });
  const stats = createMemo(() =>
    ivSkewStats(points(), rows(), spot(), surface()),
  );
  const chart = createMemo(() => buildIvSkewChart(points(), stats()));
  const read = () => ivSkewRead(stats());
  const band = () => chart().band;
  const coverage = () =>
    [
      band().length > 0
        ? `Band ${formatNumberIN(band()[0].strike)}–${formatNumberIN(band()[band().length - 1].strike)}`
        : null,
      `${band().length} OTM strikes`,
      chart().clipped > 0 ? `${chart().clipped} legs >${IV_MAX_PCT}% clipped` : null,
      "gaps = unquoted greeks",
    ]
      .filter(Boolean)
      .join(" · ");

  return (
    <LocalCompactPanel
      title="IV skew (price × σ)"
      testId="nifty-iv-skew-panel"
      style={{
        "background-color": palette.TERM_BG,
        "border": `1px solid ${palette.TERM_BORDER}`,
        "border-color": palette.TERM_BORDER,
        "border-radius": `${REPORT_RADIUS.md}px`,
      }}
    >
      <div class="flex flex-col gap-[4px] w-full min-w-0">
        <Show when={fairLine()}>
          <div class="flex flex-wrap items-center gap-[4px] min-w-0">
            <Text
              data-testid="nifty-iv-skew-fair"
              size="xs"
              span
              title={fairTitle()}
              className="min-w-0 flex-1 whitespace-normal break-words"
              style={{ color: palette.TEXT_MUTED }}
            >
              {fairLine()}
            </Text>
            <Show when={props.premiumEdge?.trend_conflict === true}>
              <Text
                data-testid="nifty-iv-skew-conflict"
                size="xs"
                span
                title={premiumEdgeConflictExplanation(props.premiumEdge) ?? undefined}
                className="shrink-0 whitespace-nowrap"
                style={{ color: palette.WARNING }}
              >
                · TREND CONFLICT
              </Text>
            </Show>
          </div>
        </Show>
        <div
          class="grid grid-cols-[repeat(4,minmax(0,1fr))] gap-[4px] w-full min-w-0"
        >
          <LocalCompactStat
            testId="nifty-iv-skew-atm"
            label="ATM IV"
            value={formatIv(stats().atmIv)}
            hint={`CE ${formatIv(stats().atmCe)} · PE ${formatIv(stats().atmPe)}`}
          />
          <LocalCompactStat
            testId="nifty-iv-skew-rr"
            label="25Δ RR"
            value={formatVolPts(stats().rr25)}
            tone={ivSkewTone(stats().rr25) ?? undefined}
            hint="call − put"
          />
          <LocalCompactStat
            testId="nifty-iv-skew-put"
            label="25Δ put IV"
            value={formatIv(stats().put25)}
            tone={palette.TERM_PE}
            hint="downside"
          />
          <LocalCompactStat
            testId="nifty-iv-skew-call"
            label="25Δ call IV"
            value={formatIv(stats().call25)}
            tone={palette.TERM_CE}
            hint="upside"
          />
        </div>

        {/* Legend + the takeaway sentence. Colour stays tied to the leg (CE
            blue / PE orange / ATM gold), never to direction. */}
        <div class="flex items-center gap-[8px] flex-wrap min-w-0">
          <For each={[
            { label: "CALL IV", color: palette.TERM_CE },
            { label: "PUT IV", color: palette.TERM_PE },
            { label: "ATM", color: palette.TERM_FLIP },
          ]}>
            {(k) => (
              <div class="flex items-center gap-[4px]">
                <div
                  aria-hidden
                  class="w-[6px] h-[6px] rounded-full shrink-0"
                  style={{ "background-color": k.color }}
                />
                <Text size="xs" span c="dimmed">
                  {k.label}
                </Text>
              </div>
            )}
          </For>
          <Show when={read()}>
            <Text
              data-testid="nifty-iv-skew-read"
              size="xs"
              span
              title={read()!}
              className="min-w-0 whitespace-normal max-[600px]:w-full max-[600px]:break-words min-[601px]:flex-1 min-[601px]:overflow-hidden min-[601px]:truncate min-[601px]:whitespace-nowrap"
              style={{ color: palette.TEXT_MUTED }}
            >
              {read()}
            </Text>
          </Show>
        </div>

        <div class="w-full min-w-0">
          <MiniLineChart
            series={chart().series}
            labels={chart().labels}
            markers={chart().markers}
            height={120}
            formatValue={formatIv}
            testId="nifty-iv-skew-chart"
            emptyMessage="No IV in this expiry"
          />
        </div>

        <Show when={band().length > 0}>
          <Text
            data-testid="nifty-iv-skew-coverage"
            size="xs"
            span
            c="dimmed"
            title="x: strike · y: implied volatility %. Calls are plotted at/above ATM and puts at/below it, so the curve is the out-of-the-money smile. The line breaks where Upstox did not quote greeks for a leg; those strikes are missing data, not zero vol. Legs above the sanity cut are clipped and counted."
            className="whitespace-normal break-words min-[601px]:overflow-hidden min-[601px]:truncate min-[601px]:whitespace-nowrap"
          >
            {coverage()}
          </Text>
        </Show>
      </div>
    </LocalCompactPanel>
  );
}
