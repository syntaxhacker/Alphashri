import { createEffect, createMemo, createSignal, onCleanup } from "solid-js";
import { Text } from "@/ui";
import * as palette from "@/ui/palette";
import { PollTimer } from "@/utils/timer";
import {
  DATA_STALE_AFTER_MS,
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
 * ms until the badge text can next change, or null when it cannot change on
 * its own (closed market, already stale, no readable timestamp).
 *
 * Under a minute the label shows seconds, so the next second boundary matters.
 * Above it the label is minute-granular: wake at the next minute boundary, but
 * never past the 2-minute stale threshold so STALE still appears on time.
 */
export function nextFreshnessTickMs(input: {
  marketOpen: boolean;
  stale: boolean;
  tapeAgeMs: number | null;
  ageMs: number | null;
}): number | null {
  if (!input.marketOpen || input.stale) return null;
  const age = input.tapeAgeMs ?? input.ageMs;
  if (age === null || !Number.isFinite(age)) return null;
  if (age < 60_000) return Math.max(50, 1_000 - (age % 1_000));
  const untilStale =
    input.tapeAgeMs === null ? Number.POSITIVE_INFINITY : DATA_STALE_AFTER_MS - input.tapeAgeMs;
  return Math.max(50, Math.min(60_000 - (age % 60_000), untilStale));
}

/**
 * Small header status: `DATA 42s` while current, `STALE` in warning colour when
 * the tape is more than two minutes behind during market hours, or `CLOSED`
 * outside market hours. Owns its own clock so the rest of the header never
 * re-renders to tick a badge - and the clock is derived from the badge text:
 * one tick per second only while seconds are shown, one per minute afterwards,
 * none at all when the badge cannot change, and none while the tab is hidden.
 */
export function NiftyDataFreshness(props: NiftyDataFreshnessProps) {
  const [nowMs, setNowMs] = createSignal(Date.now());
  const clock = new PollTimer(
    () => {
      setNowMs(Date.now());
    },
    { pauseWhenHidden: typeof document !== "undefined" },
  );

  // Same date precedence as dataFreshness, hoisted so the timestamp memos
  // below share it.
  const sessionDate = createMemo(
    () => props.sessionDate ?? props.report?.market?.session_date ?? props.tape?.date ?? null,
  );
  // Data-derived timestamps are separated from the clock: a tick re-runs the
  // memos that read nowMs, but these only re-walk their rows when the payload
  // actually changes.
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

  // Derived clock: re-arm for the next boundary where the badge text could
  // change, instead of a fixed 1 Hz interval. Reading freshness() tracks both
  // the data payload and nowMs, so every tick reschedules from the new state.
  createEffect(() => {
    const now = nowMs();
    const read = freshness();
    // A payload change since the last tick leaves nowMs behind; catch up
    // first so the next delay is computed from the real age.
    if (Math.abs(Date.now() - now) > 1_000) {
      clock.start(50);
      return;
    }
    const data = authoritative();
    const delay = nextFreshnessTickMs({
      marketOpen: props.marketOpen,
      stale: read.isStale,
      tapeAgeMs: data.tapeAgeMs,
      ageMs: data.ageMs,
    });
    if (delay === null) {
      clock.stop();
      return;
    }
    clock.start(delay);
  });
  onCleanup(() => clock.stop());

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
