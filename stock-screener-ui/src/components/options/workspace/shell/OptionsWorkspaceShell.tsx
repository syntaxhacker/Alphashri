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
  const scrollToChain = () => {
    document.getElementById("options-workspace-right-slot")?.scrollIntoView?.({ block: "start" });
  };
  // A one-row grid gives the single non-build pane a definite height; the
  // three-column build grid keeps its mobile floors and desktop chain widths.
  const contentClass = () =>
    isBuild()
      ? "grid min-h-0 min-w-0 w-full max-w-full flex-1 grid-cols-1 gap-2 overflow-y-auto p-2 lg:grid-cols-[220px_minmax(0,1fr)_560px] lg:overflow-hidden"
      : "grid min-h-0 min-w-0 w-full max-w-full flex-1 grid-cols-1 grid-rows-1 gap-2 overflow-y-auto p-2 lg:overflow-hidden";
  // At 390 the payoff surface needs a real plot box, not the 129px the old
  // 260px floor left after tabs/toolbar/padding. The fixed bottom strip caps
  // the content scroller at ~264px, so the build centre is 340px: enough for a
  // 220px chart + controls while still letting the whole surface fit the
  // scroll window. Non-build panes keep the taller 420px headroom for replay.
  const centerClass = () =>
    isBuild()
      ? "order-1 flex min-h-[340px] min-w-0 flex-col lg:order-2 lg:min-h-0 lg:overflow-hidden"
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
      <Box data-testid="options-workspace-tabs-slot" className="min-w-0 shrink-0 px-2">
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
        {/* Both breakpoints need a flex column: the row stretch supplies the
            height, and the mobile floor keeps the payoff chart's flex-1 surface
            from collapsing in an auto-sized grid row. At 390 the floor fits the
            scroll viewport above the bottom strip, leaving ~160px for the chart.
            Outside Build the one-row grid supplies the full pane height instead. */}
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
      <Box
        data-testid="options-workspace-bottom-slot"
        className="min-h-0 min-w-0 shrink-0 overflow-hidden border-t"
        style={{ "border-color": OPTIONS_BORDER }}
      >
        {props.bottom}
      </Box>
    </Box>
  );
}
