import { createEffect, createUniqueId, For, on, onCleanup, Show } from "solid-js";
import type { JSX } from "solid-js";
import { ActionIcon, Box, useMediaQuery } from "@/ui";
import { IconX } from "@/components/common/Icons";
import * as palette from "@/ui/palette";
import { pickTextColor } from "@/utils/contrast";
import { LocalPanelModal } from "./LocalPanelModal";
import { REPORT_FONT } from "./reportTokens";

export type DeskDockKey =
  | "flow"
  | "setup"
  | "alerts"
  | "market"
  | "strips"
  | "analytics"
  | "futures"
  | "itm";

// The desktop drawer is a side overlay, so opening a dock tab cannot steal
// height from the chart. The bar below stays pinned and clickable above it.
export const DESK_DOCK_OPEN_MIN_HEIGHT = 180;
/** The bar is the handle for the drawer; at 26px it read as a strip. */
export const DESK_DOCK_BAR_HEIGHT = 40;
/** Above Modal's z-[1300] backdrop: the bar must stay clickable while open. */
const DESK_DOCK_BAR_OPEN_Z = 1400;

interface DockHelp {
  label: string;
  /** Whole word used in the 390px tab bar. */
  short: string;
  shows: string;
  title: string;
}

export const DOCK_HELP: Record<DeskDockKey, DockHelp> = {
  flow: {
    label: "Delta",
    short: "Delta",
    shows: "positioning",
    title: "Delta positioning — where option writers are net long or short directional exposure.",
  },
  setup: {
    label: "Dealer gamma",
    short: "Gamma",
    shows: "regime",
    title: "Dealer gamma regime — long gamma dampens moves, short gamma amplifies them.",
  },
  market: {
    label: "IV skew",
    short: "IV",
    shows: "strikes",
    title: "Implied volatility skew across strikes.",
  },
  strips: {
    label: "Desk",
    short: "Desk",
    shows: "panels",
    title: "Desk panels — option walls and market breadth.",
  },
  analytics: {
    label: "Data",
    short: "Data",
    shows: "panels",
    title: "Data panels — the live trade tape and flow windows.",
  },
  futures: {
    label: "Futures basis",
    short: "Futures",
    shows: "basis",
    title: "Index futures basis — futures close against spot with open-interest change.",
  },
  itm: {
    label: "ITM PE flow",
    short: "ITM PE",
    shows: "premium",
    title: "ITM PE flow — put premium share of the option chain through the session.",
  },
  alerts: {
    label: "Alerts",
    short: "Alerts",
    shows: "log",
    title: "Alerts log — option open-interest bursts and risk alerts.",
  },
};

export function dockHelp(key: DeskDockKey): DockHelp {
  return DOCK_HELP[key];
}

export function dockLayout(narrow: boolean) {
  // One non-wrapping row at every width. Below 600 the tabs scroll inside
  // their own scroller behind the cue; wrapping them dropped "5 Data" onto a
  // second line and still cut "4 Desk" at the right edge.
  return {
    wrap: false,
    direction: "row" as const,
    height: `${DESK_DOCK_BAR_HEIGHT}px`,
    minHeight: `${DESK_DOCK_BAR_HEIGHT}px`,
    overflowX: "auto",
    overflowY: "hidden",
    showHint: !narrow,
  };
}

export interface DeskDockTab {
  key: DeskDockKey;
  label: string;
  /** Compact live value shown in the closed tab bar. */
  summary: JSX.Element;
  content: JSX.Element;
  /** Critical count, rendered as a red badge on the tab. */
  badge?: number;
  /** Fixed drawer height for content that needs it (the alert log); omit to
   *  hug the content so a 2-strip MARKET drawer is not 300px of black. */
  height?: number;
}

/**
 * Desk bottom dock — low-frequency panels live here; one drawer opens at a
 * time. Alt+1..5 toggles, Esc closes (handled on window).
 */
export function DeskDock(props: {
  tabs: DeskDockTab[];
  active: DeskDockKey | null;
  onActiveChange: (key: DeskDockKey | null) => void;
}) {
  const active = () => props.active;
  const mobile = useMediaQuery("(max-width: 600px)");
  const layout = () => dockLayout(mobile());
  const uid = createUniqueId();
  const activeTab = () => props.tabs.find((tab) => tab.key === active()) ?? null;
  let sheetEl: HTMLDivElement | undefined;
  let sheetTabsEl: HTMLDivElement | undefined;

  const toggle = (key: DeskDockKey) => props.onActiveChange(active() === key ? null : key);

  // The 390px tab strip is horizontally scrollable and opens on whichever
  // dock tab was tapped; without this the active label can sit off-screen
  // while its panel body is already correct. Desktop uses the drawer instead.
  createEffect(
    on(
      () => mobile() && active(),
      (key) => {
        if (!key || !sheetTabsEl) return;
        const tab = sheetTabsEl.querySelector<HTMLElement>(
          `[data-testid="desk-dock-sheet-tab-${key}"]`,
        );
        if (!tab || typeof tab.scrollIntoView !== "function") return;
        tab.scrollIntoView({ block: "nearest", inline: "nearest" });
      },
    ),
  );

  createEffect(() => {
    const tabs = props.tabs;
    const onKey = (event: KeyboardEvent) => {
      if (!event.altKey || event.ctrlKey || event.metaKey) return;
      const index = Number(event.key) - 1;
      if (!Number.isInteger(index) || index < 0 || index >= tabs.length) return;
      event.preventDefault();
      toggle(tabs[index].key);
    };
    window.addEventListener("keydown", onKey);
    onCleanup(() => window.removeEventListener("keydown", onKey));
  });

  // The mobile sheet is not a Modal, so it owns its own Escape/focus cycle.
  // Capture phase keeps the sheet's Tab handling ahead of the page.
  createEffect(() => {
    if (!mobile() || !activeTab()) return;
    const sheet = sheetEl;
    if (!sheet) return;
    sheet.querySelector<HTMLElement>('[data-testid="desk-dock-sheet-close"]')?.focus();

    const onSheetKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopImmediatePropagation();
        props.onActiveChange(null);
        return;
      }
      if (event.key !== "Tab" || event.altKey || event.ctrlKey || event.metaKey) return;
      const focusables = Array.from(
        sheet.querySelectorAll<HTMLElement>(
          'button:not([disabled]), a[href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])',
        ),
      ).filter((el) => !el.hasAttribute("hidden"));
      if (focusables.length === 0) return;
      const first = focusables[0];
      const last = focusables[focusables.length - 1];
      const current = document.activeElement as HTMLElement | null;
      if (!current || !sheet.contains(current) || !focusables.includes(current)) {
        event.preventDefault();
        first.focus();
      } else if (event.shiftKey && current === first) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && current === last) {
        event.preventDefault();
        first.focus();
      }
    };
    document.addEventListener("keydown", onSheetKey, true);
    onCleanup(() => document.removeEventListener("keydown", onSheetKey, true));
  });

  // A getter, not a boolean: the bar renders once, so a captured boolean would
  // freeze every tab in its initial (inactive) state while the drawer updated.
  const tabButton = (tab: DeskDockTab, index: number, isSelected: () => boolean) => {
    const help = dockHelp(tab.key);
    const selectedInk = () => pickTextColor(palette.PRIMARY);
    const subInk = () => (isSelected() ? selectedInk() : palette.TEXT_MUTED);
    const labelId = `${uid}-bar-label-${tab.key}`;
    const summaryId = `${uid}-bar-summary-${tab.key}`;
    const helpId = `${uid}-bar-help-${tab.key}`;
    // No aria-label: its static help text cannot contain the live value a
    // sighted user reads, so axe's label-content-name-mismatch fires. Mirror
    // the visible words at the current breakpoint, then let the title explain
    // the panel. The live summary is pulled in by IDREF because it changes.
    const labelledBy = () =>
      [labelId, !mobile() && tab.summary != null ? summaryId : "", helpId]
        .filter(Boolean)
        .join(" ");
    return (
      <button
        data-testid={`desk-dock-${tab.key}`}
        data-dock-tab={tab.key}
        data-dock-open={isSelected() ? "true" : "false"}
        type="button"
        aria-pressed={isSelected()}
        aria-labelledby={labelledBy()}
        title={help.title}
        onClick={() => toggle(tab.key)}
        class="flex items-center gap-1 min-w-0 shrink-0 h-[32px] px-2 py-0 rounded-sm whitespace-nowrap"
        style={{
          "background-color": isSelected() ? palette.PRIMARY : palette.SURFACE_ALT,
          color: isSelected() ? selectedInk() : palette.TEXT,
          // Shape as well as colour: an inset rail survives colour-blindness.
          "box-shadow": isSelected() ? `inset 0 3px 0 ${palette.BG}` : "none",
          "font-size": `${REPORT_FONT.body}px`,
          "font-weight": 800,
          "letter-spacing": "0.02em",
        }}
      >
        <span class="inline-flex items-center gap-1 whitespace-nowrap">
          <span class="font-semibold" style={{ color: subInk() }} aria-hidden="true">
            {index + 1}
          </span>{" "}
          <span class="max-[600px]:hidden">{help.label}</span>
          <span class="hidden max-[600px]:inline">{help.short}</span>{" "}
          {/* The qualifier lives in the title/help IDREF; repeating it in seven
              closed tabs stretched the bar into a wide, gappy row. */}
          <span class="hidden" style={{ color: subInk() }}>
            {help.shows}
          </span>
        </span>
        <Show when={tab.summary != null}>
          <span id={summaryId} class="font-normal max-[600px]:hidden" style={{ color: subInk() }}>
            {": "}
            {tab.summary}
          </span>
        </Show>
        <span class="font-bold" style={{ color: subInk() }} aria-hidden="true">
          {isSelected() ? "▾" : "▸"}
        </span>
        <span id={labelId} class="sr-only">
          {index + 1} {mobile() ? help.short : help.label}
        </span>
        <span id={helpId} class="sr-only">{help.title}</span>
        <Show when={tab.badge != null && tab.badge! > 0}>
          <span
            class="inline-flex items-center justify-center shrink-0 whitespace-nowrap min-w-[18px] h-[18px] rounded-[9px]"
            style={{
              padding: "1px 3px",
              "background-color": palette.NEGATIVE,
              color: palette.TEXT_ON_ACCENT,
              "font-size": `${REPORT_FONT.body}px`,
              "font-weight": 800,
              "line-height": 1,
            }}
          >
            {tab.badge}
          </span>
        </Show>
      </button>
    );
  };

  return (
    <Box
      data-testid="desk-dock-region"
      data-dock-mode={mobile() ? "sheet" : "overlay"}
      class={`flex flex-col min-w-0 min-h-0 w-full ${mobile() ? "overflow-hidden" : "relative overflow-visible"}`}
    >
      {/* Desktop: a right-edge drawer through the shared Modal chrome. It is a
          fixed overlay, so it never enters the flex column that sizes the chart. */}
      <Show when={!mobile() && activeTab()}>
        {(tab) => (
          <LocalPanelModal
            open
            variant="drawer"
            drawerWidth={760}
            title={`${props.tabs.findIndex((candidate) => candidate.key === tab().key) + 1} · ${dockHelp(tab().key).label}`}
            onClose={() => props.onActiveChange(null)}
          >
            <div
              data-testid="desk-dock-drawer"
              data-dock-mode="overlay"
              data-dock-min-height={String(DESK_DOCK_OPEN_MIN_HEIGHT)}
              class="flex flex-col min-h-[180px] min-w-0 h-full"
            >
              <div
                data-testid={`desk-dock-body-${tab().key}`}
                class="flex-1 min-h-0 overflow-auto p-1"
              >
                {tab().content}
              </div>
            </div>
          </LocalPanelModal>
        )}
      </Show>

      <Show when={mobile() && activeTab()}>
        <div
          id="desk-dock-drawer"
          data-testid="desk-dock-drawer"
          ref={(el) => (sheetEl = el)}
          role="dialog"
          aria-modal="true"
          aria-label={`Desk panel — ${dockHelp(active()!).label}`}
          tabIndex={-1}
          class="fixed z-50 bottom-0 left-0 right-0 border-t border-fin-border"
          style={{
            left: "0",
            right: "0",
            // The sticky app-mobile-nav-bar (h-11 = 44px, z-[1299]) paints
            // above this z-50 sheet; start below it so the close stays tappable.
            top: "44px",
            width: "auto",
            height: "calc(100% - 44px)",
            "max-height": "calc(100% - 44px)",
            "background-color": palette.TERM_BG,
            "background-image": "none",
            "border-top": `1px solid ${palette.TERM_BORDER}`,
            "box-shadow": "0 -8px 24px rgba(0,0,0,0.45)",
          }}
          onClick={(e) => e.stopPropagation()}
        >
          <div class="flex flex-col h-full min-h-0">
            <div
              class="flex items-center gap-1 h-[26px] min-h-[26px] px-2 border-b border-fin-border overflow-hidden"
              style={{ "background-color": palette.TERM_HEADER }}
            >
              {/* Only the tabs scroll. The close control sits outside the
                  scroller so it stays pinned inside the 390px viewport. */}
              <div
                data-testid="desk-dock-sheet-tabs"
                ref={(el) => (sheetTabsEl = el)}
                class="flex flex-1 min-w-0 items-center gap-1 overflow-x-auto"
              >
                <For each={props.tabs}>
                  {(tab) => (
                    <button
                      type="button"
                      data-testid={`desk-dock-sheet-tab-${tab.key}`}
                      aria-labelledby={`${uid}-drawer-label-${tab.key} ${uid}-drawer-help-${tab.key}`}
                      title={dockHelp(tab.key).title}
                      class="flex items-center gap-1 min-w-0 shrink-0 h-[24px] px-2 py-0 rounded-sm whitespace-nowrap"
                      style={{
                        "background-color":
                          active() === tab.key ? palette.PRIMARY : palette.SURFACE_ALT,
                        color:
                          active() === tab.key ? pickTextColor(palette.PRIMARY) : palette.TEXT,
                        "font-size": `${REPORT_FONT.body}px`,
                        "font-weight": 800,
                      }}
                      onClick={() => props.onActiveChange(tab.key)}
                    >
                      <span>{dockHelp(tab.key).label}</span>{" "}
                      {/* On a phone the bar is 390px wide; the long "shows"
                          qualifier is what clipped the labels. The labelledby
                          help span and title already carry it. */}
                      <span
                        class="max-[600px]:hidden"
                        style={{
                          color:
                            active() === tab.key
                              ? pickTextColor(palette.PRIMARY)
                              : palette.TEXT_MUTED,
                        }}
                      >
                        {dockHelp(tab.key).shows}
                      </span>
                      <span id={`${uid}-drawer-label-${tab.key}`} class="sr-only">
                        {dockHelp(tab.key).label}
                      </span>
                      <span id={`${uid}-drawer-help-${tab.key}`} class="sr-only">
                        {dockHelp(tab.key).title}
                      </span>
                    </button>
                  )}
                </For>
              </div>
              <ActionIcon
                size="small"
                variant="default"
                aria-label="Close desk dock"
                data-testid="desk-dock-sheet-close"
                onClick={() => props.onActiveChange(null)}
                className="relative z-10 shrink-0 ml-1 p-[2px] rounded-sm"
                style={{
                  "background-color": palette.TERM_HEADER,
                  "border-color": palette.TERM_BORDER,
                }}
              >
                <IconX size={12} />
              </ActionIcon>
            </div>
            <div
              data-testid={active() ? `desk-dock-body-${active()}` : undefined}
              class="flex-1 min-h-0 overflow-auto p-1"
            >
              {activeTab()?.content}
            </div>
          </div>
        </div>
      </Show>

      <Show when={!activeTab()}>
        <div
          data-testid="desk-dock-idle"
          class="flex-1 min-h-0 items-center justify-center px-2 max-[600px]:hidden"
        >
          <span class="text-ui-micro" style={{ color: palette.TEXT_MUTED }}>
            Select a desk panel below
          </span>
        </div>
      </Show>

      <div
        data-testid="desk-dock"
        data-dock-open={active() ? "true" : "false"}
        class="sticky bottom-0 z-20 mt-auto flex shrink-0 flex-nowrap items-center gap-1 px-2 overflow-x-hidden overflow-y-hidden"
        style={{
          "background-color": palette.TERM_HEADER,
          "border-top": `1px solid ${palette.TERM_BORDER}`,
          height: layout().height,
          "min-height": layout().minHeight,
          // The Modal backdrop covers the viewport; the handle bar must sit
          // above it so switching panels from the bar still works.
          "z-index": !mobile() && active() ? DESK_DOCK_BAR_OPEN_Z : undefined,
        }}
      >
        {/* Pinned outside the scroller: DESK BAY is never scrolled away or
            clipped, however many tabs the bar carries. */}
        <span
          data-testid="desk-dock-bay-label"
          class="shrink-0 whitespace-nowrap font-black tracking-[0.08em] text-ui-micro"
          style={{ color: palette.TEXT, "padding-right": "8px" }}
        >
          DESK BAY
        </span>
        <div
          data-testid="desk-dock-tabs"
          class="flex min-w-0 flex-1 flex-nowrap items-center gap-1 overflow-x-auto overflow-y-hidden"
          style={{ "scrollbar-width": "none" }}
        >
          <For each={props.tabs}>
            {(tab, index) => tabButton(tab, index(), () => active() === tab.key)}
          </For>
        </div>
        {/* In-flow cue: it takes layout space instead of overlaying a tab, so
            the last tab can always scroll fully clear of it. */}
        <span
          data-testid="desk-dock-scroll-cue"
          aria-hidden="true"
          class="hidden max-[600px]:flex shrink-0 items-center justify-center w-5 text-ui-micro font-bold"
          style={{ color: palette.TEXT_MUTED }}
        >
          ›
        </span>
        <Show when={layout().showHint}>
          <span
            data-testid="desk-dock-hint"
            class="ml-auto shrink-0 whitespace-nowrap text-ui-micro font-normal"
            style={{
              color: palette.TEXT_MUTED,
              "padding-left": "8px",
              "border-left": `1px solid ${palette.TERM_BORDER}`,
              "font-size": `${REPORT_FONT.micro}px`,
            }}
          >
            ALT+1..{props.tabs.length} · ESC
          </span>
        </Show>
      </div>
    </Box>
  );
}
