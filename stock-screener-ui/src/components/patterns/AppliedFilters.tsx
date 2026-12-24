import { createMemo, createSignal, For, Show } from "solid-js";
import { Box, Button, Text, ToolbarRow } from "@/ui";
import { FilterStatusRow } from "@/components/common/FilterStatusRow";
import { PATTERN_CHIP_BG } from "@/ui/palette";
import { IconX } from "@/ui/icons";
import { DEFAULT_PATTERN_FILTERS } from "@/state/chartPatterns";
import type { PatternDef, PatternFilters } from "@/types/chartPatterns";
import { formatNumberIN } from "@/utils/ui-helpers";
import { formatIstDateStamp } from "./datetime";
import { FAMILY_LABELS } from "./shared";

/** Chip values are display-only: group integers Indian-style, keep decimals verbatim (never round a typed filter value). */
function chipNumber(value: number): string {
  return Number.isInteger(value) ? formatNumberIN(value) : String(value);
}

export interface AppliedFilterChip {
  /** Stable identity for React keys / testids. */
  id: string;
  group: string;
  label: string;
  key: keyof PatternFilters;
  nextValue: PatternFilters[keyof PatternFilters];
}

function titleCase(value: string): string {
  return value.replace(/_/g, " ").replace(/\b\w/g, (c) => c.toUpperCase());
}

/**
 * Group headings are shown only when a group holds several chips ("Families",
 * "Statuses"). A blanket `+ "s"` produced "Familys"/"Statuss", so irregular and
 * sibilant endings go through this map; unknown groups keep the plain suffix.
 */
const GROUP_PLURALS: Record<string, string> = {
  Family: "Families",
  Status: "Statuses",
  Quality: "Qualities",
  Search: "Searches",
  Base: "Bases",
  Range: "Ranges",
  Score: "Scores",
  Breakout: "Breakouts",
  Volume: "Volumes",
  Sequence: "Sequences",
  Symbol: "Symbols",
  Direction: "Directions",
  Pattern: "Patterns",
  Setup: "Setups",
  Date: "Dates",
  History: "History",
  Sort: "Sort",
  Formed: "Formed",
  "52W": "52W",
  "R:R": "R:R",
};

export function pluralGroupLabel(group: string): string {
  return GROUP_PLURALS[group] ?? `${group}s`;
}

export function buildAppliedFilterChips(
  filters: PatternFilters,
  patterns: PatternDef[] = [],
): AppliedFilterChip[] {
  const chips: AppliedFilterChip[] = [];
  const nameOf = (id: string) =>
    patterns.find((p) => p.pattern_id === id)?.name ?? titleCase(id);

  (filters.family ?? []).forEach((v) =>
    chips.push({
      id: `family:${v}`,
      group: "Family",
      label: FAMILY_LABELS[v] ?? titleCase(v),
      key: "family",
      nextValue: (filters.family ?? []).filter((x) => x !== v),
    }),
  );
  (filters.pattern_id ?? []).forEach((v) =>
    chips.push({
      id: `pattern_id:${v}`,
      group: "Pattern",
      label: nameOf(v),
      key: "pattern_id",
      nextValue: (filters.pattern_id ?? []).filter((x) => x !== v),
    }),
  );
  (filters.direction ?? []).forEach((v) =>
    chips.push({
      id: `direction:${v}`,
      group: "Direction",
      label: titleCase(v),
      key: "direction",
      nextValue: (filters.direction ?? []).filter((x) => x !== v),
    }),
  );
  (filters.status ?? []).forEach((v) =>
    chips.push({
      id: `status:${v}`,
      group: "Status",
      label: titleCase(v),
      key: "status",
      nextValue: (filters.status ?? []).filter((x) => x !== v),
    }),
  );
  (filters.display_statuses ?? []).forEach((v) =>
    chips.push({
      id: `display_statuses:${v}`,
      group: "Setup",
      label: titleCase(v),
      key: "display_statuses",
      nextValue: (filters.display_statuses ?? []).filter((x) => x !== v),
    }),
  );
  if (filters.quality) {
    chips.push({
      id: `quality:${filters.quality}`,
      group: "Quality",
      label: titleCase(filters.quality),
      key: "quality",
      nextValue: null,
    });
  }
  if (filters.formed_within_bars != null) {
    chips.push({
      id: "formed_within_bars",
      group: "Formed",
      label: `within ${chipNumber(filters.formed_within_bars)} bars`,
      key: "formed_within_bars",
      nextValue: null,
    });
  }
  if (filters.volume_confirmed != null) {
    chips.push({
      id: "volume_confirmed",
      group: "Volume",
      label: filters.volume_confirmed ? "Confirmed" : "Unconfirmed",
      key: "volume_confirmed",
      nextValue: null,
    });
  }
  if (filters.sequence) {
    const parts: string[] = [];
    if (filters.sequence_gap_days != null) parts.push(`gap ${chipNumber(filters.sequence_gap_days)}d`);
    if (filters.sequence_max_bars != null) parts.push(`last ≤ ${chipNumber(filters.sequence_max_bars)} bars`);
    chips.push({
      id: "sequence",
      group: "Sequence",
      label: parts.length > 0 ? `In order · ${parts.join(" · ")}` : "In order",
      key: "sequence",
      nextValue: false,
    });
  }
  // Rows-per-symbol changes what the list shows, so it belongs in the chip row
  // (and in the Filters badge, which is derived from these chips). The default
  // of 1 is not a choice and stays chip-free.
  const historyCount = filters.history ?? 1;
  if (historyCount !== 1) {
    chips.push({
      id: "history",
      group: "History",
      label: `${chipNumber(historyCount)} per symbol`,
      key: "history",
      nextValue: 1,
    });
  }
  if (filters.min_rr != null) {
    chips.push({
      id: "min_rr",
      group: "R:R",
      label: `≥ ${chipNumber(filters.min_rr)}`,
      key: "min_rr",
      nextValue: null,
    });
  }
  if (filters.symbol) {
    chips.push({
      id: `symbol:${filters.symbol}`,
      group: "Symbol",
      label: filters.symbol,
      key: "symbol",
      nextValue: null,
    });
  }
  // Search is a removable filter like any other: without this chip the
  // Filters badge undercounted, Clear-all hid, and a search-only no-match
  // dead-ended on the empty state (its Relax row derives from these chips).
  const searchText = typeof filters.q === "string" ? filters.q.trim() : "";
  if (searchText) {
    chips.push({
      id: `q:${searchText}`,
      group: "Search",
      label: `"${searchText}"`,
      key: "q",
      nextValue: "",
    });
  }
  if (filters.min_base_days != null) {
    chips.push({
      id: "min_base_days",
      group: "Base",
      label: `≥ ${chipNumber(filters.min_base_days)}d`,
      key: "min_base_days",
      nextValue: null,
    });
  }
  if (filters.max_range_pct != null) {
    chips.push({
      id: "max_range_pct",
      group: "Range",
      label: `≤ ${chipNumber(filters.max_range_pct)}%`,
      key: "max_range_pct",
      nextValue: null,
    });
  }
  if (filters.max_52w_gap != null) {
    chips.push({
      id: "max_52w_gap",
      group: "52W",
      label: `gap ≤ ${chipNumber(filters.max_52w_gap)}%`,
      key: "max_52w_gap",
      nextValue: null,
    });
  }
  if (filters.min_range_pos != null) {
    chips.push({
      id: "min_range_pos",
      group: "Range",
      label: `pos ≥ ${chipNumber(filters.min_range_pos)}%`,
      key: "min_range_pos",
      nextValue: null,
    });
  }
  if (filters.min_confidence != null) {
    chips.push({
      id: "min_confidence",
      group: "Score",
      label: `≥ ${chipNumber(filters.min_confidence)}`,
      key: "min_confidence",
      nextValue: null,
    });
  }
  if (filters.min_breakout_score != null) {
    chips.push({
      id: "min_breakout_score",
      group: "Breakout",
      label: `≥ ${chipNumber(filters.min_breakout_score)}`,
      key: "min_breakout_score",
      nextValue: null,
    });
  }
  if (filters.min_rel_volume != null) {
    chips.push({
      id: "min_rel_volume",
      group: "Volume",
      label: `rel vol ≥ ${chipNumber(filters.min_rel_volume)}`,
      key: "min_rel_volume",
      nextValue: null,
    });
  }
  if (filters.min_volume_m != null) {
    chips.push({
      id: "min_volume_m",
      group: "Volume",
      label: `vol ≥ ${chipNumber(filters.min_volume_m)}M`,
      key: "min_volume_m",
      nextValue: null,
    });
  }
  // The 10d-avg-volume floor is a system default, not a user choice: showing it
  // as a removable chip made the chip count disagree with the Filters badge.
  if (
    filters.min_avg_volume_10d != null &&
    filters.min_avg_volume_10d !== DEFAULT_PATTERN_FILTERS.min_avg_volume_10d
  ) {
    chips.push({
      id: "min_avg_volume_10d",
      group: "Volume",
      label: `10d vol ≥ ${chipNumber(filters.min_avg_volume_10d)}K`,
      key: "min_avg_volume_10d",
      nextValue: null,
    });
  }
  if (filters.from_date) {
    chips.push({
      id: "from_date",
      group: "Date",
      label: `formed ≥ ${formatIstDateStamp(String(filters.from_date))}`,
      key: "from_date",
      nextValue: null,
    });
  }
  if (filters.to_date) {
    chips.push({
      id: "to_date",
      group: "Date",
      label: `formed ≤ ${formatIstDateStamp(String(filters.to_date))}`,
      key: "to_date",
      nextValue: null,
    });
  }
  if (filters.sort && filters.sort !== "confidence") {
    chips.push({
      id: `sort:${filters.sort}`,
      group: "Sort",
      label:
        filters.sort === "newest"
          ? "Latest formed"
          : filters.sort === "range_pos"
            ? "Near breakout"
            : titleCase(filters.sort),
      key: "sort",
      nextValue: "confidence",
    });
  }
  return chips;
}

const MAX_VISIBLE_CHIPS = 6;

export interface AppliedFiltersProps {
  filters: PatternFilters;
  patterns?: PatternDef[];
  setFilter: (key: string, value: unknown) => void;
  resetFilters: () => void;
  /** Test-id prefix so a modal draft row can coexist with the page row. */
  testIdPrefix?: string;
  heading?: string;
  placeholder?: string;
}

export function AppliedFilters(props: AppliedFiltersProps) {
  const prefix = () => props.testIdPrefix ?? "patterns-applied";
  const allChips = createMemo(() => buildAppliedFilterChips(props.filters, props.patterns));
  const [expanded, setExpanded] = createSignal(false);
  const visibleChips = createMemo(() =>
    expanded() ? allChips() : allChips().slice(0, MAX_VISIBLE_CHIPS),
  );
  const overflowCount = createMemo(() => allChips().length - visibleChips().length);

  const groups = createMemo(() => {
    const next: Array<{ group: string; items: AppliedFilterChip[] }> = [];
    for (const chip of visibleChips()) {
      const last = next[next.length - 1];
      if (last && last.group === chip.group) last.items.push(chip);
      else next.push({ group: chip.group, items: [chip] });
    }
    return next;
  });

  return (
    <FilterStatusRow
      testId={`${prefix()}-filters`}
      hasFilters={allChips().length > 0}
      onClearAll={() => props.resetFilters()}
      clearAllTestId={`${prefix()}-clear-all`}
      placeholder={props.placeholder}
      className="min-w-0"
    >
      <ToolbarRow gap={4} wrap={false} className="min-w-0">
        <Text c="dimmed" fw={700} className="shrink-0 text-ui-micro tracking-wide uppercase">
          {props.heading ?? "Active"}
        </Text>
        <For each={groups()}>
          {(group) => {
            const multi = group.items.length > 1;
            return (
              <Box
                data-testid={`${prefix()}-group-${group.group.toLowerCase()}`}
                className="inline-flex min-w-0 shrink-0 items-center gap-[4px] pl-[2px]"
              >
                <Show when={multi}>
                  <Text c="dimmed" fw={600} className="text-ui-micro tracking-wide uppercase">
                    {pluralGroupLabel(group.group)}
                  </Text>
                </Show>
                <For each={group.items}>
                  {(chip) => (
                    <span
                      data-testid={`${prefix()}-filter-${chip.id}`}
                      className="inline-flex items-center gap-[4px] whitespace-nowrap rounded-fin border border-transparent px-2 py-0.5 text-xs text-fin-text"
                      style={{ "background-color": PATTERN_CHIP_BG }}
                    >
                      {multi ? chip.label : `${chip.group}: ${chip.label}`}
                      <button
                        type="button"
                        aria-label={`Remove ${multi ? chip.label : `${chip.group}: ${chip.label}`}`}
                        data-testid={`${prefix()}-filter-${chip.id}-remove`}
                        className="inline-flex cursor-pointer items-center justify-center rounded-sm p-0.5 leading-none hover:bg-white/10 max-[899px]:min-h-6 max-[899px]:min-w-6"
                        onClick={() => props.setFilter(chip.key, chip.nextValue)}
                      >
                        <IconX size={12} stroke={2.5} />
                      </button>
                    </span>
                  )}
                </For>
              </Box>
            );
          }}
        </For>
        <Show when={overflowCount() > 0 && !expanded()}>
          <Button
            size="xs"
            variant="subtle"
            onClick={() => setExpanded(true)}
            data-testid={`${prefix()}-overflow`}
          >
            +{overflowCount()}
          </Button>
        </Show>
        <Show when={expanded()}>
          <Button
            size="xs"
            variant="subtle"
            onClick={() => setExpanded(false)}
            className="text-ui-micro tracking-wide uppercase"
          >
            Collapse
          </Button>
        </Show>
      </ToolbarRow>
    </FilterStatusRow>
  );
}
