import { For, Show, createEffect, createMemo, createSignal } from "solid-js";
import { Text } from "@/ui";
import { alpha, NEGATIVE, POSITIVE, PRIMARY } from "@/ui/palette";
import type { RotationPeriod, RotationRow } from "@/types/rotation";
import {
  ROTATION_QUADRANT_LABELS,
  ROTATION_STATUS_COLORS_BOARD,
  ROTATION_STATUS_LABELS,
} from "../rotationStatus";
import {
  finiteReturn,
  formatReturn,
  quadrantChipColors,
  returnTone,
  signedBarScale,
  sortRowsForBoard,
  type BoardSort,
  type BoardSortDirection,
  type BoardSortKey,
  type ReturnTone,
} from "./returnVisuals";
import { useVerticalScrollCue } from "./useVerticalScrollCue";

const BOARD_GRID =
  "grid-cols-[minmax(52px,1fr)_minmax(30px,34px)_minmax(104px,112px)_minmax(62px,70px)_minmax(62px,70px)_minmax(112px,132px)]";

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

function PercentileCell(props: { value: number; testId: string }) {
  const finite = () => Number.isFinite(props.value);
  const pct = () => (finite() ? Math.min(100, Math.max(0, props.value)) : null);
  return (
    <span class="flex min-w-0 items-center justify-end gap-1">
      <span
        data-testid={`${props.testId}-value`}
        class="font-mono text-ui-micro tabular-nums text-fin-text"
      >
        {formatPercentile(props.value)}
      </span>
      <span
        data-testid={`${props.testId}-track`}
        data-pct={pct() === null ? "" : `${pct()}`}
        aria-hidden="true"
        class="relative block h-[6px] w-[40px] shrink-0 rounded-[2px] bg-fin-surface-alt"
      >
        <span
          data-testid={`${props.testId}-tick`}
          class="absolute inset-y-0 left-1/2 w-[2px] -translate-x-1/2 bg-fin-text-muted"
        />
        <Show when={pct() !== null}>
          <span
            data-testid={`${props.testId}-marker`}
            class="absolute top-1/2 size-[6px] -translate-x-1/2 -translate-y-1/2 rounded-full"
            style={{ left: `${pct()}%`, "background-color": PRIMARY }}
          />
        </Show>
      </span>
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

function StatusChip(props: { row: RotationRow }) {
  const color = () => ROTATION_STATUS_COLORS_BOARD[props.row.status];
  return (
    <span
      data-testid={`rotation-board-status-${props.row.id}`}
      data-status={props.row.status}
      class="inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-full border px-[5px] py-px text-ui-micro font-bold tracking-[0.3px]"
      style={{ "border-color": color(), color: color() }}
    >
      <span
        class="size-[5px] shrink-0 rounded-full"
        style={{ "background-color": color() }}
        aria-hidden="true"
      />
      {ROTATION_STATUS_LABELS[props.row.status].short}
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
}

/**
 * Ranked board: six single-line columns (Group, Δ rank, period return,
 * RS/Mom percentiles, State). The header row sorts; rows stay plain buttons.
 */
export function RankedBoard(props: RankedBoardProps) {
  const [sort, setSort] = createSignal<BoardSort | null>({
    key: "return",
    direction: "desc",
  });
  const sortedRows = createMemo(() => sortRowsForBoard(props.rows, props.period, sort()));
  const maxAbs = createMemo(() =>
    Math.max(
      0,
      ...sortedRows().map((row) => Math.abs(finiteReturn(row.returns[props.period]) ?? 0)),
    ),
  );

  let previousPeriod = props.period;
  createEffect(() => {
    const period = props.period;
    if (period !== previousPeriod) {
      previousPeriod = period;
      setSort({ key: "return", direction: "desc" });
    }
  });

  const cue = useVerticalScrollCue();
  let scrollerEl: HTMLElement | undefined;
  let lastBoardClickedId: string | null = null;

  const select = (id: string) => {
    lastBoardClickedId = id;
    props.onSelect(id);
  };
  const onRowKeyDown = (event: KeyboardEvent, id: string) => {
    if (event.key !== "Enter" && event.key !== " ") return;
    // Cancel the native button activation so the selection fires exactly once.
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

  const sortAriaLabel = (key: BoardSortKey, label: string) => {
    const active = sort();
    if (active && active.key === key) {
      return `Sort by ${label}, ${active.direction === "desc" ? "descending" : "ascending"}`;
    }
    return `Sort by ${label}, ${key === "group" ? "ascending" : "descending"}`;
  };

  const rowAriaLabel = (row: RotationRow) =>
    `${row.name}, ${ROTATION_QUADRANT_LABELS[row.quadrant]} quadrant, ${ROTATION_STATUS_LABELS[row.status].long} status, ${props.period} return ${formatReturn(row.returns[props.period], 1)}, RS percentile ${formatPercentile(row.rs_pct)}, momentum percentile ${formatPercentile(row.mom_pct)}, rank change ${formatRankDeltaAria(row.rank_delta)}, ${row.covered} of ${row.members} members covered, breadth ${formatBreadthAria(row.breadth)}`;

  return (
    <div
      data-testid="rotation-board"
      data-period={props.period}
      class="relative flex h-full min-h-[300px] min-w-0 flex-1 flex-col overflow-hidden lg:min-h-0"
    >
      <div
        ref={(element) => {
          scrollerEl = element;
          cue.setRef(element);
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
          class={`sticky top-0 z-10 grid ${BOARD_GRID} min-w-0 items-center gap-x-[4px] border-b border-fin-border bg-fin-surface px-[6px] py-[3px]`}
        >
          <SortHeader
            testId="rotation-board-sort-group"
            label="Group"
            direction={sortDirectionFor("group")}
            ariaLabel={sortAriaLabel("group", "Group")}
            align="left"
            onSort={() => cycleSort("group")}
          />
          <SortHeader
            testId="rotation-board-sort-delta"
            label="Δ"
            direction={sortDirectionFor("delta")}
            ariaLabel={sortAriaLabel("delta", "Δ rank")}
            title="Δ rank = RS 1M rank − RS 1W rank (backend). + means the 1-week rank is better than the 1-month rank."
            align="right"
            onSort={() => cycleSort("delta")}
          />
          <SortHeader
            testId="rotation-board-sort-return"
            label={`Return ${props.period}`}
            direction={sortDirectionFor("return")}
            ariaLabel={sortAriaLabel("return", `Return ${props.period}`)}
            title="Bar scaled to the largest |return| in view"
            align="right"
            onSort={() => cycleSort("return")}
          />
          <SortHeader
            testId="rotation-board-sort-rs"
            label="RS %"
            direction={sortDirectionFor("rs")}
            ariaLabel={sortAriaLabel("rs", "RS percentile")}
            title="RS percentile"
            align="right"
            onSort={() => cycleSort("rs")}
          />
          <SortHeader
            testId="rotation-board-sort-mom"
            label="Mom %"
            direction={sortDirectionFor("mom")}
            ariaLabel={sortAriaLabel("mom", "Momentum percentile")}
            title="Momentum percentile"
            align="right"
            onSort={() => cycleSort("mom")}
          />
          <span
            data-testid="rotation-board-header-state"
            title="Filled = RRG quadrant (RS×Mom vs 50) · Outline = status signal"
            class="flex min-w-0 items-center justify-center text-ui-micro font-bold tracking-[0.3px] text-fin-text-muted uppercase"
          >
            State
          </span>
        </div>
        <For each={sortedRows()}>
          {(row) => {
            const selected = () => row.id === props.selectedId;
            const value = () => row.returns[props.period];
            const pnl = () => formatReturn(value(), 1);
            return (
              <button
                type="button"
                data-testid={`rotation-row-${row.id}`}
                data-active={selected() ? "true" : undefined}
                aria-pressed={selected()}
                aria-label={rowAriaLabel(row)}
                onClick={() => select(row.id)}
                onKeyDown={(event) => onRowKeyDown(event, row.id)}
                class={`grid w-full min-w-0 cursor-pointer ${BOARD_GRID} min-h-[30px] items-center gap-x-[4px] border-0 border-b border-fin-border/50 bg-transparent px-[6px] py-[1px] text-left transition-colors last:border-b-0 hover:bg-fin-surface-alt focus-visible:bg-fin-surface-alt focus-visible:outline focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-fin-primary focus-visible:outline-offset-[-2px]`}
                style={
                  selected()
                    ? {
                        "background-color": alpha(PRIMARY, 0.1),
                        "box-shadow": `inset 2px 0 0 ${PRIMARY}`,
                      }
                    : undefined
                }
              >
                <span class="flex min-w-0 items-baseline gap-1.5">
                  <span
                    data-testid={`rotation-board-name-${row.id}`}
                    class="min-w-0 truncate text-ui-micro font-semibold text-fin-text"
                    title={`${row.category || row.kind} · ${row.quadrant} · ${row.members} members`}
                  >
                    {row.name}
                  </span>
                  <span class="shrink-0 font-mono text-ui-micro tabular-nums text-fin-text-muted">
                    {`${row.covered} stocks`}
                  </span>
                </span>

                <span class="flex min-w-0 justify-end">
                  <Text
                    span
                    c={deltaTone(row.rank_delta)}
                    data-testid={`rotation-board-delta-${row.id}`}
                    class="font-mono text-ui-micro font-semibold tabular-nums"
                  >
                    {formatRankDeltaGlyph(row.rank_delta)}
                  </Text>
                </span>

                <span class="flex min-w-0 items-center justify-end gap-1.5">
                  <Text
                    span
                    c={returnTone(value())}
                    data-testid={`rotation-board-value-${row.id}`}
                    class="font-mono text-ui-body font-bold tabular-nums"
                  >
                    {pnl()}
                  </Text>
                  <SignedBar
                    value={Number.isFinite(value()) ? value() : 0}
                    maxAbs={maxAbs()}
                    testId={`rotation-board-bar-${row.id}`}
                  />
                </span>

                <PercentileCell value={row.rs_pct} testId={`rotation-board-rs-${row.id}`} />
                <PercentileCell value={row.mom_pct} testId={`rotation-board-mom-${row.id}`} />

                <span class="flex min-w-0 items-center justify-center gap-1">
                  <QuadrantChip row={row} />
                  <StatusChip row={row} />
                </span>
              </button>
            );
          }}
        </For>
        <Show when={sortedRows().length === 0}>
          <div class="px-2 py-3 text-center text-ui-micro text-fin-text-muted">No groups</div>
        </Show>
      </div>
      <Show when={cue.overflowing() && !cue.atEnd()}>
        <div
          data-testid="rotation-board-scroll-cue"
          aria-hidden="true"
          class="pointer-events-none absolute inset-x-0 bottom-0 z-10 flex justify-center bg-gradient-to-t from-fin-bg via-fin-bg/90 to-transparent pb-0.5 pt-3 text-ui-micro font-semibold text-fin-text-muted"
        >
          Scroll ↓
        </div>
      </Show>
    </div>
  );
}
