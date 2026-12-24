import { createMemo, createSignal, createUniqueId, For, Show } from "solid-js";
import type { JSX } from "solid-js";
import { Box, Button, Chip, Divider, MultiSelect, Select, Switch, Text, TextInput, ToolbarRow, Tooltip, typeSize } from "@/ui";
import { CompactPanel } from "@/components/common/compact";
import { IconX, IconRestore } from "@/ui/icons";
import type {
  PatternDef,
  PatternFilters,
  PatternHitDTO,
  PatternSummary,
} from "@/types/chartPatterns";
import {
  PATTERN_FAMILIES,
  PATTERN_LABELS,
  QUALITY_INFO,
} from "@/config/patternCatalog";
import { FAMILY_LABELS } from "./shared";
import { PatternPresets } from "./PatternPresets";
import { FilterNumber } from "./FilterNumber";
import { PatternImage } from "./PatternImage";
import { ReplayScanControl, type ReplayScanArgs } from "./ReplayScanControl";
import { daysAgoDatetimeLocal, startOfMonthDatetimeLocal } from "./datetime";
import { PATTERN_RAIL_SORT_OPTIONS, headerSortPseudoLabel, isHeaderSortPseudo } from "./patternListSort";
import { DEFAULT_PATTERN_FILTERS } from "@/state/chartPatterns";
import { formatNumberIN } from "@/utils/ui-helpers";
import { cn } from "@/ui/cn";

const FAMILY_ORDER = ["reversal", "continuation", "curve_cup", "candlestick", "harmonic"];
const FORMED_PRESETS = [1, 3, 5, 10, 20, 30, 60];
const BASE_LENGTH_PRESETS = [30, 60, 90, 120, 180];
const CATALOG_PATTERN_COUNT = PATTERN_FAMILIES.reduce(
  (sum, family) => sum + family.patterns.length,
  0,
);

/**
 * Panel-column contract. The grid below uses `@2xl`/`@4xl` container variants
 * (Tailwind 42rem/56rem) and `minmax()` tracks with these same floors. Keeping
 * the numbers here lets the modal size itself from the three-column minimum
 * instead of guessing: a 576px `xl` modal starved the last column to a 29px
 * fragment, hiding Freshness/Structure/52W-gap/Advanced entirely.
 */
export const FILTER_RAIL_MIN_TRACK_PX = [220, 320, 320] as const;
export const FILTER_RAIL_GAP_PX = 8;
export const FILTER_RAIL_TWO_COL_MIN_PX = 672;
export const FILTER_RAIL_THREE_COL_MIN_PX = 896;
const TRACK_WEIGHTS = [0.78, 1.4, 1.2] as const;

/**
 * The panel (filter sheet) reads as four tasks instead of ~20 stacked
 * sections. The nav is sticky inside the dialog's scrollport, so the reader
 * keeps the map while scrolling; every section stays mounted below (no tab
 * unmounts controls or their test ids).
 */
export type FilterSectionId = "patterns" | "signals" | "price-volume" | "dates-sort-replay";

export const FILTER_SECTIONS: ReadonlyArray<{ id: FilterSectionId; label: string }> = [
  { id: "patterns", label: "Patterns" },
  { id: "signals", label: "Signals" },
  { id: "price-volume", label: "Price / Volume" },
  { id: "dates-sort-replay", label: "Dates · Sort · Replay" },
];

/** Shared responsive grid for one panel section group. */
const PANEL_GROUP_GRID_CLASS =
  "grid grid-cols-1 items-start gap-2 @2xl:grid-cols-2 @4xl:grid-cols-[minmax(220px,0.78fr)_minmax(320px,1.4fr)_minmax(320px,1.2fr)]";

export function filterRailColumnCount(containerWidthPx: number): 1 | 2 | 3 {
  if (containerWidthPx >= FILTER_RAIL_THREE_COL_MIN_PX) return 3;
  if (containerWidthPx >= FILTER_RAIL_TWO_COL_MIN_PX) return 2;
  return 1;
}

/** Resulting track widths of the `minmax()` grid at a given container width. */
export function filterRailTrackWidths(containerWidthPx: number): number[] {
  const count = filterRailColumnCount(containerWidthPx);
  const usable = Math.max(0, containerWidthPx - FILTER_RAIL_GAP_PX * (count - 1));
  const weights = TRACK_WEIGHTS.slice(0, count);
  const mins = FILTER_RAIL_MIN_TRACK_PX.slice(0, count);
  const weightSum = weights.reduce((sum, weight) => sum + weight, 0);
  const scaled = weights.map((weight) => (usable * weight) / weightSum);
  const pinned = scaled
    .map((width, index) => (width < mins[index] ? index : -1))
    .filter((index) => index >= 0);
  if (pinned.length === 0) return scaled;
  const leftover = Math.max(0, usable - pinned.reduce((sum, index) => sum + mins[index], 0));
  const leftoverWeight = weights.reduce(
    (sum, weight, index) => (pinned.includes(index) ? sum : sum + weight),
    0,
  );
  return scaled.map((_, index) =>
    pinned.includes(index)
      ? mins[index]
      : leftoverWeight > 0
        ? (leftover * weights[index]) / leftoverWeight
        : 0,
  );
}

export interface PatternFilterRailProps {
  patterns: PatternDef[];
  results: PatternHitDTO[];
  summary?: PatternSummary | null;
  filters: PatternFilters;
  setFilter: (key: string, value: any) => void;
  resetFilters: () => void;
  applyFilters: (filters: Partial<PatternFilters>) => void;
  images?: Record<string, string>;
  layout?: "rail" | "panel";
  onReplayScan?: (args: ReplayScanArgs) => void;
  /** Disables the replay scan control (read-only scopes such as live). */
  replayDisabled?: boolean;
}

function asArray(value: unknown): string[] {
  return Array.isArray(value) ? (value as string[]) : [];
}

function toggle(list: string[], value: string): string[] {
  return list.includes(value) ? list.filter((v) => v !== value) : [...list, value];
}

function Section(props: {
  title: string;
  info?: JSX.Element;
  children: JSX.Element;
}) {
  return (
    <Box className="flex min-w-0 flex-col gap-1">
      <Box className="flex items-center gap-1">
        <Text c="dimmed" className="text-ui-micro font-semibold uppercase tracking-[0.06em]">
          {props.title}
        </Text>
        {props.info}
      </Box>
      {props.children}
    </Box>
  );
}

function InfoTip(props: {
  title: string;
  items: Array<{ label: string; description: string }>;
  testId: string;
}) {
  // The description is always in the document (not only while the tooltip is
  // open), so the button's aria-describedby never points at a missing node.
  const descriptionId = createUniqueId();
  return (
    <>
      <Tooltip
        position="top"
        multiline
        withArrow
        label={
          <Box className="flex max-w-[260px] flex-col gap-1">
            <Text size="xs" fw={700}>
              {props.title}
            </Text>
            <For each={props.items}>
              {(item) => (
                <Text size="xs">
                  <strong>{item.label}</strong>: {item.description}
                </Text>
              )}
            </For>
          </Box>
        }
      >
        {/* A real button: keyboard users reach the (i) with Tab and the
            Tooltip opens on focus, which a non-focusable Text never did. */}
        <button
          type="button"
          aria-label={`About ${props.title}`}
          aria-describedby={descriptionId}
          data-testid={props.testId}
          className="inline-flex size-4 shrink-0 cursor-help items-center justify-center rounded-sm text-xs text-fin-text-muted transition-colors hover:bg-fin-surface-alt hover:text-fin-text focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-fin-text"
          style={{ "user-select": "none", "line-height": 1 }}
        >
          ⓘ
        </button>
      </Tooltip>
      <span id={descriptionId} class="sr-only">
        {props.title}:{" "}
        {props.items.map((item) => `${item.label}: ${item.description}`).join(" ")}
      </span>
    </>
  );
}

function infoItems(
  info: Record<string, { label: string; description: string }>,
): Array<{ label: string; description: string }> {
  return Object.values(info).map((entry) => ({ label: entry.label, description: entry.description }));
}

export function PatternFilterRail(props: PatternFilterRailProps) {
  const panel = () => (props.layout ?? "rail") === "panel";
  const [patternQuery, setPatternQuery] = createSignal("");
  const [activeSection, setActiveSection] = createSignal<FilterSectionId>("patterns");
  const sectionRefs = new Map<FilterSectionId, HTMLElement>();
  const jumpToSection = (id: FilterSectionId) => {
    setActiveSection(id);
    // Optional call: the DOM in tests has no layout engine and may not
    // implement scrollIntoView; jumping must never break the click.
    sectionRefs.get(id)?.scrollIntoView?.({ block: "start", behavior: "smooth" });
  };
  const filterSection = (sectionProps: {
    id: FilterSectionId;
    title: string;
    children: JSX.Element;
  }) => (
    <section
      id={`patterns-filter-section-${sectionProps.id}`}
      ref={(el: HTMLElement) => sectionRefs.set(sectionProps.id, el)}
      data-testid={`patterns-filter-group-${sectionProps.id}`}
      aria-labelledby={`patterns-filter-section-${sectionProps.id}-label`}
      className="flex min-w-0 scroll-mt-10 flex-col gap-2 border-b border-fin-border pb-3 last:border-b-0 last:pb-0"
    >
      <Text
        id={`patterns-filter-section-${sectionProps.id}-label`}
        component="h3"
        size="xs"
        fw={700}
        c="primary"
        className="text-ui-micro uppercase tracking-[0.08em]"
      >
        {sectionProps.title}
      </Text>
      {sectionProps.children}
    </section>
  );
  // A user who arrives with advanced filters already applied must see them,
  // not a collapsed section that silently hides the active constraints.
  const advancedActive = () =>
    props.filters.min_confidence != null ||
    props.filters.min_breakout_score != null ||
    props.filters.min_rel_volume != null ||
    props.filters.min_volume_m != null ||
    (props.filters.min_avg_volume_10d != null &&
      props.filters.min_avg_volume_10d !== DEFAULT_PATTERN_FILTERS.min_avg_volume_10d);
  const [advancedOpen, setAdvancedOpen] = createSignal(advancedActive());
  const [hideZero, setHideZero] = createSignal(false);
  // One pass over the props.results feeds both family and pattern counters; the old
  // code re-scanned `props.results` once per family on every render.
  const counts = createMemo(() => {
    const familyMap = new Map<string, number>();
    const patternMap = new Map<string, number>();
    for (const result of props.results) {
      familyMap.set(result.family, (familyMap.get(result.family) ?? 0) + 1);
      patternMap.set(result.pattern_id, (patternMap.get(result.pattern_id) ?? 0) + 1);
    }
    return { familyCounts: familyMap, patternCounts: patternMap };
  });

  // With neither a summary nor any loaded results the counts are unknown
  // (first load / failed load) — showing "(0)" would claim a real zero.
  const countsUnknown = () => props.summary == null && props.results.length === 0;
  const formatCount = (count: number | null): string =>
    count == null ? "(—)" : `(${formatNumberIN(count)})`;
  const families = createMemo(() => {
    const order = Array.from(new Set([...FAMILY_ORDER, ...props.patterns.map((p) => p.family)]));
    return order.map((id) => ({
      id,
      label: FAMILY_LABELS[id] ?? id,
      count: countsUnknown()
        ? null
        : (props.summary?.family_counts?.[id] ?? counts().familyCounts.get(id) ?? 0),
    }));
  });

  const selectedFamilies = () => asArray(props.filters.family);
  const selectedPatterns = () => asArray(props.filters.pattern_id);
  const selectedDirections = () => asArray(props.filters.direction);
  const selectedStatuses = () => asArray(props.filters.status);
  const selectedSetupStates = () => asArray(props.filters.display_statuses);
  const formedWithin = () => props.filters.formed_within_bars ?? null;
  const minBaseDays = () => props.filters.min_base_days ?? null;
  const sort = () => props.filters.sort ?? "confidence";

  const patternCountFor = (patternId: string): number | null =>
    countsUnknown()
      ? null
      : (props.summary?.pattern_counts?.[patternId] ?? counts().patternCounts.get(patternId) ?? 0);

  // The gallery only depends on the query, the zero filter and the counters —
  // not on unrelated filter changes or typing in other inputs.
  const query = createMemo(() => patternQuery().trim().toLowerCase());
  const gallery = createMemo(() =>
    PATTERN_FAMILIES.map((family) => ({
      family,
      visible: family.patterns.filter((pattern) => {
        if (hideZero() && patternCountFor(pattern.id) === 0) return false;
        if (!query()) return true;
        const label = PATTERN_LABELS[pattern.id] ?? pattern.name;
        return label.toLowerCase().includes(query());
      }),
    })).filter((group) => group.visible.length > 0),
  );
  const visiblePatternCount = createMemo(() =>
    gallery().reduce((sum, group) => sum + group.visible.length, 0),
  );
  // Mirrors the applied-filter chips so the sticky section nav can surface
  // where a busy draft is hiding constraints without unmounting any control.
  const sectionActiveCount = (id: FilterSectionId): number => {
    const f = props.filters;
    switch (id) {
      case "patterns":
        return asArray(f.family).length + asArray(f.pattern_id).length + (f.sequence ? 1 : 0);
      case "signals":
        return (
          asArray(f.direction).length +
          asArray(f.status).length +
          asArray(f.display_statuses).length +
          (f.quality ? 1 : 0) +
          (f.formed_within_bars != null ? 1 : 0)
        );
      case "price-volume":
        return (
          (f.min_base_days != null ? 1 : 0) +
          (f.max_range_pct != null ? 1 : 0) +
          (f.max_52w_gap != null ? 1 : 0) +
          (f.min_range_pos != null ? 1 : 0) +
          (f.min_confidence != null ? 1 : 0) +
          (f.min_breakout_score != null ? 1 : 0) +
          (f.min_rel_volume != null ? 1 : 0) +
          (f.min_volume_m != null ? 1 : 0) +
          (f.min_avg_volume_10d != null &&
          f.min_avg_volume_10d !== DEFAULT_PATTERN_FILTERS.min_avg_volume_10d
            ? 1
            : 0) +
          (f.volume_confirmed != null ? 1 : 0)
        );
      case "dates-sort-replay":
        return (
          (f.from_date ? 1 : 0) +
          (f.to_date ? 1 : 0) +
          (f.sort && f.sort !== "confidence" ? 1 : 0) +
          ((f.history ?? 1) !== 1 ? 1 : 0)
        );
    }
  };

  const presetsSection = (
    <Section title="Presets">
      <PatternPresets filters={props.filters} applyFilters={props.applyFilters} />
    </Section>
  );

  const familySection = (
    <Section title="Pattern family">
      <Box
        data-testid="patterns-family-select"
        title={
          selectedFamilies().length
            ? selectedFamilies()
                .map((id) => families().find((f) => f.id === id)?.label ?? id)
                .join(", ")
            : undefined
        }
      >
        <MultiSelect
          data={families().map((f) => ({
            value: f.id,
            label: f.count == null ? f.label : `${f.label} (${formatNumberIN(f.count)})`,
          }))}
          value={selectedFamilies()}
          onChange={(vals) => props.setFilter("family", vals)}
          aria-label="Pattern family"
          size="xs"
          placeholder={
            selectedFamilies().length ? `${formatNumberIN(selectedFamilies().length)} selected` : "Any family"
          }
          clearable
          hideTags
        />
      </Box>
    </Section>
  );

  const PatternTile = (tileProps: { patternId: string; label: string; count: number | null }) => {
    const selected = () => selectedPatterns().includes(tileProps.patternId);
    const togglePattern = () =>
      props.setFilter("pattern_id", toggle(selectedPatterns(), tileProps.patternId));
    return (
      <button
        type="button"
        aria-pressed={selected()}
        title={tileProps.label}
        onClick={togglePattern}
        data-testid={`patterns-filter-pattern-${tileProps.patternId}`}
        className={cn(
          "flex w-auto max-w-full flex-none cursor-pointer items-center gap-[3px] rounded-fin border px-1 py-[2px] transition-[border-color,background-color] duration-[120ms]",
          "focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-fin-text",
          selected()
            ? "border-fin-primary bg-fin-primary/12"
            : "border-fin-border bg-transparent hover:border-fin-primary hover:bg-fin-surface-alt",
        )}
      >
        <Box
          aria-hidden="true"
          className="h-[14px] w-6 shrink-0 overflow-hidden rounded-sm"
        >
          <PatternImage
            patternId={tileProps.patternId}
            images={props.images ?? {}}
            height={14}
            showPlaceholderLabel={false}
          />
        </Box>
        <Box className="flex min-w-0 flex-1 items-baseline">
          <Text
            size="xs"
            fw={selected() ? 700 : 500}
            className="min-w-0 leading-[1.2]"
          >
            {tileProps.label}
          </Text>
          <Text
            size="xs"
            c={(tileProps.count ?? 0) > 0 ? "text.secondary" : "dimmed"}
            style={{ "font-variant-numeric": "tabular-nums", "white-space": "nowrap", "padding-left": "3px" }}
          >
            {` ${formatCount(tileProps.count)}`}
          </Text>
        </Box>
      </button>
    );
  };

  const patternsSection = (
    <Section title="Patterns">
      <Box className="flex flex-col gap-2">
        <ToolbarRow gap={6}>
          <Box className="min-w-0 flex-1">
            <TextInput
              value={patternQuery()}
              onChange={(value) => setPatternQuery(String(value ?? ""))}
              placeholder="Find a pattern…"
              aria-label="Find a pattern"
              size="xs"
              data-testid="patterns-filter-search"
              style={{ width: "100%" }}
              rightSection={
                patternQuery() ? (
                  <button
                    type="button"
                    aria-label="Clear pattern search"
                    onClick={() => setPatternQuery("")}
                    data-testid="patterns-filter-search-clear"
                    className="inline-flex size-4 items-center justify-center rounded-sm text-fin-text-muted transition-colors hover:bg-fin-surface-alt hover:text-fin-text focus-visible:outline-2 focus-visible:outline-fin-text"
                  >
                    <IconX size={12} stroke={2.5} />
                  </button>
                ) : undefined
              }
            />
          </Box>
          <Switch
            label="Hide 0"
            size="xs"
            checked={hideZero()}
            onChange={(checked) => setHideZero(checked)}
            data-testid="patterns-filter-hide-zero"
          />
        </ToolbarRow>
        <Show when={query()}>
          <Text
            size="xs"
            c="dimmed"
            data-testid="patterns-filter-search-count"
            aria-live="polite"
          >
            {`${formatNumberIN(visiblePatternCount())} of ${formatNumberIN(CATALOG_PATTERN_COUNT)} patterns`}
          </Text>
        </Show>
        <Show when={selectedPatterns().length >= 2}>
          <Switch
            label="Match in order (sequence)"
            size="xs"
            checked={Boolean(props.filters.sequence)}
            onChange={(checked) => props.setFilter("sequence", checked)}
            data-testid="patterns-filter-sequence"
          />
        </Show>
        <Show when={props.filters.sequence && selectedPatterns().length >= 2}>
          <Box className="flex flex-col gap-1">
            <ToolbarRow gap={6} wrap>
              <Text size="xs" c="dimmed">Max gap</Text>
              <Select
                data={[
                  { value: "5", label: "5d" },
                  { value: "10", label: "10d" },
                  { value: "20", label: "20d" },
                  { value: "40", label: "40d" },
                  { value: "any", label: "Any" },
                ]}
                value={props.filters.sequence_gap_days == null ? "any" : String(props.filters.sequence_gap_days)}
                onChange={(v) => props.setFilter("sequence_gap_days", v === "any" ? null : Number(v))}
                aria-label="Max gap"
                size="xs"
                data-testid="patterns-filter-sequence-gap"
              />
              <Text size="xs" c="dimmed">Last step ≤</Text>
              <Select
                data={[
                  { value: "1", label: "1 bar" },
                  { value: "3", label: "3 bars" },
                  { value: "5", label: "5 bars" },
                  { value: "10", label: "10 bars" },
                  { value: "any", label: "Any" },
                ]}
                value={props.filters.sequence_max_bars == null ? "any" : String(props.filters.sequence_max_bars)}
                onChange={(v) => props.setFilter("sequence_max_bars", v === "any" ? null : Number(v))}
                aria-label="Last step ≤"
                size="xs"
                data-testid="patterns-filter-sequence-bars"
              />
            </ToolbarRow>
            <ToolbarRow gap={4}>
              <Text size="xs" c="dimmed">Earlier steps</Text>
              <For each={["confirmed", "forming"]}>
                {(status) => {
                  const active = () => (props.filters.sequence_step_status ?? []).includes(status);
                  return (
                    <Chip
                      size="xs"
                      variant="light"
                      checked={active()}
                      onChange={() => {
                        const current = props.filters.sequence_step_status ?? [];
                        props.setFilter(
                          "sequence_step_status",
                          active() ? current.filter((x) => x !== status) : [...current, status],
                        );
                      }}
                      data-testid={`patterns-filter-sequence-status-${status}`}
                    >
                      {status === "confirmed" ? "Confirmed" : "Forming"}
                    </Chip>
                  );
                }}
              </For>
            </ToolbarRow>
          </Box>
        </Show>
        <Show when={selectedPatterns().length > 0}>
          <ToolbarRow gap={4}>
            <Text size="xs" c="dimmed">
              {`${formatNumberIN(selectedPatterns().length)} selected`}
            </Text>
            <Tooltip label="Clear selected patterns">
              <button
                type="button"
                aria-label="Clear patterns"
                onClick={() => props.setFilter("pattern_id", [])}
                data-testid="patterns-filter-pattern-clear"
                className="inline-flex size-5 items-center justify-center rounded text-fin-text-muted transition-colors hover:bg-fin-surface-alt hover:text-fin-text"
              >
                <IconX size={14} />
              </button>
            </Tooltip>
          </ToolbarRow>
        </Show>
        <Box
          className="flex max-h-[340px] flex-col gap-1 overflow-y-auto pr-1"
        >
        <For each={gallery()}>
          {({ family, visible }) => (
            <Box
              className="flex flex-col gap-0.5"
              data-testid={`patterns-filter-family-group-${family.id}`}
            >
              <Text size="xs" c="dimmed" fw={600} style={{ "font-size": `${typeSize("micro")}px` }}>
                {family.label}
              </Text>
              <Box
                className="flex flex-wrap gap-0.5"
              >
                <For each={visible}>
                  {(pattern) => (
                    <PatternTile
                      patternId={pattern.id}
                      label={PATTERN_LABELS[pattern.id] ?? pattern.name}
                      count={patternCountFor(pattern.id)}
                    />
                  )}
                </For>
              </Box>
            </Box>
          )}
        </For>
        <Show when={visiblePatternCount() === 0}>
          <Box
            data-testid="patterns-filter-empty"
            role="status"
            className="flex flex-col items-start gap-1 rounded-fin border border-dashed border-fin-border px-2 py-2"
          >
            <Text size="xs" c="dimmed">
              {query()
                ? `No patterns match "${patternQuery().trim()}"${hideZero() ? " with results" : ""}.`
                : "No patterns have results yet."}
            </Text>
            <ToolbarRow gap={4}>
              <Show when={patternQuery().trim()}>
                <Button
                  size="xs"
                  variant="subtle"
                  onClick={() => setPatternQuery("")}
                  data-testid="patterns-filter-search-clear-empty"
                >
                  Clear search
                </Button>
              </Show>
              <Show when={hideZero()}>
                <Button
                  size="xs"
                  variant="subtle"
                  onClick={() => setHideZero(false)}
                  data-testid="patterns-filter-hide-zero-clear"
                >
                  Show all
                </Button>
              </Show>
            </ToolbarRow>
          </Box>
        </Show>
        </Box>
      </Box>
    </Section>
  );

  const directionSection = (
    <Section title="Direction">
      <Box data-testid="patterns-direction-select">
        <MultiSelect
          data={[
            { value: "bullish", label: "Bullish" },
            { value: "bearish", label: "Bearish" },
          ]}
          value={selectedDirections()}
          onChange={(vals) => props.setFilter("direction", vals)}
          aria-label="Direction"
          size="xs"
          placeholder={
            selectedDirections().length === 1
              ? (selectedDirections()[0] === "bullish"
                  ? "Bullish"
                  : selectedDirections()[0] === "bearish"
                    ? "Bearish"
                    : selectedDirections()[0])
              : selectedDirections().length
                ? `${formatNumberIN(selectedDirections().length)} selected`
                : "Any direction"
          }
          clearable
          hideTags
        />
      </Box>
    </Section>
  );

  const statusSection = (
    <Section title="Status">
      <Box data-testid="patterns-status-select">
        <MultiSelect
          data={["forming", "confirmed", "failed", "marginal"].map((status) => ({
            value: status,
            label: status.charAt(0).toUpperCase() + status.slice(1),
          }))}
          value={selectedStatuses()}
          onChange={(vals) => props.setFilter("status", vals)}
          aria-label="Status"
          size="xs"
          placeholder={
            selectedStatuses().length ? `${formatNumberIN(selectedStatuses().length)} selected` : "Any status"
          }
          clearable
          hideTags
        />
      </Box>
    </Section>
  );

  const setupStateSection = (
    <Section
      title="Setup state"
      info={
        <InfoTip
          title="Setup state"
          items={[
            {
              label: "Consolidation bases only",
              description:
                "FORMED · WAITING inside the box, BREAKOUT just above trigger, EXTENDED >5% above, INVALID below the box.",
            },
          ]}
          testId="patterns-setup-state-info"
        />
      }
    >
      <Box data-testid="patterns-setup-state-select">
        <MultiSelect
          data={["armed", "breakout", "extended", "invalid"].map((state) => ({
            value: state,
            label: state.charAt(0).toUpperCase() + state.slice(1),
          }))}
          value={selectedSetupStates()}
          onChange={(vals) => props.setFilter("display_statuses", vals)}
          aria-label="Setup state"
          size="xs"
          placeholder={
            selectedSetupStates().length
              ? `${formatNumberIN(selectedSetupStates().length)} selected`
              : "Any setup state"
          }
          clearable
          hideTags
        />
      </Box>
    </Section>
  );

  const qualitySection = (
    <Section
      title="Shape quality"
      info={
        <InfoTip
          title="Shape quality"
          items={infoItems(QUALITY_INFO)}
          testId="patterns-quality-info"
        />
      }
    >
      <Select
        data={[
          { value: "any", label: "Any" },
          { value: "fair", label: "Fair+" },
          { value: "strong", label: "Strong+" },
          { value: "textbook", label: "Textbook" },
        ]}
        value={props.filters.quality ?? "any"}
        onChange={(v) => props.setFilter("quality", v && v !== "any" ? v : null)}
        aria-label="Shape quality"
        size="xs"
        data-testid="patterns-quality-select"
      />
    </Section>
  );

  const formedSection = (
    <Section title="Formed within (bars)">
      <Box data-testid="patterns-filter-formed-within">
        <Select
          data={[
            { value: "any", label: "Any" },
            ...FORMED_PRESETS.map((n) => ({ value: String(n), label: String(n) })),
          ]}
          value={formedWithin() == null ? "any" : String(formedWithin())}
          onChange={(v) => props.setFilter("formed_within_bars", v === "any" ? null : Number(v))}
          aria-label="Formed within (bars)"
          size="xs"
          data-testid="patterns-filter-formed-within-select"
        />
      </Box>
    </Section>
  );

  const dateSection = (
    <Section title="Formed between">
      <Box className="flex flex-col gap-2">
        <Box className="flex flex-col gap-1">
          <Text size="xs" c="dimmed">
            From
          </Text>
          <TextInput
            type="datetime-local"
            value={props.filters.from_date ?? ""}
            onChange={(v) => props.setFilter("from_date", v ? String(v) : null)}
            aria-label="From date"
            size="xs"
            rightSection={
              props.filters.from_date ? (
                <button
                  type="button"
                  aria-label="Clear from date"
                  onClick={() => props.setFilter("from_date", null)}
                  data-testid="patterns-filter-from-date-clear"
                  className="inline-flex size-4 items-center justify-center rounded-sm text-fin-text-muted transition-colors hover:bg-fin-surface-alt hover:text-fin-text"
                >
                  <IconX size={12} stroke={2.5} />
                </button>
              ) : undefined
            }
            data-testid="patterns-filter-from-date"
          />
        </Box>
        <Box className="flex flex-col gap-1">
          <Text size="xs" c="dimmed">
            To
          </Text>
          <TextInput
            type="datetime-local"
            value={props.filters.to_date ?? ""}
            onChange={(v) => props.setFilter("to_date", v ? String(v) : null)}
            aria-label="To date"
            size="xs"
            rightSection={
              props.filters.to_date ? (
                <button
                  type="button"
                  aria-label="Clear to date"
                  onClick={() => props.setFilter("to_date", null)}
                  data-testid="patterns-filter-to-date-clear"
                  className="inline-flex size-4 items-center justify-center rounded-sm text-fin-text-muted transition-colors hover:bg-fin-surface-alt hover:text-fin-text"
                >
                  <IconX size={12} stroke={2.5} />
                </button>
              ) : undefined
            }
            data-testid="patterns-filter-to-date"
          />
        </Box>
        <Box className="flex flex-wrap gap-1">
          <Chip
            size="xs"
            variant="light"
            checked={props.filters.from_date === daysAgoDatetimeLocal(30)}
            onChange={() => props.setFilter("from_date", daysAgoDatetimeLocal(30))}
            data-testid="patterns-filter-date-last-30d"
          >
            Last 30 days
          </Chip>
          <Chip
            size="xs"
            variant="light"
            checked={props.filters.from_date === startOfMonthDatetimeLocal()}
            onChange={() => props.setFilter("from_date", startOfMonthDatetimeLocal())}
            data-testid="patterns-filter-date-this-month"
          >
            This month
          </Chip>
        </Box>
      </Box>
    </Section>
  );

  const replaySection = props.onReplayScan ? (
    <Section title="Replay scan">
      <ReplayScanControl onReplayScan={props.onReplayScan} disabled={props.replayDisabled ?? false} />
    </Section>
  ) : null;

  // A `__header__:` pseudo value (Filters modal only, seeded from the live
  // table sort — see `sortOptionForSorting`) has no rail option of its own;
  // surface it honestly as a table-only choice instead of falling blank.
  const sortOptions = () =>
    isHeaderSortPseudo(sort())
      ? [...PATTERN_RAIL_SORT_OPTIONS, { value: sort(), label: headerSortPseudoLabel(sort()) }]
      : PATTERN_RAIL_SORT_OPTIONS;

  const sortSection = (
    <Section title="Sort">
      <Box data-testid="patterns-filter-sort">
        <Select
          data={sortOptions()}
          value={sort()}
          onChange={(v) => props.setFilter("sort", v)}
          aria-label="Sort"
          size="xs"
          data-testid="patterns-filter-sort-select"
        />
      </Box>
    </Section>
  );

  const historySection = (
    <Section
      title="Patterns per symbol"
      info={
        <InfoTip
          title="Patterns per symbol"
          items={[
            { label: "1", description: "Latest pattern only — the compact view." },
            { label: "3 / 5", description: "Show the last few patterns for each symbol." },
            {
              label: "Overlap",
              description:
                "The same pattern re-detected is collapsed to its newest instance; different patterns are kept even when their spans overlap.",
            },
          ]}
          testId="patterns-history-info"
        />
      }
    >
      <ToolbarRow gap={4} data-testid="patterns-filter-history">
        <For each={[1, 3, 5]}>
          {(n) => (
            <Chip
              size="xs"
              variant="light"
              checked={(props.filters.history ?? 1) === n}
              onChange={() => props.setFilter("history", n)}
              data-testid={`patterns-filter-history-${n}`}
            >
              {n}
            </Chip>
          )}
        </For>
      </ToolbarRow>
    </Section>
  );

  const baseSection = (
    <Section title="Base length (days)">
      <Box data-testid="patterns-filter-min-base">
        <Select
          data={[
            { value: "any", label: "Any" },
            ...BASE_LENGTH_PRESETS.map((n) => ({ value: String(n), label: String(n) })),
          ]}
          value={minBaseDays() == null ? "any" : String(minBaseDays())}
          onChange={(v) => props.setFilter("min_base_days", v === "any" ? null : Number(v))}
          aria-label="Base length (days)"
          size="xs"
          data-testid="patterns-filter-min-base-select"
        />
      </Box>
    </Section>
  );

  const rangeSection = (
    <Section
      title="Range ≤ %"
      info={
        <InfoTip
          title="Range ≤ %"
          items={[
            {
              label: "Bases only",
              description:
                "Applies to consolidation-base patterns (range width as % of price); non-base patterns have no range.",
            },
          ]}
          testId="patterns-range-info"
        />
      }
    >
      <FilterNumber
        value={props.filters.max_range_pct}
        onChange={(v) => props.setFilter("max_range_pct", v)}
        min={0}
        step={1}
        aria-label="Range ≤ %"
        testId="patterns-filter-max-range"
      />
    </Section>
  );

  const gap52Section = (
    <Section title="52W gap ≤ %">
      <FilterNumber
        value={props.filters.max_52w_gap}
        onChange={(v) => props.setFilter("max_52w_gap", v)}
        min={0}
        max={25}
        step={0.5}
        aria-label="52W gap ≤ %"
        testId="patterns-filter-max-52w-gap"
      />
    </Section>
  );

  const rangePosSection = (
    <Section title="Range pos ≥ %">
      <FilterNumber
        value={props.filters.min_range_pos}
        onChange={(v) => props.setFilter("min_range_pos", v)}
        min={0}
        max={100}
        step={5}
        aria-label="Range pos ≥ %"
        testId="patterns-filter-min-range-pos"
      />
    </Section>
  );

  // Result-level floors: pattern-fit confidence stays client-only; breakout
  // conviction is sent to the API (the store selector mirrors it for instant UX).
  const scoreSection = (
    <Section title="Score ≥">
      <FilterNumber
        value={props.filters.min_confidence}
        onChange={(v) => props.setFilter("min_confidence", v)}
        min={0}
        max={100}
        step={5}
        aria-label="Score ≥"
        testId="patterns-filter-min-confidence"
      />
    </Section>
  );

  const breakoutSection = (
    <Section
      title="Breakout ≥"
      info={
        <InfoTip
          title="Breakout score"
          items={[
            {
              label: "Bases score higher",
              description:
                "Weighted conviction: range position 45%, confidence 25%, status 20%, direction 10%. Non-base patterns score lower because range position is 0.",
            },
          ]}
          testId="patterns-breakout-info"
        />
      }
    >
      <FilterNumber
        value={props.filters.min_breakout_score}
        onChange={(v) => props.setFilter("min_breakout_score", v)}
        min={0}
        max={100}
        step={5}
        aria-label="Breakout ≥"
        testId="patterns-filter-min-breakout"
      />
    </Section>
  );

  // Scan-time volume pre-filters: the scan pre-filters the universe via
  // TradingView before fetching candles (unlike the result-level filters).
  const relVolumeField = (
    <Section title="Rel vol ≥">
      <FilterNumber
        value={props.filters.min_rel_volume}
        onChange={(v) => props.setFilter("min_rel_volume", v)}
        min={0}
        max={10}
        step={0.5}
        aria-label="Rel vol ≥"
        testId="patterns-filter-min-rel-volume"
      />
    </Section>
  );

  const volumeMField = (
    <Section title="Volume ≥ M">
      <FilterNumber
        value={props.filters.min_volume_m}
        onChange={(v) => props.setFilter("min_volume_m", v)}
        min={0}
        max={500}
        step={5}
        aria-label="Volume ≥ M"
        testId="patterns-filter-min-volume-m"
      />
    </Section>
  );

  const avgVolume10dField = (
    <Section title="10d avg vol ≥ K">
      <FilterNumber
        value={props.filters.min_avg_volume_10d}
        onChange={(v) => props.setFilter("min_avg_volume_10d", v)}
        min={0}
        max={500000}
        step={50}
        aria-label="10d avg vol ≥ K"
        testId="patterns-filter-min-avg-volume-10d"
      />
    </Section>
  );

  const volumeSection = (
    <Box className="flex items-center justify-between gap-2">
      <Switch
        label="Volume confirmed"
        size="xs"
        checked={Boolean(props.filters.volume_confirmed)}
        onChange={(checked) => props.setFilter("volume_confirmed", checked ? true : null)}
        data-testid="patterns-volume-confirmed"
      />
      <Show when={!panel()}>
        <Tooltip label="Reset all filters">
          <button
            type="button"
            aria-label="Reset filters"
            onClick={props.resetFilters}
            data-testid="patterns-reset"
            className="inline-flex size-6 items-center justify-center rounded border border-fin-border bg-transparent text-fin-text-muted transition-colors hover:bg-fin-surface-alt hover:text-fin-text"
          >
            <IconRestore size={14} />
          </button>
        </Tooltip>
      </Show>
    </Box>
  );

  const railContent = (
    <>
      <Box className="flex min-w-0 flex-col gap-1">
        {presetsSection}
        {familySection}
        {patternsSection}
      </Box>
      <Divider />
      <Box className="flex min-w-0 flex-col gap-1">
        {directionSection}
        {statusSection}
        {setupStateSection}
        {qualitySection}
      </Box>
      <Divider />
      <Box className="flex min-w-0 flex-col gap-1">
        {formedSection}
        {dateSection}
        {sortSection}
        {historySection}
        {baseSection}
        {rangeSection}
        {gap52Section}
        {rangePosSection}
        {scoreSection}
        {breakoutSection}
        <Section title="Volume scan">
          <Box className="grid grid-cols-3 gap-2">
            {relVolumeField}
            {volumeMField}
            {avgVolume10dField}
          </Box>
        </Section>
        {replaySection}
        {volumeSection}
      </Box>
    </>
  );

  if (panel()) {
    return (
      <CompactPanel flush testId="patterns-filter-rail">
        <Box className="@container min-w-0">
          <Box
            component="nav"
            aria-label="Filter sections"
            data-testid="patterns-filter-section-nav"
            className="sticky top-0 z-20 -mx-2 -mt-2 mb-2 flex h-8 items-center gap-1 overflow-x-auto overflow-y-hidden whitespace-nowrap border-b border-fin-border bg-fin-surface px-2"
          >
            <For each={FILTER_SECTIONS}>
              {(section) => {
                const activeCount = () => sectionActiveCount(section.id);
                return (
                  <button
                    type="button"
                    onClick={() => jumpToSection(section.id)}
                    aria-current={activeSection() === section.id ? "location" : undefined}
                    data-testid={`patterns-filter-section-${section.id}`}
                    className={cn(
                      "inline-flex h-6 shrink-0 items-center gap-1 rounded-fin px-2 text-ui-micro font-semibold uppercase tracking-[0.06em] transition-colors",
                      "focus-visible:outline focus-visible:outline-1 focus-visible:outline-fin-text",
                      activeSection() === section.id
                        ? "bg-fin-primary/15 text-[var(--ui-badge-primary-text)]"
                        : "text-fin-text-muted hover:bg-fin-surface-alt hover:text-fin-text",
                    )}
                  >
                    {section.label}
                    <Show when={activeCount() > 0}>
                      <span
                        data-testid={`patterns-filter-section-count-${section.id}`}
                        className="inline-flex min-w-4 items-center justify-center rounded-fin bg-fin-primary/15 px-1 text-ui-micro leading-4 text-[var(--ui-badge-primary-text)]"
                      >
                        {formatNumberIN(activeCount())}
                      </span>
                    </Show>
                  </button>
                );
              }}
            </For>
          </Box>
          <Box
            data-testid="patterns-filter-rail-grid"
            className="flex min-w-0 flex-col gap-3"
          >
            {filterSection({
              id: "patterns",
              title: "Patterns",
              children: (
                <Box className={PANEL_GROUP_GRID_CLASS}>
                  {presetsSection}
                  {familySection}
                  {patternsSection}
                </Box>
              ),
            })}
            {filterSection({
              id: "signals",
              title: "Signals",
              children: (
                <Box className={PANEL_GROUP_GRID_CLASS}>
                  {directionSection}
                  {statusSection}
                  {setupStateSection}
                  {qualitySection}
                  {formedSection}
                </Box>
              ),
            })}
            {filterSection({
              id: "price-volume",
              title: "Price / Volume",
              children: (
                <Box className="flex min-w-0 flex-col gap-2">
                  <Box className={PANEL_GROUP_GRID_CLASS}>
                    {baseSection}
                    {rangeSection}
                    {gap52Section}
                    {rangePosSection}
                  </Box>
                  <button
                    type="button"
                    onClick={() => setAdvancedOpen((open) => !open)}
                    aria-expanded={advancedOpen()}
                    aria-controls="patterns-advanced-section"
                    data-testid="patterns-filter-advanced"
                    className="inline-flex h-6 items-center self-start rounded-fin border border-fin-border bg-transparent px-2 text-xs text-fin-text-muted transition-colors hover:bg-fin-surface-alt"
                  >
                    {advancedOpen() ? "Advanced ▾" : advancedActive() ? "Advanced •" : "Advanced ▸"}
                  </button>
                  <Box
                    id="patterns-advanced-section"
                    className={advancedOpen() ? "flex flex-col gap-2" : "hidden"}
                  >
                    <Box className={PANEL_GROUP_GRID_CLASS}>
                      <Section title="Scores">
                        <Box className="grid grid-cols-2 gap-1">
                          {scoreSection}
                          {breakoutSection}
                        </Box>
                        {volumeSection}
                      </Section>
                      <Section title="Volume scan">
                        <Box className="grid grid-cols-[repeat(auto-fit,minmax(80px,1fr))] gap-1">
                          {relVolumeField}
                          {volumeMField}
                          {avgVolume10dField}
                        </Box>
                      </Section>
                    </Box>
                  </Box>
                </Box>
              ),
            })}
            {filterSection({
              id: "dates-sort-replay",
              title: "Dates · Sort · Replay",
              children: (
                <Box className={PANEL_GROUP_GRID_CLASS}>
                  {dateSection}
                  {sortSection}
                  {historySection}
                  {replaySection}
                </Box>
              ),
            })}
          </Box>
        </Box>
      </CompactPanel>
    );
  }

  return (
    <CompactPanel flush testId="patterns-filter-rail">
      {railContent}
    </CompactPanel>
  );
}
