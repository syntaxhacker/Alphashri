import { Box, Button, Text, ToolbarRow } from "@/ui";
import {
  OPTIONS_LOSS,
  OPTIONS_MUTED,
  OPTIONS_PROFIT,
  OPTIONS_TEXT,
  OPTIONS_WARN,
} from "@/ui/palette";
import { Show, type JSX } from "solid-js";
import { TZ_IST } from "@/config/constants";
import { expiryLabel } from "@/components/options-dashboard/dataRead";

/** Compact chain time by construction: "14:32 IST" (24h, exchange-local) so
 *  the meta segment fits its width budget without truncation pressure; the
 *  full ISO stays in the value's `title`. Unparseable input passes through
 *  verbatim so debugging is never hidden. */
function formatChainAsOfCompact(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  const time = new Intl.DateTimeFormat("en-GB", {
    timeZone: TZ_IST,
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).format(date);
  return `${time} IST`;
}

/** Date-only session day ("2026-12-23" -> "23 Dec") without a timezone shift. */
function formatSessionDay(date: string): string {
  const [year, month, day] = date.split("-").map(Number);
  if (!year || !month || !day) return date;
  const at = new Date(Date.UTC(year, month - 1, day));
  const label = new Intl.DateTimeFormat("en-GB", {
    timeZone: "UTC",
    day: "2-digit",
    month: "short",
  }).format(at);
  return label;
}

const STATUS_INK: Record<string, string> = {
  live: OPTIONS_PROFIT,
  delayed: OPTIONS_WARN,
  snapshot: OPTIONS_MUTED,
};

export interface WorkspaceToolbarProps {
  symbol: string;
  spot?: number;
  /** Day change in percent units (0.42 = +0.42%); omitted when the feed has none. */
  spotChangePct?: number | null;
  asOf?: string;
  /**
   * IST session date the chain quotes belong to. When the chain is not live
   * (market closed/pre-open) the AS-OF segment dates itself from this instead
   * of presenting the request time as the data time. Optional so existing
   * callers/doubles keep the clock label.
   */
  asOfSessionDate?: string | null;
  expiry?: string;
  /** Calendar days to expiry; omitted when unknown. */
  dte?: number | null;
  /** ATM IV in percent units (15 = 15%), same convention as the chain `atmIv`. */
  atmIv?: number | null;
  /** Backend ±1σ range in points (`chain.expectedMove.range`); display only. */
  expectedMove?: number | null;
  status?: string;
  onRefresh?: () => void;
  children?: JSX.Element;
  "data-testid"?: string;
  className?: string;
}

export function WorkspaceToolbar(props: WorkspaceToolbarProps) {
  const status = () => props.status ?? "snapshot";
  const statusInk = () => STATUS_INK[status()] ?? OPTIONS_MUTED;
  const spotChange = () => {
    const value = props.spotChangePct;
    return value != null && Number.isFinite(value) ? value : null;
  };
  const spotChangeText = () => {
    const value = spotChange();
    if (value == null) return null;
    const sign = value > 0 ? "+" : value < 0 ? "-" : "";
    return `${sign}${Math.abs(value).toFixed(2)}%`;
  };
  const spotChangeInk = () => {
    const value = spotChange();
    if (value == null || value === 0) return OPTIONS_MUTED;
    return value > 0 ? OPTIONS_PROFIT : OPTIONS_LOSS;
  };
  const dteText = () =>
    props.dte != null && Number.isFinite(props.dte) ? `${Math.round(props.dte)}d` : null;
  const ivText = () =>
    props.atmIv != null && Number.isFinite(props.atmIv)
      ? `${Math.round(props.atmIv * 10) / 10}%`
      : null;
  const expectedMoveText = () =>
    props.expectedMove != null && Number.isFinite(props.expectedMove)
      ? `±1σ ₹${Math.round(props.expectedMove).toLocaleString("en-IN")}`
      : null;
  // Any meta segment present -> hero keeps its two-line height floor;
  // no segments (loading) -> hero shrinks to the spot row, no void band.
  const hasMeta = () =>
    Boolean(asOfValue() || props.expiry) || ivText() != null || expectedMoveText() != null;
  // A closed-market chain is a snapshot of the last session: the request time
  // in `timestamp` must not be presented as the data time. Live keeps the
  // clock; otherwise the session date owns the label and the title says why.
  const sessionOnly = () => status() !== "live" && Boolean(props.asOfSessionDate);
  const asOfValue = () => {
    if (sessionOnly()) return formatSessionDay(props.asOfSessionDate!);
    return props.asOf ? formatChainAsOfCompact(props.asOf) : null;
  };
  const asOfTitle = () => {
    if (sessionOnly()) {
      const why = status() === "delayed" ? "market pre-open" : "market closed";
      return `Quotes not live (${why}) · last completed session ${props.asOfSessionDate}${
        props.asOf ? ` · chain fetched ${props.asOf}` : ""
      }`;
    }
    return props.asOf ? `Chain as of ${props.asOf}` : "";
  };


  return (
    <ToolbarRow
      data-testid={props["data-testid"] ?? "options-toolbar"}
      className={`mx-auto ${hasMeta() ? "min-h-[100px]" : ""} w-full max-w-[1440px] flex-wrap px-2 py-1.5 lg:flex-nowrap ${props.className ?? ""}`}
      gap={8}
    >
      <Box className="flex min-w-0 flex-col gap-1">
        {/* pb-3: display-size spot glyphs clear the meta row below — pb-3
            (12px) + column gap-1 (4px) = 16px under the spot line box, plus
            meta ink sits inside its own line box. pb-1 and pb-2 were both
            verified insufficient on live screenshots, so clearance is never
            traded for height. With any meta segment present the hero is
            exactly two grouped meta lines at lg (12+32+12+4+40 = 100px
            token via the conditional min-h), with or without the Replay
            CTA; with none (loading) it shrinks to the spot row. */}
        <Box className="flex min-w-0 flex-wrap items-baseline gap-x-3 gap-y-1 pb-3">
          <Text
            component="span"
            data-testid="options-toolbar-symbol"
            c={OPTIONS_TEXT}
            fw="semibold"
            className="text-ui-body font-mono whitespace-nowrap"
          >
            {props.symbol}
          </Text>
          {/* m3: no spot feed -> no value node at all (never a "—" dash);
              the symbol row remains (hero height per hasMeta above). */}
          <Show when={props.spot != null}>
            <Text
              component="span"
              data-testid="options-toolbar-spot"
              c={OPTIONS_TEXT}
              fw="semibold"
              className="text-ui-display font-mono tabular-nums"
            >
              {props.spot?.toLocaleString("en-IN")}
            </Text>
          </Show>
          <Show when={spotChangeText()}>
            {(text) => (
              <Text
                component="span"
                data-testid="options-toolbar-spot-change"
                c={spotChangeInk()}
                className="text-ui-body font-mono tabular-nums"
              >
                {text()}
              </Text>
            )}
          </Show>
        </Box>
        <Box
          data-testid="options-toolbar-meta"
          className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 lg:flex-col lg:items-stretch"
        >
          {/* n2 groups: display:contents below lg (existing wrap untouched),
              flex rows at lg — group 1 AS-OF+EXPIRY (wraps whole segments
              when the left column is squeezed by the Replay CTA), group 2
              IV+±1σ nowrap (always fits, ±1σ can never orphan alone). */}
          <Box className="contents lg:flex lg:flex-wrap lg:items-center lg:gap-x-2 lg:gap-y-1">
          {/* D6: no chain timestamp -> no segment at all (same omission rule
              as IV / ±1σ), never a "CHAIN AS OF —" placeholder. */}
          <Show when={asOfValue()}>
            {(value) => (
              <Box className="flex shrink-0 items-center gap-1 overflow-hidden whitespace-nowrap lg:min-w-0 lg:shrink">
                {/* No hard segment floor (n1 r2): at lg the segment may shrink
                    (lg:min-w-0 lg:shrink), but its min-content by construction
                    is label "AS OF" (12px micro uppercase ≈37-48px, shrink-0
                    so it never clips) + gap-1 4 + value min-w-[72px] ≈ 124px
                    — the value ellipsizes only below its 72px floor, never to
                    a 1-char fragment. Group 1 at CTA-max left width (~270px):
                    124 + gap 8 + EXPIRY·DTE ~130 = 262px ≤ 270, so group 1
                    stays one line and lg meta is exactly two lines in every
                    meta-present state. Compact time-only value ("14:32 IST",
                    full ISO in title); overflow-hidden clips at the segment
                    box so nothing paints over EXPIRY. */}
                <Text
                  component="span"
                  size="xs"
                  c={OPTIONS_MUTED}
                  tt="uppercase"
                  className="shrink-0 whitespace-nowrap"
                  title={asOfTitle()}
                >
                  AS OF
                </Text>
                <Text
                  component="span"
                  data-testid="options-toolbar-as-of"
                  size="xs"
                  c={OPTIONS_TEXT}
                  className="font-mono tabular-nums whitespace-nowrap min-w-[72px] lg:truncate"
                  title={props.asOf ?? props.asOfSessionDate ?? ""}
                >
                  {value()}
                </Text>
              </Box>
            )}
          </Show>
          {/* Expiry + DTE are one segment: when the meta row wraps at 390 the
              pair moves together, so "·5d" can never orphan on its own line.
              m3: no expiry prop -> no segment at all (never a label with a
              blank/"—" value), same omission rule as IV/±1σ/AS-OF. */}
          <Show when={props.expiry}>
            {(expiry) => (
              <Box className="flex shrink-0 items-center gap-1 whitespace-nowrap">
                <Text component="span" size="xs" c={OPTIONS_MUTED} tt="uppercase" className="whitespace-nowrap">
                  Expiry
                </Text>
                <Text
                  component="span"
                  data-testid="options-toolbar-expiry"
                  size="xs"
                  c={OPTIONS_TEXT}
                  className="font-mono tabular-nums whitespace-nowrap"
                  title={expiry()}
                >
                  {expiryLabel(expiry(), null)}
                </Text>
                <Show when={dteText()}>
                  {(text) => (
                    <>
                      <Text component="span" size="xs" c={OPTIONS_MUTED} aria-hidden="true">
                        ·
                      </Text>
                      <Text
                        component="span"
                        data-testid="options-toolbar-dte"
                        size="xs"
                        c={OPTIONS_TEXT}
                        className="font-mono tabular-nums whitespace-nowrap"
                      >
                        {text()}
                      </Text>
                    </>
                  )}
                </Show>
              </Box>
            )}
          </Show>
          </Box>
          <Box className="contents lg:flex lg:flex-nowrap lg:items-center lg:gap-x-2">
          <Show when={ivText()}>
            {(text) => (
              <Box className="flex shrink-0 items-center gap-1 whitespace-nowrap">
                <Text component="span" size="xs" c={OPTIONS_MUTED} tt="uppercase" className="whitespace-nowrap">
                  IV
                </Text>
                <Text
                  component="span"
                  data-testid="options-toolbar-iv"
                  size="xs"
                  c={OPTIONS_TEXT}
                  className="font-mono tabular-nums whitespace-nowrap"
                >
                  {text()}
                </Text>
              </Box>
            )}
          </Show>
          <Show when={expectedMoveText()}>
            {(text) => (
              <Box className="flex shrink-0 items-center gap-1 whitespace-nowrap">
                <Text component="span" size="xs" c={OPTIONS_MUTED} aria-hidden="true">
                  ·
                </Text>
                <Text
                  component="span"
                  data-testid="options-toolbar-expected-move"
                  size="xs"
                  c={OPTIONS_TEXT}
                  className="font-mono tabular-nums whitespace-nowrap"
                >
                  {text()}
                </Text>
              </Box>
            )}
          </Show>
          </Box>
        </Box>
      </Box>
      <Box className="ml-auto flex min-w-0 shrink-0 flex-wrap items-center gap-2">
        {props.children ? (
          <Box
            data-testid="options-toolbar-selectors"
            className="flex w-full min-w-0 flex-wrap items-center gap-2 lg:w-auto lg:shrink-0"
          >
            {props.children}
          </Box>
        ) : null}
        <Box
          className="flex min-w-0 shrink-0 items-center gap-1"
          data-testid="options-toolbar-status"
          data-status={status()}
        >
          <Box
            data-testid="options-toolbar-status-dot"
            bg={statusInk()}
            className="h-1.5 w-1.5 shrink-0 rounded-full"
          />
          <Text component="span" size="xs" c={OPTIONS_MUTED} tt="uppercase" className="whitespace-nowrap">
            {status()}
          </Text>
        </Box>
        {props.onRefresh ? (
          <Button size="sm" variant="subtle" onClick={() => props.onRefresh?.()} data-testid="options-toolbar-refresh">
            Refresh
          </Button>
        ) : null}
      </Box>
    </ToolbarRow>
  );
}
