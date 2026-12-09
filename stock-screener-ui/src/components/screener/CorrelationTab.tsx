import { Show, createEffect, createSignal, onCleanup, onMount } from "solid-js";
import { useSearchParams } from "@solidjs/router";
import {
  Alert,
  Button,
  MultiSelect,
  SegmentedControl,
  Select,
  Stack,
  ToolbarRow,
  useDebouncedValue,
} from "@/ui";
import { IconAlertCircle, IconChartLine } from "./icons";
import {
  subscribe,
  symbols,
  requestedSymbols,
  droppedSymbols,
  warning,
  timeframe,
  period,
  matrix,
  normalized,
  meta,
  isLoading,
  error,
  setSymbols,
  setTimeframe,
  setPeriod,
  setPeriodUnit,
  fetchCorrelationData,
} from "../../state/correlation";
import { searchSymbols } from "../../api/symbols";
import type { SymbolResult } from "../../api/symbols";
import { useStoreSnapshot } from "../../hooks/useStoreSubscription";
import { CorrelationMatrix } from "./CorrelationMatrix";
import { CorrelationChart } from "./CorrelationChart";
import { CompactPanel, CompactStat, CompactStatGrid } from "../common/compact";
import { periodsFor, resolvePeriodOption, type PeriodOption, type Timeframe } from "./correlationPeriods";

function formatDateRange(iso: string | null): string {
  if (!iso) return "";
  const d = new Date(iso);
  return d.toLocaleDateString("en-IN", { day: "2-digit", month: "short", year: "numeric" });
}

function firstParam(value: string | string[] | undefined): string | null {
  const raw = Array.isArray(value) ? value[0] : value;
  return raw ?? null;
}

export function CorrelationTab() {
  const store = useStoreSnapshot(subscribe, () => ({ symbols, requestedSymbols, droppedSymbols, warning, timeframe, period, matrix, normalized, meta, isLoading, error }));
  const [searchParams, setSearchParams] = useSearchParams();

  const [searchData, setSearchData] = createSignal<SymbolResult[]>([]);
  const [searchText, setSearchText] = createSignal("");
  const [debouncedSearch] = useDebouncedValue(searchText, 250);
  // Chips hold the requested list, not the response axis, so a symbol the
  // backend dropped stays visible and retryable after a partial response.
  const [localSymbols, setLocalSymbols] = createSignal<string[]>(
    firstParam(searchParams.symbols)?.split(",").filter(Boolean) ??
      (requestedSymbols?.length ? requestedSymbols : symbols),
  );

  const applyPeriodOption = (option: PeriodOption) => {
    setPeriod(parseInt(option.value, 10));
    setPeriodUnit(option.unit);
  };

  onMount(() => {
    const syms = firstParam(searchParams.symbols);
    const tf = firstParam(searchParams.timeframe) as Timeframe | null;
    const p = firstParam(searchParams.period);

    if (syms) {
      const parts = syms.split(",").filter(Boolean);
      if (parts.length >= 2) {
        setSymbols(parts);
        setLocalSymbols(parts);
        if (tf) setTimeframe(tf);
        if (tf || p) applyPeriodOption(resolvePeriodOption(tf ?? "daily", p));
        // Defer so the URL-derived setters above have published before the fetch
        // reads the store; clear it so leaving the tab cannot fire a late request.
        const timer = setTimeout(() => fetchCorrelationData(), 0);
        onCleanup(() => clearTimeout(timer));
      }
    }
  });

  createEffect(() => {
    const q = debouncedSearch().trim();
    if (q.length < 2) {
      setSearchData([]);
      return;
    }
    let active = true;
    onCleanup(() => {
      active = false;
    });
    searchSymbols(q, 10)
      .then((results) => {
        if (active) setSearchData(results);
      })
      .catch(() => {
        if (active) setSearchData([]);
      });
  });

  const handleTimeframeChange = (value: string) => {
    const next = value as Timeframe;
    setTimeframe(next);
    applyPeriodOption(resolvePeriodOption(next, null));
  };

  const handlePeriodChange = (value: string | null) => {
    if (!value) return;
    applyPeriodOption(resolvePeriodOption(store().timeframe, value));
  };

  const handleCalculate = () => {
    setSymbols(localSymbols());
    void fetchCorrelationData();
    setSearchParams(
      {
        symbols: localSymbols().join(","),
        timeframe: store().timeframe,
        period: store().period.toString(),
      },
      { replace: true },
    );
  };

  const periods = () => periodsFor(store().timeframe);
  const currentPeriod = () => store().period.toString();
  const currentPeriodOption = () => resolvePeriodOption(store().timeframe, currentPeriod());
  const isIntraday = () => store().timeframe === "intraday";

  return (
    <Stack spacing={2} className="h-full w-full min-h-0" data-testid="correlation-tab">
      <CompactPanel title="Correlation Analysis" description="Analyze price correlation between symbols">
        <ToolbarRow gap={8} className="w-full">
          <MultiSelect
            placeholder="Search and select symbols"
            data={searchData().map((s) => ({ value: s.symbol, label: s.symbol }))}
            value={localSymbols()}
            onChange={setLocalSymbols}
            searchValue={searchText()}
            onSearchChange={setSearchText}
            searchable
            size="sm"
            w={280}
            aria-label="Symbols"
          />
          <SegmentedControl
            value={store().timeframe}
            onChange={handleTimeframeChange}
            data={[
              { label: "Daily", value: "daily" },
              { label: "Intraday", value: "intraday" },
            ]}
            size="sm"
            data-testid="correlation-timeframe"
          />
          <div className="shrink-0" title={currentPeriodOption().title}>
            <Select
              placeholder="Period"
              value={currentPeriod()}
              onChange={handlePeriodChange}
              data={periods()}
              size="sm"
              w={110}
              data-testid="correlation-period"
            />
          </div>
          <Button
            onClick={handleCalculate}
            loading={store().isLoading}
            disabled={localSymbols().length < 2}
            size="sm"
            leftSection={<IconChartLine size={16} />}
          >
            Calculate
          </Button>
        </ToolbarRow>

        <Show when={store().error}>
          <Alert icon={<IconAlertCircle size={16} />} color="error">
            {store().error}
          </Alert>
        </Show>

        <Show when={store().droppedSymbols?.length}>
          <Alert color="warning" data-testid="correlation-dropped-symbols">
            Dropped symbols: {store().droppedSymbols.join(", ")}
          </Alert>
        </Show>

        <Show when={store().warning}>
          <Alert color="warning" data-testid="correlation-warning">
            {store().warning}
          </Alert>
        </Show>

        <Show when={store().meta}>
          {(m) => (
            <CompactStatGrid>
              <CompactStat
                label="Date Range"
                value={`${formatDateRange(m().start_date)} → ${formatDateRange(m().end_date)}`}
              />
              <CompactStat label="Data Points" value={m().data_points} />
              <CompactStat label="Symbols" value={store().symbols.length} />
              <CompactStat label="Timeframe" value={isIntraday() ? "Intraday" : "Daily"} />
            </CompactStatGrid>
          )}
        </Show>
      </CompactPanel>

      {/* The results stack must be able to shrink below its content height, or
          it overflows upward and covers the controls in the panel above. */}
      <Stack spacing={2} className="min-h-0 flex-1 overflow-hidden">
        <CompactPanel title="Correlation Matrix">
          <CorrelationMatrix matrix={store().matrix || []} symbols={store().symbols} isLoading={store().isLoading} />
        </CompactPanel>

        <CompactPanel title="Normalized Price Chart">
          <CorrelationChart normalized={store().normalized || {}} symbols={store().symbols} isLoading={store().isLoading} />
        </CompactPanel>
      </Stack>
    </Stack>
  );
}
