import { createMemo, Show, type JSX } from "solid-js";
import { useNavigate } from "@solidjs/router";
import { Box, Text, ToolbarRow } from "@/ui";
import { OPTIONS_ACCENT, OPTIONS_MUTED, OPTIONS_TEXT } from "@/ui/palette";
import { ReplayPanel } from "@/pages/options-replay/ReplayPanel";

/**
 * `/options?view=replay&underlying=&expiry=` deep link. Only identity params are
 * read; the replay still resolves its own frames from the paper book.
 */
export function readReplayLink(
  search: string = typeof window === "undefined" ? "" : window.location.search,
): { underlying?: string; expiry?: string } {
  const params = new URLSearchParams(search);
  const underlying = params.get("underlying")?.trim().toUpperCase();
  const expiry = params.get("expiry")?.trim();
  return {
    ...(underlying ? { underlying } : {}),
    ...(expiry && /^\d{4}-\d{2}-\d{2}$/.test(expiry) ? { expiry } : {}),
  };
}

export interface ReplayWorkspaceProps {
  /** Explicit hints override the URL; the URL supplies them on a deep link. */
  underlying?: string;
  expiry?: string;
  positionId?: number | null;
  /** Host-supplied Greeks strip (the shared risk panel); no math is repeated here. */
  greeks?: JSX.Element;
  onCommitted?: (id: number) => void;
  "data-testid"?: string;
  className?: string;
}

/**
 * Thin workspace frame around the existing replay panel. Payoff path, matrix,
 * playback and workbench all stay in ReplayPanel; this component only resolves
 * the deep link and gives the host one slot for its existing Greeks strip.
 */
export function ReplayWorkspace(props: ReplayWorkspaceProps) {
  const navigate = useNavigate();
  const underlying = createMemo(() => props.underlying?.trim().toUpperCase() || readReplayLink().underlying || "");
  const expiry = createMemo(() => props.expiry?.trim() || readReplayLink().expiry || "");
  const fullPageHref = () => {
    const query = new URLSearchParams();
    if (underlying()) query.set("underlying", underlying());
    if (expiry()) query.set("expiry", expiry());
    const qs = query.toString();
    return `/options/replay${qs ? `?${qs}` : ""}`;
  };

  return (
    <Box
      data-testid={props["data-testid"] ?? "workspace-replay"}
      className={`flex h-full min-h-0 min-w-0 max-w-full flex-col gap-2 overflow-hidden ${props.className ?? ""}`}
    >
      <ToolbarRow gap={8} data-testid="replay-workspace-meta" className="min-w-0 shrink-0">
        <Text
          component="span"
          size="xs"
          fw={700}
          c={underlying() ? OPTIONS_ACCENT : OPTIONS_MUTED}
          className="shrink-0 font-mono uppercase"
          data-testid="replay-workspace-underlying"
        >
          {underlying() || "No structure"}
        </Text>
        <Show when={expiry()}>
          <Text
            component="span"
            size="xs"
            c={OPTIONS_MUTED}
            className="whitespace-nowrap font-mono tabular-nums"
            data-testid="replay-workspace-expiry"
          >
            {expiry()}
          </Text>
        </Show>
        <button
          type="button"
          data-testid="replay-workspace-full-page"
          title="This tab is the embedded replay; the full page is deep-linkable on its own route."
          onClick={() => navigate(fullPageHref())}
          className="ml-auto shrink-0 cursor-pointer border-0 bg-transparent p-0 font-mono text-ui-micro uppercase hover:underline"
          style={{ color: OPTIONS_ACCENT }}
        >
          Full page ↗
        </button>
      </ToolbarRow>

      <Show when={props.greeks}>
        <Box data-testid="replay-workspace-greeks" className="min-h-0 min-w-0 shrink-0">
          {props.greeks}
        </Box>
      </Show>

      <Box className="min-h-0 min-w-0 flex-1 overflow-hidden" style={{ color: OPTIONS_TEXT }}>
        <ReplayPanel
          positionId={props.positionId ?? null}
          hintUnderlying={underlying()}
          hintExpiry={expiry()}
          onCommitted={props.onCommitted}
        />
      </Box>
    </Box>
  );
}

export default ReplayWorkspace;
