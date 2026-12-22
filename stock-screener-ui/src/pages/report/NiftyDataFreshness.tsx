import { createEffect, createMemo, createSignal, onCleanup } from "solid-js";
import { Text } from "@/ui";
import * as palette from "@/ui/palette";
import {
  dataFreshness,
  latestBurstTimestamp,
  latestTapeTimestamp,
  type DataFreshnessInput,
} from "./niftyDataFreshness";
import {
  computeNiftyFreshness,
  hasDataStaleBurst,
  type FreshnessBurst,
  type NiftyFreshnessInput,
} from "./niftyFreshness";

interface NiftyDataFreshnessProps {
  report?: {
    fetchedAt?: string | null;
    market?: {
      is_open?: boolean | null;
      session_date?: string | null;
      as_of?: string | null;
    } | null;
  } | null;
  tape?: {
    date?: string | null;
    rows?: Array<{ t?: string | null }> | null;
  } | null;
  bursts?: FreshnessBurst[] | null;
  /** NSE cash session is open (a closed market is never "stale"). */
  marketOpen: boolean;
  sessionDate?: string | null;
}

/**
 * Small header status: `DATA 42s` while current, `STALE` in warning colour when
 * the tape is more than two minutes behind during market hours, or `CLOSED`
 * outside market hours. Owns its own 1s clock so the rest of the header never
 * re-renders to tick a badge.
 */
export function NiftyDataFreshness(props: NiftyDataFreshnessProps) {
  const [nowMs, setNowMs] = createSignal(Date.now());

  createEffect(() => {
    const id = setInterval(() => setNowMs(Date.now()), 1_000);
    onCleanup(() => clearInterval(id));
  });

  // Same date precedence as dataFreshness, hoisted so the timestamp memos
  // below share it.
  const sessionDate = createMemo(
    () => props.sessionDate ?? props.report?.market?.session_date ?? props.tape?.date ?? null,
  );
  // Data-derived timestamps are separated from the 1 Hz clock: a clock tick
  // re-runs the memos that read nowMs, but these only re-walk their rows when
  // the payload actually changes.
  const tapeTs = createMemo(() => latestTapeTimestamp(props.tape, sessionDate()));
  const burstTs = createMemo(() => latestBurstTimestamp(props.bursts, sessionDate()));
  const staleBurst = createMemo(() => hasDataStaleBurst(props.bursts));

  // The tape is the freshness authority: a freshly fetched report must not
  // hide a feed that stopped hours ago.
  const authoritative = createMemo(() =>
    dataFreshness({
      nowMs: nowMs(),
      marketOpen: props.marketOpen,
      sessionDate: sessionDate(),
      report: props.report,
      tape: props.tape,
      bursts: props.bursts,
      tapeTs: tapeTs(),
      burstTs: burstTs(),
    } satisfies DataFreshnessInput),
  );

  const freshness = createMemo(() =>
    computeNiftyFreshness({
      nowMs: nowMs(),
      marketOpen: props.marketOpen,
      bursts: props.bursts,
      hasStaleBurst: staleBurst(),
      authoritative: authoritative(),
    } satisfies NiftyFreshnessInput),
  );

  return (
    <span
      data-testid="nifty-data-freshness"
      data-state={freshness().isStale ? "stale" : "fresh"}
      title={freshness().detail}
      class="inline-flex items-center shrink-0 whitespace-nowrap border rounded-sm px-2 py-[2px] text-ui-micro"
      style={{
        "border-color": freshness().isStale ? palette.WARNING : palette.TERM_BORDER,
        "color": freshness().isStale ? palette.WARNING : palette.TEXT_MUTED,
      }}
    >
      <Text size="xs" fw={freshness().isStale ? 700 : 600} c={freshness().isStale ? "warning" : "dimmed"} span>
        {freshness().label}
      </Text>
    </span>
  );
}
