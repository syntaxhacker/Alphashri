import { Show } from "solid-js";
import { useParams, useSearchParams } from "@solidjs/router";
import { Text } from "@/ui";
import { ReplayPanel } from "./ReplayPanel";

const DESCRIPTION =
  "Backdate a structure, watch its payoff unfold, then price an exit or keep it in the paper book.";

export function OptionsReplayPage() {
  const params = useParams<{ positionId?: string }>();
  const [search] = useSearchParams<{ underlying?: string; expiry?: string; endTs?: string }>();
  const positionId = () => {
    const raw = params.positionId;
    if (!raw) return null;
    const id = Number(raw);
    return Number.isFinite(id) && id > 0 ? id : null;
  };

  return (
    <div
      className="flex h-full min-h-0 w-full flex-col gap-2 overflow-y-auto px-4 pb-2 min-[1280px]:overflow-hidden"
      data-testid="options-replay-page"
    >
      <header
        className="flex w-full shrink-0 items-baseline gap-3 pt-1 max-[899px]:pl-[var(--app-mobile-nav-gutter,44px)]"
        data-testid="options-replay-header"
      >
        <Text size="lg" fw={700} className="shrink-0" data-testid="options-replay-title">
          Options replay
        </Text>
        {/* Inline with the title on wide screens only; below 1440px the
            description would push the workbench down, so the title attr
            keeps the full copy one hover away. */}
        <Text
          span
          size="xs"
          c="dimmed"
          className="hidden min-w-0 truncate min-[1440px]:inline"
          data-testid="options-replay-description"
          title={DESCRIPTION}
        >
          {DESCRIPTION}
        </Text>
      </header>

      {/* Desktop: the shell is exactly viewport height and the panel's grid
          fills it. Below 1280px the page itself scrolls (this root is the
          scrollport) instead of trapping the stack in a hidden inner one. */}
      <div data-testid="options-replay-workbench" className="flex min-h-0 w-full flex-col min-[1280px]:flex-1">
        {/* Keyed on the route id so /replay/1 → /replay/2 remounts and reloads. */}
        <Show keyed when={positionId() ?? -1}>
          {(id) => (
            <ReplayPanel
              positionId={id > 0 ? id : null}
              hintUnderlying={search.underlying}
              hintExpiry={search.expiry}
              endTs={search.endTs}
              enableLauncher
            />
          )}
        </Show>
      </div>
    </div>
  );
}

export default OptionsReplayPage;
