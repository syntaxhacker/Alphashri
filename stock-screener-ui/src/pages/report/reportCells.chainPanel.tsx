import { createEffect, createMemo, createSignal, onCleanup, Show } from "solid-js";
import type { JSX } from "solid-js";
import { Box, Button, Text } from "@/ui";
import * as palette from "@/ui/palette";
import { compositeOver } from "@/utils/contrast";
import { CompactPanel } from "@/components/common/compact";
import { TanStackTable } from "@/components/common/TanStackTable";
import type { TableColumnDef } from "@/components/common/TanStackTable";
import type { NiftyStrike } from "@/types/niftyReport";
import { sentimentCode, sentimentLabel, sentimentSign } from "./optionSentiment";
import {
  OI_CHAIN_MAX_HEIGHT,
  OI_CHAIN_METRICS,
  OI_CHAIN_MOBILE_ROW_PX,
} from "./reportCells.chainMetrics";
import { ReportPanelTitle } from "./reportCells.decision";
import {
  centreChainAtm,
  onChainRegionKeyDown,
} from "./reportCells.chainPanel.scroll";
import {
  ChainScrollCues,
  OI_CHAIN_CUE_LANE_PX,
  OI_CHAIN_H_FADE_STYLE,
} from "./reportCells.chainCues";

export { OI_CHAIN_CUE_LANE_PX };

// On a phone the slot is a fixed grid track, so the panel fills it instead of
// hugging five rows: the body then owns a definite height and the table scrolls
// inside it. At 1600 the `flex: 0 0 auto` hug is unchanged.
const OI_CHAIN_PANEL_CLASS = "min-w-0 min-h-0 max-[600px]:flex-1!";
const OI_CHAIN_PANEL_STYLE: JSX.CSSProperties = {
  "background-color": palette.TERM_BG,
  "border-color": palette.TERM_BORDER,
  // `contain: size` made the panel's intrinsic height zero, so the parent's
  // flex:1 stretched a five-row chain across the whole chart row. Layout/paint
  // isolation without size containment lets the panel hug its real rows.
  contain: "layout paint",
  // Containing block for the absolutely positioned scroll cue. No height is
  // added to the window: the cue floats over the chain's last partial row.
  position: "relative",
  // A definite width is mandatory here. With `flex: 0 0 auto` the panel is
  // intrinsically sized, but the TanStackTable inside declares `width: 100%`;
  // Chrome resolves that circular percentage against a ~1,000,000px cap. The
  // panel then overflows its 420px column and every right-aligned cell (strike,
  // signals, ΔOI numbers) lands off-screen — only the first cell's bar shows.
  // `align-self: flex-start` still hugs the rows vertically.
  width: "100%",
  flex: "0 0 auto",
  "align-self": "flex-start",
  // Definite px, never a percentage: the flex parent has no definite height and
  // `100%` collapsed the wrap to a header-only strip in the 1600 capture.
  // Five rows (~177px) still hug their content; a full ~782px chain caps here.
  "max-height": `${OI_CHAIN_MAX_HEIGHT}px`,
};

/**
 * Real ATM/wall row emphasis — no placeholder tint on the other rows.
 * The shared table's cells paint `background-color: inherit`, so a translucent
 * row tint is composited twice (row + cell) and the desk's blue/amber ink drops
 * below 4.5:1. Flatten the tint to one opaque layer over the table surface.
 */
const OI_CHAIN_FOCUS_STYLE: JSX.CSSProperties = {
  "background-color": compositeOver(palette.TERM_FLIP, palette.SURFACE, 0.1),
  "box-shadow": `inset 3px 0 0 ${palette.TERM_FLIP}`,
};

/**
 * TanStackTable paints padding/height/size inline on every cell. An `!important`
 * rule on the cell itself is the only way to keep the chain's own rhythm
 * without forking the shared table (a custom property on an ancestor loses to
 * the table's inline declaration). Font sizes reference the shared `--text-ui-*`
 * tokens, never a private px literal. `overflow-x: auto` is the real scroll cue
 * at 390: the seven-column chain keeps its full width instead of tearing values
 * mid-word to fit the phone. The inner table scroll area carries the vertical
 * overflow once the panel hits its max-height; a thin scrollbar is the cue.
 * At 390 the wrap is capped by its definite parent instead of the 360px cap, so
 * the table viewport (not a clipped panel body) is what scrolls and ATM centring
 * lands on rows the user can actually see.
 */
const OI_CHAIN_WRAP_CLASS = [
  "flex min-w-0 min-h-0 overflow-x-auto overflow-y-auto",
  "max-[600px]:max-h-full!",
  "[&_td]:[padding:4px_8px]!",
  "[&_td]:[height:26px]!",
  "[&_td]:[font-size:var(--text-ui-body)]!",
  "[&_th]:[padding:4px_8px]!",
  "[&_th]:[height:28px]!",
  "[&_th]:[font-size:var(--text-ui-micro)]!",
  "[&_thead_th]:[border-bottom:2px_solid_var(--color-fin-border)]!",
  // Sticky header boundary: the shadow paints a solid band under the header's
  // own border, masking the sub-pixel strip of the row scrolled behind it.
  // It is a paint-only rule, so no row height is stolen and ATM pinning is
  // unaffected.
  "[&_thead_th]:[box-shadow:0_3px_0_var(--color-fin-surface-alt)]!",
  "[&_td]:[text-overflow:clip]!",
  "[&_.paper-tanstack-scroll]:overflow-y-auto",
  "[&_.paper-tanstack-scroll]:[scrollbar-width:thin]",
  // Seven roomy columns are ~712px behind a ~374px phone window. At that
  // breakpoint, size the TanStack host and its scrollport to the table's
  // columns so neither clips or scrolls sideways: the focusable region then
  // owns x-scroll alone (arrow keys move what the finger drags) and PE ΔOI is
  // reachable in full. The 1600 compact chain keeps its full-width table.
  "max-[600px]:[&_.paper-tanstack-container]:[flex:none]!",
  "max-[600px]:[&_.paper-tanstack-container]:[width:max-content]!",
  "max-[600px]:[&_.paper-tanstack-scroll]:[width:max-content]!",
  "max-[600px]:[&_table]:[width:max-content]!",
  // The vertical cue floats over the bottom of the scrollport. Reserve its lane
  // in the scroller's own content so the last strike can always scroll clear of
  // the pill instead of ending underneath it.
  "[&_.paper-tanstack-scroll]:[padding-bottom:var(--oi-chain-cue-lane)]",
].join(" ");
const OI_CHAIN_WRAP_STYLE: JSX.CSSProperties = {
  height: "auto",
  // Same definite cap as the panel; `height: auto` keeps the five-row hug and
  // lets the table scroll area own the overflow once the rows exceed the cap.
  "max-height": `${OI_CHAIN_MAX_HEIGHT}px`,
  "overflow-x": "auto",
  "overflow-y": "auto",
  "--oi-chain-cue-lane": `${OI_CHAIN_CUE_LANE_PX}px`,
} as JSX.CSSProperties;

const OI_CHAIN_TABLE_STYLE: JSX.CSSProperties = { "min-width": 0 };

const OI_CHAIN_EXPAND_CLASS = "min-w-[22px] px-1 leading-none text-ui-micro";

export interface NiftyOiChainProps {
  strikes: NiftyStrike[];
  columns: TableColumnDef<NiftyStrike>[];
  getRowStyle: (row: NiftyStrike) => JSX.CSSProperties | undefined;
  getRowTestId: (row: NiftyStrike) => string | undefined;
  panelTestId: string;
  tableTestId: string;
  wrapTestId: string;
  wrapRef?: (el: HTMLDivElement | undefined) => void;
  onExpand?: () => void;
}

export function NiftyOiChain(props: NiftyOiChainProps) {
  // Phone keeps only the ATM pair, so the first row is the row the eye is on.
  // Its two SIG values get a stacked readout (CE line, then PE line) beside
  // the header key; the columns themselves stay untouched and horizontal
  // scroll stays optional. Stacked, not one line: the one-line strip garbled
  // at 390 when the two readings fought for the same 16px line.
  const mobileSig = createMemo(() => {
    const row = props.strikes[0];
    if (!row) return null;
    const read = (value: string | null | undefined, side: "CE" | "PE") => {
      const raw = String(value ?? "").trim();
      const code = sentimentCode(raw);
      // Free-text payloads ("Bullish"/"Bearish") are outside the LB/SB/SC/LU
      // registry; resolve their direction the same way the SIG badge does.
      const direction = code
        ? sentimentSign(raw, side)
        : /bull/i.test(raw)
          ? 1
          : /bear/i.test(raw)
            ? -1
            : 0;
      const short = code || (direction > 0 ? "BULL" : direction < 0 ? "BEAR" : "—");
      const tone =
        direction === 0 ? palette.TEXT_MUTED : direction > 0 ? palette.POSITIVE : palette.NEGATIVE;
      return {
        short,
        tone,
        title: `${sentimentLabel(raw) || "No sentiment reported"} (${side})`,
      };
    };
    return { ce: read(row.ce.sentiment, "CE"), pe: read(row.pe.sentiment, "PE") };
  });
  const focusOf = (row: NiftyStrike): boolean => {
    const strikeColumn = props.columns.find((c) => c.id === "strike") as
      | (TableColumnDef<NiftyStrike> & { chainRowFocus?: (row: NiftyStrike) => boolean })
      | undefined;
    return strikeColumn?.chainRowFocus?.(row) ?? false;
  };
  const rowStyle = (row: NiftyStrike): JSX.CSSProperties => ({
    ...props.getRowStyle(row),
    ...(focusOf(row) ? OI_CHAIN_FOCUS_STYLE : {}),
  });
  const rowAttributes = (row: NiftyStrike) => ({
    "data-chain-focus": focusOf(row) ? "1" : undefined,
  });

  const [hAtEnd, setHAtEnd] = createSignal(false);
  const measureHorizontal = (el: HTMLElement) => {
    const max = el.scrollWidth - el.clientWidth;
    setHAtEnd(max <= 2 || el.scrollLeft >= max - 2);
  };

  // The vertical cue is a floating pill, not a layout row: show it only while
  // the chain can still scroll down, and retire it at the end so it never sits
  // on the last strike. Defaults keep it visible until a real layout measures
  // it (happy-dom reports a 0×0 scrollport).
  const [vScrollable, setVScrollable] = createSignal(true);
  const [vAtEnd, setVAtEnd] = createSignal(false);

  let wrapEl: HTMLDivElement | undefined;
  const attachWrap = (el: HTMLDivElement | undefined) => {
    wrapEl = el;
    props.wrapRef?.(el);
  };

  createEffect(() => {
    const strikes = props.strikes;
    const columns = props.columns;
    if (strikes.length === 0 || columns.length === 0) return;
    // TanStack stamps rows on its own schedule. A microtask can run before
    // that; the zero-delay retry runs after layout, so the ATM row is present
    // when the phone viewport is scrolled.
    const centre = () => centreChainAtm(wrapEl);
    queueMicrotask(centre);
    const timer = setTimeout(centre, 0);
    // The table's own scrollport owns vertical overflow; the outer wrap can
    // also scroll when the panel cap is tighter. Watch both and retire the cue
    // only when neither has anything left to reveal.
    const scrollers = [
      wrapEl ?? null,
      wrapEl?.querySelector<HTMLElement>(".paper-tanstack-scroll") ?? null,
    ].filter((el): el is HTMLElement => el !== null);
    const measure = () => {
      let measured = false;
      let sawOverflow = false;
      let atEnd = true;
      for (const el of scrollers) {
        // happy-dom reports a 0×0 scrollport: leave the defaults alone until a
        // real layout can be measured.
        if (el.clientHeight === 0 && el.scrollHeight === 0) continue;
        measured = true;
        const max = el.scrollHeight - el.clientHeight;
        if (max <= 2) continue;
        sawOverflow = true;
        if (el.scrollTop < max - 2) atEnd = false;
      }
      if (!measured) return;
      if (!sawOverflow) {
        setVScrollable(false);
        setVAtEnd(true);
        return;
      }
      setVScrollable(true);
      setVAtEnd(atEnd);
    };
    measure();
    const measureTimer = setTimeout(measure, 0);
    // Same guard for the sideways cue: happy-dom's 0×0 scrollport is not a
    // measurement, a real browser's is.
    if (wrapEl && (wrapEl.scrollWidth !== 0 || wrapEl.clientWidth !== 0)) {
      measureHorizontal(wrapEl);
    }
    for (const el of scrollers) el.addEventListener("scroll", measure, { passive: true });
    onCleanup(() => {
      clearTimeout(timer);
      clearTimeout(measureTimer);
      for (const el of scrollers) el.removeEventListener("scroll", measure);
    });
  });

  return (
    <CompactPanel
      flush
      scrollable
      title={
        <span class="report-window-inner-title">
          <ReportPanelTitle>Option-chain OI (±750 ATM)</ReportPanelTitle>
        </span>
      }
      testId={props.panelTestId}
      action={
        <Box className="flex items-center gap-1">
          {/* The SIG badge leading bar means bullish/bearish, but its colour
              had no key. Name both colours in the header the badges sit under. */}
          <span
            data-testid="nifty-chain-signal-key"
            class="inline-flex items-center gap-1 whitespace-nowrap text-ui-micro"
            title="CE/PE SIG colour key — green bar: bullish · red bar: bearish"
          >
            <span
              aria-hidden="true"
              class="inline-block w-[3px] h-[11px] shrink-0 rounded-[1px]"
              style={{ "background-color": palette.POSITIVE }}
            />
            <span>BULL</span>
            <span
              aria-hidden="true"
              class="inline-block w-[3px] h-[11px] shrink-0 rounded-[1px] ml-1"
              style={{ "background-color": palette.NEGATIVE }}
            />
            <span>BEAR</span>
          </span>
          <Text
            data-testid="nifty-chain-scroll-cue"
            aria-hidden="true"
            className="inline-flex max-[600px]:hidden whitespace-nowrap text-ui-micro font-bold"
            style={{ color: palette.TEXT_MUTED }}
          >
            ⇄
          </Text>
          <Show when={props.onExpand}>
            <Button
              data-testid="nifty-oi-expand"
              size="sm"
              variant="subtle"
              aria-label="Expand the option chain"
              title="Expand the option chain"
              onClick={() => props.onExpand?.()}
              className={OI_CHAIN_EXPAND_CLASS}
            >
              ⤢
            </Button>
          </Show>
        </Box>
      }
      className={OI_CHAIN_PANEL_CLASS}
      style={OI_CHAIN_PANEL_STYLE}
    >
      <Show when={mobileSig()}>
        {(sig) => (
          <Box
            data-testid="nifty-chain-mobile-sig"
            class="hidden max-[600px]:flex flex-col shrink-0 gap-0.5 px-2 py-1 whitespace-nowrap text-ui-micro"
            style={{
              "background-color": palette.TERM_HEADER,
              "border-bottom": `1px solid ${palette.TERM_BORDER}`,
            }}
          >
            <span data-testid="nifty-chain-mobile-sig-ce" class="inline-flex items-center gap-1 leading-4 shrink-0">
              <span class="text-fin-text-muted">CE SIG</span>
              <span
                aria-hidden="true"
                class="inline-block w-[2px] h-[9px] shrink-0 rounded-[1px]"
                style={{ "background-color": sig().ce.tone }}
              />
              <span style={{ color: sig().ce.tone, "font-weight": 800 }} title={sig().ce.title}>
                {sig().ce.short}
              </span>
            </span>
            <span data-testid="nifty-chain-mobile-sig-pe" class="inline-flex items-center gap-1 leading-4 shrink-0">
              <span class="text-fin-text-muted">PE SIG</span>
              <span
                aria-hidden="true"
                class="inline-block w-[2px] h-[9px] shrink-0 rounded-[1px]"
                style={{ "background-color": sig().pe.tone }}
              />
              <span style={{ color: sig().pe.tone, "font-weight": 800 }} title={sig().pe.title}>
                {sig().pe.short}
              </span>
            </span>
          </Box>
        )}
      </Show>
      <Box
        ref={attachWrap}
        data-testid={props.wrapTestId}
        data-chain-row-height={OI_CHAIN_METRICS.rowHeight}
        data-chain-value-size={OI_CHAIN_METRICS.valueSize}
        data-chain-variant={props.columns.length <= 5 ? "compact" : "full"}
        data-chain-scroll="1"
        data-chain-h-scroll="1"
        data-chain-v-scroll="1"
        data-chain-sticky-mask="1"
        data-chain-mobile-row={OI_CHAIN_MOBILE_ROW_PX}
        role="region"
        aria-label="Option chain"
        tabIndex={0}
        onKeyDown={onChainRegionKeyDown}
        onScroll={(event: Event & { currentTarget: HTMLDivElement }) =>
          measureHorizontal(event.currentTarget)
        }
        className={OI_CHAIN_WRAP_CLASS}
        style={OI_CHAIN_WRAP_STYLE}
      >
        <TanStackTable<NiftyStrike>
          data={props.strikes}
          columns={props.columns}
          dataTestId={props.tableTestId}
          emptyMessage="No strikes for this expiry"
          fillContainer
          stickyHeader
          style={OI_CHAIN_TABLE_STYLE}
          getRowStyle={rowStyle}
          getRowAttributes={rowAttributes}
          getRowTestId={props.getRowTestId}
        />
      </Box>
      <Show when={!hAtEnd()}>
        <Box
          data-testid="nifty-chain-h-scroll-overlay"
          aria-hidden="true"
          className="pointer-events-none absolute bottom-0 right-0 top-1/2 z-10 hidden w-6 max-[600px]:block"
        >
          <Box
            data-testid="nifty-chain-h-scroll-fade"
            aria-hidden="true"
            className="absolute inset-0"
            style={OI_CHAIN_H_FADE_STYLE}
          />
        </Box>
      </Show>
      <ChainScrollCues
        hAtEnd={() => hAtEnd()}
        vScrollable={() => vScrollable()}
        vAtEnd={() => vAtEnd()}
      />
    </CompactPanel>
  );
}
