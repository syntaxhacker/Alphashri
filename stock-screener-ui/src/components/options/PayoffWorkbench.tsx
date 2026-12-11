import { createMemo, createSignal, Show, type JSX } from "solid-js";
import { Box, Text, Tooltip, typeSize } from "@/ui";
import * as palette from "@/ui/palette";
import { formatNumberIN } from "@/utils/ui-helpers";
import {
  PayoffChartCore,
  formatPop,
  type PayoffGuide,
  type PayoffSnapshot,
} from "@/components/options-dock/PayoffChartCore";
import type { DockLeg } from "@/state/optionsDock";
import { dteYearsBetween } from "@/utils/optionsMath";

/** A leg as the replay/paper book stores it, before the dock mapping. */
export interface WorkbenchLeg {
  action: string;
  opt: string;
  strike: number;
  qty: number;
  entryPremium: number;
}

export interface PayoffWorkbenchProps {
  legs: WorkbenchLeg[];
  spot: number;
  /** ATM IV in vol points (13.8 = 13.8 %); `null` when the chain quotes none. */
  ivVolPoints: number | null;
  asOf: string;
  expiry: string;
  /** Half-width of the sampled spot window, in percent (default 10). */
  rangePct?: number;
  /** Header for the POP value (default "CHANCE OF PROFIT"). */
  chanceLabel?: string;
  dataTestId?: string;
  onSnapshot?: (snapshot: PayoffSnapshot | null) => void;
}

/**
 * Pure: map incoming legs onto the dock's leg contract. Workbench `qty` is
 * already units (one lot's quantity, e.g. 65), so lots=1 × lotSize=qty
 * preserves units exactly; max/BE display reads the canonical snapshot only.
 */
export function toDockLegs(legs: readonly WorkbenchLeg[], expiry: string): DockLeg[] {
  return legs.map((leg) => ({
    key: `${leg.opt}-${leg.strike}`,
    expiry,
    side: leg.action.toLowerCase() as DockLeg["side"],
    type: leg.opt as DockLeg["type"],
    strike: leg.strike,
    premium: leg.entryPremium,
    lots: 1,
    lotSize: leg.qty,
  }));
}

/** Pure: one labelled strike line per leg, drawn over the model's zero/BE/spot guides. */
export function buildLegGuides(legs: readonly WorkbenchLeg[]): PayoffGuide[] {
  return legs.map((leg) => ({
    x: leg.strike,
    color: palette.INFO,
    dash: "dotted",
    label: `${leg.opt} ${formatNumberIN(leg.strike)}`,
  }));
}

function signedInr(value: number | null | undefined): string {
  if (value == null || !Number.isFinite(value)) return "—";
  // Fin-app form: sign first, then ₹ (`-₹1,842.75`, `+₹6,945.25`, `₹0`).
  const sign = value > 0 ? "+" : value < 0 ? "-" : "";
  return `${sign}₹${formatNumberIN(Math.abs(value))}`;
}

/**
 * A probability-weighted P&L can never leave the payoff's own [min, max] band.
 * When it does the model inputs disagree with the curve (bad IV/DTE or a leg
 * unit mismatch), so the tile is withheld instead of printing a false edge.
 * A bounded side is `null` for unbounded payoffs and imposes no limit.
 */
export function expectedPnlInBounds(
  snapshot: Pick<PayoffSnapshot, "expectedPnl" | "maxProfit" | "maxLoss"> | null,
): boolean {
  if (!snapshot) return true;
  const { expectedPnl, maxProfit, maxLoss } = snapshot;
  if (!Number.isFinite(expectedPnl)) return true;
  // Half a rupee of slack absorbs the curve's 1e-6 money snap.
  if (maxProfit != null && Number.isFinite(maxProfit) && expectedPnl > maxProfit + 0.5) return false;
  if (maxLoss != null && Number.isFinite(maxLoss) && expectedPnl < maxLoss - 0.5) return false;
  return true;
}

function beLabel(values: number[]): string {
  return values.length ? values.map((be) => `₹${formatNumberIN(be)}`).join(" / ") : "—";
}

function tone(value: number | null | undefined): string {
  if (value == null || !Number.isFinite(value)) return palette.TEXT_MUTED;
  return value > 0 ? palette.POSITIVE : value < 0 ? palette.NEGATIVE : palette.TEXT_MUTED;
}

function KpiCell(props: { label: string; children: JSX.Element }) {
  // Label over value, both left-aligned: the strip reads as one group under
  // the chart instead of scattering each value to its cell's far edge. The
  // strip's single top rule is the only divider treatment.
  return (
    <Box className="flex min-w-0 flex-col gap-0.5 px-2 py-1.5 first:pl-0">
      <Text span className="uppercase tracking-[0.06em] text-fin-text-muted" style={{ "font-size": `${typeSize("micro")}px` }}>
        {props.label}
      </Text>
      {/* Values at body size, prominent under micro labels (tabular mono). */}
      <Text span className="block w-full font-mono text-ui-body tabular-nums">
        {props.children}
      </Text>
    </Box>
  );
}

/**
 * Dock-style payoff workbench for replay/paper. One clean payoff line with split
 * green/red areas and the model's guides, a NET DEBIT / POP header and a compact
 * KPI strip — all read from the single snapshot published by PayoffChartCore.
 * No heatmap machinery and no second payoff integral live in the default view.
 */
export function PayoffWorkbench(props: PayoffWorkbenchProps) {
  const [snapshot, setSnapshot] = createSignal<PayoffSnapshot | null>(null);
  const dockLegs = createMemo(() => toDockLegs(props.legs, props.expiry));
  const guides = createMemo(() => buildLegGuides(props.legs));

  const ivDecimal = () => {
    const iv = props.ivVolPoints;
    return iv != null && Number.isFinite(iv) && iv > 0 ? iv / 100 : Number.NaN;
  };
  const ivUnavailable = () => !Number.isFinite(ivDecimal());

  const publish = (next: PayoffSnapshot | null) => {
    setSnapshot(next);
    props.onSnapshot?.(next);
  };

  // `netPremium` is credit-positive (sold legs collect), so the label must
  // follow its sign: a sold straddle is a CREDIT, never a "NET DEBIT -₹…".
  // The label carries the direction, so the value itself prints unsigned —
  // "NET DEBIT ₹5,761", never "NET DEBIT -₹5,761".
  const isCredit = () => (snapshot()?.netPremium ?? 0) > 0;
  const debitLabel = () => (isCredit() ? "NET CREDIT" : "NET DEBIT");
  const debit = () => {
    const value = snapshot()?.netPremium;
    return value == null || !Number.isFinite(value) ? "—" : `₹${formatNumberIN(Math.abs(value))}`;
  };
  // Mirror RiskStrip's signed-infinity logic: with a snapshot present, an
  // unbounded side is `+∞`/`−∞`, never the missing-value `—` (that stays for
  // the no-snapshot/empty-legs case, where nothing was computed at all).
  const maxLoss = () => {
    const snap = snapshot();
    if (!snap) return "—";
    const value = snap.maxLoss;
    return value == null || !Number.isFinite(value) ? "−∞" : signedInr(value);
  };
  const maxProfit = () => {
    const snap = snapshot();
    if (!snap) return "—";
    const value = snap.maxProfit;
    return value == null || !Number.isFinite(value) ? "+∞" : signedInr(value);
  };
  const expectedInBounds = () => expectedPnlInBounds(snapshot());
  const expected = () => (expectedInBounds() ? signedInr(snapshot()?.expectedPnl ?? null) : "—");
  const sigma = () => {
    const s = snapshot()?.sigma;
    return s != null && Number.isFinite(s) ? formatNumberIN(Math.round(s)) : "—";
  };
  const be = () => beLabel(snapshot()?.breakevens ?? []);
  const pop = () => formatPop(snapshot()?.pop ?? Number.NaN);
  const profitTone = () => {
    const snap = snapshot();
    if (snap && (snap.maxProfit == null || !Number.isFinite(snap.maxProfit))) return palette.POSITIVE;
    return tone(snap?.maxProfit ?? null);
  };
  const lossTone = () => {
    const snap = snapshot();
    if (snap && (snap.maxLoss == null || !Number.isFinite(snap.maxLoss))) return palette.NEGATIVE;
    return tone(snap?.maxLoss ?? null);
  };
  const expectedTone = () =>
    expectedInBounds() ? tone(snapshot()?.expectedPnl ?? null) : palette.TEXT_MUTED;
  // Unavailable stats are omitted, never printed as a bare "—": no finite POP
  // (no IV quote), no finite in-bounds expected P&L, no finite σ.
  const hasPop = () => {
    const value = snapshot()?.pop;
    return value != null && Number.isFinite(value);
  };
  const hasExpected = () => {
    const value = snapshot()?.expectedPnl;
    return value != null && Number.isFinite(value) && expectedInBounds();
  };
  const hasSigma = () => {
    const value = snapshot()?.sigma;
    return value != null && Number.isFinite(value);
  };

  return (
    <Box
      data-testid={props.dataTestId ?? "replay-payoff-workbench"}
      className="flex min-h-0 flex-1 flex-col gap-1"
    >
      <Box className="flex shrink-0 items-baseline justify-between gap-2">
        <Box className="flex items-baseline gap-1.5">
          <Text
            size="xs"
            c="dimmed"
            className="uppercase"
            style={{ "font-size": `${typeSize("micro")}px` }}
            data-testid="replay-matrix-kpi-debit-label"
          >
            {debitLabel()}
          </Text>
          <Text size="xs" fw={700} className="font-mono tabular-nums" style={{ "font-size": `${typeSize("micro")}px` }} data-testid="replay-matrix-kpi-debit">
            {debit()}
          </Text>
        </Box>
        <Show when={hasPop()}>
          <Tooltip
            label={ivUnavailable() ? "IV unavailable — intrinsic only" : "Model POP at the supplied IV"}
            data-testid="replay-matrix-kpi-pop-tooltip"
            className="shrink-0"
          >
            <Box className="flex items-baseline gap-1.5">
              <Text size="xs" c="dimmed" className="uppercase" style={{ "font-size": `${typeSize("micro")}px` }}>
                {props.chanceLabel ?? "CHANCE OF PROFIT"}
              </Text>
              <Text size="xs" fw={700} className="font-mono tabular-nums" style={{ "font-size": `${typeSize("micro")}px` }} data-testid="replay-matrix-kpi-pop">
                {pop()}
              </Text>
            </Box>
          </Tooltip>
        </Show>
      </Box>

      <Box className="flex min-h-0 flex-1 flex-col max-[1279px]:min-h-[240px]">
        <PayoffChartCore
          legs={dockLegs()}
          spot={props.spot}
          iv={ivDecimal()}
          dteYears={dteYearsBetween(props.asOf, props.expiry)}
          widthPct={props.rangePct ?? 10}
          footer={false}
          guides={guides()}
          onSnapshot={publish}
          data-testid="replay-payoff-chart"
        />
      </Box>

      <Box
        data-testid="replay-matrix-kpis"
        className="grid shrink-0 grid-cols-2 gap-x-2 border-t border-fin-border-subtle pt-1 min-[640px]:grid-cols-4 min-[640px]:gap-x-0"
      >
        <KpiCell label="BE">
          <span data-testid="replay-matrix-kpi-breakevens">{be()}</span>
        </KpiCell>
        <KpiCell label="MAX P/L">
          {/* nowrap keeps each signed amount intact; wraps only at the slash,
              so the "+" never strands alone above the amount at 390. */}
          <span className="whitespace-nowrap" data-testid="replay-matrix-kpi-max-profit" style={{ color: profitTone() }}>{maxProfit()}</span>
          <span style={{ color: palette.TEXT_MUTED }}> / </span>
          <span className="whitespace-nowrap" data-testid="replay-matrix-kpi-max-loss" style={{ color: lossTone() }}>{maxLoss()}</span>
        </KpiCell>
        <Show when={hasExpected()}>
          <KpiCell label="PAYOFF AT SPOT">
            <span
              data-testid="replay-matrix-kpi-expected"
              title={expectedInBounds() ? undefined : "Model estimate is outside the payoff bounds — withheld."}
              style={{ color: expectedTone() }}
            >
              {expected()}
            </span>
          </KpiCell>
        </Show>
        <Show when={hasSigma()}>
          <KpiCell label="±1σ">
            <span data-testid="replay-matrix-kpi-sigma">{sigma()}</span>
          </KpiCell>
        </Show>
      </Box>
    </Box>
  );
}
