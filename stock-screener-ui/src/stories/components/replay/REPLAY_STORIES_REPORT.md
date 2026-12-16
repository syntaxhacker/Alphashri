# REPLAY_STORIES_REPORT — Replay page-level sections audit + missing stories

Owner brief: audit `src/components/replay/` page-level sections vs stories; create missing
top sections (max 6 exports), fixtures from replay tests; SSE/network mocking only per
precedent; verify typecheck/oxlint/titles/catalog. New files only in the replay stories
dir; no git add/commit (left UNCOMMITTED).
Logs: `/tmp/opencode/alphashri-artifacts/stories-replay/`
App root for all commands: `stock-screener-ui/` (the brief's `src/...` paths live there).

## Files created (2, both untracked `??`)

- `stock-screener-ui/src/stories/components/replay/PageSections.stories.tsx` — 5 story exports
- `stock-screener-ui/src/stories/components/replay/REPLAY_STORIES_REPORT.md` — copy of this report

No existing file was edited. All pre-existing replay stories, `fixtures.tsx`, components
and tests are untouched by this lane (verified: `git status --porcelain` on the replay
dirs showed only the new files before writing).

## Audit: `src/components/replay/` top-level exports vs stories

`src/components/replay/index.ts` exports 8 surfaces. Before this lane, 6 had direct
stories; `ReplayConfigBar` and `ReplayPage` were documented as excluded in
`Charts.stories.tsx` meta prose, with no story at all.

| Surface | Before | After this lane |
|---|---|---|
| `ReplayConfigBar` (`ReplayConfig.tsx`) | excluded (mount fetches), no story | **ConfigBarStates** (idle / no-date / running / holiday, stacked) |
| `ReplayPage` (`ReplayPage.tsx`) | excluded (composes config bar + SSE hook), no story | **ReplayPageEmpty** (static empty initial state) |
| `ReplayStats` | `TablesAndStats` | unchanged |
| `ReplayChart` | `Charts` | unchanged |
| `ReplayTradeLog` | `TablesAndStats` | unchanged |
| `ReplayPositions` | `TablesAndStats` | unchanged |
| `ReplaySummaryPanel` | `TablesAndStats` | unchanged |
| `ReplayMainView` | `Charts` | unchanged |

`core/`:

| Surface | Before | After |
|---|---|---|
| `ReplayShell` | excluded in `Strategies.stories.tsx` ("empty chrome until Run fetches") | **ShellManualIdle** — exactly that pre-Run chrome, staged as the designed static state |
| `ReplayControls` | `ControlsAndPicker` | unchanged |
| `ReplayChartHost` | `Charts` | unchanged |
| `useReplayClock`, `stableReveal`, `plugin` types | unit tests only | skipped — hooks/pure/types, no renderable surface |

`tick/`:

| Surface | Before | After |
|---|---|---|
| `TradeReplayCard` | `Tick` | unchanged |
| `ReplayTradeTable` | `Tick` | unchanged |
| `NtChart`, `OverlayCanvas`, `TickReplayChart` | composed through `TradeReplayCard` (documented in `Tick` meta) | skipped standalone — imperative chart hosts, same documented reason |
| `useTickReplayFeed`, `overlays`, `mockBars`, `types` | unit tests only | skipped — hook/pure/types |

`strategies/`:

| Surface | Before | After |
|---|---|---|
| `week52Chaser` plugin | `Strategies` (2 stories) | unchanged |
| `smcIfvg` plugin | **missing entirely** (not mentioned in any story) | **SmcIfvgPluginPanel** (panel + summary + both explainers) |
| `StrategySwitcher` | excluded in `Strategies` ("renders nothing without a live Router") | **StrategySwitcherRouter** (MemoryRouter harness from its unit test + bare no-Router no-op) |
| `vwapOrb` plugin | missing | skipped — see below |
| catalog factory plugins (`REPLAY_STRATEGY_SPECS`: orb, sr-breakout, ema-cross, smc, 52w-target, blind-52w, short-52w-failed, adx-trend, volume-surge, smc-chop) | missing | skipped — see below |
| `registry`, `catalog`, `factory`, `shared` | unit tests | skipped — spec/factory/pure plumbing |

## Stories created (5 exports, title `App/Replay/Page Sections`, all names unique)

1. **Config bar · idle / no-date / running / holiday** — four stacked `ReplayConfigBar`
   specimens with local signal-backed config (test fixture `defaultConfig` from
   `ReplayConfig.test.tsx`, symbols from existing replay fixtures). Run/Stop/Reset are
   local no-ops (in the app Run saves the config and starts the SSE replay; Save/Delete
   call the configs API). Mount GETs (bots, holidays, saved configs) are served by a
   scoped `window.fetch` stub — frozen Bot Alpha/Beta + Republic Day payloads copied
   from the unit test, every other URL delegates to the real fetch, restored after
   250 ms (the options-paper story precedent in `paperStoryFixtures.tsx`).
2. **Replay page · empty initial state** — the real `ReplayPage` after
   `reset()` from `state/replay` (fresh-default store, same shape as
   `ReplayPage.test.tsx`'s mock state; the `resetOptionsPaper` pattern from the
   options-replay container story). The SSE stream (`runReplay` and `readSseStream`)
   starts only from Run, which is never clicked — no fake stream anywhere.
   Honest side effect documented in the story: `useReplayState` mirrors config into
   the URL via `history.replaceState`, which drops Storybook's `?id=` query from the
   iframe address bar (display unaffected; refresh may not restore the story).
3. **Replay shell · manual plugin, pre-Run** — `ReplayShell` with the manual-mode
   `week52Chaser` plugin. Manual plugins provably fetch only on Run
   (`ReplayShell.test.tsx` asserts zero fetch on mount), so no stub is installed.
   Run (GET `/api/poc/replay/week52-chaser`) and symbol-field search are documented
   as not exercised.
4. **Strategy switcher · MemoryRouter / no Router** — `StrategySwitcher` inside the
   `MemoryRouter` + `Route` harness from `StrategySwitcher.test.tsx` (selecting a
   strategy navigates the in-memory history only), plus the bare switcher rendering
   nothing outside a Router (its guarded no-op path).
5. **SMC iFVG · plugin panel + explainer** — `smcIfvgPlugin.panel/summary/card.explainer`
   over the frozen tick bundle with `stack` tags assigned (inv/retest), mirroring the
   week52Chaser specimen pattern in `Strategies.stories.tsx`.

## Skipped — reasons (no fake-stream or fabricated-fetch hacks used)

- **SSE loaded states** (`ReplayPage` running/loaded): the stream is started by the
  real Run path (`POST /api/replay/run` + `readSseStream`); no story precedent
  fabricates an SSE stream, so only the designed empty state is staged.
- **`ReplayShell` loaded states + `vwapOrb`/catalog timeline plugins**: shell mounts
  auto-fetch the plugin endpoint (or the plugin's own `load()` for smcIfvg review
  mode). Staging loaded bars/trades would require fabricating fetch/SSE payloads
  beyond the scoped mount-GET stub precedent. The manual pre-Run chrome is staged
  instead; catalog review plugins (`smc`, `smc-chop`) share the `tradeStatChips`
  panel already storied via week52Chaser and smcIfvg.
- **`NtChart` / `OverlayCanvas` / `TickReplayChart` standalone**: imperative chart
  hosts already composed through `TradeReplayCard` (existing documented decision).
- **Hooks/pure modules** (`useReplayState` loaded behavior, `useReplayClock`,
  `stableReveal`, `format`, `overlays`, `mockBars`, strategy registry/factory):
  non-renderable, covered by their unit tests.
- **`bun run audit:components`**: not run — it regenerates
  `docs/COMPONENT_AUDIT.md`, outside this lane's "new files only in replay stories
  dir" ownership. Main should regenerate at integration (the new imports raise the
  exercised-export count for ReplayConfigBar, ReplayPage, ReplayShell,
  StrategySwitcher, smcIfvg).

## Verification (from `stock-screener-ui/`; logs in the artifacts dir above)

| Check | Command | Result |
|---|---|---|
| Lint | `./node_modules/.bin/oxlint src/stories/components/replay/PageSections.stories.tsx` | **PASS** — exit 0, no warnings (`oxlint.log` pre-format rerun; silent success) |
| Typecheck | `~/.bun/bin/bun run typecheck` | **0 errors in replay files**; exit 1 with 14 errors all in another lane's untracked WIP (`src/stories/components/market/AlertRuleDialog.stories.tsx`, `WatchlistPanel.stories.tsx` — confirmed `??` in git status, not this lane). `grep PageSections/replay` on the log: no matches (`typecheck.log`) |
| Titles | `grep -rn '"App/Replay/Page Sections"' src/stories/` | unique (1 hit, the new file); 5 story names unique within the title → no duplicate `(title, name)` |
| Catalog guard | `npx vitest run src/test/storybook-catalog.test.ts` | **SKIPPED (recorded)** — `storybook-static/index.json` absent (dir exists without a manifest); guard self-skips, exit 0, 1 skipped (`catalog-test.log`). `build-storybook` not run: the generated manifest is gitignored/untracked and the static build is outside this lane; titles were grep-verified unique in advance |
| Component tests (unchanged sources) | `npx vitest run ReplayConfig.test.tsx ReplayPage.test.tsx ReplayShell.test.tsx StrategySwitcher.test.tsx` | **PASS** — 4 files, **26 tests passed**, exit 0 (`component-tests.log`; happy-dom teardown stack noise after the pass is pre-existing) |
| Format | `./node_modules/.bin/oxfmt --check <new file>` | fails — but the pre-existing replay stories (`Charts`, `TablesAndStats`, `fixtures`) fail identically (no oxfmt config in repo); not a gate, file left in precedent style |

Host load during verification was high (loadavg ≈12.6 on 4 cores at typecheck time,
other lanes active); the replay-file typecheck result was isolated by log grep as above.

## Known limitations for main

- Stories are typechecked/linted but were **not executed in a browser** in this lane
  (no Storybook server run). Recommend an integration click-through of the 5 stories,
  especially: the PageSections fetch-stub timing (250 ms restore window), the
  `ReplayPage` URL-replaceState side effect, and `ReplayShell`'s empty-bars
  `ReplayChartHost` paint.
- `Charts.stories.tsx` / `Strategies.stories.tsx` meta prose still describes
  `ReplayConfigBar`, `ReplayPage`, `ReplayShell` and `StrategySwitcher` as "excluded".
  Those files are outside this lane's ownership (new files only); main may soften
  that prose at integration to point at `App/Replay/Page Sections`.

## Git state

- Left **UNCOMMITTED** as instructed: 2 new untracked files, nothing staged, no
  existing file modified by this lane.

## Count: 5 new story exports (1 file); 5 surfaces newly direct-storied: ReplayConfigBar, ReplayPage, ReplayShell, StrategySwitcher, smcIfvg plugin panel.
