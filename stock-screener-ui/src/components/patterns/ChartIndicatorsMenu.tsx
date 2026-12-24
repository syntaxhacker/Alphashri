import { createEffect, createMemo, createSignal, For, onCleanup, Show } from "solid-js";
import { Button, Checkbox, Text, Tooltip } from "@/ui";
import { IconActivity } from "@/ui/icons";
import type { ChartIndicators, SRZone } from "@/types/chartPatterns";
import {
  CHART_INDICATOR_GROUPS,
  CHART_INDICATOR_SPECS,
  chartIndicatorAvailability,
  activeChartIndicatorSpecs,
  type ChartIndicatorAvailabilityContext,
  type ChartIndicatorGroup,
  type ChartIndicatorId,
  type ChartIndicatorSpec,
} from "@/config/chartIndicators";
import {
  chartIndicatorPrefs,
  resetChartIndicatorPrefs,
  setChartIndicator,
} from "@/state/chartIndicators";
import type { JSX } from "solid-js";

export interface ChartIndicatorsMenuProps {
  timeframe?: string | null;
  candleCount?: number | null;
  indicators?: ChartIndicators | null;
  srZones?: SRZone[] | null;
  /** Drawable series from the chart data; wins over payload sniffing. */
  presentIndicatorIds?: ReadonlySet<ChartIndicatorId> | null;
  /** Zones actually built for the chart; wins over the raw payload length. */
  drawableZoneCount?: number | null;
  /** Compact 28px trigger for narrow chart columns. */
  compact?: boolean;
}

/** Dashed/dotted rows read as a line sample, not a solid block. */
function sampleStyle(spec: ChartIndicatorSpec): JSX.CSSProperties {
  return {
    width: "18px",
    height: "0",
    "border-top": `2px ${spec.dash} ${spec.color}`,
  };
}

function GroupHeading(props: { group: ChartIndicatorGroup }) {
  return (
    <Text
      size="xs"
      fw={700}
      c="dimmed"
      className="px-1 text-ui-micro uppercase tracking-[0.5px]"
      data-testid={`chart-indicators-group-${props.group.toLowerCase()}`}
    >
      {props.group}
    </Text>
  );
}

export function ChartIndicatorsMenu(props: ChartIndicatorsMenuProps) {
  const [open, setOpen] = createSignal(false);
  const [maxHeight, setMaxHeight] = createSignal("min(60vh, 420px)");
  let rootEl: HTMLDivElement | undefined;
  let triggerEl: HTMLButtonElement | undefined;
  let popoverEl: HTMLDivElement | undefined;

  // The menu must describe what the chart can draw: a raw payload length would
  // print "4 zones" next to a "No zones" disabled row when every band dropped.
  const zoneCount = () => {
    if (props.drawableZoneCount != null) return Math.max(0, props.drawableZoneCount);
    if (props.presentIndicatorIds) {
      return props.presentIndicatorIds.has("srZones") ? (props.srZones?.length ?? 0) : 0;
    }
    return props.srZones?.length ?? 0;
  };

  // Content-aware context: a price tick rebuilds the chart data object, which
  // re-reads `drawableZoneCount` (same number) and re-runs this memo. Handing
  // out a fresh object then invalidated every memo and row expression below
  // (all seven availability rows), so keep the previous object while its
  // fields are unchanged.
  let lastCtx: ChartIndicatorAvailabilityContext | null = null;
  const ctx = createMemo(() => {
    const next: ChartIndicatorAvailabilityContext = {
      timeframe: props.timeframe ?? null,
      candleCount: props.candleCount ?? 0,
      indicators: props.indicators ?? null,
      srZoneCount: zoneCount(),
      presentIndicatorIds: props.presentIndicatorIds ?? null,
    };
    const prev = lastCtx;
    if (
      prev &&
      prev.timeframe === next.timeframe &&
      prev.candleCount === next.candleCount &&
      prev.indicators === next.indicators &&
      prev.srZoneCount === next.srZoneCount &&
      prev.presentIndicatorIds === next.presentIndicatorIds
    ) {
      return prev;
    }
    lastCtx = next;
    return next;
  });

  const prefs = chartIndicatorPrefs;
  const availabilityFor = (spec: ChartIndicatorSpec) => chartIndicatorAvailability(spec.id, ctx());
  const activeCount = createMemo(() => activeChartIndicatorSpecs(prefs(), ctx()).length);
  const resetDirty = createMemo(() =>
    CHART_INDICATOR_SPECS.some((spec) => prefs()[spec.id] !== spec.defaultEnabled),
  );
  const groupSpecs = (group: ChartIndicatorGroup) =>
    CHART_INDICATOR_SPECS.filter((spec) => spec.group === group);

  // Close on outside click / Escape. The popover is inline (not portaled) so
  // the chart's own stacking context and the fullscreen modal both contain it.
  createEffect(() => {
    if (!open()) return;
    const onPointerDown = (event: MouseEvent) => {
      const root = rootEl;
      if (root && !root.contains(event.target as Node)) setOpen(false);
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.stopPropagation();
        setOpen(false);
      }
    };
    document.addEventListener("mousedown", onPointerDown);
    document.addEventListener("keydown", onKeyDown, true);
    onCleanup(() => {
      document.removeEventListener("mousedown", onPointerDown);
      document.removeEventListener("keydown", onKeyDown, true);
    });
  });

  const focusableRows = (): HTMLElement[] => {
    if (!popoverEl) return [];
    return Array.from(
      popoverEl.querySelectorAll<HTMLElement>(
        'button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])',
      ),
    );
  };

  // Cap the popover to the space below the trigger, then land keyboard focus
  // on the first row so the menu is usable without a mouse. Closing returns
  // focus to the trigger instead of dropping it on <body>.
  let wasOpen = false;
  createEffect(() => {
    if (open()) {
      wasOpen = true;
      const rect = rootEl?.getBoundingClientRect();
      const viewport = typeof window === "undefined" ? 0 : window.innerHeight;
      const available =
        rect && viewport > 0 ? Math.max(140, viewport - rect.bottom - 8) : 420;
      setMaxHeight(`min(60vh, 420px, ${available}px)`);
      queueMicrotask(() => focusableRows()[0]?.focus());
      return;
    }
    if (!wasOpen) return;
    wasOpen = false;
    triggerEl?.focus();
  });

  const trapTab = (event: KeyboardEvent) => {
    if (event.key !== "Tab") return;
    const rows = focusableRows();
    if (rows.length === 0) return;
    const first = rows[0]!;
    const last = rows[rows.length - 1]!;
    const active = document.activeElement;
    if (event.shiftKey) {
      if (active === first || !popoverEl?.contains(active as Node)) {
        event.preventDefault();
        last.focus();
      }
      return;
    }
    if (active === last || !popoverEl?.contains(active as Node)) {
      event.preventDefault();
      first.focus();
    }
  };

  return (
    <div
      ref={(el) => {
        rootEl = el;
      }}
      className="relative inline-flex shrink-0"
      data-testid="chart-indicators-menu"
    >
      <Tooltip label={`Indicators ${activeCount()} active`}>
        <button
          ref={(el) => {
            triggerEl = el;
          }}
          type="button"
          aria-haspopup="dialog"
          aria-expanded={open()}
          aria-label={`Indicators ${activeCount()} active`}
          title={`Indicators ${activeCount()} active`}
          data-testid="patterns-chart-indicators-trigger"
          data-active-count={activeCount()}
          class="inline-flex h-7 min-w-7 items-center justify-center gap-1 rounded-fin border border-fin-border bg-fin-surface px-1.5 text-ui-micro font-semibold text-fin-text transition-colors hover:bg-fin-surface-alt focus-visible:outline focus-visible:outline-1 focus-visible:outline-fin-primary"
          style={{ height: "28px" }}
          onClick={() => setOpen((prev) => !prev)}
        >
          <IconActivity size={14} />
          <Show when={!props.compact}>
            <span>Indicators</span>
            {" "}
          </Show>
          {/* Compact keeps the numeric state visible; only the word is hidden. */}
          <span
            className="inline-flex min-w-[16px] items-center justify-center rounded-full bg-fin-surface-alt px-1 font-mono tabular-nums text-fin-text-muted"
            data-testid="patterns-chart-indicators-count"
          >
            {activeCount()}
          </span>
        </button>
      </Tooltip>

      <Show when={open()}>
        <div
          ref={(el) => {
            popoverEl = el;
          }}
          role="dialog"
          aria-label="Chart indicators"
          data-testid="patterns-chart-indicators-popover"
          class="absolute right-0 top-full z-[80] mt-1 overflow-y-auto overscroll-contain rounded-fin border border-fin-border bg-fin-surface shadow-lg"
          style={{ width: "260px", "max-height": maxHeight() }}
          onKeyDown={trapTab}
        >
          <div className="flex flex-col gap-2 p-2">
            <For each={CHART_INDICATOR_GROUPS}>
              {(group) => (
                <div
                  className="flex flex-col gap-1"
                  data-testid={`chart-indicators-section-${group.toLowerCase()}`}
                >
                  <GroupHeading group={group} />
                  <For each={groupSpecs(group)}>
                    {(spec) => {
                      const availability = () => availabilityFor(spec);
                      return (
                        <Checkbox
                          size="xs"
                          checked={prefs()[spec.id] && availability().enabled}
                          disabled={!availability().enabled}
                          onChange={(checked) => setChartIndicator(spec.id, checked)}
                          aria-label={spec.label}
                          data-testid={`chart-indicator-${spec.id}`}
                          className="flex w-full items-center gap-2"
                          label={
                            <span className="flex min-w-0 flex-1 items-center gap-2">
                              <span aria-hidden="true" style={sampleStyle(spec)} />
                              <span className="flex min-w-0 flex-1 flex-col">
                                <span className="flex items-center justify-between gap-2">
                                  <span>{spec.label}</span>
                                  <Show when={spec.id === "srZones" && zoneCount() > 0}>
                                    <span
                                      className="font-mono text-ui-micro tabular-nums text-fin-text-muted"
                                      data-testid="chart-indicator-zones-count"
                                    >
                                      {zoneCount()} zone{zoneCount() === 1 ? "" : "s"}
                                    </span>
                                  </Show>
                                </span>
                                <Show when={availability().reason}>
                                  {(reason) => (
                                    <span
                                      className="text-ui-micro text-fin-text-muted"
                                      data-testid={`chart-indicator-${spec.id}-reason`}
                                    >
                                      {reason()}
                                    </span>
                                  )}
                                </Show>
                                <Show when={spec.description}>
                                  <span className="text-ui-micro text-fin-text-muted">
                                    {spec.description}
                                  </span>
                                </Show>
                              </span>
                            </span>
                          }
                        />
                      );
                    }}
                  </For>
                </div>
              )}
            </For>

            <Show when={resetDirty()}>
              <div className="border-t border-fin-border pt-1">
                <Button
                  size="xs"
                  variant="subtle"
                  fullWidth
                  onClick={resetChartIndicatorPrefs}
                  data-testid="chart-indicators-reset"
                >
                  Reset to defaults
                </Button>
              </div>
            </Show>
          </div>
        </div>
      </Show>
    </div>
  );
}
