import { createMemo, Show } from "solid-js";
import { Box, Text, typeSize } from "@/ui";
import * as palette from "@/ui/palette";
import type { OptionsAnalytics } from "@/api/optionsAnalytics";
import { formatVp } from "@/utils/optionsAnalyticsMath";
import { AnalyticsChartCore } from "./AnalyticsChartCore";
import { AnalyticsFooter } from "./AnalyticsFooter";
import { useChartInk } from "./chartInk";
import { buildTermOption, buildTermVM, TERM_HINT, type TermShape } from "./termChart";
import type { AnalyticsMetricVM, AnalyticsTone } from "./types";

const BADGE_COLOR: Record<TermShape, string> = {
  backwardation: palette.NEGATIVE,
  contango: palette.POSITIVE,
  flat: palette.TEXT_MUTED,
};

/** ATM IV by expiry. Fewer than two finite points is not a term structure. */
export function TermPanel(props: { data: OptionsAnalytics; selectedExpiry: string | null }) {
  const ink = useChartInk();
  const vm = createMemo(() => buildTermVM(props.data, props.selectedExpiry));

  const option = createMemo(() => buildTermOption(vm(), ink()));

  const optionKey = createMemo(() => {
    const view = vm();
    return `${view.points.map((point) => `${point.label}|${point.dte}|${point.iv.toFixed(2)}`).join(";")}|sel${view.selected?.label ?? "x"}`;
  });

  // Absent stats omit their segment (the FRONT reason note above the strip
  // still names a missing front); all-absent empties the strip entirely.
  const metrics = (): AnalyticsMetricVM[] => {
    const view = vm();
    const slope = view.slope;
    return [
      ...(view.front
        ? [
            {
              label: `FRONT (${view.frontLabel})`,
              value: view.front.iv.toFixed(1),
              testId: "term-metric-front",
            },
          ]
        : []),
      ...(view.back
        ? [
            {
              label: `BACK (${view.backLabel})`,
              value: view.back.iv.toFixed(1),
              testId: "term-metric-back",
            },
          ]
        : []),
      ...(slope != null && Number.isFinite(slope)
        ? [
            {
              label: "SLOPE (vp per expiry)",
              value: formatVp(slope),
              testId: "term-metric-slope",
              tone: (slope > 0 ? "positive" : "negative") as AnalyticsTone,
            },
          ]
        : []),
      // Selected expiry outside the IV curve — or duplicating FRONT — gets
      // no segment (the band/marker still draw at that category).
      ...(view.selected && view.selected.dte !== view.front?.dte
        ? [
            {
              label: view.selectedLabel
                ? `SELECTED (${view.selectedLabel})`
                : "SELECTED",
              value: view.selected.iv.toFixed(1),
              testId: "term-metric-selected",
            },
          ]
        : []),
    ];
  };

  return (
    <Box className="flex h-full min-h-0 flex-1 flex-col" data-testid="analytics-term">
      {/* One-line header: badge + selected legend + hint share the row
          instead of the hint owning a second line above the footer. */}
      <Box
        className="flex shrink-0 items-center gap-2 px-1.5 py-0.5"
        data-testid="term-header-row"
      >
        <Show when={vm().badge}>
          {(badge) => (
            <Text
              size="xs"
              fw={700}
              className="shrink-0 uppercase"
              style={{
                "font-size": `${typeSize("micro")}px`,
                "letter-spacing": "0.04em",
                color: BADGE_COLOR[badge().shape],
              }}
              data-testid="term-badge"
            >
              {badge().text}
            </Text>
          )}
        </Show>
        {/* The selected-expiry band spans the full plot height; without a
            legend entry it read as an unlabelled block. */}
        <Show when={vm().selected}>
          <Box className="flex shrink-0 items-center gap-1" data-testid="term-selected-legend">
            <span
              className="inline-block h-2.5 w-2.5"
              style={{
                "background-color": palette.alpha(palette.PRIMARY, 0.14),
                border: `1px solid ${palette.PRIMARY}`,
              }}
            />
            <Text
              size="xs"
              c="dimmed"
              className="shrink-0"
              style={{ "font-size": `${typeSize("micro")}px` }}
            >
              Selected expiry
            </Text>
          </Box>
        </Show>
        <Text
          size="xs"
          c="dimmed"
          className="min-w-0 flex-1 truncate"
          style={{ "font-size": `${typeSize("micro")}px` }}
          data-testid="term-hint"
        >
          {TERM_HINT}
        </Text>
      </Box>
      <AnalyticsChartCore
        option={option()}
        optionKey={optionKey()}
        empty={vm().points.length < 2}
        emptyText="Need at least two expiries with valid ATM IV"
        ariaLabel="ATM implied volatility term structure: IV in percent by expiry, with front/back slope"
        testId="term-chart"
      />
      <Show when={vm().frontMissing}>
        <Box className="shrink-0 px-1.5 pb-0.5">
          <Text size="xs" c="dimmed" style={{ "font-size": `${typeSize("micro")}px` }} data-testid="term-front-reason">
            FRONT ({vm().frontLabel}) · no IV quotes
          </Text>
        </Box>
      </Show>
      <AnalyticsFooter metrics={metrics()} testId="term-footer" />
    </Box>
  );
}
