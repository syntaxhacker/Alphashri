import { formatNumberIN } from "@/utils/ui-helpers";
import { formatReportFixed } from "./reportFormat";
import { createMemo, Show } from "solid-js";
import type { JSX } from "solid-js";
import { Text } from "@/ui";
import * as palette from "@/ui/palette";
import { AnimatedValue } from "@/components/common/AnimatedValue";
import { NiftyCoilGauge } from "./NiftyCoilGauge";
import { REPORT_FONT } from "./reportTokens";
import type {
  NiftyControlBlock,
  NiftyControlVerdict,
  NiftyPremiumEdge,
  NiftyRegimeBlock,
  NiftyRegimeVerdict,
  NiftyReport,
  NiftyStrengthVerdict,
} from "@/types/niftyReport";

export const VERDICT_DASH = "—";

export function fmtVerdictNum(
  value: number | null | undefined,
  digits = 0,
): string {
  if (value === null || value === undefined || !Number.isFinite(value)) {
    return VERDICT_DASH;
  }
  return value.toLocaleString("en-IN", {
    minimumFractionDigits: digits,
    maximumFractionDigits: digits,
  });
}

/**
 * Alias — byte-identical to
 * `formatReportFixed(v, { digits: 2, sign: "nonzero", minus: "-" })`.
 * Kept as a named export because `NiftyVerdictStrip.test.tsx` imports it.
 */
export const fmtVerdictChange = (value: number | null | undefined): string =>
  formatReportFixed(value, { digits: 2, sign: "nonzero", minus: "-" });

/**
 * Change-in-OI counts run to eight digits (81,301,220). Indian grouping at 9px
 * turns that into `8,13,01,220` — unreadable and easy to misread as several
 * numbers. Compact to millions/thousands with the sign kept, matching the
 * INTEL strip's `ΔOI C +77M / P +38M` vocabulary instead of introducing a
 * second unit system for the same field.
 *
 * This is OUR chain (report `control.ce_doi` / `pe_doi`), not Upstox's official
 * series the INTEL strip prints — hence the `(chain)` label on the control line.
 */
export function fmtVerdictOi(value: number | null | undefined): string {
  if (value === null || value === undefined || !Number.isFinite(value)) {
    return VERDICT_DASH;
  }
  const sign = value > 0 ? "+" : value < 0 ? "-" : "";
  const abs = Math.abs(value);
  if (abs >= 1e6) return `${sign}${(abs / 1e6).toFixed(1)}M`;
  if (abs >= 1e4) return `${sign}${Math.round(abs / 1e3)}K`;
  return `${sign}${formatNumberIN(Math.round(abs))}`;
}

/**
 * Control detail line. The ΔOI here is computed from the chain in this report;
 * the INTEL strip shows Upstox's official series for the same session, so both
 * lines name their source (`(chain)` vs `(official)`) instead of sharing a
 * label over two different numbers.
 */
export function controlDetail(
  control: NiftyControlBlock | null | undefined,
): string {
  return `ΔOI (chain) C ${fmtVerdictOi(control?.ce_doi)} P ${fmtVerdictOi(
    control?.pe_doi,
  )} · skew ${fmtVerdictNum(control?.skew, 2)}`;
}

/**
 * Why a `net_*_build` verdict withholds buyer/writer attribution. The backend
 * owns the reason and the conflict inputs; this helper only phrases them, so
 * the tooltip can never disagree with the payload that produced the verdict.
 * Confirmed/absent reasons return an empty string (no tooltip suffix).
 */
export function controlHint(
  control: NiftyControlBlock | null | undefined,
): string {
  if (!control?.flow_reason) return "";
  if (control.flow_reason === "no_flow") {
    return "No flow evidence in this frame — OI build is real, but buyer/writer is unknown.";
  }
  if (control.flow_reason === "price_conflict") {
    const move =
      typeof control.spot_change === "number" && Number.isFinite(control.spot_change)
        ? ` (${signedVerdictNum(control.spot_change, 1)} pts)`
        : "";
    // An absent side must stay absent in the wording — defaulting to "call"
    // would assert a side the backend never supplied.
    if (control.build_side === "call") {
      return `Calls build, but the 15m move${move} contradicts call writers.`;
    }
    if (control.build_side === "put") {
      return `Puts build, but the 15m move${move} contradicts put writers.`;
    }
    return `OI build, but the 15m move${move} contradicts the writer claim.`;
  }
  return "";
}

const CONTROL_LABELS: Record<NiftyControlVerdict, string> = {
  // Premium flow, not price control: name the action and the window instead of
  // claiming the side is "in control". The session flow is cumulative, so the
  // label must never be read as a directional forecast.
  call_writers: "SESSION · CALL WRITING",
  put_writers: "SESSION · PUT WRITING",
  call_buyers: "SESSION · CALL BUYING",
  put_buyers: "SESSION · PUT BUYING",
  // Attribution withheld: OI build is real but WHO built it is not confirmed —
  // either no flow evidence or a writer claim contradicted by spot. The reason
  // comes from the backend (`flow_reason`) and is shown as a tooltip, never
  // re-derived here.
  net_call_build: "OI BUILD · WRITER UNCONFIRMED",
  net_put_build: "OI BUILD · WRITER UNCONFIRMED",
  balanced: "SESSION · BALANCED",
};

/** Label for a control verdict; unknown/new values render a dash, never blank. */
export function controlLabel(
  verdict: NiftyControlVerdict | null | undefined,
): string {
  if (!verdict) return VERDICT_DASH;
  return (CONTROL_LABELS as Record<string, string>)[verdict] ?? VERDICT_DASH;
}

export const REGIME_LABELS: Record<NiftyRegimeVerdict, string> = {
  // These are VOL regimes, not direction: "buy premium" = long vol (realised >
  // implied), "sell premium" = short vol. The old "TREND · BUY FAVOURED" label
  // read as a directional uptrend and contradicted the control block.
  range_sell_premium: "SELL PREMIUM",
  trend_buy: "BUY PREMIUM · RV > IV",
  // Range expansion without vol confirmation: direction-agnostic.
  trend: "TREND",
  neutral: "NEUTRAL",
};

/**
 * Trend label conditioned on the live RV/IV vote. A static "RV > IV" suffix
 * lies whenever realised prints below implied (premium-rich tape), so:
 * `rv > iv` keeps the buy-premium read, `iv > rv` reuses the existing
 * sell-premium vocabulary, and a tied/absent vote falls back to "TREND".
 * Non-trend verdicts use REGIME_LABELS unchanged.
 */
export function resolveRegimeLabel(
  verdict: NiftyRegimeVerdict | null | undefined,
  regime?: NiftyRegimeBlock | null,
): string {
  if (verdict === "trend_buy") {
    const rv = regime?.rv;
    const iv = regime?.iv;
    if (
      typeof rv === "number" &&
      typeof iv === "number" &&
      Number.isFinite(rv) &&
      Number.isFinite(iv)
    ) {
      if (rv > iv) return "BUY PREMIUM · RV > IV";
      if (iv > rv) return "SELL PREMIUM · IV > RV";
    }
    return "TREND";
  }
  if (verdict == null) return VERDICT_DASH;
  return REGIME_LABELS[verdict] ?? VERDICT_DASH;
}

/** fmtVerdictNum with an explicit + on positives — the premium-edge line
 *  compares a fair value against the market and needs the direction shown. */
function signedVerdictNum(value: number | null | undefined, digits: number): string {
  if (value === null || value === undefined || !Number.isFinite(value)) {
    return VERDICT_DASH;
  }
  return `${value > 0 ? "+" : ""}${fmtVerdictNum(value, digits)}`;
}

/**
 * One definition of the regime detail line, shared by the verdict strip and
 * the decision strip so the same numbers never read two different ways.
 *
 * Includes the vol vote (`RV x / IV y`) and the straddle's move from the open
 * (`Δ ±n pts`) — the percent alone did not say whether the dollar/point
 * premium had expanded or bled. The optional premium-edge segments ride after
 * those so a payload without the block keeps its exact previous text.
 */
export function regimeDetail(
  regime: NiftyRegimeBlock | null | undefined,
  edge?: NiftyPremiumEdge | null,
): string {
  const parts = [
    `${fmtVerdictNum(regime?.range_pts)} vs ~${fmtVerdictNum(
      regime?.range_baseline_pts,
    )} pts`,
  ];
  const rv = regime?.rv;
  const iv = regime?.iv;
  if (
    typeof rv === "number" &&
    Number.isFinite(rv) &&
    typeof iv === "number" &&
    Number.isFinite(iv)
  ) {
    parts.push(`RV ${fmtVerdictNum(rv, 2)} / IV ${fmtVerdictNum(iv, 2)}`);
  }
  const open = regime?.straddle_open;
  const now = regime?.straddle_now;
  const delta =
    typeof open === "number" &&
    Number.isFinite(open) &&
    typeof now === "number" &&
    Number.isFinite(now)
      ? now - open
      : null;
  parts.push(
    `straddle ${fmtVerdictNum(regime?.straddle_pct, 2)}%${
      delta === null ? "" : ` (Δ ${fmtVerdictChange(delta)} pts)`
    }`,
  );
  if (edge) {
    const hv30 = edge.vol?.hv30;
    if (typeof hv30 === "number" && Number.isFinite(hv30)) {
      parts.push(`HV30 ${fmtVerdictNum(hv30, 2)}`);
      const ivHv = edge.vol?.iv_hv;
      if (typeof ivHv === "number" && Number.isFinite(ivHv)) {
        parts.push(`IV/HV ${fmtVerdictNum(ivHv, 2)}`);
      }
    }
    const fair = edge.atm?.straddle_fair;
    const mkt = edge.atm?.straddle_mkt;
    if (
      typeof fair === "number" &&
      Number.isFinite(fair) &&
      typeof mkt === "number" &&
      Number.isFinite(mkt)
    ) {
      parts.push(
        `fair@HV30 ${fmtVerdictNum(fair, 0)} vs ${fmtVerdictNum(mkt, 0)} (${signedVerdictNum(
          edge.atm?.straddle_rich_pct,
          1,
        )}%)`,
      );
    }
    const basisPts = edge.forward?.basis_pts;
    if (typeof basisPts === "number" && Number.isFinite(basisPts)) {
      parts.push(`F−S ${signedVerdictNum(basisPts, 1)} pts`);
    }
  }
  // Status flags ride after the numbers and before `warm-up`, so a payload
  // without the close/conflict fields keeps its exact previous text.
  const flags: string[] = [];
  if (edge?.stale === true) flags.push("stale close");
  if (edge?.trend_conflict === true) flags.push("trend conflict");
  if (regime?.warmup) flags.push("warm-up");
  return `${parts.join(" · ")}${flags.length ? ` · ${flags.join(" · ")}` : ""}`;
}

const STRENGTH_LABELS: Record<NiftyStrengthVerdict, string> = {
  strong: "STRONG",
  neutral: "NEUTRAL",
  weak: "WEAK",
};

/**
 * Bearish reads: call writing caps upside; put BUYING is downside demand.
 * Bullish reads: put writing is support; call BUYING is upside demand.
 * Neutral builds / balanced / absent stay muted.
 */
export function controlAccent(
  verdict: NiftyControlVerdict | null | undefined,
): string {
  if (verdict === "call_writers") return palette.NEGATIVE;
  if (verdict === "put_writers") return palette.POSITIVE;
  if (verdict === "call_buyers") return palette.POSITIVE;
  if (verdict === "put_buyers") return palette.NEGATIVE;
  return palette.TEXT_MUTED;
}

/** Range = premium-selling tape (warning); trend = buy-favoured (positive). */
export function regimeAccent(
  verdict: NiftyRegimeVerdict | null | undefined,
): string {
  if (verdict === "trend_buy") return palette.POSITIVE;
  if (verdict === "range_sell_premium") return palette.WARNING;
  return palette.TEXT_MUTED;
}

/** VIX rising reads as risk (warning); falling reads as calm (positive). */
export function vixAccent(changePct: number | null | undefined): string {
  if (changePct === null || changePct === undefined || !Number.isFinite(changePct) || changePct === 0) {
    return palette.TEXT_MUTED;
  }
  return changePct > 0 ? palette.WARNING : palette.POSITIVE;
}

export function strengthAccent(
  verdict: NiftyStrengthVerdict | null | undefined,
): string {
  if (verdict === "strong") return palette.POSITIVE;
  if (verdict === "weak") return palette.NEGATIVE;
  return palette.TEXT_MUTED;
}

interface VerdictCellProps {
  testId: string;
  accent: string;
  primary: string;
  secondary: string;
  /** Rich primary line (e.g. with AnimatedValue flashes); falls back to `primary`. */
  primaryNode?: JSX.Element;
  /**
   * Single-line dense layout for the decision-strip context row: primary +
   * secondary inline at 24px row height instead of the two-line stack.
   */
  compact?: boolean;
  /** Backend-supplied explanation appended to the native title tooltip. */
  hint?: string;
}

/** One compact cell: a small status dot + verdict line + muted detail line. */
function VerdictCell(props: VerdictCellProps) {
  if (props.compact) {
    return (
      <div
        data-testid={props.testId}
        title={`${props.primary} — ${props.secondary}${props.hint ? ` — ${props.hint}` : ""}`}
        class="flex items-start gap-[6px] min-w-0 px-2 py-[2px]"
      >
        <div
          aria-hidden="true"
          data-testid={`${props.testId}-dot`}
          class="w-[6px] h-[6px] shrink-0"
          // `rounded-full` computes to a 3.3e7px radius on a 6px box. Clamp to
          // half the width so the dot is a circle without an absurd radius.
          style={{
            "background-color": props.accent,
            "border-radius": "3px",
            "margin-top": "5px",
          }}
        />
        {/*
         * Two lines, both visible. The detail used to be `sr-only` because a
         * 47px cell ellipsised it mid-digit — but hiding the evidence is worse
         * than wrapping it: the verdict row is where a reader looks for *why*.
         * The cell now wraps so `primary` and `secondary` each get a full line,
         * and the row's height is driven by content rather than a fixed 24px.
         */}
        <div class="flex min-w-0 flex-col" style={{ gap: "1px" }}>
          <Text
            data-testid={`${props.testId}-primary`}
            size="xs"
            fw={700}
            c={props.accent}
            span
            style={{
              "font-size": `${REPORT_FONT.micro}px`,
              "line-height": "1.2",
              "letter-spacing": "0.04em",
              "min-width": "0",
            }}
          >
            {props.primaryNode ?? props.primary}
          </Text>
          <Text
            data-testid={`${props.testId}-secondary`}
            size="xs"
            c="dimmed"
            span
            style={{
              "font-size": `${REPORT_FONT.micro}px`,
              "line-height": "1.2",
              "min-width": "0",
              "white-space": "normal",
            }}
          >
            {props.secondary}
          </Text>
        </div>
      </div>
    );
  }
  return (
    <div
      data-testid={props.testId}
      title={`${props.primary} — ${props.secondary}${props.hint ? ` — ${props.hint}` : ""}`}
      class="flex flex-col justify-center gap-[2px] min-w-0 overflow-hidden px-[12px] py-[6px]"
      style={{ "border-left": `1px solid ${palette.TERM_BORDER}` }}
    >
      <div class="flex items-center gap-[6px] min-w-0">
        <div
          aria-hidden="true"
          data-testid={`${props.testId}-dot`}
          class="w-[6px] h-[6px] shrink-0"
          style={{ "background-color": props.accent, "border-radius": "3px" }}
        />
        <Text
          data-testid={`${props.testId}-primary`}
          size="xs"
          fw={700}
          c={props.accent}
          span
          truncate
          style={{
            "font-size": `${REPORT_FONT.micro}px`,
            "line-height": "1.3",
            "letter-spacing": "0.04em",
          }}
        >
          {props.primaryNode ?? props.primary}
        </Text>
      </div>
      <Text
        data-testid={`${props.testId}-secondary`}
        size="xs"
        c="dimmed"
        span
        style={{
          "font-size": `${REPORT_FONT.micro}px`,
          "line-height": "1.2",
          "min-width": "0",
          "white-space": "normal",
          "overflow-wrap": "anywhere",
        }}
      >
        {props.secondary}
      </Text>
    </div>
  );
}

export interface NiftyVerdictStripProps {
  report: NiftyReport;
  /**
   * `full` (default) renders control / regime / VIX / strength. `context`
   * drops the regime cell because the decision strip already carries it as a
   * headline number — one meaning per word, no duplicate on screen.
   */
  mode?: "full" | "context";
}

/**
 * Session verdict row: control / regime / VIX / strength. Renders directly
 * under the spot+Pcr stat pills. Every block is optional on the payload, so
 * each cell falls back to an em dash instead of crashing or showing NaN.
 */
export function NiftyVerdictStrip(props: NiftyVerdictStripProps) {
  const report = () => props.report;
  const mode = () => props.mode ?? "full";
  const control = () => report().control;
  const regime = () => report().regime;
  const vix = () => report().vix;
  const strength = () => report().strength;

  const controlPrimary = () => controlLabel(control()?.verdict);
  const controlSecondary = () => controlDetail(control());

  const regimePrimary = () =>
    regime()?.verdict ? resolveRegimeLabel(regime()!.verdict, regime()) : VERDICT_DASH;
  const regimeSecondary = () => regimeDetail(regime(), report().premium_edge);

  const vixPrimary = () => `VIX ${fmtVerdictNum(vix()?.ltp, 2)} (${fmtVerdictChange(
    vix()?.change_pct,
  )}%)`;
  // Same text as vixPrimary, but the two numbers flash on poll updates.
  // Memoised so the VIX cell keeps stable props when unrelated blocks change.
  const vixPrimaryNode = createMemo(
    () => (
      <>
        VIX{" "}
        <AnimatedValue value={vix()?.ltp ?? null} format={(v) => fmtVerdictNum(v, 2)} /> (
        <AnimatedValue value={vix()?.change_pct ?? null} format={(v) => fmtVerdictChange(v)} />
        %)
      </>
    ),
  );
  const vixSecondary = () => `day ${fmtVerdictNum(vix()?.day_low, 2)}–${fmtVerdictNum(
    vix()?.day_high,
    2,
  )}`;

  const strengthPrimary = () =>
    strength()?.verdict ? STRENGTH_LABELS[strength()!.verdict!] : VERDICT_DASH;
  const strengthSecondary = () => `score ${fmtVerdictNum(
    strength()?.score,
    1,
  )} · RSI ${fmtVerdictNum(strength()?.rsi, 1)}`;

  return (
    <div
      data-testid="nifty-verdict-strip"
      class={
        mode() === "context"
          ? "flex flex-nowrap items-stretch w-full min-w-0 min-h-6 overflow-hidden [&>*]:border-l [&>*]:border-l-[var(--desk-border)] [&>*]:flex-[1_1_0] [&>*]:min-w-0 [&>*:first-of-type]:border-l-0"
          : "contents"
      }
      style={{ "--desk-border": palette.TERM_BORDER } as JSX.CSSProperties}
    >
      <VerdictCell
        testId="nifty-verdict-control"
        accent={controlAccent(control()?.verdict)}
        primary={controlPrimary()}
        secondary={controlSecondary()}
        hint={controlHint(control())}
        compact
      />
      <Show when={mode() === "full"}>
        <VerdictCell
          testId="nifty-verdict-regime"
          accent={regimeAccent(regime()?.verdict)}
          primary={regimePrimary()}
          secondary={regimeSecondary()}
        />
      </Show>
      <NiftyCoilGauge regime={regime()} compact />
      <VerdictCell
        testId="nifty-verdict-vix"
        accent={vixAccent(vix()?.change_pct)}
        primary={vixPrimary()}
        primaryNode={vixPrimaryNode()}
        secondary={vixSecondary()}
        compact
      />
      <VerdictCell
        testId="nifty-verdict-strength"
        accent={strengthAccent(strength()?.verdict)}
        primary={strengthPrimary()}
        secondary={strengthSecondary()}
        compact
      />
    </div>
  );
}


