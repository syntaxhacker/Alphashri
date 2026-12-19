import { Show, createEffect, createSignal, onCleanup, onMount } from "solid-js";
import type { JSX } from "solid-js";
// CollapsiblePanel — dense panel for the backtest right rail.
import { Badge, Divider, Text, Box } from "@/ui";
import * as palette from "@/ui/palette";
import { alpha } from "@/ui/alpha";
import {
  IconAdjustments,
  IconChartBar,
  IconChevronDown,
  IconChevronRight,
  IconSparkles,
  IconTimeline,
  IconTrade,
} from "@/components/common/Icons";
import type { BacktestPanelId } from "./useBacktestLayout";
interface CollapsiblePanelProps {
  id: BacktestPanelId;
  title: string;
  /** Short descriptor under the title; keeps the rail scannable when several panels are open. */
  subtitle?: string;
  badge?: JSX.Element;
  open: boolean;
  onToggle: () => void;
  /** Legacy share-of-rail sizing; retained for call compatibility. Panels now size to content inside the rail scrollport. */
  flexGrow?: number;
  /** Fixed body height (CSS length) so tables/workspaces get a reliable scrollport without squeezing sibling panels. */
  bodyHeight?: string;
  /** Optional max body height for content-height panels that scroll internally. */
  bodyMaxHeight?: string;
  children: JSX.Element;
}

const PANEL_META: Record<
  BacktestPanelId,
  { accent: string; icon: (props: { size?: number }) => JSX.Element }
> = {
  config: { accent: palette.PRIMARY, icon: IconAdjustments },
  results: { accent: palette.INFO, icon: IconChartBar },
  trades: { accent: palette.POSITIVE, icon: IconTrade },
  edge: { accent: palette.RADIX_VIOLET_DARK[9], icon: IconSparkles },
  walkforward: { accent: palette.WARNING, icon: IconTimeline },
};

/** R13: bottom scroll cue shows only while the body overflows and is not yet scrolled to the bottom. */
export function panelScrollCueVisible(overflowing: boolean, atBottom: boolean): boolean {
  return overflowing && !atBottom;
}

export function CollapsiblePanel(props: CollapsiblePanelProps) {
  // Mirror TanStackTable's scrollport: the body is a keyboard-focusable
  // region only while it actually overflows (role/tabIndex/aria-label
  // conditional), so non-overflowing panels add no extra Tab stop.
  let bodyEl: HTMLDivElement | undefined;
  let measureFrame = 0;
  let resizeObserver: ResizeObserver | null = null;
  let mutationObserver: MutationObserver | null = null;
  const [overflowing, setOverflowing] = createSignal(false);
  const [atBottom, setAtBottom] = createSignal(true);

  const measureBody = () => {
    const el = bodyEl;
    if (!el) {
      setOverflowing(false);
      setAtBottom(true);
      return;
    }
    setOverflowing(el.scrollHeight - el.clientHeight > 2 || el.scrollWidth - el.clientWidth > 2);
    setAtBottom(el.scrollHeight - el.clientHeight - el.scrollTop <= 2);
  };

  const onBodyScroll = () => {
    const el = bodyEl;
    if (el) setAtBottom(el.scrollHeight - el.clientHeight - el.scrollTop <= 2);
  };

  const scheduleMeasure = () => {
    if (measureFrame !== 0) return;
    if (typeof requestAnimationFrame !== "function") {
      measureBody();
      return;
    }
    measureFrame = requestAnimationFrame(() => {
      measureFrame = 0;
      measureBody();
    });
  };

  const observeBody = (el: HTMLDivElement | undefined) => {
    resizeObserver?.disconnect();
    resizeObserver = null;
    mutationObserver?.disconnect();
    mutationObserver = null;
    bodyEl = el;
    if (el && typeof ResizeObserver !== "undefined") {
      resizeObserver = new ResizeObserver(scheduleMeasure);
      resizeObserver.observe(el);
      const inner = el.firstElementChild;
      if (inner) resizeObserver.observe(inner);
    }
    // Fixed-height bodies keep the same box when their children change, so a
    // ResizeObserver alone would miss content that grew past the scrollport.
    if (el && typeof MutationObserver !== "undefined") {
      mutationObserver = new MutationObserver(scheduleMeasure);
      mutationObserver.observe(el, { childList: true, subtree: true, characterData: true });
    }
    scheduleMeasure();
  };

  onMount(() => {
    const onWindowResize = () => scheduleMeasure();
    window.addEventListener("resize", onWindowResize);
    onCleanup(() => {
      window.removeEventListener("resize", onWindowResize);
      resizeObserver?.disconnect();
      mutationObserver?.disconnect();
      if (measureFrame !== 0 && typeof cancelAnimationFrame === "function") cancelAnimationFrame(measureFrame);
    });
  });

  createEffect(() => {
    if (props.open) {
      scheduleMeasure();
    } else {
      // Drop stale overflow state so reopening a panel never flashes a cue
      // measured from its previous content.
      setOverflowing(false);
      setAtBottom(true);
    }
  });

  const meta = () => PANEL_META[props.id];
  const accent = () => meta().accent;
  const PanelIcon = () => {
    const Icon = meta().icon;
    return <Icon size={14} />;
  };

  return (
    <Box
      data-testid={`panel-${props.id}`}
      data-open={props.open ? "true" : "false"}
      className="flex flex-col min-h-0 min-w-0 border-t border-fin-border"
      style={{
        flex: "0 0 auto",
        "background-color": props.open ? palette.NT_BG : palette.SURFACE,
      }}
    >
      <button
        type="button"
        data-testid={`panel-toggle-${props.id}`}
        onClick={props.onToggle}
        aria-expanded={props.open}
        aria-controls={props.open ? `panel-body-${props.id}` : undefined}
        aria-labelledby={
          `panel-action-${props.id} panel-title-${props.id}` +
          (props.badge != null ? ` panel-badge-${props.id}` : "")
        }
        className="flex w-full min-w-0 items-center justify-start gap-2 px-2 rounded-none transition-colors text-left"
        style={{
          height: props.subtitle ? "44px" : "38px",
          background: props.open
            ? `linear-gradient(90deg, ${alpha(accent(), 0.16)} 0%, ${palette.SURFACE_ALT} 78%)`
            : palette.SURFACE,
          "border-left": `3px solid ${props.open ? accent() : "transparent"}`,
        }}
      >
        <span id={`panel-action-${props.id}`} className="sr-only">
          {props.open ? "Collapse" : "Expand"}
        </span>
        <span
          aria-hidden="true"
          style={{
            display: "grid",
            "place-items": "center",
            width: "22px",
            height: "22px",
            "flex-shrink": 0,
            "border-radius": "4px",
            color: accent(),
            "background-color": alpha(accent(), props.open ? 0.22 : 0.1),
          }}
        >
          <PanelIcon />
        </span>
        <Box className="flex min-w-0 flex-1 flex-col gap-0.5">
          <Text
            id={`panel-title-${props.id}`}
            size="xs"
            fw={700}
            style={{
              color: props.open ? palette.TEXT : palette.TEXT_MUTED,
              "letter-spacing": "0.5px",
              "line-height": 1.15,
              "white-space": "nowrap",
              overflow: "hidden",
              "text-overflow": "ellipsis",
            }}
          >
            {props.title}
          </Text>
          <Show when={props.subtitle}>
            <Text
              size="xs"
              c="dimmed"
              style={{
                "line-height": 1.1,
                "white-space": "nowrap",
                overflow: "hidden",
                "text-overflow": "ellipsis",
              }}
            >
              {props.subtitle}
            </Text>
          </Show>
        </Box>
        {props.badge != null && (
          <Badge
            id={`panel-badge-${props.id}`}
            size="xs"
            variant="light"
            style={{
              height: "18px",
              padding: "0 6px",
              "flex-shrink": 0,
              "max-width": "45%",
              overflow: "hidden",
              "font-weight": 700,
              color: accent(),
              "background-color": alpha(accent(), 0.16),
              border: `1px solid ${alpha(accent(), 0.32)}`,
            }}
          >
            {props.badge}
          </Badge>
        )}
        <span
          aria-hidden="true"
          style={{ display: "grid", "place-items": "center", "flex-shrink": 0, color: props.open ? accent() : palette.TEXT_MUTED }}
        >
          {props.open ? <IconChevronDown size={14} /> : <IconChevronRight size={14} />}
        </span>
      </button>
      <Divider />
      <Show when={props.open}>
        <div className="relative min-h-0 min-w-0 flex flex-col">
          <div
            ref={observeBody}
            id={`panel-body-${props.id}`}
            data-testid={`panel-body-${props.id}`}
            className="min-h-0 min-w-0 overflow-y-auto overflow-x-hidden flex flex-col"
            style={{
              flex: "0 0 auto",
              height: props.bodyHeight,
              "max-height": props.bodyMaxHeight,
            }}
            role={overflowing() ? "region" : undefined}
            tabIndex={overflowing() ? 0 : undefined}
            aria-label={overflowing() ? `${props.title} panel — scroll for more` : undefined}
            onScroll={onBodyScroll}
          >
            {props.children}
          </div>
          <Show when={panelScrollCueVisible(overflowing(), atBottom())}>
            <div
              aria-hidden="true"
              data-testid={`panel-scroll-cue-${props.id}`}
              className="pointer-events-none absolute inset-x-0 bottom-0 flex h-8 items-end justify-center pb-1"
              style={{ background: `linear-gradient(to top, ${palette.NT_BG} 15%, transparent 100%)` }}
            >
              <Text size="xs" c="dimmed">Scroll ↓</Text>
            </div>
          </Show>
        </div>
      </Show>
    </Box>
  );
}
