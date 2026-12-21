import { For, Show, type JSX } from "solid-js";
import { Badge, Box, Text } from "@/ui";
import type { CatalystIndexQuote, CatalystToday } from "@/api/catalysts";
import { useCatalystToday } from "@/state/catalystStore";
import type { HomeMarketDescriptor } from "@/config/homeMarket";
import { formatPercentage } from "@/utils/ui-helpers";

const clockFormatters = new Map<string, Intl.DateTimeFormat>();

function clockFormatter(timeZone: string): Intl.DateTimeFormat {
  let formatter = clockFormatters.get(timeZone);
  if (!formatter) {
    formatter = new Intl.DateTimeFormat("en-GB", {
      timeZone,
      hour: "2-digit",
      minute: "2-digit",
      hour12: false,
    });
    clockFormatters.set(timeZone, formatter);
  }
  return formatter;
}

/** Wall clock from the server snapshot — a local tick would drift from the feed. */
function clockLabel(iso: string | null | undefined, timeZone: string, suffix: string): string {
  if (!iso) return "—";
  const at = new Date(iso);
  if (!Number.isFinite(at.getTime())) return "—";
  const parts = clockFormatter(timeZone).formatToParts(at);
  const hour = Number(parts.find((part) => part.type === "hour")?.value ?? Number.NaN) % 24;
  const minute = parts.find((part) => part.type === "minute")?.value ?? "";
  if (!Number.isFinite(hour) || minute === "") return "—";
  return `${String(hour).padStart(2, "0")}:${minute}${suffix ? ` ${suffix}` : ""}`;
}

/** A sub-0.005% move rounds to "-0.00%" — show a plain zero instead. */
function pct(value: number | null | undefined): string {
  if (value != null && Number.isFinite(value) && Math.abs(value) < 0.005) {
    return formatPercentage(0, 2, false);
  }
  return formatPercentage(value, 2, true);
}

/** Null/absent is a dash — never a fabricated zero. */
function levelText(value: number | null | undefined, locale: string): string {
  if (typeof value !== "number" || !Number.isFinite(value)) return "—";
  return value.toLocaleString(locale, {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
}

function countText(value: number | null | undefined, locale: string): string {
  if (typeof value !== "number" || !Number.isFinite(value)) return "—";
  return value.toLocaleString(locale, { maximumFractionDigits: 0 });
}

function changeTone(value: number | null | undefined): "success" | "error" | "dimmed" {
  if (typeof value !== "number" || !Number.isFinite(value) || value === 0) return "dimmed";
  return value > 0 ? "success" : "error";
}

const INDEX_SOURCE_NAMES: Record<string, string> = {
  upstox_global: "Upstox",
  yahoo: "Yahoo",
  tradingview: "TradingView",
  mixed: "Mixed",
};

/** Unknown provider ids keep the rule: title-case the id, never drop it. */
function indexSourceName(source: string): string {
  return (
    INDEX_SOURCE_NAMES[source] ??
    source
      .split(/[-_\s]+/)
      .filter(Boolean)
      .map((part) => part.charAt(0).toUpperCase() + part.slice(1).toLowerCase())
      .join(" ")
  );
}

/**
 * Compact chip: `Upstox · delayed` / `Yahoo · delayed`. A missing delay flag
 * counts as delayed, so a source chip can never read as live by omission.
 */
function indexSourceChip(
  source: string | null | undefined,
  delayed: boolean | null | undefined,
): string | null {
  if (!source) return null;
  const name = indexSourceName(source);
  return delayed === false ? name : `${name} · delayed`;
}

function IndexQuote(props: {
  label: string;
  testId: string;
  quote: CatalystIndexQuote | null | undefined;
  locale: string;
  source?: string | null;
  delayed?: boolean | null;
}) {
  const chip = () => indexSourceChip(props.source, props.delayed);
  return (
    <span class="flex max-w-full min-w-0 items-baseline gap-1 whitespace-nowrap" data-testid={props.testId}>
      <Text component="span" size="xs" fw={700} c="dimmed" truncate>
        {props.label}
      </Text>
      <Text component="span" size="xs" fw={700} className="font-mono tabular-nums" truncate>
        {levelText(props.quote?.last, props.locale)}
      </Text>
      <Text
        component="span"
        size="xs"
        fw={600}
        c={changeTone(props.quote?.change_pct)}
        className="font-mono tabular-nums"
        truncate
      >
        {pct(props.quote?.change_pct)}
      </Text>
      <Show when={chip()}>
        <Badge
          size="xs"
          variant="light"
          color={props.delayed === false ? "success" : "warning"}
          data-testid={`${props.testId}-source`}
        >
          {chip()}
        </Badge>
      </Show>
    </span>
  );
}

function Segment(props: { label: string; children: JSX.Element; testId?: string; live?: boolean }) {
  return (
    <span
      class="flex max-w-full min-w-0 items-baseline gap-1 whitespace-nowrap"
      data-testid={props.testId}
      aria-live={props.live ? "polite" : undefined}
      aria-atomic={props.live ? "true" : undefined}
    >
      <Text component="span" size="xs" fw={700} c="dimmed" truncate>
        {props.label}
      </Text>
      {props.children}
    </span>
  );
}

/**
 * One glanceable strip under the Home toolbar. It reads the shared catalyst
 * store and never polls on its own — the store owns the 30 s cadence and the
 * visibility pause, so two consumers of this bar cannot double the request.
 */
interface IndexQuoteEntry {
  id: string;
  label: string;
  testId: string;
  quote: CatalystIndexQuote | null | undefined;
  source: string | null;
  delayed: boolean | null;
}

/** A row's own provenance wins; the strip's is the fallback, never a live default. */
function entryProvenance(
  quote: CatalystIndexQuote | null | undefined,
  market: CatalystToday["market"],
): Pick<IndexQuoteEntry, "source" | "delayed"> {
  if (!quote) return { source: null, delayed: null };
  return {
    source: quote.source ?? market?.source ?? null,
    delayed: quote.delayed ?? market?.delayed ?? null,
  };
}

/** Legacy india payloads carry nifty/sensex fields instead of named indices. */
function legacyQuote(
  market: CatalystToday["market"],
  id: string,
): CatalystIndexQuote | null | undefined {
  if (!market) return undefined;
  if (id === "nifty") return market.nifty;
  if (id === "sensex") return market.sensex;
  return undefined;
}

export function SessionPulseBar(props: { market: HomeMarketDescriptor }) {
  const store = useCatalystToday();
  const data = (): CatalystToday | null => store.data();
  const sector = () => data()?.sector ?? null;
  const breadth = () => sector()?.breadth ?? null;

  const indexQuotes = (): IndexQuoteEntry[] => {
    const market = data()?.market ?? null;
    const generic = market?.indices;
    if (Array.isArray(generic) && generic.length > 0) {
      return generic.map((quote) => ({
        id: quote.id,
        label: quote.label,
        testId: `pulse-index-${quote.id}`,
        quote,
        ...entryProvenance(quote, market),
      }));
    }
    const isIndia = props.market.apiMarket === "india";
    return props.market.indices.map((def) => {
      const legacy = isIndia && (def.id === "nifty" || def.id === "sensex");
      const quote = legacy ? legacyQuote(market, def.id) : undefined;
      return {
        id: def.id,
        label: def.label,
        testId: legacy ? `pulse-${def.id}` : `pulse-index-${def.id}`,
        quote,
        ...entryProvenance(quote, market),
      };
    });
  };

  const alertCount = (): number | null => {
    const high = data()?.counts?.high;
    return typeof high === "number" && Number.isFinite(high) ? high : null;
  };

  const alertText = (): string => {
    const count = alertCount();
    if (count === null) return "—";
    if (count === 0) return "Quiet";
    return `${countText(count, props.market.priceLocale)} HIGH`;
  };

  const catalystText = (): string => {
    const counts = data()?.counts;
    if (!counts) return "—";
    const high = countText(counts.high, props.market.priceLocale);
    const medium = countText(counts.medium, props.market.priceLocale);
    const low = countText(counts.low, props.market.priceLocale);
    if (high === "—" && medium === "—" && low === "—") return "—";
    return `${high}H ${medium}M ${low}L`;
  };

  const breadthText = (): string => {
    const value = breadth();
    if (!value) return "—";
    const advancing = countText(value.advancing, props.market.priceLocale);
    const declining = countText(value.declining, props.market.priceLocale);
    if (advancing === "—" && declining === "—") return "—";
    const total = countText(value.total, props.market.priceLocale);
    return total === "—" ? `${advancing} / ${declining}` : `${advancing} / ${declining} of ${total}`;
  };

  const refreshStatus = (): string => {
    if (store.error() && !data()) return "FAILED";
    if (store.loading() && !data()) return "LOADING";
    if (store.error() && data()) return "LAST GOOD";
    if (store.loading() && data()) return "REFRESHING";
    if (!data()) return "NO DATA";
    // Connectivity is not liveness: the delayed index feeds never earn a LIVE
    // label just because the request succeeded.
    return (data()?.warnings.length ?? 0) > 0 ? "PARTIAL" : "CONNECTED";
  };

  const refreshTone = (): "success" | "error" | "warning" | "dimmed" => {
    const status = refreshStatus();
    if (status === "FAILED" || status === "LAST GOOD") return "error";
    if (status === "PARTIAL") return "warning";
    if (status === "CONNECTED") return "success";
    return "dimmed";
  };

  const refreshHint = (): string => {
    const warnings = data()?.warnings ?? [];
    const updated = data()?.as_of
      ? `Updated ${clockLabel(data()?.as_of, props.market.timezone, props.market.clockLabel)}`
      : "NO UPDATE";
    const detail = warnings.length > 0 ? ` · ${warnings.join(", ")}` : "";
    return `${updated}${detail}`;
  };

  // Container (not viewport) breakpoints: opening the symbol dock narrows
  // the Home column while the viewport stays wide, so a viewport-driven
  // nowrap row overflowed and painted over its sibling segments.
  return (
    <Box
      data-testid="home-pulse-bar"
      aria-label="Session pulse"
      role="group"
      class="@container min-h-12 min-w-0 shrink-0 overflow-hidden border-y border-fin-border bg-fin-surface px-3 py-1"
    >
      <div class="flex flex-wrap items-center gap-x-3 gap-y-1 @6xl:flex-nowrap @6xl:gap-4">
        <div class="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1 @6xl:flex-nowrap">
        <Segment label="SESSION" testId="pulse-clock">
          <Text component="span" size="xs" fw={600} className="font-mono tabular-nums" truncate>
            {clockLabel(data()?.as_of, props.market.timezone, props.market.clockLabel)}
          </Text>
        </Segment>
        <For each={indexQuotes()}>
          {(entry) => (
            <IndexQuote
              label={entry.label}
              testId={entry.testId}
              quote={entry.quote}
              locale={props.market.priceLocale}
              source={entry.source}
              delayed={entry.delayed}
            />
          )}
        </For>
        <Segment label="BREADTH" testId="pulse-breadth">
          <Text component="span" size="xs" fw={600} className="font-mono tabular-nums" truncate>
            {breadthText()}
          </Text>
        </Segment>
        <Segment label={props.market.vixLabel} testId="pulse-vix">
          <Text component="span" size="xs" fw={600} className="font-mono tabular-nums" truncate>
            {levelText(data()?.market?.vix, props.market.priceLocale)}
          </Text>
        </Segment>
      </div>

      <div
        class="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1 @6xl:flex-nowrap @6xl:border-l @6xl:border-fin-border @6xl:pl-4"
      >
        <Segment label={sector()?.label ?? "MARKET"} testId="pulse-sector">
          <Text
            component="span"
            size="xs"
            fw={600}
            c={changeTone(sector()?.change_pct)}
            className="font-mono tabular-nums"
            truncate
          >
            {pct(sector()?.change_pct)}
          </Text>
          <Text component="span" size="xs" c="dimmed" truncate>
            RS
          </Text>
          <Text
            component="span"
            size="xs"
            fw={600}
            c={changeTone(sector()?.relative_strength_pct)}
            className="font-mono tabular-nums"
            truncate
          >
            {pct(sector()?.relative_strength_pct)}
          </Text>
        </Segment>

        <Segment label="CATALYSTS" testId="pulse-catalysts">
          <Text component="span" size="xs" fw={600} className="font-mono tabular-nums" truncate>
            {catalystText()}
          </Text>
        </Segment>

        <Segment label="ALERTS" testId="pulse-alerts" live>
          <Text
            component="span"
            size="xs"
            fw={700}
            c={alertCount() === null ? "dimmed" : alertCount() === 0 ? "dimmed" : "warning"}
            truncate
          >
            {alertText()}
          </Text>
        </Segment>

        <Segment label="FEED" testId="pulse-refresh" live>
          <Text
            component="span"
            size="xs"
            fw={700}
            c={refreshTone()}
            title={refreshHint()}
            truncate
          >
            {refreshStatus()}
          </Text>
        </Segment>
      </div>
      </div>
    </Box>
  );
}
