import { For, Show, createEffect, createMemo, createSignal, type JSX } from "solid-js";
import { Text } from "@/ui";
import { alpha, NEGATIVE, POSITIVE, PRIMARY } from "@/ui/palette";
import type { RotationPeriod, RotationRow } from "@/types/rotation";
import { ROTATION_QUADRANT_LABELS, rotationKindTitle, rotationQuadrantTitle } from "../rotationStatus";
import {
  finiteReturn,
  formatReturn,
  groupRowsByQuadrant,
  quadrantChipColors,
  returnTone,
  signedBarScale,
  sortRowsForBoard,
  trailHeadingOf,
  trailTravelOf,
  type BoardSort,
  type BoardSortDirection,
  type BoardSortKey,
  type ReturnTone,
} from "./returnVisuals";

// Checkbox | Group | Δ | Return+bar | RS | Mom | [Heading | Travel] | State
// Round-4 rebalance: RS/Mom minimums widened (40/52px) so label+glyph fit at
// their maxes too, funded by trimming Return max 120→104 and State max
// 84→78 and the Δ/checkbox/State minimums. Grouped minimums sum to 378px;
// + 5×2px gaps + 2×4px padding = 396px. The flat State track adds its 62px
// minimum and one gap back, restoring the round-4 460px budget exactly.
// Finite-track growth capacity above the minimums is 46px, so Group holds
// its 150px floor until the panel exceeds ~506px, then the 1fr Group track
// absorbs all remaining slack (round-3 truncation defect). The trail variant
// adds Heading/Travel minimums (66px + 2 gaps) and only renders when trail
// data is present, which production does not send.
//
// State is a flat-mode column only: in grouped mode every row already sits
// under a sticky quadrant header, so a per-row quadrant chip repeats the same
// word and spends 62-78px doing it. Sorting flattens the groups, so the chip
// returns with the State track.
const BOARD_GRID =
  "grid-cols-[minmax(16px,20px)_minmax(150px,1fr)_minmax(28px,34px)_minmax(92px,104px)_minmax(40px,44px)_minmax(52px,56px)]";
const BOARD_GRID_STATE =
  "grid-cols-[minmax(16px,20px)_minmax(150px,1fr)_minmax(28px,34px)_minmax(92px,104px)_minmax(40px,44px)_minmax(52px,56px)_minmax(62px,78px)]";
const BOARD_GRID_TRAIL =
  "grid-cols-[minmax(16px,20px)_minmax(150px,1fr)_minmax(28px,34px)_minmax(92px,104px)_minmax(40px,44px)_minmax(52px,56px)_minmax(26px,32px)_minmax(40px,48px)]";
const BOARD_GRID_TRAIL_STATE =
  "grid-cols-[minmax(16px,20px)_minmax(150px,1fr)_minmax(28px,34px)_minmax(92px,104px)_minmax(40px,44px)_minmax(52px,56px)_minmax(26px,32px)_minmax(40px,48px)_minmax(62px,78px)]";
/** Column-header height is the literal h-[26px] below; group headers stick beneath it. */

function deltaTone(delta: number): ReturnTone {
  if (!Number.isFinite(delta) || delta === 0) return "dimmed";
  return delta > 0 ? "success" : "error";
}

function formatRankDeltaGlyph(delta: number): string {
  if (!Number.isFinite(delta)) return "—";
  if (delta > 0) return `▲+${delta}`;
  if (delta < 0) return `▼−${Math.abs(delta)}`;
  return "─0";
}

function formatRankDeltaAria(delta: number): string {
  if (!Number.isFinite(delta)) return "—";
  return delta > 0 ? `+${delta}` : `${delta}`;
}

function formatPercentile(value: number): string {
  return Number.isFinite(value) ? `${value}` : "—";
}

function formatBreadthAria(breadth: number): string {
  return Number.isFinite(breadth) ? `${Math.round(breadth)}%` : "—";
}

function SignedBar(props: { value: number; maxAbs: number; testId: string }) {
  const scale = () => signedBarScale(props.value, props.maxAbs);
  return (
    <span
      data-testid={props.testId}
      data-value={props.value}
      data-negative={scale().negative ? "true" : "false"}
      data-zero={scale().zero ? "true" : "false"}
      data-width={scale().width}
      aria-hidden="true"
      class="relative block h-[6px] w-[56px] shrink-0 overflow-hidden rounded-[2px] bg-fin-surface-alt"
    >
      <span class="absolute inset-y-0 left-1/2 w-[2px] -translate-x-1/2 bg-fin-text-muted" />
      <Show when={!scale().zero}>
        <span
          class="absolute inset-y-0 rounded-[1px]"
          style={{
            left: scale().negative ? `${50 - scale().width}%` : "50%",
            width: `${scale().width}%`,
            "background-color": scale().negative ? NEGATIVE : POSITIVE,
          }}
        />
      </Show>
    </span>
  );
}

function TravelBar(props: { pct: number; testId: string }) {
  const width = Math.max(0, Math.min(100, props.pct));
  return (
    <span
      data-testid={props.testId}
      data-pct={`${Math.round(width * 10) / 10}`}
      aria-hidden="true"
      class="relative block h-[6px] w-[40px] shrink-0 overflow-hidden rounded-[2px] bg-fin-surface-alt"
    >
      <span
        class="absolute inset-y-0 left-0 rounded-[1px]"
        style={{ width: `${width}%`, "background-color": PRIMARY }}
      />
    </span>
  );
}

function QuadrantChip(props: { row: RotationRow }) {
  const chip = () => quadrantChipColors(props.row.quadrant);
  return (
    <span
      data-testid={`rotation-board-quadrant-${props.row.id}`}
      data-quadrant={props.row.quadrant}
      class="inline-flex shrink-0 items-center whitespace-nowrap rounded-[2px] px-1 py-px text-ui-micro font-bold tracking-[0.3px]"
      style={{ "background-color": chip().fill, color: chip().ink }}
    >
      {ROTATION_QUADRANT_LABELS[props.row.quadrant]}
    </span>
  );
}

function SortHeader(props: {
  testId: string;
  label: string;
  direction: BoardSortDirection | undefined;
  ariaLabel: string;
  title?: string;
  align: "left" | "right";
  onSort: () => void;
}) {
  const glyph = () =>
    props.direction === "desc" ? "↓" : props.direction === "asc" ? "↑" : "";
  return (
    <button
      type="button"
      data-testid={props.testId}
      data-sort-key={props.testId.replace("rotation-board-sort-", "")}
      data-sort-direction={props.direction}
      aria-label={props.ariaLabel}
      title={props.title}
      onClick={() => props.onSort()}
      class={`flex min-w-0 cursor-pointer items-center gap-[2px] border-0 bg-transparent p-0 text-ui-micro font-bold tracking-[0.3px] text-fin-text-muted uppercase focus-visible:outline focus-visible:outline-1 focus-visible:outline-fin-primary ${
        props.align === "left" ? "justify-start text-left" : "justify-end text-right"
      }`}
    >
      <span data-testid={`${props.testId}-label`} class="truncate">
        {props.label}
      </span>
      <span aria-hidden="true" class="inline-block w-[10px] shrink-0 text-center">
        {glyph()}
      </span>
    </button>
  );
}

export interface RankedBoardProps {
  rows: RotationRow[];
  selectedId: string | null;
  onSelect: (id: string) => void;
  period: RotationPeriod;
  /** Groups hidden from the RRG (absent/empty = all shown). Optional for standalone use. */
  hiddenIds?: ReadonlySet<string> | readonly string[];
  onToggleVisible?: (id: string) => void;
}

/**
 * Ranked board (Direction A): quadrant-grouped by default
 * (Leading→Improving→Weakening→Lagging, Euclidean distance from centre
 * sqrt((rs_pct−50)² + (mom_pct−50)²) desc within a group, non-finite last),
 * flattened while a column sort is active. One State chip (quadrant
 * only); RS/Mom are plain numbers; the leading checkbox hides a group from
 * the RRG. Heading/Travel columns appear only when a row carries a trail.
 */
export function RankedBoard(props: RankedBoardProps) {
  // null sort = grouped default; any header click flattens into that column's order.
  const [sort, setSort] = createSignal<BoardSort | null>(null);
  const [localHiddenIds, setLocalHiddenIds] = createSignal<ReadonlySet<string>>(new Set());

  const hiddenSet = createMemo(() => new Set(props.hiddenIds ?? localHiddenIds()));
  const isHidden = (id: string) => hiddenSet().has(id);
  const toggleVisible = (id: string) => {
    if (!props.onToggleVisible) {
      setLocalHiddenIds((prev) => {
        const next = new Set(prev);
        if (next.has(id)) next.delete(id);
        else next.add(id);
        return next;
      });
    }
    props.onToggleVisible?.(id);
  };

  const hasTrailCols = createMemo(() =>
    props.rows.some((row) => Array.isArray(row.trail) && row.trail.length >= 2),
  );
  // Grouped mode already labels the quadrant on every sticky group header.
  const showState = () => sort() !== null;
  const gridClass = () => {
    if (hasTrailCols()) return showState() ? BOARD_GRID_TRAIL_STATE : BOARD_GRID_TRAIL;
    return showState() ? BOARD_GRID_STATE : BOARD_GRID;
  };

  const groups = createMemo(() => groupRowsByQuadrant(props.rows));
  const sortedRows = createMemo(() =>
    sort() ? sortRowsForBoard(props.rows, props.period, sort()) : null,
  );
  const flatRows = createMemo(() =>
    sortedRows() ?? groups().flatMap((group) => group.rows),
  );
  const maxAbs = createMemo(() =>
    Math.max(
      0,
      ...flatRows().map((row) => Math.abs(finiteReturn(row.returns[props.period]) ?? 0)),
    ),
  );
  const maxTravel = createMemo(() =>
    Math.max(0, ...props.rows.map((row) => trailTravelOf(row))),
  );

  let previousPeriod = props.period;
  createEffect(() => {
    const period = props.period;
    if (period !== previousPeriod) {
      previousPeriod = period;
      setSort(null);
    }
  });

  let scrollerEl: HTMLElement | undefined;
  let lastBoardClickedId: string | null = null;

  const select = (id: string) => {
    lastBoardClickedId = id;
    props.onSelect(id);
  };
  const onRowKeyDown = (event: KeyboardEvent, id: string) => {
    if (event.key !== "Enter" && event.key !== " ") return;
    event.preventDefault();
    select(id);
  };

  createEffect(() => {
    const id = props.selectedId;
    if (!id || id === lastBoardClickedId) return;
    const element = scrollerEl?.querySelector<HTMLElement>(
      `[data-testid="rotation-row-${id}"]`,
    );
    if (typeof element?.scrollIntoView === "function") {
      element.scrollIntoView({ block: "nearest" });
    }
  });

  const cycleSort = (key: BoardSortKey) => {
    setSort((current) => {
      if (!current || current.key !== key) {
        return { key, direction: key === "group" ? "asc" : "desc" };
      }
      if (key === "group") {
        return current.direction === "asc" ? { key, direction: "desc" } : null;
      }
      return current.direction === "desc" ? { key, direction: "asc" } : null;
    });
  };

  const sortDirectionFor = (key: BoardSortKey) => {
    const active = sort();
    return active && active.key === key ? active.direction : undefined;
  };

  // Label-in-name (axe label-content-name-mismatch): the accessible name must
  // start with the visible label, then describe the sort it performs.
  const sortAriaLabel = (key: BoardSortKey, visible: string, description: string) => {
    const active = sort();
    const direction =
      active && active.key === key
        ? active.direction === "desc"
          ? "descending"
          : "ascending"
        : key === "group"
          ? "ascending"
          : "descending";
    return `${visible} — sort by ${description}, ${direction}`;
  };

  // Same rule for rows: visible cell text (name, Δ, return, RS, Mom, chip) must
  // appear contiguously at the start of the accessible name; details follow.
  const rowAriaLabel = (row: RotationRow) => {
    const visible = [
      row.name,
      formatRankDeltaGlyph(row.rank_delta),
      formatReturn(row.returns[props.period], 1),
      formatPercentile(row.rs_pct),
      formatPercentile(row.mom_pct),
    ];
    if (hasTrailCols()) visible.push(trailHeadingOf(row)?.glyph ?? "—");
    visible.push(ROTATION_QUADRANT_LABELS[row.quadrant]);
    return `${visible.join(" ")}, ${ROTATION_QUADRANT_LABELS[row.quadrant]} quadrant, ${props.period} return ${formatReturn(row.returns[props.period], 1)}, RS percentile ${formatPercentile(row.rs_pct)}, momentum percentile ${formatPercentile(row.mom_pct)}, rank change ${formatRankDeltaAria(row.rank_delta)}, ${row.covered} of ${row.members} members covered, breadth ${formatBreadthAria(row.breadth)}`;
  };

  const renderRow = (row: RotationRow): JSX.Element => {
    const selected = () => row.id === props.selectedId;
    const value = () => row.returns[props.period];
    const heading = () => trailHeadingOf(row);
    const travel = () => trailTravelOf(row);
    // Row container carries the grid + selection paint; the checkbox and the
    // select button are siblings inside it (axe nested-interactive: a button
    // must not contain another interactive control). The select button spans
    // the remaining tracks via subgrid so columns still align with the header.
    return (
      <div
        class={`grid w-full min-w-0 ${gridClass()} min-h-[28px] items-center gap-x-[2px] border-b border-fin-border/50 px-[4px] py-[1px] transition-colors last:border-b-0 hover:bg-fin-surface-alt`}
        style={
          selected()
            ? {
                "background-color": alpha(PRIMARY, 0.1),
                "box-shadow": `inset 2px 0 0 ${PRIMARY}`,
              }
            : undefined
        }
      >
        <span class="flex min-w-0 items-center justify-center">
          <input
            type="checkbox"
            data-testid={`rotation-board-visible-${row.id}`}
            checked={!isHidden(row.id)}
            aria-label={`Show ${row.name} on rotation chart`}
            title={`Show ${row.name} on rotation chart`}
            onClick={(event) => {
              event.stopPropagation();
              toggleVisible(row.id);
            }}
            onKeyDown={(event) => event.stopPropagation()}
            class="size-[13px] shrink-0 cursor-pointer accent-fin-primary"
          />
        </span>

        <button
          type="button"
          data-testid={`rotation-row-${row.id}`}
          data-active={selected() ? "true" : undefined}
          aria-pressed={selected()}
          aria-label={rowAriaLabel(row)}
          onClick={() => select(row.id)}
          onKeyDown={(event) => onRowKeyDown(event, row.id)}
          class="grid min-w-0 cursor-pointer items-center gap-x-[2px] border-0 bg-transparent p-0 text-left [grid-column:2/-1] [grid-template-columns:subgrid] focus-visible:bg-fin-surface-alt focus-visible:outline focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-fin-primary focus-visible:outline-offset-[-2px]"
        >
        {/* Name is the sole occupant of the Group cell (round-4: the visible
            covered suffix was dropped — it traded width with the name and
            both truncated). Covered/members counts live in the title and the
            row aria-label. Near-zero flex-shrink keeps the name last to
            truncate, only when the track itself is narrower than the name.
            Cell texts carry a trailing space: axe joins visible text nodes
            with no separator, so "82"+"74" would tokenise as "8274" and miss
            the accessible name (label-content-name-mismatch). */}
        <span class="flex min-w-0 items-baseline">
          <span
            data-testid={`rotation-board-name-${row.id}`}
            class="min-w-0 truncate [flex-shrink:0.05] text-ui-micro font-semibold text-fin-text"
            title={`${row.category || rotationKindTitle(row.kind)} · ${rotationQuadrantTitle(row.quadrant)} · ${row.covered} of ${row.members} members`}
          >
            {`${row.name} `}
          </span>
        </span>

        <span class="flex min-w-0 justify-end">
          <Text
            span
            c={deltaTone(row.rank_delta)}
            data-testid={`rotation-board-delta-${row.id}`}
            class="font-mono text-ui-micro font-semibold tabular-nums"
          >
            {`${formatRankDeltaGlyph(row.rank_delta)} `}
          </Text>
        </span>

        <span class="flex min-w-0 items-center justify-end gap-1.5">
          <Text
            span
            c={returnTone(value())}
            data-testid={`rotation-board-value-${row.id}`}
            class="font-mono text-ui-body font-bold tabular-nums"
          >
            {`${formatReturn(value(), 1)} `}
          </Text>
          <SignedBar
            value={Number.isFinite(value()) ? value() : 0}
            maxAbs={maxAbs()}
            testId={`rotation-board-bar-${row.id}`}
          />
        </span>

        <span
          data-testid={`rotation-board-rs-${row.id}`}
          class="text-right font-mono text-ui-micro tabular-nums text-fin-text"
        >
          {`${formatPercentile(row.rs_pct)} `}
        </span>
        <span
          data-testid={`rotation-board-mom-${row.id}`}
          class="text-right font-mono text-ui-micro tabular-nums text-fin-text"
        >
          {`${formatPercentile(row.mom_pct)} `}
        </span>

        <Show when={hasTrailCols()}>
          <span
            data-testid={`rotation-board-heading-${row.id}`}
            title={
              heading()
                ? `Trail heading ${heading()!.glyph} (ΔRS ${heading()!.dRs.toFixed(1)}, ΔMom ${heading()!.dMom.toFixed(1)} on last segment)`
                : "No trail"
            }
            class="text-center text-ui-micro text-fin-text"
          >
            {heading()?.glyph ?? "—"}
          </span>
          <span class="flex min-w-0 items-center justify-center">
            <TravelBar
              pct={maxTravel() > 0 ? (travel() / maxTravel()) * 100 : 0}
              testId={`rotation-board-travel-${row.id}`}
            />
          </span>
        </Show>

        <Show when={showState()}>
          <span class="flex min-w-0 items-center justify-center gap-1">
            <QuadrantChip row={row} />
          </span>
        </Show>
        </button>
      </div>
    );
  };

  return (
    <div
      data-testid="rotation-board"
      data-period={props.period}
      class="relative flex h-full min-h-[300px] min-w-0 flex-1 flex-col overflow-hidden lg:min-h-0"
    >
      <div
        ref={(element) => {
          scrollerEl = element;
        }}
        data-testid="rotation-board-scroller"
        tabIndex={0}
        role="region"
        aria-label="Rotation board"
        class="min-h-0 flex-1 overflow-y-auto overflow-x-hidden overscroll-contain"
        style={{
          "scrollbar-width": "thin",
          "scrollbar-color": "var(--color-fin-border) transparent",
        }}
      >
        <div
          data-testid="rotation-board-header"
          class={`sticky top-0 z-10 grid ${gridClass()} h-[26px] min-w-0 items-center gap-x-[2px] border-b border-fin-border bg-fin-surface px-[4px]`}
        >
          <span data-testid="rotation-board-header-visible" class="flex min-w-0 justify-center">
            <span class="sr-only">Show on rotation chart</span>
          </span>
          <SortHeader
            testId="rotation-board-sort-group"
            label="Group"
            direction={sortDirectionFor("group")}
            ariaLabel={sortAriaLabel("group", "Group", "group")}
            align="left"
            onSort={() => cycleSort("group")}
          />
          <SortHeader
            testId="rotation-board-sort-delta"
            label="Δ"
            direction={sortDirectionFor("delta")}
            ariaLabel={sortAriaLabel("delta", "Δ", "Δ rank")}
            title="Δ rank = RS 1M rank − RS 1W rank (backend). + means the 1-week rank is better than the 1-month rank."
            align="right"
            onSort={() => cycleSort("delta")}
          />
          <SortHeader
            testId="rotation-board-sort-return"
            label={`Return ${props.period}`}
            direction={sortDirectionFor("return")}
            ariaLabel={sortAriaLabel("return", `Return ${props.period}`, "return")}
            title="Bar scaled to the largest |return| in view"
            align="right"
            onSort={() => cycleSort("return")}
          />
          <SortHeader
            testId="rotation-board-sort-rs"
            label="RS"
            direction={sortDirectionFor("rs")}
            ariaLabel={sortAriaLabel("rs", "RS", "RS percentile")}
            title="RS percentile"
            align="right"
            onSort={() => cycleSort("rs")}
          />
          <SortHeader
            testId="rotation-board-sort-mom"
            label="Mom"
            direction={sortDirectionFor("mom")}
            ariaLabel={sortAriaLabel("mom", "Mom", "momentum percentile")}
            title="Momentum percentile"
            align="right"
            onSort={() => cycleSort("mom")}
          />
          <Show when={hasTrailCols()}>
            <span
              data-testid="rotation-board-header-heading"
              title="Compass heading from the trail's last segment"
              class="flex min-w-0 items-center justify-center text-ui-micro font-bold tracking-[0.3px] text-fin-text-muted uppercase"
            >
              Heading
            </span>
            <span
              data-testid="rotation-board-header-travel"
              title="Trail path length relative to the longest in view"
              class="flex min-w-0 items-center justify-center text-ui-micro font-bold tracking-[0.3px] text-fin-text-muted uppercase"
            >
              Travel
            </span>
          </Show>
          <Show when={showState()}>
            <span
              data-testid="rotation-board-header-state"
              title="RRG quadrant (RS×Mom vs 50)"
              class="flex min-w-0 items-center justify-center text-ui-micro font-bold tracking-[0.3px] text-fin-text-muted uppercase"
            >
              State
            </span>
          </Show>
        </div>

        <Show
          when={sort()}
          fallback={
            <For each={groups()}>
              {(group) => (
                <>
                  <div
                    data-testid={`rotation-board-group-${group.quadrant}`}
                    title="Within-group order: Euclidean distance from centre (50, 50) — sqrt((RS−50)² + (Mom−50)²) — descending"
                    class={`sticky z-[9] flex min-w-0 items-center gap-1.5 border-b border-fin-border/50 bg-fin-surface px-[4px] py-[3px] text-ui-micro font-bold tracking-[0.5px] text-fin-text-muted uppercase`}
                    style={{ top: "26px" }}
                  >
                    <span>{ROTATION_QUADRANT_LABELS[group.quadrant]}</span>
                    <span class="font-mono font-semibold tabular-nums">
                      {group.rows.length}
                    </span>
                  </div>
                  <For each={group.rows}>{(row) => renderRow(row)}</For>
                </>
              )}
            </For>
          }
        >
          <For each={flatRows()}>{(row) => renderRow(row)}</For>
        </Show>

        <Show when={props.rows.length === 0}>
          <div class="px-2 py-3 text-center text-ui-micro text-fin-text-muted">No groups</div>
        </Show>
      </div>
    </div>
  );
}
