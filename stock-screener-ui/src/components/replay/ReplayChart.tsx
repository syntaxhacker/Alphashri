import { createMemo, createSignal, For, Show } from "solid-js";
import { Text, Badge, Button, Switch, useColorScheme, Box, Group } from "@/ui";
import * as palette from "@/ui/palette";
import type {
  ReplayCandle,
  ReplayTrade,
  ReplayORLevels,
  ReplayPivotLevels,
  Replay52WLevel,
  ReplayEMAData,
  ReplayChartOptions,
} from "../../types/replay";
import { TradingChart, type TradingChartHandle } from "../chart/TradingChart";
import { normalizeReplay } from "../../utils/chart/normalizeReplay";
const TF_PRESETS = [
  { label: "1m", minutes: 1 },
  { label: "5m", minutes: 5 },
  { label: "15m", minutes: 15 },
  { label: "1h", minutes: 60 },
  { label: "1D", minutes: 1440 },
];

const pad2 = (n: number) => String(n).padStart(2, "0");
const IST_OFFSET_MS = 5.5 * 60 * 60 * 1000;
const SESSION_CLOSE_MIN = 15 * 60 + 30;

interface ParsedCandleTime {
  dateKey: string;
  minutes: number;
  sep: "T" | " ";
}

function parseCandleTime(time: string): ParsedCandleTime | null {
  const s = time.trim();
  const bare = /^(\d{1,2}):(\d{2})(?::\d{2}(?:\.\d+)?)?$/.exec(s);
  if (bare) {
    const h = Number(bare[1]);
    const m = Number(bare[2]);
    return h <= 23 && m <= 59 ? { dateKey: "", minutes: h * 60 + m, sep: " " } : null;
  }
  if (/[zZ]$|[+-]\d{2}:?\d{2}$/.test(s)) {
    const ms = Date.parse(s);
    if (Number.isNaN(ms)) return null;
    const ist = new Date(ms + IST_OFFSET_MS);
    return {
      dateKey: `${ist.getUTCFullYear()}-${pad2(ist.getUTCMonth() + 1)}-${pad2(ist.getUTCDate())}`,
      minutes: ist.getUTCHours() * 60 + ist.getUTCMinutes(),
      sep: s.includes("T") ? "T" : " ",
    };
  }
  const dated = /^(\d{4}-\d{2}-\d{2})([T ])(\d{1,2}):(\d{2})(?::\d{2}(?:\.\d+)?)?$/.exec(s);
  if (!dated) return null;
  const h = Number(dated[3]);
  const m = Number(dated[4]);
  return h <= 23 && m <= 59
    ? { dateKey: dated[1], minutes: h * 60 + m, sep: dated[2] as "T" | " " }
    : null;
}

// Session-anchored like the backend resampler: bins start at each day's first
// bar (09:15 IST), not the midnight clock grid, so 15m stays on-grid while
// 30m/60m labels land on session boundaries.
export function aggregateCandles(candles: ReplayCandle[], intervalMin: number): ReplayCandle[] {
  if (intervalMin <= 1 || candles.length === 0) return candles;

  interface Session {
    dateKey: string;
    sep: "T" | " ";
    order: number;
    bars: { candle: ReplayCandle; minutes: number }[];
  }
  const sessions = new Map<string, Session>();
  let bareSegment = -1;
  let prevBareMinutes: number | null = null;
  for (const candle of candles) {
    const parsed = parseCandleTime(candle.time);
    if (!parsed) continue;
    let key: string;
    if (parsed.dateKey) {
      key = parsed.dateKey;
    } else {
      if (prevBareMinutes === null || parsed.minutes < prevBareMinutes) bareSegment += 1;
      prevBareMinutes = parsed.minutes;
      key = `\0bare-${bareSegment}`;
    }
    let session = sessions.get(key);
    if (!session) {
      session = { dateKey: parsed.dateKey, sep: parsed.sep, order: sessions.size, bars: [] };
      sessions.set(key, session);
    }
    session.bars.push({ candle, minutes: parsed.minutes });
  }

  const ordered = [...sessions.values()].sort((a, b) =>
    a.dateKey && b.dateKey ? a.dateKey.localeCompare(b.dateKey) : a.order - b.order,
  );
  const out: ReplayCandle[] = [];
  for (const session of ordered) {
    const bars = [...session.bars].sort((a, b) => a.minutes - b.minutes);
    if (bars.length === 0) continue;
    const anchor = bars[0].minutes;
    const binIds = bars.map((b) => Math.floor((b.minutes - anchor) / intervalMin));
    const uniqBins = [...new Set(binIds)];

    const diffs: number[] = [];
    for (let i = 1; i < bars.length; i++) {
      const d = bars[i].minutes - bars[i - 1].minutes;
      if (d > 0) diffs.push(d);
    }
    diffs.sort((a, b) => a - b);
    const step = diffs.length
      ? diffs.length % 2
        ? diffs[(diffs.length - 1) / 2]
        : (diffs[diffs.length / 2 - 1] + diffs[diffs.length / 2]) / 2
      : null;

    let mergeLast = false;
    if (uniqBins.length > 1) {
      const finalStart = anchor + uniqBins[uniqBins.length - 1] * intervalMin;
      const last = bars[bars.length - 1].minutes;
      let end = last + (step ?? intervalMin);
      const isNseSession =
        anchor >= 9 * 60 && anchor <= 9 * 60 + 30 && !(last > SESSION_CLOSE_MIN + (step ?? 0));
      if (isNseSession && end >= SESSION_CLOSE_MIN) end = SESSION_CLOSE_MIN;
      mergeLast = end - finalStart < intervalMin * 0.25;
    }

    const bucketBins = mergeLast ? uniqBins.slice(0, -1) : uniqBins;
    for (const binId of bucketBins) {
      const inBucket = bars.filter((_, i) =>
        mergeLast && binId === bucketBins[bucketBins.length - 1]
          ? binIds[i] >= binId
          : binIds[i] === binId,
      );
      if (inBucket.length === 0) continue;
      const startMin = anchor + binId * intervalMin;
      const hhmm = `${pad2(Math.floor(startMin / 60))}:${pad2(Math.floor(startMin % 60))}`;
      out.push({
        open: inBucket[0].candle.open,
        high: Math.max(...inBucket.map((b) => b.candle.high)),
        low: Math.min(...inBucket.map((b) => b.candle.low)),
        close: inBucket[inBucket.length - 1].candle.close,
        volume: inBucket.reduce((sum, b) => sum + b.candle.volume, 0),
        time: session.dateKey ? `${session.dateKey}${session.sep === "T" ? "T" : " "}${hhmm}` : hhmm,
      });
    }
  }
  return out;
}

export interface ReplayChartHandle {
  zoomToTrade: (entryTime: string, exitTime: string) => void;
  setTimeframe: (minutes: number) => void;
}

interface ReplayChartProps {
  candlesBySymbol: Record<string, ReplayCandle[]>;
  trades: ReplayTrade[];
  orLevels: ReplayORLevels[];
  pivotLevels: ReplayPivotLevels[];
  high52wLevels: Replay52WLevel[];
  emaData: Record<string, ReplayEMAData>;
  selectedSymbol: string;
  setSelectedSymbol: (symbol: string) => void;
  chartOptions: ReplayChartOptions;
  setChartOptions: (opts: Partial<ReplayChartOptions>) => void;
  highlightedTradeId: number | null;
  onTradeClick?: (tradeId: number) => void;
  /** imperative handle: { current } object owned by the parent, or callback */
  ref?: { current: ReplayChartHandle | null } | ((h: ReplayChartHandle) => void);
}

export function ReplayChart(props: ReplayChartProps) {
  let tradingChartRef: TradingChartHandle | undefined;
  const scheme = useColorScheme();
  const isDark = () => scheme.colorScheme() === "dark";
  const [activeTF, setActiveTF] = createSignal(1);

  const symbols = createMemo(() => Object.keys(props.candlesBySymbol));

  const rawCandles = () => props.candlesBySymbol[props.selectedSymbol] ?? [];

  const displayCandles = createMemo(() => aggregateCandles(rawCandles(), activeTF()));

  const chartInput = createMemo(() =>
    normalizeReplay(
      displayCandles(),
      props.trades,
      props.orLevels,
      props.pivotLevels,
      props.high52wLevels,
      props.emaData,
      props.selectedSymbol,
      isDark(),
      props.highlightedTradeId,
      props.chartOptions.show_all_trades,
      rawCandles(),
      activeTF(),
      {
        show_orb_zones: props.chartOptions.show_orb_zones,
        show_pivot_levels: props.chartOptions.show_pivot_levels,
        show_52w_high: props.chartOptions.show_52w_high,
        show_ema: props.chartOptions.show_ema,
      },
    ),
  );

  const handle: ReplayChartHandle = {
    zoomToTrade(entryTime: string, exitTime: string) {
      tradingChartRef?.zoomToTradeByTime(entryTime, exitTime);
    },
    setTimeframe(minutes: number) {
      setActiveTF(minutes);
    },
  };
  if (typeof props.ref === "function") props.ref(handle);
  else if (props.ref) props.ref.current = handle;

  return (
    <Show
      when={symbols().length > 0}
      fallback={
        <Box
          data-testid="replay-chart-empty"
          h="100%"
          alignItems="center"
          justifyContent="center"
          bg={palette.SURFACE}
          style={{ display: "flex", "border-radius": "2px" }}
        >
          <Text c="dimmed">Run a replay to see chart</Text>
        </Box>
      }
    >
      <Box data-testid="replay-chart" h="100%" style={{ display: "flex", "flex-direction": "column" }}>
        <Group gap="xs" align="center" pb={4} px="sm" style={{ flex: "0 0 auto" }}>
          <For each={symbols()}>{(sym) => (
            <Badge
              variant={sym === props.selectedSymbol ? "filled" : "light"}
              color={sym === props.selectedSymbol ? "info" : "secondary"}
              size="sm"
              style={{ cursor: "pointer" }}
              onClick={() => props.setSelectedSymbol(sym)}
              data-testid={`symbol-badge-${sym}`}
            >
              {sym}
            </Badge>
          )}</For>
          <Box ml="auto">
            <Group gap="sm" align="center">
              <For each={TF_PRESETS}>{(preset) => (
                <Button
                  size="xs"
                  variant={activeTF() === preset.minutes ? "filled" : "subtle"}
                  color={activeTF() === preset.minutes ? "info" : "secondary"}
                  onClick={() => setActiveTF(preset.minutes)}
                  data-testid={`tf-btn-${preset.label}`}
                >
                  {preset.label}
                </Button>
              )}</For>
            </Group>
          </Box>
        </Group>
        <Group gap="sm" align="center" px="sm" pb={4} style={{ flex: "0 0 auto" }}>
          <Switch
            size="xs"
            label="All trades"
            checked={props.chartOptions.show_all_trades}
            onChange={(checked) => props.setChartOptions({ show_all_trades: checked })}
            data-testid="replay-show-all-trades"
          />
          <Switch
            size="xs"
            label="Markers"
            checked
            disabled
            data-testid="replay-show-markers"
          />
          <Switch
            size="xs"
            label="ORB"
            checked={props.chartOptions.show_orb_zones}
            onChange={(checked) => props.setChartOptions({ show_orb_zones: checked })}
            data-testid="replay-show-orb"
          />
          <Switch
            size="xs"
            label="Pivot"
            checked={props.chartOptions.show_pivot_levels}
            onChange={(checked) => props.setChartOptions({ show_pivot_levels: checked })}
            data-testid="replay-show-pivot"
          />
          <Switch
            size="xs"
            label="52W"
            checked={props.chartOptions.show_52w_high}
            onChange={(checked) => props.setChartOptions({ show_52w_high: checked })}
            data-testid="replay-show-52w"
          />
          <Switch
            size="xs"
            label="EMA"
            checked={props.chartOptions.show_ema}
            onChange={(checked) => props.setChartOptions({ show_ema: checked })}
            data-testid="replay-show-ema"
          />
        </Group>
        <TradingChart ref={(h) => (tradingChartRef = h)} input={chartInput()} onTradeClick={props.onTradeClick} />
      </Box>
    </Show>
  );
}
