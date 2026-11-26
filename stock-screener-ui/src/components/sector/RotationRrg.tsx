import { For, Show, createMemo } from "solid-js";
import { Box, Text, Tooltip } from "@/ui";
import { useMediaQuery } from "@/ui/hooks";
import {
  CREAM,
  ROTATION_IMPROVING,
  ROTATION_LAGGING,
  ROTATION_LEADING,
  ROTATION_WEAKENING,
  SURFACE,
  SURFACE_ALT,
  TEXT,
  TEXT_MUTED,
} from "@/ui/palette";
import { withAlpha } from "@/utils/color";
import { formatPercentage } from "@/utils/ui-helpers";
import type { RotationQuadrant, RotationRow } from "@/types/rotation";

const QUADRANT_COLORS: Record<RotationQuadrant, string> = {
  leading: ROTATION_LEADING,
  improving: ROTATION_IMPROVING,
  weakening: ROTATION_WEAKENING,
  lagging: ROTATION_LAGGING,
};

/** A group with an unknown quadrant must not crash the RRG paint path. */
function safeTint(color: string | null | undefined, opacity: number): string {
  const token = typeof color === "string" && color.length > 0 ? color : TEXT_MUTED;
  return withAlpha(token, opacity);
}

const QUADRANT_LABELS: Record<RotationQuadrant, string> = {
  leading: "LEADING",
  improving: "IMPROVING",
  weakening: "WEAKENING",
  lagging: "LAGGING",
};

const MAX_LABELS = 10;

/** Data-driven domain that always contains the 50% benchmark line. */
function domainOf(values: number[]): { lo: number; hi: number } {
  if (values.length === 0) return { lo: 25, hi: 75 };
  const min = Math.min(50, ...values);
  const max = Math.max(50, ...values);
  const span = Math.max(8, max - min);
  const pad = span * 0.14;
  return { lo: Math.max(0, min - pad), hi: Math.min(100, max + pad) };
}

function scale(value: number, domain: { lo: number; hi: number }): number {
  const span = domain.hi - domain.lo || 1;
  return Math.max(0, Math.min(100, ((value - domain.lo) / span) * 100));
}

function extremity(row: RotationRow): number {
  return Math.abs(row.rs_pct - 50) + Math.abs(row.mom_pct - 50);
}

function shortName(name: string, max = 22): string {
  return name.length > max ? `${name.slice(0, max - 1)}…` : name;
}

/** Dot radius grows with the group's member count (4–9px). */
function dotRadius(row: RotationRow): number {
  return 4 + Math.min(5, Math.sqrt(Math.max(1, row.members)) * 0.55);
}

/**
 * Keep a label box inside the plot on its chosen side. `py` is the dot's
 * percentage from the bottom, `offset` its clearance from the dot.
 */
export function labelEdgeStyle(
  py: number,
  offset: number,
  below: boolean,
): { top: string; bottom: string } {
  const clamp = "calc(100% - 22px)";
  return below
    ? { top: `min(calc(${100 - py}% + ${offset}px), ${clamp})`, bottom: "auto" }
    : { top: "auto", bottom: `min(calc(${py}% + ${offset}px), ${clamp})` };
}

function Meta(props: { label: string; value: string }) {
  return (
    <>
      <Text className="text-ui-micro leading-[1.35] text-fin-text-muted">{props.label}</Text>
      <Text
        className="text-ui-micro leading-[1.35] font-mono text-right tabular-nums"
      >
        {props.value}
      </Text>
    </>
  );
}

export interface RotationRrgProps {
  rows: RotationRow[];
  selectedId: string | null;
  onSelect: (id: string) => void;
}

export function RotationRrg(props: RotationRrgProps) {
  const compact = useMediaQuery("(max-width: 640px)", undefined, { noSsr: true });
  const rows = () => props.rows;
  const selectedId = () => props.selectedId;
  const xDomain = createMemo(() => domainOf(rows().map((r) => r.rs_pct)));
  const yDomain = createMemo(() => domainOf(rows().map((r) => r.mom_pct)));
  const x = (v: number) => scale(v, xDomain());
  const y = (v: number) => scale(v, yDomain());

  // Labels: the most extreme groups plus the selection, dropping any label
  // whose anchor sits on top of one already placed.
  const labelledIds = createMemo(() => {
    const placed: { x: number; y: number }[] = [];
    const ids = new Set<string>();
    const sorted = [...rows()].sort((a, b) => extremity(b) - extremity(a));
    for (const row of sorted) {
      if (ids.size >= (compact() ? 5 : MAX_LABELS) && row.id !== selectedId()) continue;
      const px = scale(row.rs_pct, xDomain());
      const py = scale(row.mom_pct, yDomain());
      const minDx = compact() ? 26 : 14;
      const minDy = compact() ? 13 : 10;
      const collides = placed.some((p) => Math.abs(p.x - px) < minDx && Math.abs(p.y - py) < minDy);
      if (collides && row.id !== selectedId()) continue;
      placed.push({ x: px, y: py });
      ids.add(row.id);
    }
    return ids;
  });

  const counts = createMemo(() => {
    const base: Record<RotationQuadrant, number> = {
      leading: 0,
      improving: 0,
      weakening: 0,
      lagging: 0,
    };
    for (const row of rows()) base[row.quadrant] += 1;
    return base;
  });

  const xTicks = () => [xDomain().lo, 50, xDomain().hi];
  const yTicks = () => [yDomain().lo, 50, yDomain().hi];
  const cx = () => x(50);
  const cy = () => y(50);

  return (
    <Box
      data-testid="rotation-rrg"
      className="flex w-full max-w-full flex-col flex-1 h-full min-h-0 min-w-0 overflow-hidden"
    >
      <Box
        data-testid="rotation-rrg-plot"
        className="grid w-full min-w-0 flex-1 min-h-0 grid-cols-[16px_28px_minmax(0,1fr)] gap-x-[4px] overflow-hidden p-2 pb-[4px]"
      >
        <Box className="flex h-full w-[16px] min-w-0 items-center justify-center overflow-hidden">
          <Box
            component="span"
            data-testid="rotation-rrg-axis-title"
            className="text-ui-micro leading-none tracking-[0.6px] uppercase text-fin-text-muted whitespace-nowrap"
            style={{ "writing-mode": "vertical-rl", transform: "rotate(180deg)" }}
          >
            Momentum
          </Box>
        </Box>

        <Box
          data-testid="rotation-rrg-y-axis"
          className="relative h-full w-[28px] min-w-0 overflow-hidden"
        >
          <For each={yTicks()}>
            {(tick) => {
            const isLo = tick === yDomain().lo;
            const isHi = tick === yDomain().hi;
            return (
              <Box
                data-testid={`rotation-rrg-y-tick-${isLo ? "lo" : isHi ? "hi" : "mid"}`}
                className="absolute text-right font-mono text-ui-micro text-fin-text-muted tabular-nums whitespace-nowrap"
                style={{
                  right: "4px",
                  bottom: isLo ? "6px" : isHi ? "auto" : `${y(tick)}%`,
                  top: isHi ? "6px" : "auto",
                  transform: isLo || isHi ? "none" : "translateY(50%)",
                }}
              >
                {Math.round(tick)}
              </Box>
            );
            }}
          </For>
        </Box>

        <Box
          data-testid="rotation-rrg-chart"
          className="relative h-full w-full max-w-full flex-1 min-w-0 min-h-0 border border-fin-border rounded-[1px] overflow-hidden bg-fin-surface"
        >
          <Show when={rows().length === 0} fallback={
            <>
              {/* Quadrant tints anchored to the scaled 50/50 split. */}
              <For each={[
                  { key: "improving" as RotationQuadrant, left: 0, top: 0, w: cx(), h: 100 - cy() },
                  { key: "leading" as RotationQuadrant, left: cx(), top: 0, w: 100 - cx(), h: 100 - cy() },
                  { key: "lagging" as RotationQuadrant, left: 0, top: 100 - cy(), w: cx(), h: cy() },
                  { key: "weakening" as RotationQuadrant, left: cx(), top: 100 - cy(), w: 100 - cx(), h: cy() },
                ]}>
                {({ key, left, top, w, h }) => {
                const color = QUADRANT_COLORS[key];
                const topSide = top === 0;
                const leftSide = left === 0;
                return (
                  <Box
                    className="absolute pointer-events-none"
                    style={{
                      left: `${left}%`,
                      top: `${top}%`,
                      width: `${w}%`,
                      height: `${h}%`,
                      "background-color": safeTint(color, 0.055),
                    }}
                  >
                    <Box
                      component="span"
                      className="absolute font-bold tracking-[0.6px] whitespace-nowrap text-ui-micro"
                      style={{
                        // Both rows hug the 50/50 crosshair, never the outer
                        // axis where the month and benchmark ticks live. At
                        // compact widths the labels shift in far enough to
                        // clear the inset x/y tick labels in the corners.
                        top: topSide ? "auto" : "4px",
                        bottom: topSide ? "4px" : "auto",
                        left: leftSide ? (compact() ? "30px" : "12px") : "auto",
                        right: leftSide ? "auto" : compact() ? "30px" : "12px",
                        // The tint is the area, never the ink: saturated
                        // quadrant colours fail 4.5:1 on the tinted fill.
                        color: TEXT,
                      }}
                    >
                      {QUADRANT_LABELS[key]}
                    </Box>
                  </Box>
                );
                }}
              </For>

              {/* Benchmark crosshair. */}
              <Box
                className="absolute pointer-events-none"
                style={{
                  top: 0,
                  bottom: 0,
                  left: `${cx()}%`,
                  "border-left": "1px dashed var(--color-fin-border)",
                }}
              />
              <Box
                className="absolute pointer-events-none"
                style={{
                  left: 0,
                  right: 0,
                  bottom: `${cy()}%`,
                  "border-top": "1px dashed var(--color-fin-border)",
                }}
              />

              <For each={xTicks()}>
                {(tick) => {
                const isLo = tick === xDomain().lo;
                const isHi = tick === xDomain().hi;
                return (
                  <Box
                    data-testid={`rotation-rrg-x-tick-${isLo ? "lo" : isHi ? "hi" : "mid"}`}
                    className="font-mono absolute pointer-events-none text-ui-micro text-fin-text-muted tabular-nums"
                    style={{
                      left: isLo ? "8px" : isHi ? "auto" : `${x(tick)}%`,
                      right: isHi ? "10px" : "auto",
                      bottom: "6px",
                      transform: isLo || isHi ? "none" : "translateX(-50%)",
                    }}
                  >
                    {Math.round(tick)}
                  </Box>
                );
                }}
              </For>

              <For each={rows()}>
                {(row, index) => {
                const color = QUADRANT_COLORS[row.quadrant];
                const selected = row.id === selectedId();
                const r = dotRadius(row) + (selected ? 2 : 0);
                const px = x(row.rs_pct);
                const py = y(row.mom_pct);
                // Flip away from an edge; the clamp below is the hard guarantee.
                const below = (index() % 2 === 1 && py >= 34) || py > 82;
                const anchor =
                  px > 70 ? "translateX(-100%)" : px < 30 ? "none" : "translateX(-50%)";
                const vertical = labelEdgeStyle(py, r + 8, below);
                return (
                  <>
                    <Box
                      className="absolute"
                      style={{
                        left: `${px}%`,
                        bottom: `${py}%`,
                        transform: "translate(-50%, 50%)",
                        "z-index": selected ? 6 : 3,
                      }}
                    >
                      <Tooltip
                        position="top"
                        openDelay={120}
                        withArrow
                        label={
                          <Box className="min-w-[148px]">
                            <Text className="text-ui-micro font-bold leading-[1.25]">
                              {row.name}
                            </Text>
                            <Text className="text-ui-micro leading-[1.3] text-fin-text-muted">
                              {row.category || row.kind} · {row.members} members
                            </Text>
                            <Box
                              className="grid grid-cols-[auto_auto] column-gap-[12px] row-gap-[2px] mt-1"
                            >
                              <Meta label="1D" value={formatPercentage(row.returns["1D"], 2, true)} />
                              <Meta label="1W" value={formatPercentage(row.returns["1W"], 2, true)} />
                              <Meta label="1M" value={formatPercentage(row.returns["1M"], 2, true)} />
                              <Meta label="RS 1M" value={row.rs_1m.toFixed(2)} />
                              <Meta label="Breadth" value={`${row.breadth.toFixed(0)}%`} />
                              <Meta label="Status" value={row.status.toUpperCase()} />
                            </Box>
                          </Box>
                        }
                      >
                        <Box
                          component="button"
                          type="button"
                          aria-label={`${row.name} — ${QUADRANT_LABELS[row.quadrant]}`}
                          onClick={() => props.onSelect(row.id)}
                          className="block rounded-full p-0 cursor-pointer transition-transform duration-[120ms] hover:scale-135 focus-visible:outline-[1px] focus-visible:outline-solid focus-visible:outline-offset-[2px] focus-visible:outline-fin-text"
                          style={{
                            width: `${r * 2}px`,
                            height: `${r * 2}px`,
                            border: selected
                              ? `1.5px solid ${CREAM}`
                              : `1px solid ${safeTint(color, 0.9)}`,
                            "background-color": safeTint(color, selected ? 1 : 0.9),
                            "box-shadow": selected
                              ? `0 0 0 3px ${safeTint(color, 0.25)}`
                              : "none",
                          }}
                        />
                      </Tooltip>
                    </Box>
                    <Show when={labelledIds().has(row.id)}>
                      <Box
                        data-testid={`rotation-rrg-label-${row.id}`}
                        data-side={below ? "below" : "above"}
                        data-surface={selected ? "raised" : "panel"}
                        className="absolute pointer-events-none max-w-[110px] sm:max-w-[132px] px-[4px] py-[1px] rounded-[0.5px]"
                        style={{
                          left: `${px}%`,
                          ...vertical,
                          transform: anchor,
                          "z-index": selected ? 5 : 2,
                          "background-color": selected ? SURFACE_ALT : SURFACE,
                        }}
                      >
                        <Text
                          className="text-ui-micro leading-[1.2] whitespace-nowrap overflow-hidden text-ellipsis"
                          style={{ "font-weight": selected ? 700 : 500, color: selected ? TEXT : TEXT_MUTED }}
                        >
                          {shortName(row.name, compact() ? 12 : 22)}
                        </Text>
                      </Box>
                    </Show>
                  </>
                );
                }}
              </For>
            </>
          }>
            <Box className="absolute inset-0 flex items-center justify-center">
              <Text className="text-ui-micro text-fin-text-muted">No rotation groups</Text>
            </Box>
          </Show>
        </Box>
      </Box>

      <Show when={rows().length > 0}>
        <Box
          data-testid="rotation-rrg-legend"
          className="flex flex-wrap items-center gap-x-2 gap-y-0.5 px-2 pb-1 sm:hidden"
        >
          <For each={rows()}>
            {(row) => (
              <Box
                data-testid={`rrg-legend-${row.id}`}
                className="inline-flex min-w-0 items-center gap-1"
              >
                <Box
                  className="size-[6px] shrink-0 rounded-full"
                  style={{ "background-color": QUADRANT_COLORS[row.quadrant] ?? TEXT_MUTED }}
                />
                <Text className="text-ui-micro text-fin-text-muted">
                  {shortName(row.name, 12)}
                </Text>
              </Box>
            )}
          </For>
        </Box>
      </Show>

      <Box
        data-testid="rotation-rrg-footer"
        className="flex w-full min-w-0 flex-col gap-y-0.5 px-2 pb-[6px] sm:flex-row sm:flex-wrap sm:items-center sm:justify-between sm:gap-x-2"
      >
        <Text className="shrink-0 whitespace-nowrap text-ui-micro tracking-[0.6px] uppercase text-fin-text-muted">
          RS 1M percentile
        </Text>
        <Box
          data-testid="rotation-rrg-count-legend"
          className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-0.5"
        >
          <For each={["leading", "improving", "weakening", "lagging"] as RotationQuadrant[]}>
            {(key) => (
            <Box
              data-testid={`rotation-rrg-count-${key}`}
              className="inline-flex shrink-0 items-center gap-[3.2px]"
            >
              <Box className="size-[5px] rounded-full shrink-0" style={{ "background-color": QUADRANT_COLORS[key] }} />
              <Text className="text-ui-micro font-bold tracking-[0.3px] text-fin-text-muted">
                {QUADRANT_LABELS[key]}
              </Text>
              <Text className="font-mono text-ui-micro font-semibold text-fin-text-muted tabular-nums">
                {counts()[key]}
              </Text>
            </Box>
            )}
          </For>
        </Box>
      </Box>
    </Box>
  );
}
