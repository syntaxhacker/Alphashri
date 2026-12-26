import { Show, onCleanup, onMount } from "solid-js";
import { Box, Button, Stack, Text } from "@/ui";
import { useStoreSnapshot } from "../../../hooks/useStoreSubscription";
import { loadSwing52w, resetSwing52w, swing52wState, subscribeSwing52w } from "../../../state/screener";
import { Swing52wHonestyStrip } from "./Swing52wHonestyStrip";
import { Swing52wHighSection } from "./Swing52wHighSection";
import { Swing52wLowSection } from "./Swing52wLowSection";

export interface Swing52wPanelProps {
  provider?: string;
  mode?: string;
  screener?: string;
  onSymbolClick?: (symbol: string) => void;
  onSymbolHover?: (symbol: string | null) => void;
}

/** Composed two-surface 52W swing screener; only the network is external. */
export function Swing52wPanel(props: Swing52wPanelProps) {
  const state = useStoreSnapshot(subscribeSwing52w, () => swing52wState);
  const load = () =>
    void loadSwing52w({
      provider: props.provider,
      mode: props.mode,
      screener: props.screener,
    });

  onMount(load);
  onCleanup(() => resetSwing52w());

  return (
    <Stack gap={8} data-testid="swing52w-panel" className="flex min-h-0 w-full flex-col overflow-hidden p-4">
      <Show
        when={!state().isLoading}
        fallback={
          <Box role="status" data-testid="swing52w-loading" className="px-4 py-2">
            <Text size="xs" c="dimmed">Loading 52W swing screener…</Text>
          </Box>
        }
      >
        <Show
          when={!state().error}
          fallback={
            <Box data-testid="swing52w-error" className="flex items-center gap-2 px-4 py-2">
              <Text size="xs" c="error">{state().error}</Text>
              <Button size="xs" variant="subtle" onClick={load} data-testid="swing52w-retry">
                Retry
              </Button>
            </Box>
          }
        >
          <Swing52wHonestyStrip honesty={state().honesty} />
          <Swing52wHighSection
            section={state().high}
            onSymbolClick={props.onSymbolClick}
            onSymbolHover={props.onSymbolHover}
          />
          <Swing52wLowSection
            section={state().low}
            onSymbolClick={props.onSymbolClick}
            onSymbolHover={props.onSymbolHover}
          />
        </Show>
      </Show>
    </Stack>
  );
}
