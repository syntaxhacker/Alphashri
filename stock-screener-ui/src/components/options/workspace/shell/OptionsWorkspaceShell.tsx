import { Box } from "@/ui";
import { OPTIONS_BG, OPTIONS_BORDER, OPTIONS_MUTED, OPTIONS_SURFACE, OPTIONS_TEXT } from "@/ui/palette";
import { Show, type JSX } from "solid-js";
import { WorkspaceViewTabs, type OptionsView } from "./WorkspaceViewTabs";

export { OPTIONS_VIEWS, type OptionsView } from "./WorkspaceViewTabs";

export interface OptionsWorkspaceShellProps {
  toolbar: JSX.Element;
  center: JSX.Element;
  leftRail?: JSX.Element;
  right?: JSX.Element;
  bottom?: JSX.Element;
  view: OptionsView;
  onViewChange: (view: OptionsView) => void;
  "data-testid"?: string;
  className?: string;
}

export function OptionsWorkspaceShell(props: OptionsWorkspaceShellProps) {
  const testId = () => props["data-testid"] ?? "options-workspace-shell";
  const isBuild = () => props.view === "build";
  const isReplay = () => props.view === "replay";
  const scrollToChain = () => {
    document.getElementById("options-workspace-right-slot")?.scrollIntoView?.({ block: "start" });
  };
  // Centred 1440px container (8px gaps/padding) inside the definite-height
  // app shell: the bottom strip stays pinned outside this scroller and the
  // slot children keep the height contract they were built on. A one-row
  // grid gives the single non-build pane a definite height; the three-column
  // build grid keeps its mobile floors and desktop chain widths.
  // Scroll owner per band (non-build): below xl this content grid scrolls;
  // at xl (1280px, ReplayPanel's own definite-height switch) it hides
  // overflow and the definite centre contract resumes unchanged. Build
  // keeps lg:overflow-hidden: its three-column definite contract is
  // already complete at lg.
  const contentClass = () =>
    isBuild()
      ? "grid min-h-0 min-w-0 mx-auto w-full max-w-[1440px] flex-1 grid-cols-1 gap-2 overflow-y-auto px-2 py-2 lg:grid-cols-[264px_minmax(0,1fr)_440px] lg:overflow-hidden"
      : "grid min-h-0 min-w-0 mx-auto w-full max-w-[1440px] flex-1 grid-cols-1 grid-rows-1 gap-2 overflow-y-auto px-2 py-2 lg:overflow-y-auto xl:overflow-hidden";
  // No mobile min-height on the build centre: in this definite-height scroll
  // grid, min-height:max-content collapses the auto row to ~0 and the legs
  // row paints over the payoff chart. The automatic minimum sizes the row to
  // the panel's content height (panel root: min-h-max/flex-none below lg).
  // Non-build panes keep the 420px floor inside their definite one-row grid.
  // Replay alone is content-height below xl (ReplayPanel h-auto with
  // max-[1279px] floors inside an overflow-hidden frame), so its centre is
  // h-auto/self-start until xl restores h-full/min-h-0/overflow-hidden —
  // a stretched definite centre would clip the panel's bottom cards at
  // 1024-1279px. Positions/Analytics keep the definite centre: their
  // internal scrollers own the scroll and their min-h-0 chart areas need
  // a definite height to size against.
  const centerClass = () =>
    isBuild()
      ? "order-1 flex min-w-0 flex-col lg:order-2 lg:min-h-0 lg:overflow-hidden"
      : isReplay()
        ? "order-1 flex h-auto min-h-[420px] min-w-0 flex-col self-start lg:order-2 lg:overflow-visible xl:h-full xl:min-h-0 xl:overflow-hidden"
        : "order-1 flex h-full min-h-[420px] min-w-0 flex-col self-stretch lg:order-2 lg:min-h-0 lg:overflow-hidden";

  return (
    <Box
      data-testid={testId()}
      bg={OPTIONS_BG}
      c={OPTIONS_TEXT}
      className={`flex h-[100dvh] min-h-0 w-full max-w-full flex-col overflow-hidden ${props.className ?? ""}`}
    >
      <Box
        data-testid="options-workspace-toolbar-slot"
        className="sticky top-0 z-10 min-w-0 shrink-0 border-b"
        style={{ "border-color": OPTIONS_BORDER }}
      >
        {props.toolbar}
      </Box>
      <Box
        data-testid="options-workspace-tabs-slot"
        className="mx-auto w-full max-w-[1440px] min-w-0 shrink-0 px-2"
      >
        <WorkspaceViewTabs value={props.view} onChange={props.onViewChange} />
      </Box>
      <Box
        data-testid="options-workspace-content"
        className={contentClass()}
      >
        {/* At 390 the chain sits below the payoff in this scroller, outside
            the first fold. The hint makes that scroll target discoverable;
            it scrolls to the right slot instead of duplicating the chain. */}
        <Show when={isBuild()}>
          <Box
            data-testid="options-workspace-chain-hint"
            className="order-0 min-w-0 border-b lg:hidden"
            style={{ "border-color": OPTIONS_BORDER, "background-color": OPTIONS_SURFACE }}
          >
            <button
              type="button"
              data-testid="options-workspace-chain-link"
              onClick={scrollToChain}
              className="flex w-full items-center justify-between gap-2 px-2 py-1.5 text-left font-mono text-ui-micro focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-fin-primary"
              style={{ color: OPTIONS_MUTED }}
            >
              <span>Option chain below</span>
              <span aria-hidden="true">↓</span>
            </button>
          </Box>
        </Show>
        {/* The picker's h-full needs a definite flex-column parent at 390. */}
        <Box
          data-testid="options-workspace-left-slot"
          className={
            isBuild()
              ? "order-3 flex min-h-[260px] min-w-0 flex-col lg:order-1 lg:min-h-0 lg:overflow-hidden"
              : "hidden"
          }
        >
          {props.leftRail}
        </Box>
        {/* Both breakpoints need a flex column: the desktop row stretch
            supplies the height; below lg the automatic minimum lets the auto
            row size to the panel's content height, so the payoff surface
            cannot overflow into the legs row below. Outside Build the
            one-row grid supplies the full pane height instead. */}
        <Box data-testid="options-workspace-center-slot" className={centerClass()}>
          {props.center}
        </Box>
        {/* Fixed-height chain and leg children overflow an auto-sized row onto
            the picker unless this slot is a flex column with a matching floor. */}
        <Box
          id="options-workspace-right-slot"
          data-testid="options-workspace-right-slot"
          className={
            isBuild()
              ? "order-2 flex min-h-[628px] min-w-0 flex-col lg:order-3 lg:min-h-0 lg:overflow-hidden"
              : "hidden"
          }
        >
          {props.right}
        </Box>
      </Box>
      <Show when={props.bottom != null}>
        <Box
          data-testid="options-workspace-bottom-slot"
          className="min-h-0 min-w-0 shrink-0 overflow-hidden border-t"
          style={{ "border-color": OPTIONS_BORDER }}
        >
          {props.bottom}
        </Box>
      </Show>
    </Box>
  );
}
