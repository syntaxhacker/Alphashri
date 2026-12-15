import { Show, createEffect, createSignal, onCleanup, onMount } from "solid-js";
import type { JSX } from "solid-js";
// CollapsiblePanel — dense panel for the backtest right rail.
import { Badge, Divider, Text, Box, Stack } from "@/ui";
import * as palette from "@/ui/palette";
import { IconChevronDown, IconChevronRight } from "@/components/common/Icons";
import type { BacktestPanelId } from "./useBacktestLayout";
interface CollapsiblePanelProps {
  id: BacktestPanelId;
  title: string;
  badge?: JSX.Element;
  open: boolean;
  onToggle: () => void;
  /** Share of free rail height when open (default 1 = equal). Layout fix: Results gets a larger share so its table scrollport survives small heights. */
  flexGrow?: number;
  children: JSX.Element;
}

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
    bodyEl = el;
    if (el && typeof ResizeObserver !== "undefined") {
      resizeObserver = new ResizeObserver(scheduleMeasure);
      resizeObserver.observe(el);
      const inner = el.firstElementChild;
      if (inner) resizeObserver.observe(inner);
    }
    scheduleMeasure();
  };

  onMount(() => {
    const onWindowResize = () => scheduleMeasure();
    window.addEventListener("resize", onWindowResize);
    onCleanup(() => {
      window.removeEventListener("resize", onWindowResize);
      resizeObserver?.disconnect();
      if (measureFrame !== 0 && typeof cancelAnimationFrame === "function") cancelAnimationFrame(measureFrame);
    });
  });

  createEffect(() => {
    if (props.open) scheduleMeasure();
  });

  return (
    <Box
      data-testid={`panel-${props.id}`}
      data-open={props.open ? "true" : "false"}
      className="flex flex-col min-h-0 min-w-0 border-t border-fin-border"
      style={{
        flex: props.open ? `${props.flexGrow ?? 1} 1 0` : "0 0 auto",
      }}
    >
      <button
        type="button"
        data-testid={`panel-toggle-${props.id}`}
        onClick={props.onToggle}
        aria-expanded={props.open}
        aria-controls={`panel-body-${props.id}`}
        aria-label={`${props.open ? "Collapse" : "Expand"} ${props.title}`}
        className="flex w-full items-center justify-start gap-2 px-2 h-[34px] rounded-none transition-colors"
        style={{
          "background-color": props.open ? palette.SURFACE_ALT : palette.BG,
        }}
      >
        <Stack direction="row" align="center" gap="xs" className="w-full">
          <Box className="place-items-center" style={{ display: "grid", "place-items": "center", color: palette.TEXT_MUTED }}>
            {props.open ? <IconChevronDown size={14} /> : <IconChevronRight size={14} />}
          </Box>
          <Text
            size="xs"
            fw={700}
            c="primary"
            style={{
              "font-weight": 700,
              "letter-spacing": "0.6px",
              flex: 1,
              "text-align": "left",
              "white-space": "nowrap",
              overflow: "hidden",
              "text-overflow": "ellipsis",
            }}
          >
            {props.title}
          </Text>
          {props.badge != null && (
            <Badge
              size="xs"
              style={{ height: "16px", "font-weight": 700, "background-color": palette.SURFACE_ALT }}
              variant="light"
            >
              {props.badge}
            </Badge>
          )}
        </Stack>
      </button>
      <Divider />
      <Show when={props.open}>
        <div className="relative flex-1 min-h-0 min-w-0 flex flex-col">
          <div
            ref={observeBody}
            id={`panel-body-${props.id}`}
            data-testid={`panel-body-${props.id}`}
            className="flex-1 min-h-0 min-w-0 overflow-auto flex flex-col"
            style={{ "container-type": "size" }}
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
              style={{ background: `linear-gradient(to top, ${palette.BG} 15%, transparent 100%)` }}
            >
              <Text size="xs" c="dimmed">Scroll ↓</Text>
            </div>
          </Show>
        </div>
      </Show>
    </Box>
  );
}
