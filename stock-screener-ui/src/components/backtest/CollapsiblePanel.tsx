import { Show, createEffect, createSignal, onCleanup, onMount } from "solid-js";
import type { JSX } from "solid-js";
// CollapsiblePanel — dense panel for the backtest right rail.
import { Box } from "@/ui";
import * as palette from "@/ui/palette";
import {
  IconAdjustments,
  IconChartBar,
  IconChartDots,
  IconChevronDown,
  IconSparkles,
  IconTimeline,
  IconTrade,
} from "@/components/common/Icons";
import type { BacktestPanelId } from "./useBacktestLayout";
interface CollapsiblePanelProps {
  id: BacktestPanelId;
  title: string;
  /** Kept for call compatibility; exposed to assistive tech as a description only. */
  subtitle?: string;
  badge?: JSX.Element;
  open: boolean;
  onToggle: () => void;
  /** @deprecated Panels fill the rail; retained for call compatibility. */
  flexGrow?: number;
  /** @deprecated Ignored: the body fills the rail. Retained for call compatibility. */
  bodyHeight?: string;
  /** @deprecated Ignored: the body fills the rail. Retained for call compatibility. */
  bodyMaxHeight?: string;
  children: JSX.Element;
}

const PANEL_META: Record<BacktestPanelId, (props: { size?: number }) => JSX.Element> = {
  config: IconAdjustments,
  results: IconChartBar,
  trades: IconTrade,
  edge: IconSparkles,
  walkforward: IconTimeline,
  montecarlo: IconChartDots,
};

/** One accent for the rail: colour marks an open panel, not its category. */
const ACCENT = palette.PRIMARY;

export function CollapsiblePanel(props: CollapsiblePanelProps) {
  // The body is a keyboard-focusable region only while it actually overflows
  // (role/tabIndex/aria-label conditional), so non-overflowing panels add no
  // extra Tab stop.
  let bodyEl: HTMLDivElement | undefined;
  let contentEl: HTMLDivElement | undefined;
  let toggleEl: HTMLButtonElement | undefined;
  let badgeEl: HTMLSpanElement | undefined;
  let measureFrame = 0;
  let resizeObserver: ResizeObserver | null = null;
  let mutationObserver: MutationObserver | null = null;
  let badgeObserver: MutationObserver | null = null;
  let savedScrollTop = 0;
  let restoreScroll = false;
  const [overflowing, setOverflowing] = createSignal(false);
  const [atBottom, setAtBottom] = createSignal(true);
  const [badgeText, setBadgeText] = createSignal("");
  const [badgeLabels, setBadgeLabels] = createSignal<string[]>([]);
  const [isEmpty, setIsEmpty] = createSignal(false);

  // The empty hint is a sibling of this content wrapper, so toggling the hint
  // cannot change the emptiness result (which would loop through the observer).
  const contentHasChildren = () => {
    const el = contentEl;
    if (!el) return false;
    return Array.from(el.childNodes).some(
      (node) =>
        node.nodeType === Node.ELEMENT_NODE ||
        (node.nodeType === Node.TEXT_NODE && (node.textContent ?? "").trim() !== ""),
    );
  };

  const measureBody = () => {
    const el = bodyEl;
    if (!el) {
      setOverflowing(false);
      setAtBottom(true);
      return;
    }
    if (restoreScroll) {
      const target = Math.min(savedScrollTop, Math.max(0, el.scrollHeight - el.clientHeight));
      el.scrollTop = target;
      if (Math.abs(el.scrollTop - target) <= 1) restoreScroll = false;
    }
    // The body is overflow-x-hidden, so only vertical overflow is scrollable.
    setOverflowing(el.scrollHeight - el.clientHeight > 2);
    setAtBottom(el.scrollHeight - el.clientHeight - el.scrollTop <= 2);
    setIsEmpty(!contentHasChildren());
  };

  const onBodyScroll = () => {
    const el = bodyEl;
    if (!el) return;
    savedScrollTop = el.scrollTop;
    setAtBottom(el.scrollHeight - el.clientHeight - el.scrollTop <= 2);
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
    }
    // The body is sized by the rail, so a ResizeObserver alone would miss
    // content that grew past the scrollport.
    if (el && typeof MutationObserver !== "undefined") {
      mutationObserver = new MutationObserver(scheduleMeasure);
      mutationObserver.observe(el, { childList: true, subtree: true, characterData: true });
    }
    scheduleMeasure();
  };

  const observeContent = (el: HTMLDivElement | undefined) => {
    contentEl = el;
    scheduleMeasure();
  };

  const syncBadge = () => {
    if (!badgeEl) {
      setBadgeText("");
      setBadgeLabels([]);
      return;
    }
    setBadgeText(
      (badgeEl.textContent ?? "")
        .replace(/[^\w\s]/g, " ")
        .replace(/\s+/g, " ")
        .trim(),
    );
    setBadgeLabels(
      Array.from(badgeEl.querySelectorAll("[aria-label]"))
        .map((el) => el.getAttribute("aria-label") ?? "")
        .filter(Boolean),
    );
  };

  const observeBadge = (el: HTMLSpanElement | undefined) => {
    badgeObserver?.disconnect();
    badgeObserver = null;
    badgeEl = el;
    if (el && typeof MutationObserver !== "undefined") {
      badgeObserver = new MutationObserver(syncBadge);
      badgeObserver.observe(el, {
        childList: true,
        subtree: true,
        characterData: true,
        attributes: true,
        attributeFilter: ["aria-label"],
      });
    }
    syncBadge();
  };

  onMount(() => {
    // The badge ref runs before its children are inserted; sync once after
    // mount so the description is present on first paint (the observer keeps
    // it current afterwards).
    syncBadge();
    measureBody();
    const onWindowResize = () => scheduleMeasure();
    window.addEventListener("resize", onWindowResize);
    onCleanup(() => {
      window.removeEventListener("resize", onWindowResize);
      resizeObserver?.disconnect();
      mutationObserver?.disconnect();
      badgeObserver?.disconnect();
      if (measureFrame !== 0 && typeof cancelAnimationFrame === "function")
        cancelAnimationFrame(measureFrame);
    });
  });

  createEffect(() => {
    if (props.open) {
      restoreScroll = true;
      scheduleMeasure();
    } else {
      if (bodyEl) savedScrollTop = bodyEl.scrollTop;
      // Drop stale overflow state so reopening a panel never flashes a cue
      // measured from its previous content.
      setOverflowing(false);
      setAtBottom(true);
    }
  });

  // If the body unmounts while it contains focus, hand focus back to the
  // header instead of dropping it on <body>.
  let wasOpen = props.open;
  createEffect(() => {
    const isOpen = props.open;
    if (wasOpen && !isOpen) {
      const active = document.activeElement as HTMLElement | null;
      if (!active || !active.isConnected || active === document.body || bodyEl?.contains(active)) {
        toggleEl?.focus({ preventScroll: true });
      }
    }
    wasOpen = isOpen;
  });

  const badgeDescription = () => {
    const text = badgeText();
    const labels = badgeLabels();
    if (!text && labels.length === 0) return "";
    const noun = props.id === "results" ? "results" : "items";
    const head = text ? `${text} ${noun}.` : "";
    return [head, ...labels.map((label) => (/[.!?]$/.test(label) ? label : `${label}.`))]
      .filter(Boolean)
      .join(" ");
  };

  const describedBy = () => {
    const ids: string[] = [];
    if (props.subtitle) ids.push(`panel-subtitle-${props.id}`);
    if (props.badge != null) ids.push(`panel-badge-desc-${props.id}`);
    return ids.length > 0 ? ids.join(" ") : undefined;
  };

  const PanelIcon = () => {
    const Icon = PANEL_META[props.id];
    return <Icon size={14} />;
  };

  return (
    <Box
      data-testid={`panel-${props.id}`}
      data-open={props.open ? "true" : "false"}
      className="flex min-h-0 min-w-0 flex-col border-t border-fin-border bg-fin-surface"
      style={{ flex: props.open ? "1 1 0" : "0 0 auto" }}
    >
      <h3 className="m-0 min-w-0 shrink-0">
        <button
          ref={(el) => (toggleEl = el)}
          type="button"
          data-testid={`panel-toggle-${props.id}`}
          onClick={props.onToggle}
          aria-expanded={props.open}
          aria-controls={props.open ? `panel-body-${props.id}` : undefined}
          aria-labelledby={`panel-title-${props.id}`}
          aria-describedby={describedBy()}
          className={`relative flex h-7 w-full min-w-0 cursor-pointer select-none items-center gap-2 rounded-none px-2 text-left transition-colors before:pointer-events-none before:absolute before:inset-0 before:bg-fin-state-hover before:opacity-0 before:transition-opacity before:content-[''] hover:before:opacity-100 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-[-2px] motion-reduce:transition-none motion-reduce:before:transition-none ${
            props.open ? "bg-fin-surface-alt" : "bg-fin-surface"
          }`}
          style={{
            // Open state: the amber edge names the active panel, and the
            // BORDER_CONTROL hairline gives the 1.16:1 SURFACE_ALT step a
            // full-width >= 3:1 boundary instead of a tint alone.
            "box-shadow": props.open
              ? `inset 2px 0 0 0 ${ACCENT}, inset 0 -1px 0 0 ${palette.BORDER_CONTROL}`
              : "none",
            "outline-color": palette.BORDER_FOCUS,
          }}
        >
          {props.subtitle && (
            <span id={`panel-subtitle-${props.id}`} className="sr-only">
              {props.subtitle}
            </span>
          )}
          <span
            aria-hidden="true"
            className="grid h-3.5 w-3.5 shrink-0 place-items-center"
            style={{ color: props.open ? ACCENT : palette.TEXT_MUTED }}
          >
            <PanelIcon />
          </span>
          <span
            id={`panel-title-${props.id}`}
            className={`min-w-0 flex-1 truncate text-ui-micro font-semibold ${
              props.open ? "text-fin-text" : "text-fin-text-muted"
            }`}
            title={props.subtitle ? `${props.title} — ${props.subtitle}` : props.title}
          >
            {props.title}
          </span>
          <Show when={props.badge != null}>
            <span
              ref={observeBadge}
              id={`panel-badge-${props.id}`}
              aria-hidden="true"
              className="max-w-[72px] shrink-0 truncate font-mono text-ui-micro tracking-[0.04em] text-fin-text-muted"
              title={badgeText() || undefined}
            >
              {props.badge}
            </span>
            <span id={`panel-badge-desc-${props.id}`} className="sr-only">
              {badgeDescription()}
            </span>
          </Show>
          <span
            aria-hidden="true"
            className="grid shrink-0 place-items-center text-fin-text-muted transition-transform duration-[120ms] motion-reduce:transition-none"
            style={{ transform: props.open ? "rotate(0deg)" : "rotate(-90deg)" }}
          >
            <IconChevronDown size={12} />
          </span>
        </button>
      </h3>
      <Show when={props.open}>
        <div
          ref={observeBody}
          id={`panel-body-${props.id}`}
          data-testid={`panel-body-${props.id}`}
          className="flex min-h-0 min-w-0 flex-1 flex-col overflow-x-hidden overflow-y-auto focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-[-2px]"
          style={{ "outline-color": palette.BORDER_FOCUS }}
          role={overflowing() ? "region" : undefined}
          tabIndex={overflowing() ? 0 : undefined}
          aria-label={
            overflowing()
              ? `${props.title} panel${atBottom() ? "" : " — scroll for more"}`
              : undefined
          }
          onScroll={onBodyScroll}
        >
          <div ref={observeContent} className="contents">
            {props.children}
          </div>
          <Show when={isEmpty()}>
            <p
              data-testid={`panel-empty-${props.id}`}
              className="m-0 px-2 py-2 text-ui-micro text-fin-text-muted"
            >
              No content
            </p>
          </Show>
        </div>
      </Show>
    </Box>
  );
}
