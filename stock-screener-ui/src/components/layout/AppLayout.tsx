import { Show, Suspense, createEffect, createSignal, lazy, onCleanup, type JSX } from "solid-js";
import { useLocation } from "@solidjs/router";
import { useDisclosure } from "@/ui/hooks";
import { Box, Divider, ActionIcon } from "@/ui";
import * as palette from "@/ui/palette";
import { useMediaQuery } from "@/ui/hooks";
import { IconMenu2 } from "../common/Icons";
import { NavbarNested } from "./NavbarNested";
import { SidebarHeader } from "./SidebarHeader";
import { useSurgeAlertTotal } from "../notifications/useSurgeAlertTotal";
import { useNotifierStore } from "@/state/notifierStore";
import { useOrderFlowFeedHealth } from "@/hooks/useOrderFlowFeedHealth";

interface AppLayoutProps {
  children?: JSX.Element;
}

const MD_BREAKPOINT = "(min-width: 900px)";

/** Expanded rail fits the longest 15-char mono label ("STRATEGY RUNNER",
 *  "SECTOR ANALYSIS": ~119px of glyphs + tracking at the 12px micro tier)
 *  plus the 20px icon slot and row gaps/padding, with breathing room. */
const NAV_WIDTH_EXPANDED = 176;
const NAV_WIDTH_COLLAPSED = 48;

// Closed-by-default overlays: both chunks are requested on first open instead
// of riding the initial shell bundle. Their props/markup are unchanged; the
// Suspense boundary keeps a pending chunk from suspending the routed page.
const NotificationsDrawer = lazy(() =>
  import("../notifier/NotificationsDrawer").then((m) => ({ default: m.NotificationsDrawer })),
);
const NotificationsPanel = lazy(() =>
  import("../notifications/NotificationsPanel").then((m) => ({ default: m.NotificationsPanel })),
);

export function AppLayout(props: AppLayoutProps) {
  const location = useLocation();
  const [mobileOpened, { toggle: toggleMobile, close: closeMobile }] = useDisclosure();
  const [desktopCollapsed, { toggle: toggleDesktop }] = useDisclosure(false);
  // Only one navigation tree is mounted at a time: the hidden permanent drawer
  // used to keep all 19 links (and the news poller) alive on phones.
  const isDesktop = useMediaQuery(MD_BREAKPOINT, undefined, { noSsr: true });
  const [notifOpen, setNotifOpen] = createSignal(false);
  const [surgeOpen, setSurgeOpen] = createSignal(false);
  const [notifRefreshKey, setNotifRefreshKey] = createSignal(0);
  // Read-through accessor: the surge total refetches when the key bumps.
  const surgeTotal = useSurgeAlertTotal(notifRefreshKey);
  // Global notifier: the shell consumer starts the 15 s bell poll; the
  // drawer joins the same refcount while it is open (plan §3.1).
  const notifier = useNotifierStore();
  // Global order-flow feed health: surfaces socket/feed failures even when the
  // user is not on /orderflow. Runs for the whole authenticated shell.
  useOrderFlowFeedHealth();
  const navWidth = () => (desktopCollapsed() ? NAV_WIDTH_COLLAPSED : NAV_WIDTH_EXPANDED);

  // The desk dock drawer is portaled to <body>, outside #app-shell; publish the
  // nav width on the root so the bottom sheet aligns with the main column.
  createEffect(() => {
    document.documentElement.style.setProperty("--app-nav-width", `${navWidth()}px`);
    // The mobile bar already reserves the navigation gutter in flow. Publishing
    // 0px lets standalone CompactPage headers skip their fallback inset so the
    // title still lines up with the panel below it.
    document.documentElement.style.setProperty("--app-mobile-nav-gutter", "0px");
    onCleanup(() => {
      document.documentElement.style.removeProperty("--app-nav-width");
      document.documentElement.style.removeProperty("--app-mobile-nav-gutter");
    });
  });

  const handleNotifOpen = () => setNotifOpen(true);
  const handleNotifClose = () => {
    setNotifOpen(false);
    setNotifRefreshKey((key) => key + 1);
  };
  // Transitional surge bridge (decision a): the legacy panel stays reachable
  // from the drawer until the phase-2 #11 surge cutover (PLAN §5.2/§6.10).
  const handleOpenSurgeAlerts = () => {
    setNotifOpen(false);
    setSurgeOpen(true);
  };
  const handleSurgeClose = () => {
    setSurgeOpen(false);
    setNotifRefreshKey((key) => key + 1);
  };

  const drawerContent = () => (
    <NavbarNested
      activePath={location.pathname}
      collapsed={desktopCollapsed()}
      onMobileNavigate={closeMobile}
    />
  );

  return (
    <Box
      // `overflow-x: clip` (not hidden) keeps the shell from ever becoming a
      // horizontal scroll container: a fixed, closed overlay parked off-screen
      // must not be reachable by a focus/scrollIntoView shift.
      className="flex h-screen overflow-x-clip overflow-y-hidden bg-fin-bg"
      style={{
        // Paint containment stops nested scrollers' overflow from inflating
        // the document scrollHeight (viewport containment contract): every
        // route's own scrollport still scrolls inside the shell.
        contain: "paint",
      }}
      id="app-shell"
      data-testid="app-shell"
    >
      <Show when={notifOpen()}>
        <Suspense fallback={null}>
          <NotificationsDrawer
            opened={notifOpen()}
            onClose={handleNotifClose}
            onOpenSurgeAlerts={handleOpenSurgeAlerts}
          />
        </Suspense>
      </Show>
      <Show when={surgeOpen()}>
        <Suspense fallback={null}>
          <NotificationsPanel opened={surgeOpen()} onClose={handleSurgeClose} />
        </Suspense>
      </Show>

      <Show when={!isDesktop()}>
        <>
        {/* Scrim + solid drawer surface: without them the temporary drawer
            was transparent, so page content showed through and labels
            collided with the table behind. Scrim dims at the shared modal
            overlay token and closes on click; the drawer (1300) stays above. */}
        <Show when={mobileOpened()}>
          <div
            data-testid="app-mobile-nav-scrim"
            aria-hidden="true"
            onClick={() => closeMobile()}
            className="fixed inset-0 z-[1299]"
            style={{ "background-color": palette.alpha(palette.BG, 0.78) }}
          />
        </Show>
        <div
          data-testid="app-mobile-drawer"
          className="fixed inset-y-0 left-0 z-[1300] box-border min-h-0 w-[168px] flex-col overflow-hidden border-r border-fin-border bg-fin-surface"
          style={{ display: mobileOpened() ? "flex" : "none" }}
        >
          <SidebarHeader
            mobile
            surgeTotal={surgeTotal()}
            notifierUnread={notifier.store.unreadCount}
            notificationsOpen={notifOpen()}
            onToggleCollapse={toggleDesktop}
            onOpenNotifications={handleNotifOpen}
          />
          <Divider />
          {drawerContent()}
        </div>
        </>
      </Show>

      <Show when={isDesktop()}>
        <div
          id="app-navbar"
          data-testid="app-navbar"
          className="flex min-h-0 shrink-0 flex-col overflow-hidden transition-[width] duration-200 ease-in-out"
          style={{ width: `${navWidth()}px` }}
        >
          <SidebarHeader
            rail={desktopCollapsed()}
            surgeTotal={surgeTotal()}
            notifierUnread={notifier.store.unreadCount}
            notificationsOpen={notifOpen()}
            onToggleCollapse={toggleDesktop}
            onOpenNotifications={handleNotifOpen}
          />
          <Divider />
          {drawerContent()}
        </div>
      </Show>

      <Box
        component="main"
        className="flex-1 min-w-0 min-h-0 overflow-hidden bg-fin-bg flex flex-col"
        id="app-main"
        data-testid="app-main"
      >
        {/* Below 900px the rail is a temporary drawer. Its toggle lives in a
            real 44px-tall bar pinned to the top of this scroll column instead
            of floating over the page, so every header starts underneath it and
            no title is clipped by the control (390px used to read "ptions
            replay"). The bar is sticky, so it keeps the gutter while scrolling. */}
        <Show when={!isDesktop()}>
          <div
            data-testid="app-mobile-nav-bar"
            className="sticky top-0 z-[1299] flex h-11 shrink-0 items-center bg-fin-bg px-1"
          >
            <ActionIcon
              aria-label="Toggle navigation"
              onClick={toggleMobile}
              data-testid="app-mobile-nav-toggle"
              size={36}
              variant="outline"
              className="rounded-fin"
            >
              <IconMenu2 size={18} />
            </ActionIcon>
          </div>
        </Show>

        <Box className="flex-1 min-h-0 flex flex-col w-full">{props.children}</Box>
      </Box>
    </Box>
  );
}
