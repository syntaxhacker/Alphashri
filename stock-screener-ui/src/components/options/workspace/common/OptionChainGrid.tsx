import { createEffect, createMemo, createSignal, onCleanup, For, Show } from "solid-js";
import { alpha, Box, Button, Skeleton, Text, ToolbarRow } from "@/ui";
import {
  OPTIONS_ACCENT,
  OPTIONS_BORDER,
  OPTIONS_CALL,
  OPTIONS_MUTED,
  OPTIONS_PUT,
  OPTIONS_RAISED,
  OPTIONS_SELECT,
  OPTIONS_SURFACE,
  OPTIONS_TEXT,
} from "@/ui/palette";
import { WorkspaceKicker } from "./WorkspaceKicker";
import { WorkspaceState } from "./WorkspaceState";

export type ChainRight = "C" | "P";
type ChainSide = "CE" | "PE";

export interface ChainGridQuote {
  bid?: number | null;
  ask?: number | null;
  last?: number | null;
  /** Legacy chain feeds quote LTP where `last` is absent. */
  ltp?: number | null;
  oi?: number | null;
  /** Percent, not a decimal fraction. */
  iv?: number | null;
}

export interface ChainGridRow {
  strike: number;
  ce?: ChainGridQuote | null;
  pe?: ChainGridQuote | null;
}

export interface OptionChainGridProps {
  rows: readonly ChainGridRow[];
  spot: number;
  /**
   * Initial-load/switch state with no frame to paint: the ready header and
   * column headers stay mounted and skeleton rows reserve the body, so the
   * panel box never collapses between switches. Rows are not painted while
   * loading; callers keep a retained frame by leaving this unset.
   */
  loading?: boolean;
  onPick?: (strike: number, right: ChainRight) => void;
  selectedStrike?: number;
  "data-testid"?: string;
  className?: string;
}

const QUOTE_FIELDS = [
  { key: "bid", label: "Bid" },
  { key: "ask", label: "Ask" },
  { key: "last", label: "Last" },
  { key: "oi", label: "OI" },
  { key: "iv", label: "IV" },
] as const;

const WINDOW = 11;
// Reserved body rows while loading — enough to fill the ready scrollport
// without pretending a full ladder exists.
const SKELETON_ROWS = [0, 1, 2, 3, 4, 5, 6, 7] as const;
// The 12px type floor is explicit: the wide ladder has up to 11 columns and
// an inherited 14px body font used to ellipsize every strike and quote at 1600.
// whitespace-nowrap keeps the full value; colgroups below give it the room.
const NUM = "font-mono tabular-nums text-ui-micro whitespace-nowrap";

function valueOf(quote: ChainGridQuote | null | undefined, field: (typeof QUOTE_FIELDS)[number]["key"]): string {
  const cell = quote ?? {};
  if (field === "iv") {
    const iv = cell.iv;
    return typeof iv === "number" && Number.isFinite(iv) ? `${iv.toFixed(1)}%` : "—";
  }
  const raw = field === "last" ? (cell.last ?? cell.ltp) : cell[field];
  if (typeof raw !== "number" || !Number.isFinite(raw)) return "—";
  return raw.toLocaleString("en-IN", { maximumFractionDigits: 2 });
}

/**
 * WCAG 2.5.3 (label in name): a quote button's accessible name must start with
 * the exact visible value, then add the strike/side/field context. Leading with
 * the value keeps axe's label-content-name-mismatch happy while the context
 * still tells a screen-reader user which contract the number belongs to.
 */
function quoteAriaLabel(strikeText: string, side: ChainSide, fieldLabel: string, value: string): string {
  return `${value}, ${side} ${fieldLabel} at strike ${strikeText}`;
}

/**
 * 14% of the table is reserved for the strike column so "24,150 ATM" fits in
 * full; the ten quote columns share the rest at 8.6% each. Percentages keep it
 * width-independent. Every header and body cell uses the same 4px padding on
 * the 8pt rhythm, so numeric-right / text-centre columns line up exactly.
 */
const STRIKE_COL = "14%";
const QUOTE_COL = "8.6%";
// Compact ladder sizing lives in the comment above COMPACT_FIELDS below.
const COMPACT_STRIKE_COL = "13.6%";
const COMPACT_QUOTE_COL = "14.4%";

type QuoteField = (typeof QUOTE_FIELDS)[number];
const COMPACT_FIELDS: readonly QuoteField[] = QUOTE_FIELDS.filter(
  (field) => field.key === "bid" || field.key === "ask" || field.key === "last",
);

// The default wide view is compact (Bid/Ask/Last on both sides, 7 columns)
// so the whole two-sided ladder fits the panel with no sideways scroll. The
// binding width is the shell's fixed 440px right rail (~438px table) at
// >=1024px viewports. At the 12px mono floor a tabular glyph is ~0.6em
// (~7.2px), so an 8-character premium such as SENSEX "1,043.05" is ~57.6px
// wide, and neighbouring right-aligned numerals sit (column − glyph run)
// apart — symmetric cell padding cancels. Quote columns therefore take
// 14.4% (~63px at the rail: a ~5px visible gutter; the old 13% was ~57px,
// the glyph width itself, so Bid/Ask/Last touched). The strike column only
// needs its 6-char number (43.2px + pl-1/pr-2 = ~55px), so it drops to
// 13.6% (~60px) and the ATM badge takes its own centred line under the
// number; inline it would need ~92px and starve the quotes back to touching.
// The narrow ladder keeps strike 26% / quotes 24.6% (~93px/~88px at 358px
// content). The OI/IV toggle swaps in the full 11-column table at a 960px
// floor — 8.6% is ~83px, ~75px after cell padding, enough for a 10-character
// OI such as 1,72,963 — which scrolls sideways in the panel; narrow OI/IV
// floors at 560px (15.6% per quote column).

/**
 * Overflow state for a scrollport whose content has a fixed minimum width.
 * Re-measures on scroll, on resize of the box or its content (the sector
 * matrices' useScrollHint pattern), and whenever `track` changes (the OI/IV
 * mode switch swaps the table's minimum width without resizing the box), so
 * the sideways hint tracks the panel instead of a viewport breakpoint. A
 * display:none box measures 0x0 and correctly reports no overflow.
 */
function createScrollOverflow(track?: () => unknown) {
  const [node, setNode] = createSignal<HTMLElement>();
  const [overflowing, setOverflowing] = createSignal(false);
  createEffect(() => {
    track?.();
    const element = node();
    if (!element) return;
    const measure = () => {
      setOverflowing(element.scrollWidth > element.clientWidth + 2);
    };
    element.addEventListener("scroll", measure, { passive: true });
    const resize = typeof ResizeObserver !== "undefined" ? new ResizeObserver(measure) : null;
    resize?.observe(element);
    const content = element.firstElementChild;
    if (content) resize?.observe(content);
    measure();
    onCleanup(() => {
      element.removeEventListener("scroll", measure);
      resize?.disconnect();
    });
  });
  return {
    overflowing,
    setRef: (element: HTMLDivElement) => setNode(element),
  };
}

export function OptionChainGrid(props: OptionChainGridProps) {
  const testId = () => props["data-testid"] ?? "option-chain-grid";
  const [side, setSide] = createSignal<ChainSide>("CE");
  const [expanded, setExpanded] = createSignal(false);
  const [showOiIv, setShowOiIv] = createSignal(false);
  const wideScroll = createScrollOverflow(() => showOiIv());
  const narrowScroll = createScrollOverflow(() => showOiIv());

  const sorted = createMemo(() =>
    props.rows
      .filter((row) => row && Number.isFinite(row.strike))
      .slice()
      .sort((a, b) => a.strike - b.strike),
  );

  const atmIndex = createMemo(() => {
    const rows = sorted();
    let best = 0;
    for (let i = 1; i < rows.length; i++) {
      if (Math.abs(rows[i].strike - props.spot) < Math.abs(rows[best].strike - props.spot)) best = i;
    }
    return best;
  });

  const atmStrike = createMemo(() => sorted()[atmIndex()]?.strike);

  const visible = createMemo(() => {
    const rows = sorted();
    if (rows.length === 0 || expanded()) return rows;
    const start = Math.min(
      Math.max(0, atmIndex() - Math.floor(WINDOW / 2)),
      Math.max(0, rows.length - WINDOW),
    );
    return rows.slice(start, start + WINDOW);
  });

  // While loading, skeleton rows replace the ladder body entirely.
  const shownRows = createMemo(() => (props.loading ? [] : visible()));

  const activeFields = createMemo<readonly QuoteField[]>(() =>
    showOiIv() ? QUOTE_FIELDS : COMPACT_FIELDS,
  );

  const wideCols = createMemo(() =>
    showOiIv()
      ? [QUOTE_COL, QUOTE_COL, QUOTE_COL, QUOTE_COL, QUOTE_COL, STRIKE_COL, QUOTE_COL, QUOTE_COL, QUOTE_COL, QUOTE_COL, QUOTE_COL]
      : [COMPACT_QUOTE_COL, COMPACT_QUOTE_COL, COMPACT_QUOTE_COL, COMPACT_STRIKE_COL, COMPACT_QUOTE_COL, COMPACT_QUOTE_COL, COMPACT_QUOTE_COL],
  );

  const narrowCols = createMemo(() =>
    showOiIv()
      ? ["22%", "15.6%", "15.6%", "15.6%", "15.6%", "15.6%"]
      : ["26%", "24.6%", "24.6%", "24.6%"],
  );

  const summary = () => {
    if (props.loading) return "Option chain: loading.";
    const rows = sorted();
    if (rows.length === 0) return "Option chain: no strikes loaded.";
    const atm = atmStrike();
    return (
      `Option chain for spot ${props.spot.toLocaleString("en-IN")}, ${rows.length} strikes, ` +
      `ATM ${atm != null ? atm.toLocaleString("en-IN") : "—"}. ` +
      "CE and PE bid, ask and last per strike, with open interest and IV in the OI/IV view. Select a strike to add a leg."
    );
  };

  function pick(row: ChainGridRow, right?: ChainRight) {
    props.onPick?.(row.strike, right ?? (side() === "PE" ? "P" : "C"));
  }

  function rowStyle(row: ChainGridRow): Record<string, string> {
    const selected = props.selectedStrike === row.strike;
    return {
      "background-color": selected
        ? alpha(OPTIONS_SELECT, 0.14)
        : row.strike === atmStrike()
          ? OPTIONS_RAISED
          : "transparent",
      "border-bottom": `1px solid ${OPTIONS_BORDER}`,
    };
  }

  function strikeLabel(row: ChainGridRow): string {
    // Selected/ATM state is carried by the row fill and the ATM badge; a "› "
    // prefix or an inline suffix used to push the number into an ellipsis.
    return row.strike.toLocaleString("en-IN");
  }

  // The strike cell/button clip (overflow-hidden): centered nowrap content
  // wider than the cell would otherwise paint into the neighbouring quote.
  const atmBadge = () => (
    <Text component="span" size="xs" c={OPTIONS_MUTED} className="whitespace-nowrap text-ui-micro">
      {" ATM"}
    </Text>
  );

  return (
    <Box
      data-testid={testId()}
      role="group"
      aria-label="Option chain"
      aria-busy={props.loading ? true : undefined}
      aria-describedby="option-chain-grid-summary"
      tabIndex={0}
      bg={OPTIONS_SURFACE}
      c={OPTIONS_TEXT}
      className="flex h-full min-h-0 w-full max-w-full min-w-0 flex-col overflow-x-hidden focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-fin-primary"
    >
      <span id="option-chain-grid-summary" class="sr-only" data-testid="option-chain-grid-summary">
        {summary()}
      </span>
      <ToolbarRow className="min-h-[30px] shrink-0 px-2" gap={8}>
        <WorkspaceKicker>Chain</WorkspaceKicker>
        <Show
          when={!props.loading || props.spot > 0}
          fallback={<Skeleton h={12} w={64} data-testid="chain-skeleton-spot" />}
        >
          <Text component="span" size="xs" c={OPTIONS_MUTED} className={NUM}>
            {props.spot.toLocaleString("en-IN")}
          </Text>
        </Show>
        <Button
          size="xs"
          variant={showOiIv() ? "light" : "subtle"}
          data-testid="chain-oi-iv-toggle"
          aria-pressed={showOiIv()}
          onClick={() => setShowOiIv((value) => !value)}
          className="shrink-0"
        >
          OI/IV
        </Button>
        <Button
          size="xs"
          variant="subtle"
          data-testid="chain-expand"
          aria-expanded={expanded()}
          onClick={() => setExpanded((value) => !value)}
          className="ml-auto shrink-0"
        >
          {expanded() ? "Less" : "All"}
        </Button>
      </ToolbarRow>

      <Show when={sorted().length === 0 && !props.loading}>
        <Box className="flex min-w-0 flex-col">
          <WorkspaceState kind="empty" message="No chain" data-testid="chain-empty" />
          <Text
            component="span"
            size="xs"
            c={OPTIONS_MUTED}
            className="px-2 pb-1"
            data-testid="chain-empty-guidance"
          >
            No strikes for this expiry — pick another expiry or underlying.
          </Text>
        </Box>
      </Show>

      <Box
        data-testid="chain-grid-wide"
        className="hidden min-h-0 min-w-0 w-full max-w-full flex-1 flex-col md:flex"
      >
        <Show when={showOiIv() && wideScroll.overflowing() && sorted().length > 0}>
          <Box
            data-testid="chain-wide-scroll-hint"
            className="shrink-0 overflow-hidden border-b px-2 py-1 text-right"
            style={{ "border-color": OPTIONS_BORDER }}
          >
            <Text component="span" size="xs" c={OPTIONS_MUTED} className="whitespace-nowrap font-mono text-ui-micro">
              Scroll sideways for OI/IV →
            </Text>
          </Box>
        </Show>
        <div
          ref={wideScroll.setRef}
          data-testid="chain-wide-scroll"
          role="group"
          aria-label="CE and PE ladder by strike"
          className="min-h-0 min-w-0 w-full max-w-full flex-1 overflow-auto pb-2"
        >
          <table data-testid="chain-wide-table" class={`w-full ${showOiIv() ? "min-w-[960px]" : ""} table-fixed border-collapse text-ui-micro`}>
          <colgroup>
            <For each={wideCols()}>{(width) => <col style={{ width }} />}</For>
          </colgroup>
          <thead>
            <tr>
              <th colSpan={activeFields().length} class="px-1 py-1 text-center" style={{ color: OPTIONS_CALL }}>
                CE
              </th>
              <th class="px-1 py-1 text-center" style={{ color: OPTIONS_MUTED }}>
                Strike
              </th>
              <th colSpan={activeFields().length} class="px-1 py-1 text-center" style={{ color: OPTIONS_PUT }}>
                PE
              </th>
            </tr>
            <tr>
              <For each={activeFields()}>
                {(field) => (
                  <th class={`min-w-0 whitespace-nowrap px-1 py-1 text-right ${NUM}`} style={{ color: OPTIONS_MUTED }}>
                    {field.label}
                  </th>
                )}
              </For>
              <th class="whitespace-nowrap px-1 py-1 text-center" style={{ color: OPTIONS_MUTED }}>
                ₹
              </th>
              <For each={activeFields()}>
                {(field) => (
                  <th class={`min-w-0 whitespace-nowrap px-1 py-1 text-right ${NUM}`} style={{ color: OPTIONS_MUTED }}>
                    {field.label}
                  </th>
                )}
              </For>
            </tr>
          </thead>
          <tbody>
            <Show when={props.loading}>
              <For each={SKELETON_ROWS}>
                {(slot) => (
                  <tr
                    data-testid={`chain-skeleton-row-${slot}`}
                    aria-hidden="true"
                    style={{ "border-bottom": `1px solid ${OPTIONS_BORDER}` }}
                  >
                    <For each={activeFields()}>
                      {() => (
                        <td class="min-w-0 px-1 py-1 text-right">
                          <Skeleton h={12} w="72%" className="my-[2px] ml-auto" />
                        </td>
                      )}
                    </For>
                    <td class="min-w-0 overflow-hidden pl-1 pr-2 py-1 text-center">
                      <Skeleton h={12} w="62%" className="mx-auto my-[2px]" />
                    </td>
                    <For each={activeFields()}>
                      {(_field, index) => (
                        <td class={`min-w-0 ${index() === 0 ? "pl-2 pr-1" : "px-1"} py-1 text-right`}>
                          <Skeleton h={12} w="72%" className="my-[2px] ml-auto" />
                        </td>
                      )}
                    </For>
                  </tr>
                )}
              </For>
            </Show>
            <For each={shownRows()}>
              {(row) => (
                <tr data-testid={`chain-row-${row.strike}`} data-atm={row.strike === atmStrike()} data-selected={props.selectedStrike === row.strike} style={rowStyle(row)}>
                  <For each={activeFields()}>
                    {(field) => (
                      <td class="min-w-0 px-1 py-1 text-right">
                        <button
                          type="button"
                          data-testid={`chain-${row.strike}-CE-${field.key}`}
                          aria-label={quoteAriaLabel(strikeLabel(row), "CE", field.label, valueOf(row.ce, field.key))}
                          onClick={() => pick(row, "C")}
                          class={`w-full min-w-0 whitespace-nowrap text-right ${NUM}`}
                          style={{ color: OPTIONS_TEXT }}
                        >
                          {valueOf(row.ce, field.key)}
                        </button>
                      </td>
                    )}
                  </For>
                  <td class="min-w-0 overflow-hidden pl-1 pr-2 py-1 text-center">
                    <button
                      type="button"
                      data-testid={`chain-strike-${row.strike}`}
                      onClick={() => pick(row)}
                      class={`flex w-full min-w-0 flex-col items-center justify-center overflow-hidden whitespace-nowrap text-center ${NUM}`}
                      style={{ color: OPTIONS_ACCENT }}
                    >
                      {strikeLabel(row)}
                      <Show when={row.strike === atmStrike()}>{atmBadge()}</Show>
                    </button>
                  </td>
                  <For each={activeFields()}>
                    {(field, index) => (
                      <td class={`min-w-0 ${index() === 0 ? "pl-2 pr-1" : "px-1"} py-1 text-right`}>
                        <button
                          type="button"
                          data-testid={`chain-${row.strike}-PE-${field.key}`}
                          aria-label={quoteAriaLabel(strikeLabel(row), "PE", field.label, valueOf(row.pe, field.key))}
                          onClick={() => pick(row, "P")}
                          class={`w-full min-w-0 whitespace-nowrap text-right ${NUM}`}
                          style={{ color: OPTIONS_TEXT }}
                        >
                          {valueOf(row.pe, field.key)}
                        </button>
                      </td>
                    )}
                  </For>
                </tr>
              )}
            </For>
          </tbody>
          </table>
        </div>
      </Box>

      <Box
        data-testid="chain-grid-narrow"
        className="flex min-h-0 min-w-0 w-full max-w-full flex-1 flex-col md:hidden"
      >
        <ToolbarRow data-testid="chain-side-toggle" className="shrink-0 px-2" gap={8}>
          <For each={["CE", "PE"] as const}>
            {(option) => (
              <Button
                size="xs"
                variant={side() === option ? "light" : "subtle"}
                data-testid={`chain-side-${option}`}
                aria-pressed={side() === option}
                onClick={() => setSide(option)}
                style={{
                  color:
                    side() === option
                      ? option === "CE"
                        ? OPTIONS_CALL
                        : OPTIONS_PUT
                      : OPTIONS_MUTED,
                }}
              >
                {option}
              </Button>
            )}
          </For>
        </ToolbarRow>
        <Show when={showOiIv() && narrowScroll.overflowing() && sorted().length > 0}>
          <Box
            data-testid="chain-narrow-scroll-hint"
            className="shrink-0 overflow-hidden border-b px-2 py-1 text-right"
            style={{ "border-color": OPTIONS_BORDER }}
          >
            <Text component="span" size="xs" c={OPTIONS_MUTED} className="whitespace-nowrap font-mono text-ui-micro">
              Scroll sideways for OI/IV →
            </Text>
          </Box>
        </Show>
        <div
          ref={narrowScroll.setRef}
          data-testid="chain-narrow-scroll"
          role="group"
          aria-label={`${side()} ladder by strike`}
          className="min-h-0 min-w-0 w-full max-w-full flex-1 overflow-auto pb-2"
        >
          <table data-testid="chain-narrow-table" class={`w-full ${showOiIv() ? "min-w-[560px]" : ""} table-fixed border-collapse text-ui-micro`}>
          <colgroup>
            <For each={narrowCols()}>{(width) => <col style={{ width }} />}</For>
          </colgroup>
          <thead>
            <tr>
              <th class="whitespace-nowrap px-1 py-1 text-center" style={{ color: OPTIONS_MUTED }}>
                Strike
              </th>
              <For each={activeFields()}>
                {(field) => (
                  <th class={`min-w-0 whitespace-nowrap px-1 py-1 text-right ${NUM}`} style={{ color: OPTIONS_MUTED }}>
                    {field.label}
                  </th>
                )}
              </For>
            </tr>
          </thead>
          <tbody>
            <Show when={props.loading}>
              <For each={SKELETON_ROWS}>
                {(slot) => (
                  <tr
                    data-testid={`chain-narrow-skeleton-row-${slot}`}
                    aria-hidden="true"
                    style={{ "border-bottom": `1px solid ${OPTIONS_BORDER}` }}
                  >
                    <td class="min-w-0 overflow-hidden pl-1 pr-2 py-1 text-center">
                      <Skeleton h={12} w="62%" className="mx-auto my-[2px]" />
                    </td>
                    <For each={activeFields()}>
                      {(_field, index) => (
                        <td class={`min-w-0 ${index() === 0 ? "pl-2 pr-1" : "px-1"} py-1 text-right`}>
                          <Skeleton h={12} w="72%" className="my-[2px] ml-auto" />
                        </td>
                      )}
                    </For>
                  </tr>
                )}
              </For>
            </Show>
            <For each={shownRows()}>
              {(row) => (
                <tr data-testid={`chain-narrow-row-${row.strike}`} data-atm={row.strike === atmStrike()} data-selected={props.selectedStrike === row.strike} style={rowStyle(row)}>
                  <td class="min-w-0 overflow-hidden pl-1 pr-2 py-1 text-center">
                    <button
                      type="button"
                      data-testid={`chain-narrow-strike-${row.strike}`}
                      onClick={() => pick(row)}
                      class={`flex w-full min-w-0 flex-col items-center justify-center overflow-hidden whitespace-nowrap text-center ${NUM}`}
                      style={{ color: OPTIONS_ACCENT }}
                    >
                      {strikeLabel(row)}
                      <Show when={row.strike === atmStrike()}>{atmBadge()}</Show>
                    </button>
                  </td>
                  <For each={activeFields()}>
                    {(field, index) => (
                      <td class={`min-w-0 ${index() === 0 ? "pl-2 pr-1" : "px-1"} py-1 text-right`}>
                        <button
                          type="button"
                          data-testid={`chain-narrow-${row.strike}-${field.key}`}
                          aria-label={quoteAriaLabel(strikeLabel(row), side(), field.label, valueOf(side() === "CE" ? row.ce : row.pe, field.key))}
                          onClick={() => pick(row, side() === "PE" ? "P" : "C")}
                          class={`w-full min-w-0 whitespace-nowrap text-right ${NUM}`}
                          style={{ color: OPTIONS_TEXT }}
                        >
                          {valueOf(side() === "CE" ? row.ce : row.pe, field.key)}
                        </button>
                      </td>
                    )}
                  </For>
                </tr>
              )}
            </For>
          </tbody>
          </table>
        </div>
      </Box>
    </Box>
  );
}
