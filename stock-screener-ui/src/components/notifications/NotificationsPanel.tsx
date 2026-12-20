import { Show, For, createEffect, createSignal } from "solid-js";
import {
  Modal, Stack, Text, Group, Button, Box,
  ScrollArea, Loader, Center,
} from "@/ui";
import { displaySymbol } from "@/config/tvSymbols";
import { fetchSurges } from "../../api/notifications";
import type { PriceSurgeEvent } from "../../types/notifications";
import { formatTimeAgo } from "../../utils/ui-helpers";
import { ErrorAlert } from "../common/states";
import { useSymbolDock } from "../common/symbolDockContext";
import { acknowledgeFromResponse } from "./surgeAlertCount";

// Compatibility re-export: the bell hook lives in its own module so consumers
// like AppLayout can use it without pulling this panel into the initial bundle.
export { useSurgeAlertTotal } from "./useSurgeAlertTotal";

const PAGE_SIZE = 10;

/** Derive the sign from the value so a tiny negative never reads "-0.0%". */
export function formatSurgeMove(value: number): string {
  const rounded = Number(value.toFixed(1));
  const magnitude = Math.abs(rounded).toFixed(1);
  return `${rounded > 0 ? "+" : rounded < 0 ? "-" : ""}${magnitude}%`;
}

export function mergeSurgeEvents(previous: PriceSurgeEvent[], next: PriceSurgeEvent[]): PriceSurgeEvent[] {
  return Array.from(
    new Map([...previous, ...next].map((event) => [event.id, event] as const)).values(),
  );
}

export function NotificationsPanel(props: { opened: boolean; onClose: () => void }) {
  const [events, setEvents] = createSignal<PriceSurgeEvent[]>([]);
  const [total, setTotal] = createSignal(0);
  const [loading, setLoading] = createSignal(false);
  const [loadError, setLoadError] = createSignal<string | null>(null);
  const [page, setPage] = createSignal(0);

  const load = async (pageNum: number) => {
    setLoading(true);
    setLoadError(null);
    try {
      const data = await fetchSurges(PAGE_SIZE, pageNum * PAGE_SIZE);
      const incoming = Array.isArray(data.events) ? data.events : [];
      setEvents((prev) => (pageNum === 0 ? incoming : mergeSurgeEvents(prev, incoming)));
      setTotal(Number.isFinite(data.total) ? data.total : 0);
      // Viewing the first page acknowledges today's alerts — the bell label
      // drops back to "Notifications" until new ones arrive. The title's
      // `total()` is all-time, so it is labelled as such rather than being
      // conflated with the today-scoped acknowledgement.
      if (pageNum === 0) acknowledgeFromResponse(data);
    } catch {
      setLoadError("Could not load surge alerts.");
    } finally {
      setLoading(false);
    }
  };

  createEffect(() => {
    if (props.opened) {
      setPage(0);
      void load(0);
    }
  });

  const hasMore = () => events().length < total();

  return (
    <Modal
      opened={props.opened}
      onClose={props.onClose}
      title={`Surge Alerts (${total()} all-time)`}
      size="sm"
    >
      <Stack gap="xs">
        <Show when={events().length === 0 && !loading() && !loadError()}>
          <Center py="xl">
            <Text c="dimmed" size="sm">No surge alerts yet</Text>
          </Center>
        </Show>

        <Show when={loadError()}>
          {(message) => (
            <ErrorAlert
              title="Surge alerts unavailable"
              message={message()}
              withRetry
              onRetry={() => void load(page())}
              data-testid="surge-alerts-error"
            />
          )}
        </Show>

        <ScrollArea
          h={360}
          style={{ "max-height": "70vh", "min-height": "180px" }}
          data-testid="surge-alerts-scroll"
        >
          <Stack gap={0}>
            <For each={events()}>{(ev) => <SurgeCard event={ev} />}</For>
          </Stack>

          <Show when={hasMore()}>
            <Center py="md">
              <Button
                variant="subtle"
                size="xs"
                onClick={() => {
                  const next = page() + 1;
                  setPage(next);
                  void load(next);
                }}
                loading={loading()}
                data-testid="surge-alerts-more"
              >
                Show more
              </Button>
            </Center>
          </Show>

          <Show when={loading() && events().length === 0}>
            <Center py="md"><Loader size="sm" /></Center>
          </Show>
        </ScrollArea>
      </Stack>
    </Modal>
  );
}

function SurgeCard(props: { event: PriceSurgeEvent }) {
  const dock = useSymbolDock();
  const isUp = () => props.event.direction === "up";
  const color = () => (isUp() ? "success" : "error");
  const openSymbol = () => dock.open(props.event.symbol);
  const symbol = () => displaySymbol(props.event.symbol);

  return (
    <Box
      data-testid={`surge-card-${props.event.id}`}
      className="flex flex-col gap-1 border-b border-fin-border-subtle py-1.5 last:border-b-0"
    >
      <Group justify="space-between" align="center" gap={4} wrap="nowrap">
        <Group align="center" gap={4} wrap="nowrap">
          <Button
            variant="transparent"
            size="xs"
            onClick={openSymbol}
            aria-label={`Open ${symbol()} chart`}
            title={symbol()}
            data-testid={`surge-symbol-${props.event.id}`}
            className="font-mono"
          >
            {symbol()}
          </Button>
          <Text size="sm" c={color()} fw={600}>{formatSurgeMove(props.event.move_pct)}</Text>
        </Group>
        <Text size="xs" c="dimmed" truncate className="min-w-0">{props.event.screen_label}</Text>
      </Group>
      <Group align="center" gap={4}>
        <Show when={props.event.price != null}>
          <Text size="xs" c="dimmed">₹{props.event.price!.toFixed(2)}</Text>
        </Show>
        <Text size="xs" c="dimmed">{formatTimeAgo(props.event.created_at)}</Text>
      </Group>
    </Box>
  );
}
