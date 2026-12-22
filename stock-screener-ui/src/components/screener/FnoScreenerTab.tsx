import { Show, batch, createEffect, createMemo, createSignal, For, onCleanup } from "solid-js";
import { useSymbolDock } from "../common/symbolDockContext";
import { IconRefresh } from "./icons";
import {
  ActionIcon,
  Alert,
  Badge,
  Box,
  Loader,
  Select,
  SegmentedControl,
  Text,
  Tabs,
  TabsList,
  Tab,
  ToolbarRow,
  typeSize,
} from "@/ui";
import { CompactPanel } from "../common/compact";
import SymbolAutocomplete from "../common/SymbolAutocomplete";
import { RangeInput } from "../common/RangeInput";
import { TanStackTable } from "../common/TanStackTable";
import { PayoffChartCore, type PayoffSnapshot } from "@/components/options-dock/PayoffChartCore";
import type { DockLeg } from "@/state/optionsDock";
import { buildFnoColumns } from "./fnoColumns";
import { money2OrDash } from "./fnoFormat";
import {
  fetchFnoScreener,
  fnoIssueCode,
  fnoIssueMessage,
  FNO_PRESETS,
  FNO_PUT_PRESETS,
  type FnoScreenerIssue,
  type FnoScreenerParams,
  type FnoScreenerPreset,
  type FnoScreenerExpiry,
  type FnoScreenerResponse,
  type FnoScreenerRow,
  type FnoScreenerSide,
} from "../../api/fnoScreener";
import { formatPercentage, formatNumber } from "@/utils/ui-helpers";
import * as palette from "@/ui/palette";

const DEFAULT_LIMIT = 50;

/** Follow-up filter changes wait this long so one thumb drag is one request. */
export const FNO_FILTER_DEBOUNCE_MS = 250;

/** Cost per lot in ₹ — the old select capped at 15k, so 20k gives headroom. */
const COST_DOMAIN: [number, number] = [0, 20000];
const COST_STEP = 500;

const POP_DOMAIN: [number, number] = [0, 100];

const DEFAULT_PRESET: Record<FnoScreenerSide, FnoScreenerPreset> = {
  call: "cheap_momentum",
  put: "put_momentum",
};

const SIDE_OPTIONS = [
  { value: "call", label: "Calls" },
  { value: "put", label: "Puts" },
];

/** Codes that mean the Upstox connection itself needs attention. */
const CREDENTIAL_CODES = new Set([
  "upstox_credential_missing",
  "upstox_auth_required",
  "credential_missing",
  "unauthorized",
  "auth",
]);

const CREDENTIAL_ACTION =
  "Upstox isn't connected. Connect Upstox in Settings → Brokers, then retry.";

interface BackendIssue {
  code: string | null;
  message: string;
}

function issueFrom(entry: FnoScreenerIssue | null | undefined): BackendIssue | null {
  if (entry == null || (typeof entry === "string" && !entry.trim())) return null;
  return { code: fnoIssueCode(entry), message: fnoIssueMessage(entry) };
}

function isCredentialIssue(issue: BackendIssue | null): boolean {
  return issue?.code != null && CREDENTIAL_CODES.has(issue.code);
}

function presetOptions(side: FnoScreenerSide) {
  const presets = side === "put" ? FNO_PUT_PRESETS : FNO_PRESETS;
  return Object.entries(presets).map(([value, meta]) => ({
    value: value as FnoScreenerPreset,
    label: meta.label,
  }));
}

// All four range bounds go to the backend; the tab never filters rows locally.
function screenerParams(
  side: FnoScreenerSide,
  preset: FnoScreenerPreset,
  expiry: string,
  minCost: number | undefined,
  maxCost: number | undefined,
  minPop: number | undefined,
  maxPop: number | undefined,
  symbol = "",
  refresh = false,
): FnoScreenerParams {
  const trimmed = symbol.trim();
  return {
    side,
    preset,
    ...(trimmed ? { symbol: trimmed.toUpperCase() } : {}),
    ...(expiry ? { expiry } : {}),
    limit: DEFAULT_LIMIT,
    ...(minCost !== undefined ? { min_cost: minCost } : {}),
    ...(maxCost !== undefined ? { max_cost: maxCost } : {}),
    ...(minPop !== undefined ? { min_pop: minPop } : {}),
    ...(maxPop !== undefined ? { max_pop: maxPop } : {}),
    ...(refresh ? { refresh: true } : {}),
  };
}

export function FnoScreenerTab() {
  const dock = useSymbolDock();
  const [symbol, setSymbol] = createSignal<string>("");
  const [side, setSide] = createSignal<FnoScreenerSide>("call");
  const [preset, setPreset] = createSignal<FnoScreenerPreset>(DEFAULT_PRESET.call);
  const [expiry, setExpiry] = createSignal<string>("");
  const [costMin, setCostMin] = createSignal<number | undefined>(undefined);
  const [costMax, setCostMax] = createSignal<number | undefined>(undefined);
  const [popMin, setPopMin] = createSignal<number | undefined>(undefined);
  const [popMax, setPopMax] = createSignal<number | undefined>(undefined);
  const [viewMode, setViewMode] = createSignal<"symbol" | "contract">("symbol");
  const [data, setData] = createSignal<FnoScreenerResponse | null>(null);
  const [isLoading, setIsLoading] = createSignal(true);
  const [error, setError] = createSignal<Error | null>(null);
  let abortController: AbortController | null = null;

  const fetchData = async (params: FnoScreenerParams) => {
    abortController?.abort();
    const controller = new AbortController();
    abortController = controller;
    setIsLoading(true);
    try {
      const res = await fetchFnoScreener(params, { signal: controller.signal });
      if (controller.signal.aborted) return;
      setData(res);
      setError(null);
    } catch (e) {
      if (controller.signal.aborted) return;
      setError(e instanceof Error ? e : new Error(String(e)));
    } finally {
      if (!controller.signal.aborted) setIsLoading(false);
    }
  };

  // Switching side resets the preset to that side's default; both signals are
  // set in one handler so the effect below fires once with the new pair.
  const handleSideChange = (next: string) => {
    const nextSide = next as FnoScreenerSide;
    if (nextSide === side()) return;
    batch(() => {
      setPreset(DEFAULT_PRESET[nextSide]);
      setSide(nextSide);
    });
  };

  // Fetch on mount and whenever symbol / side / preset / expiry or any of the
  // four cost/POP range bounds change. A thumb drag emits a value per pixel and
  // each request would abort the previous one, so follow-up changes are
  // trailing-debounced into one request; the first (mount) read stays
  // immediate and Refresh bypasses the timer. Every thumb remains a backend
  // param: the request always carries the final bounds.
  let fetchTimer: ReturnType<typeof setTimeout> | undefined;
  let firstFetch = true;
  createEffect(() => {
    const s = side();
    const p = preset();
    const e = expiry();
    const cMin = costMin();
    const cMax = costMax();
    const pMin = popMin();
    const pMax = popMax();
    const sym = symbol();
    const params = screenerParams(s, p, e, cMin, cMax, pMin, pMax, sym);
    if (firstFetch) {
      firstFetch = false;
      void fetchData(params);
      return;
    }
    if (fetchTimer !== undefined) clearTimeout(fetchTimer);
    fetchTimer = setTimeout(() => {
      fetchTimer = undefined;
      void fetchData(params);
    }, FNO_FILTER_DEBOUNCE_MS);
  });

  onCleanup(() => {
    if (fetchTimer !== undefined) clearTimeout(fetchTimer);
    abortController?.abort();
  });

  const handleRefresh = () => {
    void fetchData(
      screenerParams(side(), preset(), expiry(), costMin(), costMax(), popMin(), popMax(), symbol(), true),
    );
  };

  // Backend rows verbatim: the API owns range filtering and preset ordering,
  // and this tab applies neither locally.
  const rows = () => (Array.isArray(data()?.rows) ? data()!.rows : []);
  const expiries = () => (Array.isArray(data()?.expiries) ? data()!.expiries : []);
  const asOfTime = () => {
    const raw = data()?.as_of;
    const match = typeof raw === "string" ? /T(\d{2}:\d{2})/.exec(raw) : null;
    return match ? match[1] : "—";
  };
  // Symbol mode dedupes by symbol, keeping the first row per symbol. Rows
  // arrive in backend preset (rank) order with no local filtering or sorting
  // before this, so the first occurrence is the backend's best candidate for
  // that symbol. Dedupe runs over the fetched rows only (`limit`-truncated;
  // the header count reports the backend `matched` total). Contract mode
  // shows every row. Both are pure derivations — switching modes never refetches.
  const displayRows = createMemo(() => {
    const allRows = rows();
    if (viewMode() === "contract") return allRows;
    const seen = new Set<string>();
    const deduped: FnoScreenerRow[] = [];
    for (const row of allRows) {
      if (seen.has(row.symbol)) continue;
      seen.add(row.symbol);
      deduped.push(row);
    }
    return deduped;
  });
  const symbolCount = createMemo(() => new Set(rows().map((row) => row.symbol)).size);
  // `matched` is the backend's pre-limit total; show it when present so a
  // truncated page never reads as the full match count.
  const contractCount = () => {
    const matched = data()?.matched;
    return typeof matched === "number" && Number.isFinite(matched) ? matched : rows().length;
  };
  const showLoading = () => isLoading() && rows().length === 0;
  const showError = () => error() !== null && rows().length === 0;
  const backendIssue = createMemo<BackendIssue | null>(() => {
    const d = data();
    const errors = Array.isArray(d?.errors) ? d!.errors : [];
    const warnings = Array.isArray(d?.warnings) ? d!.warnings : [];
    if (errors.length === 0) {
      // Unknown-symbol responses carry the reason in warnings with rows empty
      // (errors []): surface it via the warning alert instead of the generic
      // widen-the-range empty copy, whose remedy is wrong for that case.
      const rowCount = Array.isArray(d?.rows) ? d!.rows.length : 0;
      return rowCount === 0 ? issueFrom(warnings[0]) : null;
    }
    // `FnoScreenerResponse.errors` carries `{symbol, stage, error}` objects
    // (see `api/options_screener.py`); an older payload used bare strings.
    // Normalize either shape here too: a serialized object must never reach the
    // alert verbatim, and the backend code is kept for credential handling.
    return (
      issueFrom(errors[0]) ??
      issueFrom(warnings[0]) ?? { code: null, message: "Upstream options data unavailable" }
    );
  });
  const showEmpty = () =>
    !isLoading() && error() === null && rows().length === 0 && backendIssue() === null;

  const options = createMemo(() => presetOptions(side()));
  const columns = createMemo(() => buildFnoColumns(side(), (sym) => dock.open(sym)));

  return (
    <CompactPanel testId="fno-panel" scrollable>
      <Box className="flex h-full min-h-0 flex-col gap-1">
        <ToolbarRow gap={8} data-testid="fno-toolbar">
          <Text size="sm" fw={700} data-testid="fno-title">
            F&amp;O MOMENTUM
          </Text>
          <SegmentedControl
            size="xs"
            value={side()}
            onChange={handleSideChange}
            data={SIDE_OPTIONS}
            // The track clips when squeezed; at 390 the side switch must keep
            // both labels whole while the preset strip scrolls on its own line.
            className="shrink-0"
            data-testid="fno-side"
          />
          <Box
            data-testid="fno-preset-scroll"
            className="max-w-full min-w-0 flex-shrink-0 overflow-x-auto"
          >
            <Tabs
              value={preset()}
              onChange={(v) => v && setPreset(v as FnoScreenerPreset)}
              data-testid="fno-preset-tabs"
            >
              <TabsList>
                <For each={options()}>
                  {({ value, label }) => (
                    <Tab value={value} data-testid={`fno-preset-${value}`}>
                      {label}
                    </Tab>
                  )}
                </For>
              </TabsList>
            </Tabs>
          </Box>
          <SymbolAutocomplete
            value={symbol()}
            onChange={(v) => setSymbol(v.trim().toUpperCase())}
            label="Symbol"
            width={190}
            fnoOnly
            testid="fno-symbol-search"
          />
          <Box
            className="flex min-h-0 min-w-0 flex-1 items-center justify-end gap-2 md:gap-16"
          >
            <Show when={data()}>
              <>
                <Text
                  size="xs"
                  c="dimmed"
                  data-testid="fno-as-of"
                  className="whitespace-nowrap font-mono tabular-nums text-ui-micro"
                >
                  as of {asOfTime()}
                </Text>
                <Text
                  size="xs"
                  c="dimmed"
                  data-testid="fno-row-count"
                  className="whitespace-nowrap font-mono tabular-nums"
                >
                  {symbolCount()} symbols / {contractCount()} contracts
                </Text>
                <Show when={data()!.stale}>
                  <Badge size="xs" color="warning" data-testid="fno-stale-badge">
                    STALE
                  </Badge>
                </Show>
                <ActionIcon
                  size="sm"
                  onClick={handleRefresh}
                  loading={isLoading()}
                  data-testid="fno-refresh"
                  aria-label="Refresh F&O screener"
                >
                  <IconRefresh size={14} />
                </ActionIcon>
              </>
            </Show>
          </Box>
        </ToolbarRow>

        {/* Controls get their own row: a 69px range sharing a line with the
            30px selects stacks at 1366px and triples the header height. */}
        <Show when={data()}>
          <ToolbarRow gap={8} className="pt-1" data-testid="fno-filters">
            <Select
              placeholder="Expiry"
              value={expiry() || undefined}
              onChange={(v) => setExpiry(v ?? "")}
              data={expiries().map((e) => ({
                value: e.date,
                label: `${e.date} (${e.days_to_expiry} DTE)`,
              }))}
              size="xs"
              w={190}
              data-testid="fno-expiry-select"
            />
            <SegmentedControl
              size="xs"
              value={viewMode()}
              onChange={(v) => setViewMode(v as "symbol" | "contract")}
              data={[
                { value: "symbol", label: "Best per symbol" },
                { value: "contract", label: "All contracts" },
              ]}
              data-testid="fno-view-mode"
            />
            {/* gap-8 inside the pair: each thumb overhangs its track by ~7px,
                so a smaller gap makes two ranges look like one 4-thumb slider. */}
            <Box className="flex flex-wrap items-center gap-8">
              <Box className="w-full shrink-0 sm:w-[240px]">
                <RangeInput
                  label="Cost / lot"
                  min={costMin() ?? null}
                  max={costMax() ?? null}
                  onMinChange={(v) => setCostMin(v ?? undefined)}
                  onMaxChange={(v) => setCostMax(v ?? undefined)}
                  domain={COST_DOMAIN}
                  step={COST_STEP}
                  formatValue={(v) => `₹${Math.round(v / 1000)}k`}
                  size="xs"
                  testId="fno-max-cost-select"
                />
              </Box>
              <Box className="w-full shrink-0 sm:w-[240px]">
                <RangeInput
                  label="POP"
                  min={popMin() ?? null}
                  max={popMax() ?? null}
                  onMinChange={(v) => setPopMin(v ?? undefined)}
                  onMaxChange={(v) => setPopMax(v ?? undefined)}
                  domain={POP_DOMAIN}
                  formatValue={(v) => `${v}%`}
                  size="xs"
                  testId="fno-min-pop"
                />
              </Box>
            </Box>
          </ToolbarRow>
        </Show>

        <Show when={showLoading()}>
          <Box
            data-testid="fno-loading"
            className="flex items-center justify-center gap-2 py-8"
          >
            <Loader size="sm" />
            <Text size="sm" c="dimmed">Scanning F&amp;O setups…</Text>
          </Box>
        </Show>
        <Show when={showError()}>
          <Alert color="error" data-testid="fno-error">
            {`F&O screener failed: ${error()?.message ?? "unknown error"}`}
          </Alert>
        </Show>
        <Show when={!showLoading() && !showError() && rows().length === 0 && backendIssue()}>
          <Alert color="warning" data-testid="fno-upstream-warning">
            {isCredentialIssue(backendIssue())
              ? CREDENTIAL_ACTION
              : backendIssue()?.message}
          </Alert>
        </Show>
        <Show when={showEmpty()}>
          <Box data-testid="fno-empty" className="py-8 text-center">
            <Text size="sm" c="dimmed">
              No F&amp;O matches for these filters — widen the cost or POP range.
            </Text>
          </Box>
        </Show>
        <Show when={!showLoading() && !showError() && rows().length > 0}>
          <TanStackTable<FnoScreenerRow>
            data={displayRows()}
            columns={columns()}
            dataTestId="fno-table"
            loading={false}
            enableSorting
            stickyHeader
            fillContainer
            dense
            rowWindowSize={100}
            minTableWidth={1880}
            getRowTestId={(row) => `fno-row-${row.symbol}`}
            getRowCanExpand={() => true}
            renderSubComponent={(row) => (
              <FnoRowDetail row={row} expiry={expiry() || data()?.expiry} expiries={expiries()} />
            )}
            bare
          />
        </Show>
      </Box>
    </CompactPanel>
  );
}

function rupees0(value: number): string {
  return Number.isFinite(value) ? `₹${Math.round(value).toLocaleString("en-IN")}` : "—";
}

/** Whole calendar days to a `YYYY-MM-DD` expiry, on the options model's 365-day year. */
export function expiryYearsFrom(expiry: string | undefined): number | undefined {
  if (!expiry || !/^\d{4}-\d{2}-\d{2}$/.test(expiry)) return undefined;
  const target = Date.parse(`${expiry}T00:00:00Z`);
  if (!Number.isFinite(target)) return undefined;
  const now = new Date();
  const today = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate());
  return Math.max(1, Math.ceil((target - today) / 86_400_000)) / 365;
}

/** One metric cell for the FNO detail panel: label over value with optional colour. */
function DetailMetric(props: {
  label: string;
  value: string;
  tone?: string;
  testId?: string;
}) {
  return (
    <Box className="flex min-w-0 flex-col gap-px" data-testid={props.testId}>
      <Text
        size="xs"
        c="dimmed"
        className="truncate uppercase"
        style={{ "font-size": `${typeSize("micro")}px`, "letter-spacing": "0.06em", "line-height": "1.1" }}
      >
        {props.label}
      </Text>
      <Text
        size="xs"
        fw={700}
        className="truncate font-mono tabular-nums"
        style={{ "font-size": `${typeSize("micro")}px`, "line-height": "1.2", color: props.tone }}
      >
        {props.value}
      </Text>
    </Box>
  );
}

/** Greeks micro-row: Δ Γ Θ ν in a compact horizontal strip. */
function GreekStrip(props: { row: FnoScreenerRow }) {
  const fmtGreek = (v: number, digits = 2): string =>
    Number.isFinite(v) ? v.toFixed(digits) : "—";
  return (
    <Box className="flex items-center gap-3" data-testid="fno-detail-greeks">
      <For each={[
        { label: "Δ", value: fmtGreek(props.row.delta), testId: "fno-detail-delta" },
        { label: "Γ", value: fmtGreek(props.row.gamma, 4), testId: "fno-detail-gamma" },
        { label: "Θ", value: fmtGreek(props.row.theta), tone: palette.NEGATIVE, testId: "fno-detail-theta" },
        { label: "ν", value: fmtGreek(props.row.vega), testId: "fno-detail-vega" },
      ]}>
        {(g) => (
          <Box className="flex items-baseline gap-1" data-testid={g.testId}>
            <Text
              size="xs"
              c="dimmed"
              style={{ "font-size": `${typeSize("micro")}px`, "font-style": "italic" }}
            >
              {g.label}
            </Text>
            <Text
              size="xs"
              fw={600}
              className="font-mono tabular-nums"
              style={{ "font-size": `${typeSize("micro")}px`, color: g.tone }}
            >
              {g.value}
            </Text>
          </Box>
        )}
      </For>
    </Box>
  );
}

export function FnoRowDetail(props: {
  row: FnoScreenerRow;
  expiry?: string;
  expiries?: FnoScreenerExpiry[];
}) {
  const row = () => props.row;
  const maxLoss = () => row().cost_lot;
  const [snapshot, setSnapshot] = createSignal<PayoffSnapshot | null>(null);

  // The wire `side` is authoritative when present — it wins even if the
  // contract string disagrees. The string parse (and its CE default) is only
  // the fallback for rows that carry no usable side.
  const legType = (): "CE" | "PE" => {
    const sideRaw = String(row().side ?? "").trim().toUpperCase();
    if (sideRaw === "PE" || sideRaw === "PUT") return "PE";
    if (sideRaw === "CE" || sideRaw === "CALL") return "CE";
    const raw = String(row().contract ?? row().call ?? "").trim().toUpperCase();
    return raw === "PE" || raw.split(/\s+/).at(-1) === "PE" ? "PE" : "CE";
  };
  const legs = (): DockLeg[] => [
    {
      key: `fno-${row().symbol}-${legType()}-${row().strike}`,
      expiry: props.expiry ?? "",
      side: "buy",
      type: legType(),
      strike: row().strike,
      premium: row().premium,
      lots: 1,
      // Real per-lot scale when the backend sends it; older payloads omit it.
      lotSize: row().lot_size ?? 1,
    },
  ];

  // Backend `days_to_expiry` for the selected expiry wins; the UTC date calc
  // is only the fallback when the expiries list lacks that date.
  const dteYears = (): number | undefined => {
    const match = (props.expiries ?? []).find((e) => e.date === props.expiry);
    if (match && Number.isFinite(match.days_to_expiry)) return match.days_to_expiry / 365;
    return expiryYearsFrom(props.expiry);
  };
  const ivDecimal = () => {
    const iv = row().iv;
    return Number.isFinite(iv) && iv > 0 ? iv / 100 : Number.NaN;
  };

  const pnlTone = (v: number | null | undefined) =>
    v == null || !Number.isFinite(v) ? undefined : v > 0 ? palette.POSITIVE : v < 0 ? palette.NEGATIVE : undefined;

  return (
    <Box
      className="flex w-full flex-col border-t border-b border-fin-border bg-fin-bg"
      style={{ "border-color": palette.BORDER }}
      data-testid="fno-row-detail"
    >
      {/* ── Header strip ─────────────────────────────────────────── */}
      <Box
        className="flex items-center gap-3 px-3 py-1.5"
        style={{ "background-color": palette.SURFACE_ALT, "border-bottom": `1px solid ${palette.BORDER}` }}
        data-testid="fno-detail-header"
      >
        <Text
          size="xs"
          fw={700}
          className="font-mono tabular-nums uppercase"
          style={{ "font-size": `${typeSize("micro")}px`, "letter-spacing": "0.08em", color: palette.PRIMARY }}
        >
          {row().symbol}
        </Text>
        <Badge size="xs" variant="filled" color={legType() === "CE" ? "info" : "warning"}>
          {row().strike} {legType()}
        </Badge>
        <Badge size="xs" variant="light" color="secondary">
          {row().setup}
        </Badge>
        <Show when={props.expiry}>
          <Text
            size="xs"
            c="dimmed"
            className="font-mono tabular-nums"
            style={{ "font-size": `${typeSize("micro")}px` }}
          >
            EXP {props.expiry}
          </Text>
        </Show>
        <Box className="ml-auto flex items-center gap-4">
          <Show when={snapshot()}>
            <Text
              size="xs"
              fw={700}
              className="font-mono tabular-nums"
              style={{
                "font-size": `${typeSize("micro")}px`,
                color: pnlTone(snapshot()?.expectedPnl),
              }}
              data-testid="fno-detail-epnl-header"
            >
              E[P&L] {snapshot()?.expectedPnl != null && Number.isFinite(snapshot()!.expectedPnl)
                ? (snapshot()!.expectedPnl > 0 ? "+" : "") + formatNumber(Math.round(snapshot()!.expectedPnl))
                : "—"}
            </Text>
          </Show>
          <GreekStrip row={row()} />
        </Box>
      </Box>

      {/* ── Body: chart + metrics side-by-side ───────────────────── */}
      <Box className="flex min-h-0 gap-0">
        {/* Left: Payoff chart — takes the majority of width */}
        <Box className="flex min-w-0 flex-1 flex-col" style={{ "min-height": "200px" }}>
          <PayoffChartCore
            legs={legs()}
            spot={row().spot}
            iv={ivDecimal()}
            dteYears={dteYears()}
            height={200}
            onSnapshot={setSnapshot}
            data-testid={`fno-payoff-${row().symbol}`}
          />
        </Box>

        {/* Right: Risk / position metrics in a compact vertical stack */}
        <Box
          className="flex shrink-0 flex-col justify-between border-l border-fin-border py-2 px-3"
          style={{ width: "200px", "background-color": palette.SURFACE }}
          data-testid="fno-detail-metrics"
        >
          {/* Primary metrics */}
          <Box className="flex flex-col gap-2">
            <DetailMetric label="Spot" value={money2OrDash(row().spot)} testId="fno-detail-spot" />
            <DetailMetric label="Strike" value={money2OrDash(row().strike)} testId="fno-detail-strike" />
            <DetailMetric label="Premium" value={money2OrDash(row().premium)} testId="fno-detail-premium" />
            <Box
              className="border-t border-fin-border pt-2"
              style={{ "border-color": palette.alpha(palette.BORDER, 0.5) }}
            >
              <DetailMetric label="Cost / lot" value={rupees0(row().cost_lot)} testId="fno-detail-cost" />
            </Box>
            <DetailMetric label="Breakeven" value={money2OrDash(row().breakeven)} testId="fno-detail-breakeven" />
            <DetailMetric
              label="Max loss"
              value={rupees0(maxLoss())}
              tone={palette.NEGATIVE}
              testId="fno-detail-max-loss"
            />
          </Box>

          {/* Separator */}
          <Box
            className="my-1.5 border-t border-fin-border"
            style={{ "border-color": palette.alpha(palette.BORDER, 0.5) }}
          />

          {/* Probability & momentum */}
          <Box className="flex flex-col gap-2">
            <DetailMetric
              label="POP"
              value={formatPercentage(row().pop)}
              tone={row().pop >= 50 ? palette.POSITIVE : palette.NEGATIVE}
              testId="fno-detail-pop"
            />
            <Box className="flex gap-4">
              <DetailMetric label="1D%" value={formatPercentage(row().d1)} testId="fno-detail-d1" />
              <DetailMetric label="5D%" value={formatPercentage(row().d5)} testId="fno-detail-d5" />
            </Box>
            <DetailMetric
              label="+2% est."
              value={formatPercentage(row().move_2pct_est)}
              testId="fno-detail-move2"
            />
            <Box className="flex gap-4">
              <DetailMetric
                label="IV"
                value={formatPercentage(row().iv)}
                testId="fno-detail-iv"
              />
              <DetailMetric
                label="OI"
                value={Number.isFinite(row().oi) ? formatNumber(row().oi) : "—"}
                testId="fno-detail-oi"
              />
            </Box>
          </Box>
        </Box>
      </Box>
    </Box>
  );
}
