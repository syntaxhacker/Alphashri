// ReplayShell — strategy-agnostic replay host. Owns date/param state, fetch + abort,
// playback clock, and delegates rendering to the existing core/tick components. All
// strategy vocabulary (labels, endpoints, envelopes, captions) lives in the plugin.
import { createSignal, createMemo, createEffect, For, Show, onCleanup, untrack, type JSX } from "solid-js";
import { Badge, Button, Text, Select, TextInput, Checkbox, Box, Card, Stack, useDebouncedValue } from "@/ui";
import * as palette from "@/ui/palette";
import { TZ_IST, TZ_IST_LABEL } from "@/config/constants";
import {
  ReplayTradeTable,
  TradeReplayCard,
  type ReplayBundle,
  type ReplayTrade,
} from "@/components/replay/tick";
import { useReplayClock } from "./useReplayClock";
import { closedCount, newStableArray, revealedCount, stableArray } from "./stableReveal";
import ReplayChartHost, { type ReplayChartHandle } from "./ReplayChartHost";
import ReplayControls from "./ReplayControls";
import SymbolAutocomplete from "@/components/common/SymbolAutocomplete";
import type {
  ReplayParamSpec,
  ReplayParamValues,
  ReplayStrategyPlugin,
  TimelineData,
} from "./plugin";

const EMPTY_BARS: TimelineData["candles"] = [];
const EMPTY_VWAP: TimelineData["vwap"] = [];
const EMPTY_TRADES: ReplayTrade[] = [];
const EMPTY_BUNDLE: ReplayBundle = { bars: [], trades: [] };

function initialParams(plugin: ReplayStrategyPlugin): ReplayParamValues {
  const out: ReplayParamValues = {};
  for (const spec of plugin.params) out[spec.name] = spec.default;
  return out;
}

function coerceParam(spec: ReplayParamSpec, raw: string): unknown {
  if (spec.type === "int") return Number.parseInt(raw, 10);
  if (spec.type === "float") return Number.parseFloat(raw);
  if (spec.type === "bool") return raw === "true";
  return raw;
}

/**
 * A refetch with byte-identical data is not a new session. Keeping the old
 * object identity avoids re-creating the chart and rewinding playback when a
 * control fires an unchanged value (or a poll returns the same frame).
 */
function samePayload(previous: unknown, next: unknown): boolean {
  if (previous == null) return false;
  try {
    return JSON.stringify(previous) === JSON.stringify(next);
  } catch {
    return false;
  }
}

/** Generic param control driven only by its spec — no strategy vocabulary. */
function ParamControl(props: { spec: ReplayParamSpec; value: unknown; onChange: (v: unknown) => void }) {
  const spec = props.spec;

  if (spec.options && spec.options.length > 0) {
    const numeric = spec.type === "int" || spec.type === "float";
    return (
      <Select
        size="sm"
        w={140}
        label={spec.label}
        value={numeric ? String(Number.parseFloat(String(props.value))) : String(props.value ?? "")}
        onChange={(v) => props.onChange(coerceParam(spec, v ?? ""))}
        data-testid={`replay-param-${spec.name}`}
      >
        <For each={spec.options}>{(o) => (
          <option value={numeric ? String(Number.parseFloat(o)) : o}>
            {o}
          </option>
        )}</For>
      </Select>
    );
  }
  if (spec.type === "bool") {
    return (
      <Checkbox
        size="sm"
        label={spec.label}
        checked={Boolean(props.value)}
        onChange={(checked) => props.onChange(checked)}
      />
    );
  }
  if (spec.type === "symbol") {
    return (
      <SymbolAutocomplete
        value={String(props.value ?? "")}
        label={spec.label}
        onChange={props.onChange}
        testid={`replay-symbol-${spec.name}`}
      />
    );
  }
  if (spec.type === "int" || spec.type === "float") {
    return (
      <TextInput
        size="sm"
        type="number"
        label={spec.label}
        value={props.value == null ? "" : String(props.value)}
        w={140}
        onChange={(v) => props.onChange(coerceParam(spec, v))}
        data-testid={`replay-param-${spec.name}`}
      />
    );
  }
  return (
    <TextInput
      size="sm"
      label={spec.label}
      value={String(props.value ?? "")}
      w={140}
      onChange={(v) => props.onChange(coerceParam(spec, v))}
      data-testid={`replay-param-${spec.name}`}
    />
  );
}

const fmtReviewTime = (ts: number) => {
  const d = new Date(ts * 1000);
  const t = d.toLocaleString("en-IN", { timeZone: TZ_IST, hour: "2-digit", minute: "2-digit", hour12: false });
  const day = d.toLocaleString("en-IN", { timeZone: TZ_IST, day: "2-digit", month: "short" });
  return `${t} ${day} ${TZ_IST_LABEL}`;
};

export default function ReplayShell(props: { plugin: ReplayStrategyPlugin; headerExtra?: JSX.Element }) {
  const plugin = () => props.plugin;
  const [date, setDate] = createSignal(plugin().dates[0]);
  const [params, setParams] = createSignal<ReplayParamValues>(initialParams(plugin()));
  const [raw, setRaw] = createSignal<any>(null);
  const [bundle, setBundle] = createSignal<ReplayBundle | null>(null);
  const [timeline, setTimeline] = createSignal<TimelineData | null>(null);
  const [loading, setLoading] = createSignal(plugin().runMode !== "manual");
  const [runNonce, setRunNonce] = createSignal(0);
  const [playing, setPlaying] = createSignal(false);
  const [speed, setSpeed] = createSignal(1);
  let hostRef: ReplayChartHandle | undefined;

  const manual = () => plugin().runMode === "manual";

  const setParam = (name: string, value: unknown) => {
    setParams((prev) => ({ ...prev, [name]: value }));
  };

  const candles = () => timeline()?.candles ?? EMPTY_BARS;
  const barSeconds = () => timeline()?.barSeconds ?? 60;
  const t0 = () => (candles().length ? candles()[0].time : 0);
  const tEnd = () => (candles().length ? candles()[candles().length - 1].time + barSeconds() : 0);

  const onTick = (now: number) => hostRef?.paint(now);
  const onEnd = () => setPlaying(false);

  const { clock, clockRef, jump } = useReplayClock({
    t0,
    tEnd,
    playing,
    speed,
    onTick,
    onEnd,
  });

  // Manual plugins only fetch on an explicit Run (runNonce); auto plugins refetch on
  // date/param change. Param edits settle first: typing in a number field must not
  // fire (and abort) one request per keystroke. Manual runs read the live params at
  // click time instead, so Run always uses what the fields show.
  const [settledParams] = useDebouncedValue(params, 250);

  createEffect(() => {
    if (manual() && runNonce() === 0) return;
    const requestParams = manual() ? untrack(params) : settledParams();
    const ac = new AbortController();
    setLoading(true);
    const query = new URLSearchParams({ date: date() });
    for (const spec of plugin().params) query.set(spec.name, String(requestParams[spec.name] ?? spec.default));
    const request: Promise<any> = plugin().load
      ? plugin().load!({ date: date(), params: requestParams, signal: ac.signal })
      : fetch(`${plugin().endpoint}?${query.toString()}`, { signal: ac.signal })
          .then(r => {
            if (r.ok === false) throw new Error(`HTTP ${r.status}`);
            return r.json();
          });
    request
      .then(j => {
        if (ac.signal.aborted) return;
        const nextBundle = plugin().normalize(j);
        const nextTimeline = plugin().mode === "timeline" && plugin().timeline
          ? plugin().timeline!(j)
          : null;
        const unchanged = samePayload(bundle(), nextBundle)
          && (!nextTimeline || samePayload(timeline(), nextTimeline));
        if (!unchanged) {
          setPlaying(false);
          jump(0);
        }
        setRaw(j);
        setBundle(nextBundle);
        if (nextTimeline) {
          setTimeline(previous => samePayload(previous, nextTimeline) ? previous : nextTimeline);
        }
      })
      .catch((e) => {
        if (ac.signal.aborted || (e && e.name === "AbortError")) return;
        setRaw(null);
        setTimeline(null);
        setBundle({
          bars: [], trades: [],
          error: `load failed: ${e && e.message ? e.message : e}`,
        });
      })
      .finally(() => { if (!ac.signal.aborted) setLoading(false); });
    onCleanup(() => ac.abort());
  });

  const trades = () => bundle()?.trades ?? EMPTY_TRADES;

  const revealedCache = newStableArray<ReplayTrade>();
  const closedCache = newStableArray<ReplayTrade>();
  const revealed = createMemo(() => {
    const all = trades();
    const now = clock();
    return stableArray(all, revealedCount(all, now), () => all.filter(t => t.time <= now), revealedCache);
  });
  const closed = createMemo(() => {
    const rev = revealed();
    const now = clock();
    return stableArray(rev, closedCount(rev, now), () => rev.filter(t => t.exit_time <= now), closedCache);
  });
  const net = createMemo(() => closed().reduce((a, t) => a + t.pnl, 0));

  // Initialize at the END of the session so the chart opens with the full day visible
  // (previously it seeded the first bar and showed a near-empty chart). Pressing Play
  // rewinds to the first bar via onPlayToggle and replays progressively.
  createEffect(() => {
    const tl = timeline();
    if (tl && tl.candles.length && clockRef.current <= 0) {
      jump(tEnd());
      hostRef?.fitContent();
    }
  });

  const onPlayToggle = () => {
    if (clockRef.current >= tEnd()) jump(t0());
    setPlaying((p) => !p);
  };

  const levels = () => timeline()?.levels ?? { or_high: 0, or_low: 0, or_end: 0 };

  const zones = createMemo(() => (plugin().card?.zones && raw() ? plugin().card!.zones!(raw()) : []));
  const trends = createMemo(() => (plugin().card?.trends && raw() ? plugin().card!.trends!(raw()) : []));

  const paramControls = () => plugin().params.map(spec => (
    <ParamControl spec={spec} value={params()[spec.name]} onChange={v => setParam(spec.name, v)} />
  ));

  const runButton = () => manual() ? (
    <Button size="sm" variant="filled" onClick={() => setRunNonce(n => n + 1)} disabled={loading()}>
      Run
    </Button>
  ) : null;
  const showRunHint = () => manual() && runNonce() === 0;

  return (
    <Box p="sm" w="100%" data-testid={plugin().mode === "timeline" ? "tick-replay" : "replay-strategy"}>
      <Stack direction="row" gap="sm" mb="xs" align="center" wrap="wrap">
        <Text fw={600} className="text-ui-heading text-fin-text">{plugin().label}</Text>
        {props.headerExtra}
      </Stack>
      <Show when={plugin().subtitle || plugin().summary}>
        <Text size="xs" c="dimmed" className="mb-2 block">
          {plugin().subtitle}{plugin().summary?.(bundle() ?? EMPTY_BUNDLE, raw())}
        </Text>
      </Show>
      <Stack direction="row" gap="sm" mb="sm" align="center" wrap="wrap">
        <For each={plugin().dates}>{(d) => (
          <Button
            size="xs"
            variant={d === date() ? "filled" : "subtle"}
            color={d === date() ? "primary" : "secondary"}
            aria-pressed={d === date()}
            onClick={() => setDate(d)}
          >
            {d}
          </Button>
        )}</For>
      </Stack>
      <Show when={showRunHint()}>
        <Text size="xs" c="dimmed" className="mb-2 block">
          Choose a symbol / date, then press Run
        </Text>
      </Show>

      <Show
        when={plugin().mode === "timeline"}
        fallback={
          <>
            <Stack direction="row" gap="sm" mb="sm" align="center" wrap="wrap">
              {paramControls()}
              {!plugin().panel && <Badge size="xs" variant="light" color="secondary">{trades().length} trades</Badge>}
              {loading() && <Badge size="xs" variant="light" color="info">Loading…</Badge>}
              {bundle()?.error && <Badge size="xs" variant="light" color="error">{bundle()?.error}</Badge>}
              <Show when={manual()}>
                <div class="ml-auto">{runButton()}</div>
              </Show>
            </Stack>
            {plugin().panel?.(bundle() ?? EMPTY_BUNDLE, raw())}
            {!loading() && trades().length === 0 && (
              <Box p="sm"><Text size="xs" c="dimmed">No trades in this view.</Text></Box>
            )}
            <For each={trades()}>{(tr, i) => (
              <TradeReplayCard
                bars={bundle()?.bars ?? EMPTY_BARS}
                trade={tr}
                index={i()}
                zones={zones()}
                trends={trends()}
                timeLabel={fmtReviewTime}
                explainer={plugin().card?.explainer ? (t) => plugin().card!.explainer!(t, raw()) : undefined}
                fitPaddingBeforeMin={plugin().card?.fitPaddingBeforeMin}
                fitPaddingAfterMin={plugin().card?.fitPaddingAfterMin}
              />
            )}</For>
          </>
        }
      >
        <ReplayControls
          playing={playing()}
          loading={loading()}
          disabled={loading() || !candles().length}
          speed={speed()}
          t0={t0()}
          tEnd={tEnd()}
          clock={clock()}
          closedCount={closed().length}
          revealedCount={revealed().length}
          net={net()}
          error={bundle()?.error}
          onPlayToggle={onPlayToggle}
          onSpeedChange={(v) => setSpeed(v)}
          onJump={jump}
        >
          {runButton()}
          {paramControls()}
        </ReplayControls>
        <Card bg={palette.NT_BG} className="mb-4 overflow-hidden border border-fin-border-subtle">
          <ReplayChartHost
            ref={(h) => (hostRef = h)}
            bars={candles()}
            subs={timeline()?.subs ?? EMPTY_BARS}
            vwap={timeline()?.vwap ?? EMPTY_VWAP}
            levels={levels()}
            trades={trades()}
            height={420}
            barSeconds={barSeconds()}
            clock={clock()}
            playing={playing()}
          />
        </Card>
        <Card bg={palette.NT_BG} className="overflow-hidden border border-fin-border-subtle">
          <Box p="sm" className="flex items-center justify-between border-b border-fin-border-subtle bg-fin-bg">
            <Text size="xs" fw={700} c="primary">
              Trades — {closed().length} closed · net {net() > 0 ? "+" : ""}{net().toFixed(1)} pts
            </Text>
            <Badge size="xs" variant="light" color="info">
              {revealed().length - closed().length} open
            </Badge>
          </Box>
          <ReplayTradeTable trades={revealed()} clock={clock()} onSelectTime={(t) => jump(t)} />
        </Card>
      </Show>
    </Box>
  );
}
