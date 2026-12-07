import { createSignal, createEffect, For } from "solid-js";
import { usePolling } from "@/hooks/usePolling";
import { Text, ToolbarRow, Divider, Paper, Stack, Box, useDensity, type Density } from "@/ui";
import { cn } from "@/ui/cn";
import { useSearchParams } from "@solidjs/router";
import { BrokerConnectionCard } from "../../components/settings/BrokerConnectionCard";
import {
  getBrokerStatus,
  connectFyers,
  disconnectFyers,
  type BrokerStatus,
} from "../../api/brokers";
import { addNotification } from "../../state/store/notificationsSlice";
import { useStoreSubscription } from "../../hooks/useStoreSubscription";
import { subscribeToHolidays, isMarketOpenNow } from "../../state/holidays";

// Inline Solid twin of src/hooks/useMarketTickerEnabled (which is still React).
// v2: the v1 key was written automatically with its opt-in default on first
// mount, so every existing profile looked like a deliberate opt-out.
const MARKET_TICKER_KEY = "alphashri_show_market_ticker_v2";

function loadStoredMarketTicker(): boolean {
  try {
    const stored = localStorage.getItem(MARKET_TICKER_KEY);
    return stored ? (JSON.parse(stored) as boolean) : true;
  } catch {
    return true;
  }
}

export function SettingsPage() {
  useStoreSubscription(subscribeToHolidays);
  const [status, setStatus] = createSignal<BrokerStatus | null>(null);
  const [fyersStatus, setFyersStatus] = createSignal<BrokerStatus | null>(null);
  const [loading, setLoading] = createSignal(false);
  const [searchParams, setSearchParams] = useSearchParams();
  const [showMarketTicker, setShowMarketTicker] = createSignal(loadStoredMarketTicker());
  const { density, setDensity } = useDensity();

  createEffect(() => {
    try {
      localStorage.setItem(MARKET_TICKER_KEY, JSON.stringify(showMarketTicker()));
    } catch {
      // Storage unavailable — preference still applies for this session.
    }
  });

  const fetchStatus = async () => {
    setLoading(true);
    try {
      const [upstox, fyers] = await Promise.allSettled([
        getBrokerStatus("upstox"),
        getBrokerStatus("fyers"),
      ]);
      if (upstox.status === "fulfilled") setStatus(upstox.value);
      if (fyers.status === "fulfilled") setFyersStatus(fyers.value);
    } finally {
      setLoading(false);
    }
  };

  createEffect(() => {
    void fetchStatus();
  });
  usePolling(
    () => {
      if (!isMarketOpenNow()) return;
      void fetchStatus();
    },
    60000,
    { skipIfRunning: false },
  );

  createEffect(() => {
    if (searchParams.fyers !== "connected") return;
    addNotification({
      type: "success",
      message: "Fyers connected successfully!",
      duration: 5000,
    });
    setSearchParams({ fyers: null });
    void fetchStatus();
  });

  const handleFyersConnect = () => {
    connectFyers();
  };

  const handleFyersDisconnect = async () => {
    setLoading(true);
    try {
      await disconnectFyers();
      addNotification({
        type: "success",
        message: "Fyers disconnected successfully",
        duration: 5000,
      });
      await fetchStatus();
    } catch {
      addNotification({
        type: "error",
        message: "Failed to disconnect Fyers",
        duration: 5000,
      });
    } finally {
      setLoading(false);
    }
  };

  const densityItems = [
    { value: "compact", label: "Compact" },
    { value: "comfortable", label: "Comfortable" },
  ];

  return (
    <div
      id="settings-page"
      class="settings-page flex h-full min-h-0 flex-col overflow-hidden"
      data-testid="settings-page"
    >
      <div class="shrink-0 border-b border-fin-border px-4 py-4 md:px-6">
        <Stack gap={4}>
          <Text size="lg" fw={700} lh={1.2}>
            Settings
          </Text>
          <Text size="xs" c="secondary">
            Broker connection and account integration controls.
          </Text>
        </Stack>
      </div>

      <div
        data-testid="settings-scroll"
        role="region"
        aria-label="Settings content"
        tabIndex={0}
        class="flex min-h-0 flex-1 flex-col overflow-y-auto px-4 py-4 md:px-6"
      >
        <div
          data-testid="settings-form-column"
          class="grid w-full min-w-0 grid-cols-1 gap-4 md:grid-cols-[minmax(0,1.6fr)_minmax(0,1fr)]"
        >
          <Paper className="min-w-0 border border-fin-border rounded-fin" p={16} data-testid="settings-broker-connections">
            <Stack gap={8}>
              <Text size="xs" fw={700} c="dimmed" className="uppercase tracking-[0.06em]">
                Broker connections
              </Text>
              <Stack gap={16}>
                <BrokerConnectionCard status={status()} loading={loading()} />
                <Divider />
                <BrokerConnectionCard
                  broker="fyers"
                  title="Fyers Connection"
                  hint="Connect your Fyers account to enable Fyers order flow (5-level depth)"
                  status={fyersStatus()}
                  loading={loading()}
                  onConnect={handleFyersConnect}
                  onDisconnect={handleFyersDisconnect}
                  onRefresh={fetchStatus}
                />
              </Stack>
            </Stack>
          </Paper>

          <Paper className="min-w-0 border border-fin-border rounded-fin" p={16} data-testid="settings-display-preferences">
            <Stack gap={8}>
              <Text size="xs" fw={700} c="dimmed" className="uppercase tracking-[0.06em]">
                Display preferences
              </Text>
              <Stack gap={16}>
                <ToolbarRow justify="space-between" gap={8}>
                  <Box className="min-w-0 flex-1">
                    <Text size="sm" fw={600}>
                      Market Ticker
                    </Text>
                    <Text size="xs" c="dimmed">
                      Show live indices and commodities in the header (Nifty, Gold, USD/INR, etc.)
                    </Text>
                  </Box>
                  <span
                    class={cn(
                      "relative inline-flex shrink-0 cursor-pointer select-none items-center text-sm leading-none",
                    )}
                    data-testid="market-ticker-toggle"
                    onClick={(e) => {
                      if (!(e.target instanceof HTMLInputElement)) setShowMarketTicker((v) => !v);
                    }}
                  >
                    <input
                      type="checkbox"
                      role="switch"
                      checked={showMarketTicker()}
                      onInput={(event) => setShowMarketTicker(event.currentTarget.checked)}
                      class="peer sr-only"
                    />
                    <span
                      class={cn(
                        "relative inline-flex h-5 w-9 shrink-0 items-center rounded-full border border-fin-border bg-fin-surface transition-colors duration-200",
                        showMarketTicker() ? "bg-fin-positive" : "",
                        "peer-checked:bg-fin-positive peer-focus-visible:ring-1 peer-focus-visible:ring-fin-primary",
                      )}
                      aria-hidden="true"
                    >
                      <span
                        class={cn(
                          "my-auto block h-4 w-4 rounded-full bg-fin-bg shadow-sm transition-transform duration-200",
                          showMarketTicker() ? "ml-auto mr-1" : "ml-1 mr-1",
                        )}
                        aria-hidden="true"
                      />
                    </span>
                  </span>
                </ToolbarRow>
                <Divider />
                <ToolbarRow justify="space-between" gap={8}>
                  <Box className="min-w-0 flex-1">
                    <Text size="sm" fw={600}>
                      Table density
                    </Text>
                    <Text size="xs" c="dimmed">
                      Compact is the default dense layout; Comfortable adds row and card padding.
                    </Text>
                  </Box>
                  <div
                    role="radiogroup"
                    aria-label="Table density"
                    class="inline-flex shrink-0 rounded-fin border border-fin-border bg-fin-surface"
                    data-testid="density-control"
                  >
                    <For each={densityItems}>
                      {(item) => (
                        <button
                          type="button"
                          data-testid={`density-option-${item.value}`}
                          class={cn(
                            "h-5 rounded-sm border px-2 text-ui-micro leading-none transition-colors duration-150",
                            density() === item.value
                              ? "border-fin-primary bg-fin-primary text-fin-bg"
                              : "border-fin-primary bg-transparent text-fin-primary",
                          )}
                          onClick={() => setDensity(item.value as Density)}
                          aria-pressed={density() === item.value}
                          aria-checked={density() === item.value}
                        >
                          {item.label}
                        </button>
                      )}
                    </For>
                  </div>
                </ToolbarRow>
              </Stack>
            </Stack>
          </Paper>
        </div>
      </div>
    </div>
  );
}
