import { Show, onCleanup, onMount } from "solid-js";
import { IconBell, IconChevronLeft, IconChevronRight } from "../common/Icons";
import { ActionIcon, Badge, Box, Stack, Text, Tooltip, typeSize } from "@/ui";
import * as palette from "@/ui/palette";
import { setMobileDrawerOpen } from "@/state/ui";
import NewsPanel2 from "../news/NewsPanel";
import { MarketStatus, MarketTicker } from "./MarketTicker";
import { surgeAriaLabel, surgeBadgeText, surgeTooltip } from "../notifications/surgeAlertCount";
import { MarketBreadthPill } from "../common/MarketBreadthPill";

const CONTROL_SIZE = 22;
const CONTROL_GAP = "4px";

export interface SidebarHeaderProps {
  /** Desktop rail collapsed to 64px. Ignored inside the mobile drawer. */
  rail?: boolean;
  /** Rendered inside the temporary (mobile) drawer. */
  mobile?: boolean;
  /** Unread surge alerts for today (NOT the all-time row count). */
  surgeTotal: number;
  /**
   * Unread global-notifier events. When supplied (even 0) the bell switches to
   * the combined count with the generalised "Notifications, N unread" label
   * and a 99+ badge cap; when omitted the legacy surge-only label/badge apply.
   */
  notifierUnread?: number;
  /** Drawer open state, reflected as `aria-expanded` on the bell. */
  notificationsOpen?: boolean;
  onToggleCollapse: () => void;
  onOpenNotifications: () => void;
}

function boundedUnread(value: number): number {
  return Number.isFinite(value) ? Math.max(0, Math.trunc(value)) : 0;
}

function count99(unread: number): string {
  const n = boundedUnread(unread);
  return n > 99 ? "99+" : String(n);
}

/**
 * Sidebar chrome that replaced the removed top app bar: brand, market state,
 * news, notifications and the collapse toggle. Memoised because AppLayout
 * re-renders on notification/route changes while these props rarely move.
 */
export function SidebarHeader(props: SidebarHeaderProps) {
  const collapsed = () => (props.rail ?? false) && !(props.mobile ?? false);
  // The mobile drawer only ever shows the expanded chrome, so its nodes get a
  // suffix: both drawers stay mounted and duplicate test ids would break
  // strict-mode queries.
  const testId = (id: string) => (props.mobile ? `${id}-mobile` : id);
  const combinedMode = () => props.notifierUnread != null;
  const effectiveUnread = () =>
    boundedUnread(props.surgeTotal) + boundedUnread(props.notifierUnread ?? 0);
  const badgeText = () =>
    combinedMode()
      ? effectiveUnread() > 0
        ? count99(effectiveUnread())
        : null
      : surgeBadgeText(props.surgeTotal);
  // Badge and spoken label both cap at 99+ (surgeAlertCount precedent,
  // plan §3.1): the pill never deforms the icon and the label stays short.
  const bellAriaLabel = () =>
    combinedMode()
      ? effectiveUnread() > 0
        ? `Notifications, ${count99(effectiveUnread())} unread`
        : "Notifications"
      : surgeAriaLabel(props.surgeTotal);
  const bellTooltip = () =>
    combinedMode()
      ? effectiveUnread() > 0
        ? `${count99(effectiveUnread())} unread`
        : "Notifications"
      : surgeTooltip(props.surgeTotal);
  let headerEl: HTMLDivElement | undefined;

  // AppLayout owns the toggle as local state, but this header is the child it
  // shows/hides. Mirror that visibility into the shared signal so page bands
  // can yield their rects to the overlay without editing AppLayout.
  onMount(() => {
    if (!props.mobile) return;
    const sync = () => setMobileDrawerOpen((headerEl?.getClientRects().length ?? 0) > 0);
    sync();
    const parent = headerEl?.parentElement;
    const observer = parent && typeof MutationObserver !== "undefined"
      ? new MutationObserver(sync)
      : undefined;
    observer?.observe(parent!, { attributes: true, attributeFilter: ["style"] });
    onCleanup(() => {
      observer?.disconnect();
      setMobileDrawerOpen(false);
    });
  });

  const bell = () => (
    <Tooltip label={bellTooltip()}>
      {/* Badge pill pinned to the control corner with spacing-token offsets
          (-top-1/-right-1 = 4px xs step); aria-hidden because the button's
          aria-label already speaks the count. */}
      <span className="relative inline-flex">
        <ActionIcon
          size={CONTROL_SIZE}
          onClick={props.onOpenNotifications}
          data-testid={testId("notif-bell")}
          aria-label={bellAriaLabel()}
          aria-expanded={props.notificationsOpen}
          variant="subtle"
        >
          <IconBell size={16} stroke={1.6} />
        </ActionIcon>
        <Show when={badgeText()}>
          {(text) => (
            <span aria-hidden="true" className="absolute -top-1 -right-1 z-10">
              <Badge
                color="error"
                variant="filled"
                size="xs"
                className="font-mono tabular-nums"
                data-testid={testId("notif-badge")}
              >
                {text()}
              </Badge>
            </span>
          )}
        </Show>
      </span>
    </Tooltip>
  );

  const collapse = () => props.mobile ? null : (
    <Tooltip label={collapsed() ? "Expand sidebar" : "Collapse sidebar"}>
      <ActionIcon
        size={CONTROL_SIZE}
        onClick={props.onToggleCollapse}
        aria-label="Toggle sidebar"
        data-testid="sidebar-collapse-toggle"
        variant="subtle"
      >
        <Show when={collapsed()} fallback={<IconChevronLeft size={16} />}>
          <IconChevronRight size={16} />
        </Show>
      </ActionIcon>
    </Tooltip>
  );

  return (
    <Box
      ref={(el: HTMLDivElement) => { headerEl = el; }}
      data-testid={testId("app-sidebar-header")}
      className="flex flex-col items-stretch gap-2 flex-shrink-0"
      style={{
        "padding-left": collapsed() ? 0 : "8px",
        "padding-top": "6px",
        "padding-bottom": "4px",
        display: "flex",
        "flex-direction": "column",
        "align-items": collapsed() ? "center" : "stretch",
        gap: "4px",
        "min-width": "0px",
        // The drawer is a fixed overlay over the page. An opaque header stops
        // the toolbar behind it bleeding through the ticker's reserved row.
        "background-color": props.mobile ? palette.BG : undefined,
      }}
    >
      <Show when={collapsed()} fallback={(
        <>
          <Box className="flex items-center justify-between min-w-0" style={{ gap: CONTROL_GAP, display: "flex", "align-items": "center", "justify-content": "space-between", "min-width": "0px" }}>
            <Text
              id={testId("app-logo")}
              data-testid={testId("app-logo")}
              fw={700}
              style={{ "font-size": `${typeSize("body")}px`, "line-height": 1, "letter-spacing": "-0.02em", "white-space": "nowrap" }}
            >
              Alphashri
            </Text>
            <Stack direction="row" align="center" gap={CONTROL_GAP}>
              <NewsPanel2 />
              {bell()}
              {collapse()}
            </Stack>
          </Box>
          <MarketBreadthPill testId={testId("market-breadth-pill")} />
        </>
      )}>
        {/* Rail collapsed: expand toggle on top, bell under it — a global
            notifier must stay reachable in collapsed mode (PLAN §4.1). */}
        <Stack direction="column" align="center" justify="center" gap={CONTROL_GAP}>
          {collapse()}
          {bell()}
        </Stack>
      </Show>
      <MarketStatus compact={collapsed()} />
      <Show when={!collapsed()}>
        <MarketTicker variant="tape" mobile={props.mobile} />
      </Show>
    </Box>
  );
}
