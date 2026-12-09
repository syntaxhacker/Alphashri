import type { JSX } from "solid-js";
import { Show } from "solid-js";
import { Box, Text } from "@/ui";

/**
 * One labelled band of the options dock.
 *
 * The dock is a single narrow column, so hierarchy comes from a 40px header and
 * the shared type tiers — not from more hairlines. Sections are separated by
 * one `border-fin-border-subtle` rule inside the same surface; bodies use the
 * 12px panel padding and 12px inner gap so no two text runs touch.
 *
 * `compact` is the action-section variant (today: STRATEGY only). A data
 * section (chain, legs, payoff) earns the full 40px band because it carries a
 * table or chart; a section holding one control does not, so it collapses to a
 * 28px solid header on 8px body padding. The solid raised header plus the
 * caller's accent rail surface is what separates "something you set" from the
 * quieter data bands below and above it — without it every band reads the same.
 * No other consumer passes `compact`, so every other section stays identical.
 */
export function DockSection(props: {
  title: string;
  /** Replaces the title/meta row (the analytics strip owns its own labels). */
  header?: JSX.Element;
  /**
   * Drops the header band entirely. The analytics band passes this instead of
   * an empty `header`: the band is height-fixed, so reserving a blank 40px
   * header pushed its footer out of the band.
   */
  hideHeader?: boolean;
  /** Right-hand meta: a badge, a count, an amount. Never a second title. */
  meta?: JSX.Element;
  testId?: string;
  headerTestId?: string;
  /** Fill the remaining column height (the chain) instead of hugging content. */
  fill?: boolean;
  /**
   * Dense action-section treatment: 28px solid header, 8px body padding/gap.
   * Reserved for single-control sections (STRATEGY); data sections keep the
   * default 40px translucent band so the two kinds stay distinguishable.
   */
  compact?: boolean;
  /** Small muted qualifier beside the title (STRATEGY's "preset"). */
  titleCaption?: string;
  /** `false` for edge-to-edge bodies: charts and the chain table. */
  padded?: boolean;
  bodyClass?: string;
  /** `false` when the previous sibling already draws the hairline. */
  separated?: boolean;
  /** Extra classes on the outer section (e.g. a height cap for the chain). */
  className?: string;
  footer?: JSX.Element;
  children: JSX.Element;
}) {
  const padded = () => props.padded ?? true;
  const separated = () => props.separated ?? true;

  return (
    <Box
      data-dock-section=""
      data-testid={props.testId}
      className={`flex min-w-0 flex-col ${
        props.fill ? "min-h-0 flex-1" : "shrink-0"
      }${separated() ? " border-t border-fin-border-subtle" : ""}${
        props.className ? ` ${props.className}` : ""
      }`}
    >
      {!props.hideHeader ? (
      <Box
        data-testid={props.headerTestId}
        className={`flex shrink-0 items-center justify-between gap-3 ${
          props.compact ? "h-7 bg-fin-surface-alt" : "h-10 bg-fin-surface-alt/40"
        }${props.header ? "" : props.compact ? " px-3" : " px-4"}`}
      >
        <Show
          when={props.header}
          fallback={
            <>
              <Show
                when={props.titleCaption}
                fallback={
                  <Text
                    size="sm"
                    fw={600}
                    className="truncate font-mono uppercase tracking-[0.06em] text-fin-text"
                  >
                    {props.title}
                  </Text>
                }
              >
                {(caption) => (
                  <Box className="flex min-w-0 items-baseline gap-2">
                    <Text
                      size="sm"
                      fw={600}
                      className="truncate font-mono uppercase tracking-[0.06em] text-fin-text"
                    >
                      {props.title}
                    </Text>
                    <Box
                      component="span"
                      className="shrink-0 font-mono text-ui-micro uppercase tracking-[0.06em] text-fin-text-muted"
                    >
                      {caption()}
                    </Box>
                  </Box>
                )}
              </Show>
              <Show when={props.meta}>
                <Box className="flex shrink-0 items-center gap-2">{props.meta}</Box>
              </Show>
            </>
          }
        >
          {props.header}
        </Show>
      </Box>
      ) : null}

      <Box
        className={`flex min-w-0 flex-col ${props.compact ? "gap-2" : "gap-3"}${
          padded() ? (props.compact ? " px-2 py-2" : " px-3 py-3") : " min-h-0 flex-1"
        }${props.bodyClass ? ` ${props.bodyClass}` : ""}`}
      >
        {props.children}
      </Box>

      <Show when={props.footer}>
        <Box className="shrink-0">{props.footer}</Box>
      </Show>
    </Box>
  );
}
