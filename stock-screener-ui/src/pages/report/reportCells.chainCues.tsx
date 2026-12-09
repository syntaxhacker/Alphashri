import { Show } from "solid-js";
import type { JSX } from "solid-js";
import { Box, Text } from "@/ui";
import * as palette from "@/ui/palette";

/**
 * Height the floating bottom cue lane reserves inside the chain scroller. The
 * pill is a 12px line + 4px vertical padding = 16px; the extra 6px keeps the
 * last strike's ink clear of it, not merely touching.
 */
export const OI_CHAIN_CUE_LANE_PX = 22;

/**
 * The desk window shows only ~6 rows of a ~29-row chain. A thin scrollbar is
 * easy to miss, so an aria-hidden gradient fades the last partial row into the
 * table surface and a separate, readable label names the gesture. Both live in
 * one overlay with no border and no layout height — vertical scrolling is still
 * owned by the chain's own scroll area, and the sticky header is untouched.
 */
/**
 * The phone chain track ends flush with the pinned DESK BAY bar. An overlay
 * anchored at `bottom-0` loses the lower half of both cue pills to that edge,
 * so the phone breakpoint reserves the pill's own height as bottom padding and
 * lifts the pills inside the visible window. Both cues share the one overlay;
 * the opaque pills still mask the clipped partial row behind them.
 */
const OI_CHAIN_SCROLL_CUE_CLASS =
  "pointer-events-none absolute inset-x-0 bottom-0 z-10 flex justify-end px-2 pb-1 pt-3 max-[600px]:pb-[var(--oi-chain-cue-lane)]";
const OI_CHAIN_SCROLL_CUE_STYLE: JSX.CSSProperties = {
  position: "absolute",
  "--oi-chain-cue-lane": `${OI_CHAIN_CUE_LANE_PX}px`,
};
const OI_CHAIN_SCROLL_FADE_STYLE: JSX.CSSProperties = {
  background: `linear-gradient(to top, ${palette.SURFACE}, ${palette.alpha(palette.SURFACE, 0)})`,
};
/** Right-edge wash: clipped columns read as "more to the right", not a bug. */
export const OI_CHAIN_H_FADE_STYLE: JSX.CSSProperties = {
  background: `linear-gradient(to right, ${palette.alpha(palette.SURFACE, 0)}, ${palette.SURFACE})`,
};

/**
 * The old single sentence clipped to "SCROLL FO" in the 390px chain and its
 * glyphs printed straight over the last row's ΔOI value. Two responsive runs
 * share one testid: the terse `scroll ↓` is the only one shown on the phone,
 * the full sentence is desk-only. The opaque, width-bounded pill masks the
 * faded partial row behind it instead of mixing ink with a live value, and it
 * stays inside the bottom-of-viewport overlay — never a new layout row.
 */
const OI_CHAIN_SCROLL_PILL_CLASS =
  "relative inline-flex max-w-full items-center overflow-hidden whitespace-nowrap rounded-sm px-2 py-0.5 text-ui-micro font-bold leading-none";
const OI_CHAIN_SCROLL_PILL_STYLE: JSX.CSSProperties = {
  "background-color": palette.TERM_HEADER,
  color: palette.TEXT_MUTED,
};
const OI_CHAIN_SCROLL_SHORT_CLASS = "hidden max-[600px]:inline uppercase";
const OI_CHAIN_SCROLL_LONG_CLASS = "inline max-[600px]:hidden uppercase";

/**
 * The sideways cue is hidden at the base breakpoint and becomes an opaque pill
 * on the phone only. It sits at the left of the bottom overlay so the vertical
 * `scroll ↓` pill keeps the right corner; both disappear at the scroll end.
 */
const OI_CHAIN_H_SCROLL_CUE_CLASS =
  "relative mr-auto hidden max-w-full max-[600px]:inline-flex items-center overflow-hidden whitespace-nowrap rounded-sm px-2 py-0.5 text-ui-micro font-bold leading-none";

export function ChainScrollCues(props: {
  hAtEnd: () => boolean;
  vScrollable: () => boolean;
  vAtEnd: () => boolean;
}) {
  return (
    <Show when={!props.hAtEnd() || (props.vScrollable() && !props.vAtEnd())}>
      <Box
        data-testid="nifty-chain-v-scroll-overlay"
        data-chain-cue-lane={OI_CHAIN_CUE_LANE_PX}
        className={OI_CHAIN_SCROLL_CUE_CLASS}
        style={OI_CHAIN_SCROLL_CUE_STYLE}
      >
        <Box
          data-testid="nifty-chain-v-scroll-fade"
          aria-hidden="true"
          className="absolute inset-0"
          style={OI_CHAIN_SCROLL_FADE_STYLE}
        />
        <Show when={!props.hAtEnd()}>
          <Text
            data-testid="nifty-chain-h-scroll-cue"
            className={OI_CHAIN_H_SCROLL_CUE_CLASS}
            style={OI_CHAIN_SCROLL_PILL_STYLE}
          >
            SCROLL →
          </Text>
        </Show>
        <Show when={props.vScrollable() && !props.vAtEnd()}>
          <Text
            data-testid="nifty-chain-v-scroll-cue"
            className={OI_CHAIN_SCROLL_PILL_CLASS}
            style={OI_CHAIN_SCROLL_PILL_STYLE}
          >
            <span data-chain-v-cue-copy="short" className={OI_CHAIN_SCROLL_SHORT_CLASS}>
              scroll ↓
            </span>
            <span data-chain-v-cue-copy="full" className={OI_CHAIN_SCROLL_LONG_CLASS}>
              Scroll for more strikes ↓
            </span>
          </Text>
        </Show>
      </Box>
    </Show>
  );
}
