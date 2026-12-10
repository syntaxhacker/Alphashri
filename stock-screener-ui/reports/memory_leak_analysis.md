# Index Report (`/report/index`) — memory-leak audit

**Scope:** read-only source audit of the Index Report tab. No source files, DB rows, servers or git state were modified.  
**Audited:** `src/pages/report/**`, `src/components/chart/TradingViewChart.tsx`, `src/hooks/useNiftyReportStream.ts`, `src/hooks/useECharts.ts`, `src/main.tsx`, `src/components/common/PanelModal.tsx`.  
**Versions:** React 19.2.4, Vite 8, MUI 9, lightweight-charts 5.2.1, echarts 6 / echarts-for-react 3.0.6, React Compiler enabled (`vite.config.ts:18-22`).  
**Symptom:** Chrome tab for the Index Report grows to ~4 GB over a long session.

---

## Executive summary

The page-level state is **not** the cause. Every growing array on this page already has an explicit cap (`streamed` 200, wall history 60, pre-move history 180, `oiPoints` 90 live / 2,000 EOD, replay frame cache 8, blast seen-set 500, alert trail 60). Hour-long use of those structures is tens of MB at most — not 4 GB.

What the audit *did* find:

1. **A GB-scale accumulator can only come from code outside the page's data arrays.** The one candidate that matches the magnitude is **Sentry Session Replay** (`src/main.tsx:16-25`). It records every DOM mutation; this page mutates a 12-column × ~375-row table, a per-second clock/tick, toasts and chart overlays continuously. `replaysSessionSampleRate: 0.1` means 10 % of sessions are recorded, and `replaysOnErrorSampleRate: 1.0` replays the whole buffered session on any error. This is **conditional** (only if `VITE_SENTRY_DSN` is set in the production build) and is the first thing to test.
2. **Two verified defects multiply every update:** an inline `maxWalls` object defeats `React.memo` on the chart panel and invalidates its line/overlay memos on every render; and the ~1 Hz spot tick lives in the page component, so the whole 5,500-line page re-renders every second. Together they re-run chart option/autoscale work ~1×/s where it should run ~1×/minute.
3. **Chart-engine churn** (not provably retained): `autoscaleInfoProvider` is re-applied on every `markLines` identity change; a hidden chart and hidden depth map stay mounted; the OI heatmap recreates a `ResizeObserver` and reallocates its canvas backing store on every tape update.
4. Everything else inspected (streams, polling, alerts, replay cache, ECharts disposal, tape diffing) is bounded and cleans up correctly. Those are listed in §6 so they are not “fixed” again.

Because no heap snapshot was taken, severities below separate **confirmed code defects** from **suspected retention paths**. The 4 GB number is ~100× larger than all capped page state combined, so at least one runtime retention path (most likely Replay, or a chart/canvas buffer) must exist outside the arrays.

### Confidence at a glance

| ID | Finding | Severity | Confidence |
|----|---------|----------|------------|
| F1 | Sentry Session Replay records this mutation-heavy page | **Critical (if DSN set)** | Mechanism confirmed; whether DSN is set in prod is unknown |
| F2 | Inline `maxWalls` object defeats `memo` + invalidates chart memos | High | **Confirmed** |
| F3 | Spot tick lives in the page → full-page render ~1×/s | High | **Confirmed** |
| F4 | Inline + fullscreen chart both mounted; hidden chart/depth stay alive | High–Medium | **Confirmed** |
| F5 | `autoscaleInfoProvider` re-applied on every `markLines` identity | Medium | **Confirmed**; retention suspected |
| F6 | Heatmap recreates `ResizeObserver` + reallocates canvas per paint | Medium | **Confirmed**; GB-scale unlikely alone |
| F7 | Depth map full-model `setOption` every poll | Medium | Confirmed; deliberate, do **not** switch to merge |
| F8 | Replay snapshots / full chain payloads retained for the session | Low–Medium | Confirmed structure; size unknown |
| F9 | Hidden chart keeps receiving data while on Depth view | Low | **Confirmed** |

---

## 1. How the page updates (context for every finding)

| Source | Cadence | Where |
|---|---|---|
| Spot tick (`wsTick`) | ~1 s (only when spot changes) | `useNiftyReportStream.ts:158-168`, `NiftyReportPanel.tsx:1928` |
| Full report (WS) | ~30 s / on change | `useNiftyReportStream.ts:156-157, 1937-1943` |
| Tape (`aux` WS frame) | on change (≈1/min, but full row array each time) | `useNiftyReportStream.ts:169-177, 1948-1954` |
| Generic live report (SENSEX/RELIANCE) | 15 s poll | `NiftyReportPanel.tsx:1497-1582` |
| 10-second chain feed | 10 s live / once EOD | `NiftyReportPanel.tsx:2522-2574` |
| Breadth | 60 s | `NiftyReportPanel.tsx:2482-2514` |
| Intraday intel | 5 min | `NiftyIntelStrip.tsx:337-361` |
| Index movers | 30 s + 1 s clock | `IndexMoversStrip.tsx:161-210` |
| Walls | 4 s live / 150 ms scrub | `useReplayWalls.ts:46-198` |
| Blasts | 3 s | `useNiftyBlasts.ts` |
| Clock label | 1 s (isolated child) | `NiftyDataFreshness.tsx:43` |

Every one of those updates lands in `NiftyReportPanel`, and F2/F3 make each one expensive.

---

## 2. Severity-ranked findings

### F1 — Sentry Session Replay is attached to the most mutation-heavy page in the app

**Severity:** Critical **if** `VITE_SENTRY_DSN` is present in the deployed build; otherwise none.  
**Confidence:** mechanism confirmed; deployment configuration unknown.

**Files/lines**
- `src/main.tsx:16-25` — `Sentry.init(...)` guarded by `import.meta.env.VITE_SENTRY_DSN`
- `src/main.tsx:20` — `integrations: [Sentry.browserTracingIntegration(), Sentry.replayIntegration()]`
- `src/main.tsx:22-23` — `replaysSessionSampleRate: 0.1`, `replaysOnErrorSampleRate: 1.0`
- `package.json:74` — `@sentry/react ^10.43.0`

**Why it can reach GB scale.** rrweb (Sentry Replay) keeps an in-memory mutation log for the session, not just a screenshot. This page is close to a worst case for it:
- the tape table re-renders ~375 rows × 12 columns on every tape push and flashes changed cells (`NiftyTapeTable.tsx:243-342`);
- a clock/tick re-renders the shell ~1×/s (F3);
- the heatmap repaints a canvas, the chart redraws, toasts/banners appear and disappear;
- the tab stays open for a whole trading session (6+ hours).

`replaysOnErrorSampleRate: 1.0` means that if any error fires, the **entire buffered session** is serialized/uploaded. Chrome tab memory of multiple GB on long-lived Replay sessions is a known failure mode.

**Minimal, safe test/fix (one line, no product behaviour change)**
1. First verify whether the deployed build has the DSN:
   ```bash
   # in the deployed bundle, not a secret: just check the integration is present
   grep -R "replayIntegration\|replaysSessionSampleRate" dist/assets/*.js | head
   ```
2. If present, remove Replay (or zero both replay rates) and observe:
   ```diff
   -    integrations: [Sentry.browserTracingIntegration(), Sentry.replayIntegration()],
   +    integrations: [Sentry.browserTracingIntegration()],
        tracesSampleRate: 0.1,
   -    replaysSessionSampleRate: 0.1,
   -    replaysOnErrorSampleRate: 1.0,
   ```
   This keeps error/trace reporting. If Replay is required, keep it off this route (lazy `Sentry.replayIntegration()` only for non-report routes, or stop the replay when `/report/index` mounts) rather than sampling it globally.

**Estimated growth:** potentially the whole 4 GB; rrweb buffers scale with DOM-mutation volume × session length, not with the page's own arrays.

---

### F2 — `maxWalls` is a new object on every render → `React.memo` never matches

**Severity:** High (confirmed defect; main amplifier of chart churn).  
**Confidence:** confirmed by code.

**Files/lines**
- `src/pages/report/NiftyReportPanel.tsx:4560` (inline chart) and `:5285` (fullscreen chart):
  ```tsx
  maxWalls={walls ? { calls: walls.calls, puts: walls.puts } : null}
  ```
- `src/pages/report/NiftyChartPanel.tsx:244` — `memo(function NiftyChartPanel(...))`
- `NiftyChartPanel.tsx:306-318` — `linesReport` memo keyed on `maxWalls`, then `markLines` keyed on `linesReport`
- `NiftyChartPanel.tsx:403-405` — `chartMarkLines` keyed on `markLines`
- `NiftyChartPanel.tsx:238-242` — the comment explicitly promises “props … are all stable … nothing tick-driven is passed in”

**Mechanism.** The object literal is allocated anew on every parent render, so `memo`'s shallow compare always fails. The parent renders ~1×/s from `wsTick` (F3). Every such render:
1. re-renders the whole `NiftyChartPanel` subtree;
2. invalidates `linesReport → markLines → chartMarkLines`;
3. hands `TradingViewChart` a new `markLines` array, so its `markSig` is recomputed (`TradingViewChart.tsx:600-603`) and the autoscale effect runs (`:667-694`, see F5);
4. re-runs `labelGapPctFor(...)` / `buildMarkLines(...)` (`NiftyChartPanel.tsx:310-318`).

This is exactly the class of churn the chart code already documents as harmful — `TradingViewChart.tsx:592-599` says the old “remove+create per level on every poll” churned the series' price-line collection and its axis pane views. The `markSig` guard (F5, `:605-609`) correctly protects the price lines, but **the autoscale path has no equivalent guard**, so the churn simply moved there.

**Growth estimate.** Not an unbounded array by itself. It keeps a full chart redraw and option rebuild running at 1 Hz for the life of the tab, and it repeatedly replaces a closure that captures the entire candle array (F5). If lightweight-charts retains old option objects/providers or zrender/axis views (the note above says this library has done exactly that here before), 3,600 replacements/hour is the plausible GB-scale path.

**Minimal fix (2 lines, zero behaviour change)**
```tsx
// NiftyReportPanel, near the other derived values
const maxWalls = useMemo(
  () => (walls ? { calls: walls.calls, puts: walls.puts } : null),
  [walls],
);
```
then pass `maxWalls={maxWalls}` at both `:4560` and `:5285`. `walls` is already replaced only when the walls payload changes, so the object becomes referentially stable between ticks.

**Regression check:** `NiftyChartPanel.test.tsx:617` covers `maxWalls` content; add an assertion that the panel does not re-render on a parent tick (optional, but cheap).

---

### F3 — The per-second spot tick is state in the 5,500-line page component

**Severity:** High (confirmed; makes F2 fire every second).  
**Confidence:** confirmed.

**Files/lines**
- `src/hooks/useNiftyReportStream.ts:100` — `const [tick, setTick] = useState<NiftySpotTick | null>(null)`
- `useNiftyReportStream.ts:158-168` — a `tick` frame calls `setTick(...)` (~1/s)
- `NiftyReportPanel.tsx:1928` — hook result is destructured **in the page component**
- `NiftyReportPanel.tsx:1965-1969` — the comment acknowledges “it still re-renders this component … every heavy child is `memo`-bound with stable props”
- `NiftyReportPanel.tsx:3781`, `:4145` — the tick is used by a header label and the Spot stat

**Mechanism.** A `setTick` in the page's own state re-renders the entire 5,496-line component tree once per second. The memo defence is only as good as the props; F2 breaks it for the most expensive child. It also re-runs the page's inline `useMemo`s whose deps are recreated (e.g. any inline object/array prop).

**Minimal fix.** Move the tick out of the page render path:
- **Smallest:** create a tiny component that calls `useNiftyReportStream` for the tick and renders the header/Spot value, and keep the page using only `report/tape/sensex/connected`. (Requires splitting the hook so tick can be subscribed separately, or exposing a `useNiftySpotTick` store.)
- **Alternative:** keep the hook but publish `tick` through a module-level subscriber (the repo already uses this pattern in `src/state/`) and have `NiftySpotValue` subscribe directly. Then the page renders only when `report`/`tape`/`connected` change (~30 s), not every second.

Do **not** solve this by wrapping the whole page in `memo`; the state lives inside it.

**Estimated growth:** not a leak, but removes ~99 % of chart/overlay work. Fix F2 first (cheap), then this.

---

### F4 — Two complete chart stacks are mounted at once; hidden engines stay alive

**Severity:** High–Medium (confirmed; bounded per engine, but multiplies canvases/DOM).  
**Confidence:** confirmed.

**Files/lines**
- Inline mount: `NiftyReportPanel.tsx:4554-4570`
- Fullscreen mount, children always constructed: `NiftyReportPanel.tsx:5215-5296` (chart at `:5279-5293`)
- `PanelModal.tsx:57-113` — MUI `Dialog`; children mount while open (and during the exit transition).
- `NiftyChartPanel.tsx:292-295` — depth map is mounted on first use and kept
- `NiftyChartPanel.tsx:304` — chart is kept mounted once it has ever plotted (`candlesEverShown`)
- `NiftyChartPanel.tsx:557-570` — both views stay mounted; inactive one is `display: none`
- `NiftyChartPanel.tsx:714-719` — `<NiftyDepthMap active={view === "depth"} />`

**Mechanism.** When the user opens the fullscreen chart, two independent `TradingViewChart` instances exist (inline + modal), each holding a lightweight-charts canvas, candle series, volume series, EMA series, price lines, markers and a full day of bars. Inside each panel, switching Chart ↔ Depth keeps the other engine mounted. With both modals/views used, a single user can have 2 charts + 1–2 ECharts instances alive, all still receiving the same `report`/`tape` pushes.

**Growth estimate.** Per chart roughly 10–40 MB (canvas + series + data); per ECharts depth map similar. Bounded, but this is where “one tab = several hundred MB before any leak” comes from, and it makes any library-side retention 2× worse.

**Minimal fix.**
- Mount the fullscreen chart only while open:
  ```tsx
  <PanelModal open={chartFull} ...>
    ...
    {chartFull ? <NiftyChartPanel ... /> : null}
  </PanelModal>
  ```
  (Dialog already unmounts children when closed, but this avoids constructing the element tree on every page render and removes the ambiguity.)
- Add an `active` prop to `TradingViewChart`/`NiftyDepthMap` and skip `setData`/`applyOptions` when `display:none`; re-apply once on activation. Keep the instance (do not unmount) to preserve the fast view switch.

---

### F5 — `autoscaleInfoProvider` is replaced on every `markLines` identity change and captures the full candle array

**Severity:** Medium (confirmed churn; retention suspected).  
**Confidence:** effect confirmed; whether lightweight-charts retains old providers is not verified without a heap snapshot.

**File/lines**
- `src/components/chart/TradingViewChart.tsx:667-694`
```tsx
const bars = visibleBarsRange(candles);
const spot = candles.length > 0 ? candles[candles.length - 1].close : NaN;
const levels = markLines.filter(...).map(...);
series.applyOptions({
  autoscaleInfoProvider: ... (original) => extendAutoscaleWithLevels(original(), levels, { spot, barsRange: bars }),
});
series.priceScale().applyOptions({ scaleMargins: { top: 0.05, bottom: 0.05 } });
```
- deps `[markLines, fitMarkLines, candles, ready]` — **array identity**, not content.

**Mechanism.** Because F2 hands a new `markLines` array on every parent tick, this effect re-applies a new provider and re-applies price-scale margins ~1×/s. Each provider closure captures `candles` (the whole day's bars), `levels`, `spot` and `bars`. The price-line path above it was already fixed with a content signature (`markSig`, `:600-609`); this path was left identity-keyed. If the library keeps prior option objects in its model/pane views (see `:592-599`), this is a direct ~1 MB/s-scale retention path.

**Minimal fix.** Mirror the `markSig` pattern:
```tsx
const autoSig = useMemo(() => {
  if (!fitMarkLines) return "off";
  const levels = markLines.filter((ml) => ml.includeInScale).map((ml) => ml.yAxis);
  const first = candles[0]?.time ?? "";
  const last = candles[candles.length - 1]?.time ?? "";
  return `${levels.join(",")}|${candles.length}|${first}|${last}`;
}, [markLines, fitMarkLines, candles]);

const autoSigRef = useRef<string | null>(null);
useEffect(() => {
  if (autoSigRef.current === autoSig) return;
  autoSigRef.current = autoSig;
  // ...existing applyOptions body...
}, [autoSig]);
```
This keeps the provider fresh when the window/levels actually change (including the live last bar), and stops the per-second rebuild.

---

### F6 — OI heatmap recreates its `ResizeObserver` on every data update and reallocates the canvas each paint

**Severity:** Medium (confirmed churn; GB-scale unlikely on its own).  
**Confidence:** confirmed.

**File/lines**
- `src/pages/report/NiftyOiHeatmap.tsx:344-404` — one effect does both paint and observer setup, deps `[cells, strikes, nRows, cellW, cellH, VB_H, buckets]`
- `:359-360` — `canvas.width = ...; canvas.height = ...` on **every** paint
- `:398-403` — `paint(); new ResizeObserver(paint); observer.observe(svg); observer.observe(root)`
- `:340-343` — the comment records the grid size: 2,420 cells inline / 4,840 expanded

**Mechanism.** `cells`/`buckets` are rebuilt by `buildOiHeatmap` whenever the tape changes, so every tape push tears down and recreates two observers. Independently, assigning `canvas.width/height` reallocates the backing store (DPR-scaled, e.g. 1,400 × 600 × 2² ≈ 6.7 MB) even when the dimensions are unchanged; the old buffer is only reclaimed by GC. On a tab that also repaints during resizes, this is a steady allocation churn and a candidate for GPU-process growth.

**Minimal fix.** Split the effect and guard the resize:
```tsx
// 1) paint on data/size changes
useEffect(() => { paintRef.current?.(); }, [cells, strikes, nRows, cellW, cellH, VB_H, buckets]);

// 2) observer once
useEffect(() => {
  const obs = new ResizeObserver(() => paintRef.current?.());
  obs.observe(svg); obs.observe(root);
  return () => obs.disconnect();
}, []);
```
and inside `draw`:
```tsx
const w = Math.max(1, Math.round(width * dpr));
const h = Math.max(1, Math.round(height * dpr));
if (canvas.width !== w || canvas.height !== h) { canvas.width = w; canvas.height = h; }
```
**Do not** unmount the heatmap to “fix” this; the existing keep-mounted behaviour is deliberate and the SVG/canvas split is already the fix for the old per-cell DOM map.

---

### F7 — Depth map rebuilds the entire ECharts model every poll

**Severity:** Medium (confirmed; deliberate trade-off — the current code is the *safer* side of a known leak).  
**Confidence:** confirmed.

**File/lines**
- `src/pages/report/NiftyDepthMap.tsx:618-632` — `setOption(option, { notMerge: true, lazyUpdate: false })`, gated by `active`
- `:738` — `shouldSetOption={() => false}` (library auto-update disabled)
- `:621-626` — comment: merge-mode `setOption` was “the accumulation pattern that grows a long-lived chart tab”
- `:573-583` — comment: unmounting `ReactECharts` before `finished` leaks the canvas, so the instance is kept

**Mechanism.** `option` is rebuilt from `rows` on every report/chain update (~10–30 s). `notMerge` is correct: it replaces the model and prevents ghost series. The cost is a full zrender rebuild each time; on a long-lived tab this is CPU/GC churn, not unbounded retention.

**Minimal fix.** Keep `notMerge: true` and `shouldSetOption=false`. Add a cheap content signature and skip when unchanged (e.g. hash of `rows` count + first/last strike + spot + maxPain). Do **not** switch to merge mode — that is the documented growth bug.

---

### F8 — Replay frames / full chain payloads are large and some are retained for the session

**Severity:** Low–Medium (structure confirmed; actual retained size unknown).  
**Confidence:** confirmed structure; size needs a heap snapshot.

**File/lines**
- `src/api/reportNifty.ts:956` — comment: “full snapshots are ~177 KB per poll”; `summary=1` keeps the strip cheap
- `src/pages/report/NiftyReportPanel.tsx:1643`, `:1771-1775` — `setReplay(replayData)` keeps `snapshots` in page state for the whole EOD session
- `NiftyReportPanel.tsx:1287-1307` — lazy frame cache is correctly capped at **8**
- `NiftyReportPanel.tsx:1690-1699` — meta-based replay (`replayFromMeta`) is preferred; the full `fetchNiftyReplay` is the fallback
- `src/types/niftyReport.ts:425-438` — `NiftyReplayFrame { report, sensex? }[]`

**Mechanism.** With meta replay the snapshots are stubs and only the 8-frame cache holds real reports (good). The fallback path (`fetchNiftyReplay`) loads every frame with a full report; a 375-minute day at even 50–200 KB/frame is 20–75 MB, plus `report`'s chain and intraday arrays. That is a large *baseline*, not a leak. `baseIntradayRef`/`baseCandlesRef` also alias arrays from the last report (`:1638-1639`, `:1724-1731`), keeping one extra copy alive.

**Minimal fix (only if a heap snapshot shows retention).**
- Prefer `fetchNiftyReplayMeta` unconditionally and never fall back to the full replay for long days (cap frames or fetch lazily).
- Do not keep `baseIntradayRef`/`baseCandlesRef` pointing at a full `report` when its `intraday`/`candles` is already in `report`; store the arrays once.

**Do not** reduce `oiPoints` limits without UI review — 2,000 EOD points are intentional.

---

### F9 — Hidden chart keeps receiving full data while the Depth view is active

**Severity:** Low (confirmed; bounded).  
**Confidence:** confirmed.

**File/lines**
- `NiftyChartPanel.tsx:557-570` — chart wrapper stays mounted with `display:none` when `view === "depth"`
- `NiftyChartPanel.tsx:600-607` — `TradingViewChart` keeps receiving `chartCandles`, `chartMarkLines`, EMA data
- `TradingViewChart.tsx:547-590` — `setData` runs on every `candles` change regardless of visibility

**Mechanism.** The hidden chart still recomputes candles/EMAs (`NiftyChartPanel.tsx:343-369`) and pushes them into the engine. Memory is bounded by the day's bars, but the work is wasted and keeps the chart object hot while the user watches Depth.

**Minimal fix.** Pass `active={view === "chart"}` into `TradingViewChart`; inside the `setData`/mark-line/autoscale effects, early-return when `!active`, and re-apply once when `active` flips back to true. Keep the instance mounted.

---

## 3. “Do not fix” list — verified bounded / correct

These were checked and are already safe. Changing them risks regressions without helping the leak:

- **Stream cleanup:** `useNiftyReportStream.ts:104-115` nulls `report`/`tape`/`sensex` when disabled; `:200-219` detaches handlers before `close()`, clears the reconnect timer, and schedules only one reconnect per failure (`:184-195`).
- **Bursts:** `NiftyReportPanel.tsx:2298` `[...prev, b].slice(-200)`.
- **Wall history:** `:2641` 3-minute window + `.slice(-60)`.
- **Pre-move history:** `:2688` `seedPreMoveHistory(...).slice(-180)`.
- **OI points:** `:2533` limit 90 live / 2,000 EOD, replaced (not appended) each poll.
- **Replay frame cache:** `:1287-1307` FIFO max 8; in-flight map deletes on settle; cleared on symbol/mode/unmount (`:1871`, `:1913`, `:3024`).
- **Blasts:** `useNiftyBlasts.ts:103-130` seen-set capped, insertion-ordered eviction.
- **OI alerts:** `useNiftyOiAlerts.ts:24-40` caps (trail 60, toasts 4, banners 2, seen 600, cooldown map pruned at `:242-247`), all timers cleared on session change (`:170-176`) and unmount (`:295-301`).
- **Alert sound:** `alertSound.ts:31` singleton `AudioContext`; `:112-136` removes the previous focus listener before adding the next.
- **ECharts hook:** `useECharts.ts:53-71` disposes the instance and disconnects the `ResizeObserver` on unmount.
- **Depth map:** `NiftyDepthMap.tsx:613-632` only resizes/updates when `active`; `notMerge` prevents internal-model growth.
- **Tape table:** `NiftyTapeTable.tsx:313-342` clears flash state after 1.6 s and replaces `prevRowsRef` each snapshot (no history retained).
- **Polling effects:** breadth (`:2508-2513`), chain10s (`:2568-2573`), generic bursts (`:2587-2591`), generic live poll (`:1573-1581`), clock (`:1993-2004`) all clear intervals/aborts/listeners.
- **Intel / movers:** `NiftyIntelStrip.tsx:337-361` and `IndexMoversStrip.tsx:161-210` abort + clear on unmount.
- **Modals:** `PanelModal` is a thin MUI `Dialog`; it does not keep closed children mounted by default (the page still constructs elements for closed dialogs — harmless, but see F4 for the open case).

---

## 4. Fix order and risk

Apply in this order. Each step is independently shippable.

| # | Fix | Risk | Why this order |
|---|-----|------|----------------|
| 1 | **F1** — confirm/remove Sentry Replay | **Low** (monitoring only) | Only candidate with GB-scale mechanism; a one-line test tells you if the whole investigation is moot |
| 2 | **F2** — `useMemo` the `maxWalls` object | **Very low** | 2 lines, removes the per-second memo defeat |
| 3 | **F6** — split heatmap observer + guard canvas resize | Low | Local, no layout change |
| 4 | **F5** — signature-guard `autoscaleInfoProvider` | Low | Mirrors the proven `markSig` pattern; check the chart tests |
| 5 | **F4** — conditional fullscreen chart + `active` gating | Low–Medium | Touches modal layout/tests; do after the cheap wins |
| 6 | **F3** — isolate the spot tick from the page | Medium | Architectural (store/context); biggest render win after F2 |
| 7 | **F7** — skip unchanged depth options | Low | Keep `notMerge`; only add an equality guard |
| 8 | **F8/F9** — replay retention / hidden chart | Low | Only if a heap snapshot proves retention |

**Do not** batch F1 with anything else: if removing Replay fixes the growth, you want that commit isolated so it can be reverted independently.

---

## 5. Verification plan

### 5.1 Unit / guard commands (run per fix)

```bash
# report feature tests
npx vitest run src/pages/report/NiftyReportPanel.test.tsx \
  src/pages/report/NiftyChartPanel.test.tsx \
  src/pages/report/NiftyOiHeatmap.test.tsx \
  src/pages/report/NiftyDepthMap.test.tsx \
  src/components/chart/TradingViewChart.test.tsx

# chart hooks / stream
npx vitest run src/hooks/useNiftyReportStream.test.ts \
  src/pages/report/useNiftyOiAlerts.test.ts \
  src/pages/report/useNiftyBlasts.test.ts

# mandatory UI guards after any prop/JSX change
npx vitest run src/test/ui-guard.test.ts
npx vitest run src/ui/inputs/inputs.w-h.test.tsx

# must pass before commit
bun run lint && bun run build
```

Targeted E2E (do **not** run the full suite):

```bash
npx playwright test tests/e2e/nifty-report.spec.ts --workers=4 --output=/tmp/pw-report
# never run the whole suite
```

### 5.2 Manual memory protocol (the missing evidence)

Run in a production build (`bun run build && bun run preview`) against the real API, during market hours if possible:

1. Open `/report/index`, leave it in **Live / NIFTY / chart**.
2. DevTools → **Memory**:
   - take a **Heap snapshot** at t=0, t=30 min, t=60 min;
   - use **Comparison** view between snapshots; sort by `# Delta` and `Size Delta`;
   - filter by `NiftyReport`, `NiftyStrike`, `TradingViewChart`, `CanvasRenderingContext2D`, `HTMLCanvasElement`, `rrweb`, `Replay`, `Detached`.
3. Chrome **Task Manager** (`Shift+Esc`): record the tab's *Memory footprint* and *GPU memory* separately. A 4 GB tab with a small JS heap points at canvas/GPU, not JS.
4. In the console:
   ```js
   performance.memory?.usedJSHeapSize / 1e6   // JS heap MB
   document.querySelectorAll('canvas').length // canvas count
   ```
5. Repeat with **fullscreen chart open**, then with **Depth view**, then with the tab **backgrounded** for 10 min, then brought back.
6. If `rrweb`/`Replay` shows up in the retainer chain → F1. If `HTMLCanvasElement`/`CanvasRenderingContext2D` dominates → F4/F6/F7. If `NiftyReport` retains many copies → F8/stream duplication.

**Acceptance:** after F1+F2, a 60-minute live session should hold a flat JS heap (sawtooth only) and a flat canvas count; the tab's memory footprint should stop climbing between polls.

### 5.3 Per-finding assertions worth adding

- F2: in `NiftyChartPanel.test.tsx`, a parent re-render with an equal `walls` object must not re-render the panel (or assert `buildMarkLines` is not called again — mock it).
- F5: in `TradingViewChart.test.tsx`, re-render with equal `markLines` content must not call `series.applyOptions` with `autoscaleInfoProvider` a second time.
- F6: in `NiftyOiHeatmap.test.tsx`, a data update must not construct a second `ResizeObserver` (spy on the constructor) and must not reassign `canvas.width` when the size is unchanged.
- F4: opening fullscreen should render exactly two `[data-testid="tradingview-chart"]` nodes; closing it should leave one.

---

## 6. Unknowns / data gaps

1. **No heap snapshot or allocation timeline** was captured. All retention claims beyond confirmed code defects are inferences.
2. **`VITE_SENTRY_DSN` presence in production is unknown.** No `.env*` file in the repo contains it; the deployed build may set it. Check the built bundle or the hosting env.
3. **JS heap vs GPU/canvas memory is unknown.** 4 GB is far above the sum of all capped page arrays (~tens of MB), which is why F1 and canvas churn are ranked above the data structures.
4. **Repro conditions are unknown:** NIFTY vs SENSEX/RELIANCE, live vs EOD replay, inline vs fullscreen chart, whether Depth was ever opened, tab visible/backgrounded, session length, Chrome version.
5. **lightweight-charts 5.2.1 internal retention of replaced `autoscaleInfoProvider` closures is not verified.** The codebase comment at `TradingViewChart.tsx:592-599` documents a prior pane-view/price-line growth bug, which makes this plausible but not proven.
6. **Sentry Replay's exact buffer behaviour/version** (`@sentry/react 10.43`) is not measured here; `maxReplayDuration` and error-replay buffering determine whether it can reach GB scale.
7. **Backend payload growth** (tape/report sizes through the day) was not measured. The client replaces arrays each push, but a growing `tape.rows`/`strikes` payload raises the baseline and the churn cost.
8. **React Compiler** is enabled (`vite.config.ts:18-22`). No concrete retained object attributable to the compiler was found; it is not blamed here. Any fix should be re-tested with the compiler on, since it may memoize differently.

---

## 7. One-paragraph answer

The page's own arrays are capped; the 4 GB is not coming from them. The highest-probability GB-scale accumulator is **Sentry Session Replay** (`src/main.tsx:16-25`) recording a page that mutates thousands of DOM cells every second — verify/remove it first. Independently, the page has two confirmed defects that make every update far more expensive than intended: the inline `maxWalls` object (`NiftyReportPanel.tsx:4560`, `:5285`) defeats `React.memo` and invalidates the chart's line/overlay memos, and the ~1 Hz spot tick (`useNiftyReportStream.ts:100,168` → `NiftyReportPanel.tsx:1928`) re-renders the whole page. Fixing those two is ~10 lines and removes the per-second chart option/autoscale churn (`TradingViewChart.tsx:667-694`), before touching the chart/canvas findings (dual mounts, heatmap observer, depth map rebuild), which are real but bounded.
