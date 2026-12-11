# Candle Loss Analysis — Nifty/SENSEX Index Report Chart

**Date:** 2026-11-06 · **Scope:** read-only audit of `src/pages/report/NiftyChartPanel.tsx`,
`src/pages/report/niftyChartData.ts`, `src/pages/report/niftyCandles.ts`,
`src/pages/report/niftyChartMath.ts`, `src/components/chart/TradingViewChart.tsx`,
and the backend feed generators that shape the candle payloads.
**Symptom:** "we are losing candles sometimes on the chart."
**Verdict:** confirmed — the chart loses *most of a session* whenever a short, fresh
source wins a wholesale freshness race against a stale but near-complete source.

---

## 1. Executive summary

The chart does not *merge* its candle sources. `pickFreshestCandles()`
(`niftyChartData.ts:196`) scores every source on its **last candle's timestamp only**
and then returns **one source, wholesale**. The live 10-second chain feed that backs
the "fresh" side of that race carries only the **newest ~15 minutes** in live mode
(`NiftyReportPanel.tsx:2533`, `limit = 90` snapshots × 10 s). So the moment the REST
intraday series goes stale (e.g. the 2026-11-03 null-OHLC incident, an Upstox cache
miss, or the `candles=1` merge landing late), the last-15-minute spot series wins and
**the entire morning 09:15→11:59 disappears from the chart** — even though every one of
those minutes exists in both the intraday series and the 1-minute tape.

Reproduced deterministically (see §5): 162 of 162 available 09:15→11:56 bars are
discarded; the chart renders 15 candles instead of ~190.

Secondary defects (§4): `clipToAsOf` compares raw strings, which drops the boundary
candle under microsecond/offset format skew; `fillCandleGaps` never fills the *tail*
past the last base candle (replay/asOf-safe but live-lossy); a `≥ 2 minutes` spot gate
hides the first minute of the session; a 15-minute EOD series can be selected onto a
`1m` chart untouched; and `selectBaseCandles` (a near-duplicate selector) is dead code
with the same winner-takes-all shape.

---

## 2. Data path, end to end

```
report.intraday  (Upstox 1m, e.g. "2026-10-12T09:15:00+05:30", UTC-as-written no micros)
report.candles   (yfinance/Upstox 15m EOD, e.g. "2026-10-12T09:15:00+05:30", tz-aware)
spotPoints       (10s chain summary; live limit=90 ⇒ last ~15 min; EOD limit=2000 ⇒ last ~5h33m)
tape.rows        (1m recorder; t = now_ist().isoformat(), e.g. "…T09:15:00.123456+05:30")
```

All feed minutes share the NSE wall clock (IST). Timestamp *shapes* differ:

| Source | Shape | Example |
|---|---|---|
| Upstox intraday (`api/reports_api/nifty_verdicts.py:831`) | `YYYY-MM-DDTHH:MM:SS+05:30` (no micros) | `2026-10-12T09:15:00+05:30` |
| Generic underlying intraday (`options_report.py:404`) | `stamp.isoformat()` after `tz_convert(IST)` | `2026-10-12T09:15:00+05:30` |
| yfinance EOD (`nifty.py:373`) | tz-aware `isoformat()`, 15m bars | `2026-10-12T09:15:00+05:30` |
| tape rows (`reports_api/_time.py:30`) | tz-aware `isoformat()` **with micros** | `2026-10-12T09:15:00.123456+05:30` |
| chain10s snapshots (`chain10s.py:109`) | *naive-local* `now.astimezone().isoformat()`, with micros | `2026-10-12T09:15:00.123456+05:30` |
| `candlesFromSpotPoints` output (`niftyChartData.ts:121`) | **naive** `${minuteKey}:00`, offset dropped | `2026-10-12T09:15:00` |
| `candlesFromTape` output (`niftyChartData.ts:69`) | raw `row.t`, **with micros** | `2026-10-12T09:15:00.123456+05:30` |

Frontend pipeline (`NiftyChartPanel.tsx:332-356`):

1. `spotCandles = candlesFromSpotPoints(spotPoints ?? [], sessionDate)` — groups 10s
   points by `t.slice(0,16)`, emits `${minuteKey}:00` (no offset), `volume: 0`,
   requires nothing but ≥ 1 valid point per minute (`niftyChartData.ts:100-140`).
2. `tapeCandles = candlesFromTape(tape?.rows ?? [], sessionDate)` — body-only bars,
   `high==max(o,c)`, `low==min(o,c)`, volume 0; keeps raw `row.t` incl. micros
   (`niftyChartData.ts:55-78`).
3. `base = pickFreshestCandles(report, spotCandles, tapeCandles, sessionDate)`
   (`NiftyChartPanel.tsx:344`) — **the bug** (§3).
4. `clipped = clipToAsOf(base, asOf)` (`:347`) — raw lexicographic filter (§6).
5. `filled = fillCandleGaps(clipped, { tape })` (`:352`, `niftyCandles.ts:114`) —
   drops `close<=0` bars, dedupes by `day:minutes`, fills internal holes ≤ 375 min
   from the tape; **never extends the tail** (§7).
6. `resampleCandles(filled, CHART_TF_MINUTES[chartTf])` (`niftyChartMath.ts:480`) —
   1m passes through element-for-element; 5m/15m bucket by wall clock per day;
   unparseable timestamps are silently skipped (`niftyChartMath.ts:498-500`).

Rendering (`TradingViewChart.tsx:560-589`) maps each bar through `toEpochSeconds`
(`utils/chart/time.ts:30`), sorts by epoch, `setData` — lightweight-charts requires
ascending unique times; duplicates must already be gone (only `fillCandleGaps`
dedupes, and only *after* selection).

Session scoping: `sessionDateOf()` = `report.date || market.session_date`
(`niftyChartData.ts:33`); `isOnSession()` is `time.startsWith(sessionDate)`
(`niftyChartData.ts:40`). No-offset and tz-aware strings all pass. A UTC `Z` stamp
from another date does too, as long as the date matches — see RC6.

---

## 3. Root cause RC1 — winner-takes-all selection by last timestamp

`pickFreshestCandles()` (`niftyChartData.ts:196-250`):

- filters each source to the session,
- builds candidates `{source, lastTime, priority}` with priority intraday(3) > EOD
  candles(2) > spots(1),
- requires `spotCandles.length >= 2` to participate at all (`:229`),
- sorts by `lastTime` descending, tie-breaks on priority (`:239-245`),
- **returns the winning source only** (`:245`). Tape is used only when *all* other
  sources are empty (`:249-250`).

Freshness is judged on **one number — the last bar's timestamp** — with zero regard
for coverage. The spot feed's `lastTime` is almost always "now" (it polls every 10 s),
so spots beat any REST series that is seconds-to-hours stale, regardless of the fact
that the REST series (or the tape) covers the whole session and the spots cover the
last 15 minutes.

Deterministic live-mode scenario (and the reported symptom):

1. Backend serves `report.intraday` truncated at 11:56 (Upstox intraday returned
   null-OHLC rows after 12:04 on 2026-11-03; `fill_candle_gaps` in `nifty.py:864`
   *drops* those rows — by design — so the series is short).
2. Live 10 s poll fetches `limit = 90` (`NiftyReportPanel.tsx:2533` — same value for
   NIFTY and generic underlyings). The chain file only holds today's snapshots, so
   the 90-newest-snapshots window is the last ~15 minutes.
3. `pickFreshestCandles` sees spots lastTime `12:20 > 11:56` → returns the 15 spot
   bars. The 162 intraday bars and 186 tape minutes covering 09:15–11:56 are never
   looked at again. `fillCandleGaps` cannot resurrect them (see RC3).
4. The user sees a chart that starts at ~12:06 and concludes "the feed died".

EOD mode (`limit = 2000` ≈ 5 h 33 m of a 6 h 15 m session) has the same shape, only
wider: if *neither* intraday nor `report.candles` exists (the generic-underlying case,
since `candles=1` is a slow background merge that may never land), the chart is
missing the first ~40–45 minutes of the session even though the tape recorded them.

**Enshrined by a test:** `NiftyChartPanel.test.tsx:655` —
*"stale report intraday + fresh spotPoints → chart uses spot OHLC (freshness wins)"*
expects `data-candles == "2"` and `data-first-open == 25600`, i.e. it *asserts* the
morning is thrown away. This test encodes the bug and must be flipped with the fix.

---

## 4. Root cause RC2 — `clipToAsOf` raw string comparison

`clipToAsOf()` (`niftyChartData.ts:172-178`): `candles.filter(c => c.time <= asOf)`

ISO strings compare lexicographically only inside one format. Cross-format pairs break:

| comparison | result | consequence |
|---|---|---|
| `"…T15:30:00+05:30"` ≤ `"…T15:30:00"` (naive) | **false** (`+` > end-of-string) | the 15:30 candle is **dropped** when asOf is naive at its own minute |
| `"…T15:30:00.500000+05:30"` ≤ `"…T15:30:00.123456+05:30"` (micros) | **false** | raw tape candles in the replay boundary minute are **dropped** |
| `"…T12:20:00.000001+05:30"` ≤ `"…T12:20:00+05:30"` | **false** | same minute, suffix-vs-micro skew → minute lost |
| `"2026-10-12T03:45:00Z"` ≤ `"2026-10-12T09:17:00+05:30"` | true | a UTC stamp sorts as "morning" though it is the same instant as 09:15 IST — mixed-offset unions order wrongly |

Also: the comparison is **not** chronological across offsets (`Z` > `+05:30`
bytewise), so a union (once implemented) must not rely on it. `asOf` in replay is
`replay.snapshots[i].t` — a backend `now(IST).isoformat()` with micros
(`NiftyReportPanel.tsx:4564/5289`, `nifty.py` `_append_minute_snapshot`), while the
candles it clips are `+05:30` (no micros) or naive — the mixed-format cases above are
the *normal* case, not a corner. Reproduced in §5 (repro 3a/3b).

## 4b. Root cause RC3 — `fillCandleGaps` never fills the tail

`fillCandleGaps()` (`niftyCandles.ts:114-188`) only fills holes **between the first
and the last kept candle** (`prev && cur.clock.day === cur.clock.day`, `gap > 1`,
`gap <= maxGap=375`, `:160-182`). Minutes after the last kept candle are never
synthesised, and minutes before the first are never retro-filled either.

Consequence in live mode with a *winning* but stale source (spots < 2 minutes so they
don't qualify, intraday fresh-looking but truncated at 11:56 — or any tie that hands
the win to intraday): the tape rows 11:57→12:20 exist, are session-filtered by the
caller (`NiftyChartPanel.tsx:352-354`), yet are never used — the chart silently stops
at 11:56 (§5 repro 2, 24 minutes lost). In replay/asOf mode the same rule is what
prevents future-leak, so the rule itself is correct — the loss appears because the
*base* never contains the fresher tape minutes in the first place (RC1). Merging the
1-minute sources (§7) removes this path entirely; the internal-hole fill stays as-is.

## 4c. Root cause RC4 — the `≥ 2 spot minutes` gate hides the open

`pickFreshestCandles` only admits spots with `spotCandles.length >= 2` (`niftyChartData.ts:229`).
At 09:15–09:16 live, one minute of snapshots exists; if the intraday feed has not
produced rows yet and the tape is empty, the chart is **empty at the open** until the
second chain poll. The gate exists to avoid drawing wickless single-point minutes, but
a per-source veto is the wrong granularity — a per-*minute* quality rule (e.g. drop or
flatten single points) is safe. \[Minor; listed for completeness.\]

## 4d. Root cause RC5 — 15-minute EOD bars can ride a `1m` chart

If intraday and spots are empty and `report.candles` (15-minute) wins,
`resampleCandles(filled, 1)` returns the bars **element-for-element** (`niftyChartMath.ts:489`).
A 1-minute chart then draws 25 fifteen-minute bars, 15 minutes apart — sparse, not
gap-filled, and with bucket stamps that are *not* minute-aligned to the 1m grid for
5m/15m resampling semantics users expect. (EOD candles bypassing the 1m grid is also
why the `resampleCandles` 15m alignment at NSE's 09:15 open only looks right by
coincidence of the bucket formula.) No bars are *deleted* here, but the view is
misleading; EOD fallback must be flagged as `15m` or upsampled, never passed as `1m`.

## 4e. Root cause RC6 — session filter is `startsWith`, clip is raw string

- `isOnSession` = `time.startsWith(sessionDate)` (`niftyChartData.ts:40-42`) — fine
  for same-day `Z`/`+05:30`/naive, but it accepts *any* same-day `Z` stamp (absolute
  instant 5½ h off) and rejects nothing on format.
- The `parseCandleClock`/`stamp` pair in `niftyCandles.ts:57-85` keeps whatever offset
  suffix the source carried (`+05:30`, `Z`, or none) and `niftyChartMath.ts:456` does
  the same; dedupe keys (`day:minutes`) silently equate a `09:00Z` bar with a
  `09:00+05:30` bar — cross-format duplicates would collapse into one bar with the
  *last-written* OHLC. Unreachable today only because no source emits `Z` in practice.
- `resampleCandles` skips unparseable timestamps silently (`niftyChartMath.ts:498-500`).

---

## 5. Reproduction

Scratch script (imports the **real** pure functions, writes nothing in the repo):
`/tmp/opencode/candle_repro.ts` — run with `bun /tmp/opencode/candle_repro.ts`.
Fixtures model the 2026-11-03 incident faithfully: stale intraday 09:15→11:56
(162×1m), live spot feed limited to 12:06→12:20 (15×1m), full-day tape (186×1m).

Actual output:

```
intraday candles (1m, 09:15→11:56): 162
spot-derived candles (live limit=90, 12:06→12:20): 15
tape candles (1m, full day): 186

[pickFreshestCandles] winner is: SPOTS
[pickFreshestCandles] candles returned: 15 first: 2026-10-12T12:06:00 last: 2026-10-12T12:20:00
[after fillCandleGaps] bars: 15 first: 2026-10-12T12:06:00 last: 2026-10-12T12:20:00

=> Morning candles 09:15→11:59 on the chart: 0
=> MISSING: 162 1m bars that exist in BOTH intraday and tape were discarded

[repro2] base is intraday: 09:15 → 11:56
[repro2] final bars: 162 last: 2026-10-12T11:56:00+05:30
[repro2] tape minutes after the last chart bar that are LOST: 24

[repro3] candle exactly at naive asOf boundary kept? NO — dropped
[repro3] raw microsecond tape candle in the same minute as replay asOf kept? NO — dropped
```

**Repro 1 (RC1, the reported bug).** Inputs as above ⇒ the chart renders **15** bars;
the expected union is ~186. Any transient where the intraday REST series is > 0 s
staler than "now" in live mode (which is *measured* in seconds — the chain polls every
10 s while the report TTL is 5 s but the intraday cache TTL can be minutes, and the
2026-11-03 null-OHLC truncation lasted hours) triggers a near-total chart wipe.

**Repro 2 (RC3).** Spots present but < 2 minutes ⇒ spots excluded from candidates;
intraday wins at 11:56; tape rows after 11:56 are never merged or tail-filled ⇒
24 minutes (11:57–12:20) present in the tape vanish.

**Repro 3a (RC2).** `clipToAsOf([{time:"2026-10-12T15:30:00+05:30" …}], "2026-10-12T15:30:00")`
returns `[]` — the boundary candle at the naive playhead is dropped.
**Repro 3b (RC2).** `clipToAsOf([{time:"2026-10-12T15:30:00.500000+05:30" …}], "2026-10-12T15:30:00.123456+05:30")`
returns `[]` — a raw tape bar in the replay boundary minute is dropped.

A unit-test-style scenario for RC1 (do not commit as-is; it is the failing test the
fix should make pass):

```ts
// src/pages/report/niftyChartData.test.ts (proposed shape of the new spec)
test("merged union: stale intraday + fresh short spots → whole session survives", () => {
  const out = pickFreshestCandles(reportWithIntraday(09:15→11:56),
                                  spotCandles(12:06→12:20),
                                  tapeCandles(09:15→12:20),
                                  SESSION);
  expect(out).toHaveLength(186);          // union, not winner
  expect(out[0].time).toMatch(/^2026-10-12T09:15:00/);
  expect(out.at(-1)!.time).toMatch(/^2026-10-12T12:20:00/);
});
```

---

## 6. Proposed minimal fix (not implemented)

Replace the wholesale pick with a **timestamp-aligned union of the 1-minute sources**,
keeping EOD strictly as the no-1m-source fallback. One new function replaces
`pickFreshestCandles`'s body; the panel swaps a single call site.

```ts
// niftyChartData.ts — sketch, DO NOT apply blindly
export function mergeOneMinuteCandles(
  report: Pick<NiftyReport, "intraday" | "candles">,
  spotCandles: readonly NiftyIntradayCandle[],
  tapeCandles: readonly CandleLike[],
  sessionDate: string,
): CandleLike[] {
  const byMinute = new Map<string, { clock: CandleClock; candle: CandleLike; prio: number }>();
  const put = (c: CandleLike, prio: number) => {
    const clock = parseCandleClock(c.time);              // reuse niftyCandles helper semantics
    if (!clock || (sessionDate && clock.day !== sessionDate)) return;
    const key = `${clock.day}:${clock.minutes}`;
    const candle = normalizeCandle(c, clock);            // finite OHLC, stamp(clock), volume≥0
    const prev = byMinute.get(key);
    if (!prev || prev.prio <= prio) byMinute.set(key, { clock, candle, prio });
  };
  for (const c of tapeCandles) put(c, 1);                // body-only, last resort
  for (const c of spotCandles) put(c, 2);                // true per-minute OHLC (wicks)
  for (const c of report.intraday ?? []) put(c, 3);      // official 1m OHLC wins duplicates
  const merged = [...byMinute.values()]
    .sort((a, b) => a.clock.day.localeCompare(b.clock.day) || a.clock.minutes - b.clock.minutes)
    .map(v => v.candle);
  if (merged.length > 0) return merged;                  // a 1m source exists → EOD never consulted
  return (report.candles ?? []).filter(c => isOnSession(c.time, sessionDate));  // EOD fallback, as today
}
```

Supporting changes, in order of size:

1. **Panel call site** (`NiftyChartPanel.tsx:344`): `mergeOneMinuteCandles(…)`; the
   memo deps are already `report, chartTf, asOf, tape, spotCandles, tapeCandles, sessionDate`.
2. **`clipToAsOf`** (`niftyChartData.ts:172`): compare **minute keys** (or epochs) —
   `minuteKeyOf(c.time) <= minuteKeyOf(asOf)` with `Date.parse` validation — so a
   replay boundary minute is inclusive regardless of micros/offset suffix. Replay
   semantics unchanged (past-only), repro 3a/3b fixed.
3. **Timestamp normalisation before dedupe**: every bar entering the union is
   re-stamped `${day}T${HH}:${MM}:00<sourceOffset|"">` (the `stamp()` helper already
   exists in `niftyCandles.ts:81`); dedupe on `day:minutes`. If sources ever disagree
   *in offset for the same absolute minute* (e.g. a stray `Z`), dedupe must fall back
   to absolute-epoch minutes (`Math.floor(Date.parse(t)/60000)`) — decide once, at the
   union boundary, never by raw string compare.
4. **Keep the EOD branch but quarantine it**: `report.candles` participates only when
   the merged 1m list is empty, and its bars should be marked (or the payload's
   `15m` cadence detected) so a `1m` chart never silently draws 15m bars (RC5) — at
   minimum leave the existing passthrough behaviour unchanged and document it.
5. **`fillCandleGaps` stays** for internal holes only; because tape is now *inside*
   the union, its minutes are present from the start and the repro-2 tail loss cannot
   occur. No tail-extension change (it would leak future minutes in replay).
6. **Drop the `≥ 2 spot minutes` source veto** in the merge path; apply quality per
   minute instead (allow single-point minutes, they are real prints). Keep a
   sanity rule for single-point minutes if desired (e.g. treat as doji).
7. **`selectBaseCandles`** (`niftyChartData.ts:150`) is dead in the panel — either
   delete it (with its tests) or re-express it in terms of the same union; do not
   ship two selector implementations.
8. **Flip the enshrined test** `NiftyChartPanel.test.tsx:655` to expect the union.

Source priority for duplicate minutes (the "winner" per minute, not per day):
**intraday > spot-derived > tape**. Rationale: intraday is the official session OHLC;
spot-derived has true per-minute wicks from 10 s samples; tape bars are body-only.
Source *freshness* is deliberately NOT part of the per-minute rule — coverage wins over
recency, which is precisely the inversion of the current bug.

Interaction with `resampleCandles`: union bars are 1m by construction; 5m/15m buckets
align to the NSE 09:15 grid as today. EOD 15m fallback continues to pass through at
`1m` (unchanged) and to bucket correctly at 15m.

Expected effect on the repro: 186 bars, first `09:15`, last `12:20`; morning present;
replay clips cleanly at the playhead; nothing outside the session ever appears.

---

## 7. Test plan

New unit tests (`niftyChartData.test.ts` unless noted) — the exact list requested plus
those implied by §4:

**Selection / merge**
1. Stale intraday 09:15→11:56 + fresh spots 12:06→12:20 + full tape ⇒ union length
   186, first `09:15`, last `12:20`, morning closes equal intraday closes, 12:06+ highs
   equal spot extremes.
2. Intraday and spots both define minute 09:15 ⇒ intraday OHLC kept (priority 3 > 2).
3. Spots define 09:15, intraday does not (null-OHLC truncation) ⇒ spot bar kept.
4. Only tape defines a minute ⇒ tape (body-only) bar kept; `high == max(open,close)`.
5. No 1m source, `report.candles` present ⇒ candles returned (EOD fallback preserved).
6. Any 1m source present + `report.candles` present ⇒ candles **excluded**.
7. Everything empty ⇒ `[]`.

**Session-date filtering**
8. Previous-session intraday/spots/tape rows are dropped from the union; mixed-day
   tape contributes no bars.
9. `sessionDate = ""` (no pin) ⇒ no filtering, union across days (documented behaviour).

**First minutes of session**
10. Exactly one spot minute (09:15) + intraday empty + tape empty ⇒ 1 bar rendered,
    not an empty chart (gate removed / per-minute quality rule).
11. Spots minute 09:15 single point ⇒ doji bar; no crash, no NaN.

**Feed hiccup / partial degradation**
12. Spots with a hole at 10:00–10:02, tape intact ⇒ those minutes come from tape;
    zero missing minutes vs union of sources.
13. Tape spot `0`/`null` at some minute ⇒ minute absent from union, `fillCandleGaps`
    leaves it unfilled (existing, correct); chart does not invent a price.
14. Intraday truncated at 11:56 by the null-OHLC drop (the 2026-11-03 shape) +
    `limit=90` spots ⇒ full union renders (the §5 repro as a regression test).

**Replay / asOf**
15. Merged union, asOf mid-session ⇒ bars after asOf absent; the boundary minute is
    **included** when asOf carries micros (`…T12:20:00.500000+05:30` keeps the
    `…T12:20:00+05:30` bar) — repro 3b closed.
16. Naive boundary asOf keeps the `+05:30` boundary bar (repro 3a closed).
17. asOf `…Z` vs `+05:30` candles ⇒ no future-leak, no double-count (epoch/minute-key
    compare). Decide and pin the policy.
18. asOf beyond last bar ⇒ everything kept; asOf before first bar ⇒ empty chart,
    existing empty-state path.

**15m vs 1m mixing**
19. `report.candles` (15m) + empty 1m sources + `chartTf="1m"` ⇒ documented sparse
    fallback (or flag) — pin behaviour explicitly.
20. Merged 1m union resampled at `5m`/`15m` ⇒ buckets aligned to 09:15/09:30 grid;
    first bucket covers 09:15.
21. EOD 15m resampled at `15m` ⇒ element-for-element; at `5m` ⇒ re-bucketed correctly.

**Source format variants**
22. Candles emitted as `2026-10-12T09:15:00Z` vs `+05:30` vs naive ⇒ union sorted by
    absolute time; identical absolute minutes dedupe to one bar; no axis reordering.
23. Tape rows with micros + spots re-stamped naive ⇒ minute-key dedupe works.
24. `fillCandleGaps` after merge: no gaps when tape∘spots∘intraday cover the session;
    internal-hole fill still exercised with tape.

**Panel-level (`NiftyChartPanel.test.tsx`)**
25. Stale intraday + fresh spots ⇒ `data-candles` ≈ full session count (not 2).
26. First live render with a single spot minute ⇒ `data-candles == "1"`, never 0
    with a just-opened session.
27. EOD replay with asOf ⇒ candles after playhead absent; boundary minute present.
28. Tape present, intraday truncated, spots ≥ 2 fresh minutes ⇒ bars after the
    intraday cut-off are rendered from the union (repro 2 as a component assertion).
29. Existing test at `:655` rewritten ("freshness wins" → "union wins");
    `Nifty10sStrip`/EMA overlay alignment across the 11:56→12:06 seam.

Also run the existing suites to catch unintended drift:
`npx vitest run src/pages/report/niftyChartData.test.ts src/pages/report/niftyCandles.test.ts
src/pages/report/niftyChartMath.test.ts src/pages/report/NiftyChartPanel.test.tsx`
plus `npx vitest run src/test/ui-guard.test.ts` if any UI file is touched.

---

## 8. Residual risks

- **Duplicate-minute OHLC conflict**: when intraday and spots both define the same
  minute with slightly different highs/lows, priority picks intraday. Wicks may differ
  from the 10 s-derived truth by a few points. Acceptable; not configurable today.
- **Single bad 10 s tick** becomes a full bar once single-point minutes are admitted
  (RC4 removal). Backend `summarise_snapshots` already median-smooths OI/prem but spot
  is raw; consider median-of-3 on spot or a 1-tick outlier guard.
- **Tape rows with `spot <= 0`/`null`** (`normalizeTapeRow` → `safeNum` → 0) are
  dropped by both `candlesFromTape` and `tapeSpotByMinute`; a minute the tape
  "covers" can still be absent — the union cannot fill it (by design, no invented prices).
- **Merged volume is mixed**: intraday/index bars carry no volume; tape/spot bars are
  volume 0; only EOD carries volume. `hasVolume` stays false; EMAs unaffected.
- **Volume/time monotonicity for lightweight-charts**: union is ascending by minute;
  duplicates impossible after `day:minutes` dedupe — but if a `Z` source ever appears,
  the dedupe key MUST switch to absolute-epoch minutes or the chart's
  ascending-time requirement breaks (`setData` throws and *nothing renders*).
- **EOD fallback cadence is invisible to the caller** (no `interval` field on
  `NiftyIntradayCandle`); if the 1m sources are empty and EOD wins, users again see
  sparse bars. Upsampling (flat minutes) or a UI badge is a product decision.
- **Mixed-offset dedupe correctness** hinges on §6.3 being applied at the union
  boundary; `isOnSession` (`startsWith`) remains after that (harmless, same-day gate).
- **Backend contract**: this audit assumes the intraday truncation mode observed on
  2026-11-03 (null-OHLC rows dropped). Any change to the backend's gap-fill behaviour
  (`api/reports_api/nifty.py:864`) changes which *minutes* the merge can recover but
  not the correctness of the merge itself.
- **Test flip**: `NiftyChartPanel.test.tsx:655` currently *requires* the broken
  behaviour; it must be updated in the same change that lands the merge, or CI will
  block the fix.
- **Not verified in this audit**: live production payload samples (analysis is static,
  from source + tests); `fetchLiveNifty`'s TTL behaviour under market load; and the
  SENSEX-specific `fetchOptionsChain10s(…, limit=90)` window at the open (first 15
  minutes) — same shape as NIFTY by code inspection.

---

## 9. File & line index (audit trail)

- `src/pages/report/NiftyChartPanel.tsx:332-356` — pipeline (spot/tape memoisation,
  `pickFreshestCandles` call, clip, fill, resample).
- `src/pages/report/niftyChartData.ts:33-42` — `sessionDateOf`, `isOnSession`
  (`startsWith`).
- `…:55-78` — `candlesFromTape` (raw `row.t`, micros, body-only).
- `…:100-140` — `candlesFromSpotPoints` (naive `HH:MM:00`, per-minute OHLC, ≥1 point/minute OK).
- `…:150-164` — `selectBaseCandles` (dead code; same winner-takes-all shape).
- `…:172-178` — `clipToAsOf` (raw lexicographic compare) — RC2.
- `…:196-250` — `pickFreshestCandles` (≥2-minute gate `:229`, lastTime winner `:237-245`,
  tape-only-if-all-empty `:249`) — RC1.
- `src/pages/report/niftyCandles.ts:114-188` — `fillCandleGaps` (dedupe `byMinute`
  `:119-144`; internal-hole fill only, never the tail `:156-182`) — RC3.
- `src/pages/report/niftyChartMath.ts:480-526` — `resampleCandles` (1m passthrough
  `:489`; wall-clock buckets; unparseable stamps skipped `:498-500`).
- `src/utils/chart/time.ts:30-50` — `toEpochSeconds` (naive ⇒ pinned IST; correct
  render once the base series is right).
- `src/components/chart/TradingViewChart.tsx:560-590` — epoch-mapped `setData`;
  ascending-time requirement.
- `src/pages/report/NiftyReportPanel.tsx:2533` (`limit = mode === "eod" ? 2000 : 90`),
  `:4558/5283` (`spotPoints={oiPoints}`), `:4564/5289` (`asOf` from replay frames),
  `:1705-1715` (tape fetched whole-day).
- `src/pages/report/NiftyChartPanel.test.tsx:655` — test enshrining RC1.
- Backend producers of the timestamp shapes: `api/reports_api/nifty_verdicts.py:831`
  (intraday), `api/reports_api/options_report.py:404` (generic intraday),
  `api/reports_api/nifty.py:373` (EOD 15m), `api/reports_api/_time.py:30` (tape/replay
  micros `+05:30`), `api/reports_api/chain10s.py:106-115` + `:334-343` (10 s snapshots
  & summary `t`), `api/reports_api/nifty.py:864-930` (backend null-OHLC drop).
