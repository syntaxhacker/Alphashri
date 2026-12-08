import { createMemo, createSignal, Show, untrack } from "solid-js";
import { Box, Text, typeSize } from "@/ui";
import type { DockLeg } from "@/state/optionsDock";
import { DockSection } from "./DockSection";
import { PayoffChartCore, formatPop, legGuides, type PayoffSnapshot } from "./PayoffChartCore";
import { volPointsToIvDecimal } from "./charts/payoffMath";

const finite = (value: number): boolean => Number.isFinite(value) && value > 0;

// Kept here as well as in the core: the dock and their tests import the pure
// model from the panel's original public surface.
export { buildPayoff, formatPop } from "./PayoffChartCore";
export type { PayoffSnapshot } from "./PayoffChartCore";

/**
 * The dock's PAYOFF band. Chrome and the POP readout live here; the ECharts
 * canvas, guides and four-cell footer are the shared `PayoffChartCore` so the
 * F&O row detail renders exactly the same picture of a position.
 *
 * `showHeader={false}` drops only the 22px title strip and its hairline: the
 * analytics band owns the header there. Every testid, metric and footer stays.
 */
export function PayoffPanel(props: {
  legs: DockLeg[];
  spot: number;
  /** ATM IV in vol points (13.8 = 13.8 %), `null` when the feed quotes none. */
  iv: number | null;
  dteYears: number;
  showHeader?: boolean;
}) {
  // Published by the core's single gated recompute — no second payoff integral.
  const [snapshot, setSnapshot] = createSignal<PayoffSnapshot | null>(null);

  const ivDecimal = () => volPointsToIvDecimal(props.iv);
  // Anchor the band to the gated snapshot, not the raw frame: a sub-epsilon
  // spot tick must not repaint the canvas just because σ moved a few paise.
  const sigmaBand = createMemo((): [number, number] | null => {
    const sigma = snapshot()?.sigma;
    const spot = untrack(() => props.spot);
    return sigma != null && finite(sigma) ? [spot - sigma, spot + sigma] : null;
  });

  const renderPop = () => (
    <Box className="flex items-baseline gap-1.5">
      <Text size="xs" c="dimmed" className="uppercase" style={{ "font-size": `${typeSize("micro")}px` }}>
        POP
      </Text>
      <Text
        size="xs"
        fw={700}
        className="font-mono tabular-nums"
        style={{ "font-size": `${typeSize("micro")}px` }}
        data-testid="options-pop"
      >
        {snapshot() ? formatPop(snapshot()!.pop) : "—"}
      </Text>
    </Box>
  );

  const renderBody = () => (
    <Box className="flex min-h-0 flex-1 flex-col" style={{ "min-height": "96px" }}>
      <PayoffChartCore
        legs={props.legs}
        spot={props.spot}
        iv={ivDecimal()}
        dteYears={props.dteYears}
        guides={legGuides(props.legs)}
        breakevens={snapshot()?.breakevens}
        sigmaBand={sigmaBand()}
        onSnapshot={setSnapshot}
      />
    </Box>
  );

  return (
    <Show
      when={props.showHeader ?? true}
      fallback={
        <Box data-testid="options-payoff" className="flex min-h-0 flex-1 flex-col">
          <Box className="flex shrink-0 justify-end px-2 pt-1">{renderPop()}</Box>
          {renderBody()}
        </Box>
      }
    >
      <DockSection
        title="PAYOFF"
        testId="options-payoff"
        headerTestId="dock-section-payoff"
        fill
        padded={false}
        meta={renderPop()}
      >
        {renderBody()}
      </DockSection>
    </Show>
  );
}
