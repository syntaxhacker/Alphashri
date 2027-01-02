# stock-screener-ui — Agent Rules

## ⚠️ Golden Rules
- **NEVER delete or directly modify `db/alphashri.db`** — it contains user accounts, bot state, and trade history. Tests use in-memory SQLite via `test_engine` fixture. If a migration is stuck, use `SKIP_ALEMBIC=1` or ask the user.
- **NEVER commit secrets, API keys, or tokens** to the repo.
- **NEVER push directly to `develop` or `main`** — both are protected shared branches. All work goes through a short-lived feature branch (`feat/…`, `fix/…`, `chore/…`, `docs/…`) pushed to origin, then a PR targeting `develop` (or `develop` → `main` to release). No direct `git push origin develop` / `git push origin main`, ever.
- **NEVER delete report artifacts** — anything under `reports/**` (figures, PNGs, HTML, CSV, JSON, scripts, notes) is kept, even after regeneration. Overwrite in place instead of `rm`-ing first. The user deletes their own reports.
- **In Codespaces, NEVER write work into `/tmp`** (including `/tmp/opencode`) — the container's `/tmp` is wiped on a server/container restart mid-session and anything uncommitted there is gone (2026-12-22: a full ~170-file working tree was lost this way). Clone, script, log and keep artifacts under the persistent workspace (`/workspaces/...`), and commit/push early. Treat `/tmp` as unusable in Codespaces; see *Ephemeral filesystems and task artifacts* below.

## ⚡ Subagent concurrency cap

**MAXIMUM of 10 ACTIVE SUBAGENTS per task in every harness** (user limit, 2027-01-01; supersedes all older 3-active / minimum-35 rules). Subagents use the **SESSION DEFAULT MODEL** unless the user explicitly approves another model. This cap applies throughout `AGENTS.md` and takes precedence over any conflicting section.

## 🚫 Main Agent — Orchestration Only (ZERO IMPLEMENTATION)

The main agent exists to scope, dispatch, review and integrate. It does not write the code, the tests, the styles, the configs, the generated spec, or the docs that ship with a task.

**The main agent NEVER edits:**
- source code (`src/**`, `api/**`, `trading/**`, `backtest/**`, `db/**`, `scripts/**`, `chart_patterns/**`, `upstox_trader/**`, **any** `.ts`/`.tsx`/`.py`/`.sql`/`.css`)
- tests (`*.test.ts(x)`, `*.spec.ts`, `tests/**`, fixtures)
- styles / theme / palette (`src/tailwind.css`, `src/ui/palette.ts`, `style.css`)
- configs (vite, tsconfig, oxlint/knip, CI workflows, `package.json`, lockfiles, env files)
- generated specs — **`openapi.yaml` is generated, never hand-edited** (see the OpenAPI section)
- deliverable docs (`AGENTS.md`, `SUBAGENT_RULES.md`, `UI_RULES.md`, `PRODUCTION.md`, `docs/**`, feature docs) — unless the task **is** a docs task assigned to the main agent

**The main agent MAY only:**
1. read / search / inspect the tree and diff — no writes
2. scope work and write subagent briefs (template: `SUBAGENT_RULES.md` §10)
3. dispatch **a MAXIMUM of 10 active subagents per task** and track their file ownership. At each lane transition, the main agent assesses the remaining disjoint work and decides whether backfill is useful or whether lanes should drain. The main agent may state that assessment and proceed with useful backfill within the cap without asking a confirmation question; the user can redirect at any time. One owner per file still applies. Never manufacture lanes or exceed 10 active subagents.
4. review diffs against the brief and the repo rules
5. run verification commands — `bun run build`, `bun run lint`, `bun run typecheck`, targeted `npx vitest run <file>`, targeted `.venv/bin/python -m pytest <file> -q`, OpenAPI export + drift check, screenshot review
6. integrate by **sending fixes back to the owning subagent**, never by editing the file itself
7. act as the **sole git actor** (branch, commit, push feature branch, PR) — subagents stay read-only on git. For a UI change, no commit/push/PR until an independent verifier records **A+** (`UI_RULES.md` §7).

**Defects go back to the owner.** Every file has an owning subagent session. A defect found in review — a failing assertion, a lint warning, a misaligned column, a stale `openapi.yaml`, a wrong comment — is sent back to the subagent that owns those files with the exact failure output. The main agent must **not** "quick-fix" it, even a one-character fix, even to unblock itself. If the owner is gone, dispatch a new subagent scoped to those files.

**The only exception** is when the owning subagent is blocked or quota-exhausted, or an emergency recovery is required. Then the main agent must, in this order:
1. **ask the user first** and wait for an explicit approval in the same turn
2. state `MAIN-AGENT EXCEPTION: <reason>` in that turn
3. list **every** file it touched

Without both the user's approval **and** the `MAIN-AGENT EXCEPTION:` label, no edit happens. A "small integration fix" is not an exception unless it clears that bar.

**Verification is not implementation.** Running commands and reading their output is allowed and expected. Changing the code under test to make a command pass is implementation — it is forbidden, and it also invalidates the verification.

**Attribution is mandatory.** Every edited file in the main agent's final report must be attributable to a **named subagent session** (files changed by that session, one line each). A file with no owner is a violation, not bookkeeping.

**Violation handling:** if the main agent catches itself about to edit an owned file, it must stop, report `main-agent-edit-blocked`, and hand the file back to its owner. It must not finish the edit and disclose it afterwards.

Everything below in this file describes the work; it does not grant the main agent a licence to perform it.

## 🔁 Parallel lanes - checking and refilling

How a multi-lane wave runs and how to keep it healthy.

**Layout.** One sparse git worktree per lane: `/workspaces/perf-lanes/lane-NN`, branch `perf/lane-NN`, sharing the main checkout's `.venv`/`node_modules` through symlinks (never reinstall dependencies per lane).

**Check a lane** - never trust a lane report alone, especially after a restart (a killed run can leave uncommitted work behind):
- `git -C /workspaces/perf-lanes/lane-NN status --porcelain` - clean, or leftovers from a killed run
- `git -C /workspaces/perf-lanes/lane-NN log --oneline -3` - did it really commit?
- `git -C /workspaces/perf-lanes/lane-NN rev-parse --abbrev-ref HEAD` - is it on `perf/lane-NN`?
- Count in-flight lanes from the subagent session list (idle flag), not by polling logs - never poll a running lane.

**Refill one lane.** Exactly one task per lane. The brief must contain: repo + worktree path + branch; a start from the current integration branch (`git fetch origin && git reset --hard origin/<integration-branch>` - whatever branch the main agent is assembling, e.g. `perf/next-wave` during a wave; a lane branch is scratch and gets cherry-picked); "read AGENTS.md"; file ownership (only your files, never other worktrees or the main checkout); native tools; targeted tests only; commit on the lane branch and **never push/rebase/switch**; delete scratch DBs/`__pycache__`; and the <=10-line report (finding, fix, before/after numbers, tests+totals, risk, commit sha). The shared dev app (`:8765` API / `:5173` UI) is **read-only** for lanes - never restart it; anything that needs its own server uses private ports. Prefer independent areas per lane so cherry-picks stay conflict-free.

**Integrate a lane.** Review the report against its diff (`git show <sha>`), then cherry-pick into the integration branch in the main checkout. On a conflict, combine both sides (never drop either intent), run the affected tests, then `git cherry-pick --continue`. Keep only structural wins or measured gains; otherwise report NOT-REPRODUCED. Pushes cancel the in-flight CI run, so push after a run finishes or batch several commits. Keep at most 10 lanes in flight; pause refilling when the user asks or while a long CI run must finish.

## Start here

- **[`docs/AGENT_QUICKSTART.md`](./docs/AGENT_QUICKSTART.md)** — commands, folder map, unit/E2E/backend recipes, fixtures. Read this before exploring the tree.
- **[`docs/MAP.md`](./docs/MAP.md)** — task → file location.
- **[`docs/AGRI_DATA_USAGE.md`](./docs/AGRI_DATA_USAGE.md)** — agri mandi data: sources, units, partial days, API/SQLite/release/sync rules. Read before touching agri data or `/agri`.
- **[`TEST_RULES.md`](./TEST_RULES.md)** — test shape, mocks, guards.
- **[`docs/TESTING_INDEX.md`](./docs/TESTING_INDEX.md)** — one index for test rules, speed, performance, agri data, fixtures and test-debt docs.
- **[`docs/TEST_DEBT.md`](./docs/TEST_DEBT.md)** — current backend test-debt clusters, fixed items and how to get a fresh list.
- **[`docs/PERFORMANCE.md`](./docs/PERFORMANCE.md)** — performance budgets, check cadence, measurement methodology.
- **[`docs/DESIGN_SYSTEM_A_PLUS_GATE.md`](./docs/DESIGN_SYSTEM_A_PLUS_GATE.md)** — the live A+ scorecard and continuous-loop contract; read it before any design-system/UI-quality wave.

## Tooling — edit files natively
- Use the native `read` / `edit` / `write` tools for every file read or write. Do **not** shell out to `sed -i`, `python - <<EOF`, `cat >`, `perl -pi`, or `awk` to modify files.
- The shell is for running things: build, tests, git, `grep`/`rg`, `find`. Locate with `grep`/`glob`, then `read` before `edit`.
- Bulk mechanical edits (a rename across 40 files) may use a checked-in script, but the script itself is written with the native tools and reviewed before it runs.

## 🛡️ Agent Git Safety (STRICT — ZERO EXCEPTIONS)
**Destructive git is FORBIDDEN without explicit user `yes` in same turn:** `reset --hard`, `checkout --`, `restore`, `clean -fd`, `branch -D`, `push --force`, `stash` (push/pop/apply/clear/drop), `rebase`, `merge`, `cherry-pick`, `revert`, or any `HEAD`-moving command.

**Before any multi-file/subagent work:**
1. `git status --porcelain` — if dirty, create checkpoint BEFORE work.
2. Subagents are git-forbidden (read-only `status/log/diff` only); main agent is sole git actor.

**Branch & PR policy (non-negotiable):**
- Main/integration agent never commits directly onto `develop` or `main`. Start from the latest `develop`, create `feat/…` / `fix/…` / `chore/…` / `docs/…`, commit there, `git push -u origin <branch>`, then `gh pr create --base develop`.
- Release flow: `develop` → PR → `main`. Never `git push origin main`.
- `git commit` locally is fine; only `git push` of a **feature branch** is allowed without asking. Pushing to shared branches requires explicit user approval and is normally a PR merge instead.
- If already on `develop` with uncommitted work, create the feature branch (`git switch -c <type>/<name>`) before committing — never commit then push `develop`.

**PR cycle (end-to-end, verified 2026-11-16):**
1. Branch from the latest `develop`; never commit on `develop`/`main`.
2. Pre-PR gate: `bun run lint`, `bun run build`, `bun run typecheck`, targeted unit + E2E for the touched areas, `bun run audit:evidence` whenever `src/api/**` changed (every frozen manifest head must not predate the change — refresh via `--fix` in a clean worktree if the main tree's `src/api` is dirty; see fast-path item 10), exact screenshot-bypass marker check when bypassing (`<!-- screenshot-gate: skip -->` + Reason — free-text `BYPASS-SCREENSHOT` markers fail the gate, verified #581), the unconditional filesystem-scanning guards, and the test/perf/evidence audits in `## Integration & audit gates` when the change is a data path or UI work.
3. `git push -u origin <branch>`, then `gh pr create --base develop`. The body lists areas changed, behaviour changes (auth, migrations), verification commands/counts, and a test plan.
4. Wait for checks. PR-to-`develop` runs **E2E Smoke** (`@smoke`, develop only) + frontend unit on changed test files (plus co-located siblings of changed sources)/lint + the **13,685-test Python fast tier across 6 shards in the checkout** (`unit and not slow`) + GitGuardian; **E2E Full (16 shards) never runs on PR-to-develop**. Push to `main` / the 02:00 nightly schedule instead run the full **15,685-test exclusion sweep** (`not (slow or slow_testcontainers or integration or contract or e2e or testcontainers or postgres)`) across the same 6 shards — that is the debt alarm, not a PR gate (the full suite carries a known ~230-failure debt and is not a gate until green). **CI shard status:** 10-shard patch prepared but NOT YET APPLIED; checkout currently 6 shards pending workflow-scoped token. Frontend unit on PR-to-develop gates only changed test files; the full 4-shard Vitest suite runs on PR-to-main/nightly. Full E2E is deliberately main-only: it runs on push to `main`, on PR-to-`main`, and on the 02:00 nightly schedule, because 16 shards are slow and the smoke set is the accepted gate for feature branches. There is **no `workflow_dispatch` trigger** in `test.yml`, so a branch cannot request the full suite — treat smoke plus the touched test files as the gate, and let the release PR to `main` run the rest.
5. **UI evidence and visual gate.** For user-visible UI changes, the implementer captures **1600×1000** screenshots (390 legacy/optional per the desktop-only standing rule below) for every changed mode/selector and loaded/loading/error/empty state, commits them under `docs/screenshots/<feature>/` with a manifest, and embeds the raw URLs in the PR body. An independent verifier grades the actual PNGs + running UI and fixes every defect it finds in the same session (recapture + regrade); the main agent records A+ as approver and is the sole git actor. **No `git commit`, `git push`, or PR before A+**; only A+ ships and a user rejection voids it. Superseded evidence is removed in the same commit, with PR body/comments naming only current files and the 200/404/folder-match checks passing. Capture/naming/manifest/replacement **and PR-body raw-URL table format**: `docs/SCREENSHOT_EVIDENCE.md`; gate: `UI_RULES.md` §7; evidence data authenticity: [`UI_RULES.md` §7.7](./UI_RULES.md#77-evidence-data-authenticity). **Every UI change also carries before/after evidence:** the PR body has a `state | before | after` table for each changed state at **1600×1000 night theme**, both images embedded as openable raw URLs (never a local path). "Before" is captured from the PR's base commit (for an uncommitted work-in-progress branch: from the branch tip before the change). If the main app server already serves the new code, run the base commit from a separate worktree on a second port and capture there — never `git checkout` the working tree. Stills are required; videos are optional. This adds to the A+ gate above; it does not replace the independent verifier.
6. Merge with `gh pr merge <n> --merge` (preserves commit messages/measurements; do not squash a multi-commit bundle unless the user asks). Never `--admin`/bypass.
7. `git switch develop && git pull --ff-only`; verify the merge commit and that the key files/fields actually landed.
8. Delete the merged branch with `git branch -d <branch>` and `git push origin --delete <branch>` — only after step 7 verifies. An ancestor `feat/…` branch is also redundant; confirm before deleting it.
9. One PR per branch. If a branch contains multiple independent features, ask whether to split; a single bundle PR is allowed only when the user explicitly says so, and its body must say that it is a bundle.
10. **Never close a PR without merging.** Review it, fix conflicts/issues (in the owning lanes), gate it, and merge. Closing a PR is only for explicit user instruction or a duplicate superseded by a merged equivalent (state the superseding PR in the close comment).

**Release (develop → main; convention `v0.1.0`, `v0.2.0`):**
1. Open a PR `develop` → `main`. PR-to-`main` runs the **full E2E suite (16 shards)** — wait for it, not just smoke.
2. Merge with `gh pr merge <n> --merge` (keep the release merge commit).
3. Tag the `main` merge commit (annotated, matching the existing style):
   `git switch main && git pull --ff-only`
   `git tag -a vX.Y.Z -m "Alphashri vX.Y.Z — <one-line summary>"`
   `git push origin vX.Y.Z`
4. Create the GitHub Release: `gh release create vX.Y.Z --title "Alphashri vX.Y.Z" --generate-notes` (target `main`; no binaries unless asked).
5. Sync `main` back into `develop` through a `main` → `develop` PR; never commit or push directly to `develop`. Merge it after CI so develop contains the release merge/tag commit.
6. Verify: `gh release list`, `git log --decorate -1 vX.Y.Z`, and both branches contain the release commit.
7. Versioning is semver: features → minor, fixes → patch. Latest release: `v0.6.0` (2026-12-10).

**Subagents may not touch branch state or GitHub:** no `git branch`, `switch`, `checkout`, `add`, `commit`, `push`, and no `gh pr create/merge`. A subagent that needs a branch stops and reports; the main agent is the only PR actor. A branch pushed by a subagent is a contract violation — surface it.

**Subagent contract:** Agents launched via `Task` are read-only + edit (file writes allowed), but **STRICTLY FORBIDDEN** from any `bash` git command that can disturb other agents in same env p — including `stash` (push/pop/apply/clear/drop), `reset`, `checkout`, `restore`, `clean`, `rebase`, `merge`, `cherry-pick`, `revert`, `branch -D`, `push --force`. Allowed subagent git: `status`, `log --oneline`, `diff --stat` (read-only). If a subagent proposes `stash/reset/clean/checkout/rebase`, main agent must reject and surface to user.

**Violation handling:** If destructive command is about to run, abort, report `blocked: <command>`, wait for explicit approval. On accidental `reset --hard`, run `git reflog --oneline | head` + `git fsck --lost-found` and report, do not auto-recover without user.

## Stack
SolidJS 1.9 + Vite 8 + Tailwind CSS 4 + TypeScript. Backend: FastAPI (Python).

## Commands
- `./start.sh` — starts both API (uvicorn) and UI (vite) together, auto-activates `.venv`. Background mode (reload on, uses `watchfiles`). Modes: `dev` (foreground, reload), `prod` (foreground, no reload), `restart [prod]`, `stop`, `status`, `logs`, `bots start|stop|status`. The scheduled 52W range batch is no longer started; data arrives via the release-sync watcher or an admin-triggered hard refresh (see the 52W section). Logs to `logs/alphashri.log`.
- `bun run dev` — dev server only (proxy /api → localhost:8765)
- `bun run build` — production build
- `bun run lint` — oxlint (0 warnings/errors required before commit)
- `bun run test` — vitest --run (use `npx vitest run <file>` for targeted tests, NOT `bun test` which lacks vi.mock support)
- `bun run storybook` — Storybook dev server on port 6006 (local primitive/component visual review)
- `bun run build-storybook` — static Storybook build; regenerates `storybook-static/index.json` consumed by `src/test/storybook-catalog.test.ts`
- `bun run audit:components` — regenerate `docs/COMPONENT_AUDIT.md` (component/style + story-import audit)
- `bun run audit:typography:check` — type-floor / no-private-font-size guard (also runs in CI)
- `bun run visual:test` / `bun run visual:update` — Storybook pixel baselines at 1600×1000 only (6 PNGs, desktop-1600 project; mobile-390 project + baselines removed under desktop-only policy; needs `bun run build-storybook` first)
- `bun run audit:evidence` — gate on committed `docs/screenshots/**` existence + dimension checks (1600 required; frozen 390 entries still validate via manifests)
- `bun run evidence:all` — capture real-app route screenshots (requires running server)
- `APP_A11Y=1 npx playwright test tests/e2e/app-a11y.spec.ts` — App-route axe/a11y step
- `source .venv/bin/activate && python -m pytest tests/` — backend tests

## Storybook / design-system catalog

Storybook is live and checked in via its config (`.storybook/main.ts`, `.storybook/preview.ts`) and stories in `src/stories/design-system/*.stories.tsx` (plus any co-located `*.stories.tsx`). Run `bun run storybook` for interactive review and `bun run build-storybook` before relying on the static catalog guard (`npx vitest run src/test/storybook-catalog.test.ts` skips itself when `storybook-static/` is absent).

- Six Storybook stories are pixel-baselined at 1600×1000 only against 6 committed PNGs (desktop-1600 project; mobile-390 project + baselines removed under desktop-only policy) (`visual:test` / `visual:update`, after `bun run build-storybook`) — a primitive-level guard, not the real-app PR evidence below. The storybook-static catalog guard is unchanged.
- Read [`docs/COMPONENT_AUDIT.md`](./docs/COMPONENT_AUDIT.md) for the generated, honest story/coverage counts (`bun run audit:components` regenerates it). The catalog is **primitive-level** — tokens, layout/input/feedback primitives and a few shared widgets — not a claim that every audited module is covered or visually reviewed.
- Full setup, groups and link policy: [`STORYBOOK.md`](./STORYBOOK.md).
- Storybook is a review aid, not a substitute for the real app: the PR screenshot rule above still requires **1600×1000** captures (390 legacy/optional per the desktop-only standing rule below; plus every changed mode/selector/empty/loading/error state) committed under `docs/screenshots/<feature>/`, each PNG read back before claiming done. The catalog guard only checks catalog integrity (entry counts, unique ids/titles, no duplicate `(title,name)`, Overview `?path=/story/...` links resolve).

## Python Environment
- **Version**: pinned via `.python-version` (3.12.13) — pyenv reads this automatically
- **Virtual env**: `.venv/` (created with `uv venv --python 3.12.13`)
- **Vendored `tradingview-screener`**: upstream PyPI (simple/JSON) and its GitHub repo were removed on 2026-12-02. The MIT 3.2.2 source is vendored at `stock-screener-ui/tradingview_screener/`; do **not** add it back to `requirements.txt` or any workflow. `PYTHONPATH` / the `stock-screener-ui` cwd resolves it. Provenance, per-file hashes and the archived `dist-info` are in `tradingview_screener/VENDORED.md` and `vendor/tradingview_screener-3.2.2.dist-info/`.
- **Codespaces SINGLE-VENV RULE** (exactly one canonical venv per Codespace — duplicates caused a disk incident):
  1. Canonical: `stock-screener-ui/.venv/bin/python` — create/repair **there first** (`uv venv --python 3.12.13`, then install `../requirements.txt` + `api/requirements.txt` via `uv pip install -r`) when absent or broken.
  2. Rehearsal copies/clones/worktrees must **not** create their own venvs: invoke the canonical interpreter by absolute path with cwd/`PYTHONPATH` pointed at the copy, or symlink `<copy>/.venv` -> canonical `.venv`.
  3. Task-scoped venv under `/workspaces/test-rag/.agent-artifacts/<task>/venv` only as a last resort when the canonical venv is unusable; the owner lane **must delete it at task end** (record the reason if kept).
  - Use the **absolute interpreter path** in commands; run backend tests with `CI_MODE=1 <python> -m pytest ...`. `start.sh` auto-activates `stock-screener-ui/.venv`. Never put venvs in `/tmp`, never commit them. Cost: each venv is ≈1GB on a 32GB Codespace disk — 11 venvs once hit 95% full and needed a ~5.6GiB cleanup (2026-12-15).
- **Codespaces CORS / forwarded origins**: Codespaces hostnames are per-codespace and change on recreate — never hardcode one. The backend allows them by pattern in root `config.py` (`https://*.app.github.dev` in the default `ALLOWED_ORIGIN_PATTERNS`); dev must leave `VITE_API_BASE_URL`/`VITE_WS_BASE_URL` **unset** in `.env` (see `.env.example`) so `src/api/config.ts` uses the page origin and Vite proxies `/api` + `/ws` server-side. Setting `http://localhost:8765` there breaks forwarded browsers (they call their own localhost, cross-origin). `start.sh` runs without `--reload`: after editing `config.py` or `.env`, run `./start.sh restart`.
- **Fresh-clone QA login**: the shipped SQLite DB contains **no users**, so `qa@test.com`/`qa123` returns 401 until seeded. On a fresh checkout/Codespace run `.venv/bin/python -m alembic upgrade head` then `.venv/bin/python scripts/seed_qa_data.py` (idempotent; creates the QA admin, templates, and bots). Migration `sisc1a2b3c4d5e` added `strategy_configs.scan_interval_secs` (a model column that previously had no migration) — without it the seed dies at the templates step. `.devcontainer/post-create.sh` runs both steps.
- **Fresh-clone themes**: the DB ships with **no curated themes**, so the Theme board and `classify=theme` sector groups render "No themes for this period." even though `data/themes.json` ships 25 themes. `.devcontainer/post-create.sh` runs `scripts/seed_themes.py` when the themes table is empty (idempotent upsert by slug; rerun manually after a DB reset). Verify: `/api/sector/themes` returns a non-empty `themes` list.
- **Package manager**: `uv` (faster than pip) — install deps with `uv pip install -r <requirements.txt>`
- **Dependencies**: `../requirements.txt` (root) + `api/requirements.txt` (API-specific)
- **`preciz` is skippable if unavailable** (verified 2026-12-05): `api/requirements.txt` pins `preciz @ git+https://github.com/syntaxhacker/preciz-agent.git@cli-sdk`, but the upstream `cli-sdk` ref no longer exists, so a full install fails at the fetch step (`couldn't find remote ref refs/tags/cli-sdk`). Nothing imports it — `grep -rn 'import preciz\|from preciz' api/ *.py` returns 0 hits. Skip it for local envs by installing from a filtered copy (`grep -v '^preciz' api/requirements.txt`); leave the line in `api/requirements.txt` untouched. Revisit only if something starts importing `preciz`.
- **Note**: `nautilus-trader` is **no longer a dependency** (removed 2026-11-22); the local sim shim was deleted and `BACKTEST_ENGINE` retired on 2026-12-23. Backtests run the candle engine (`backtest/candle_engine.py` + `backtest/adapters/`; see Backtest Engine § below).
- **`start.sh`**: auto-activates `.venv` before starting uvicorn; always use `./start.sh` to run both services. Logs saved to `logs/alphashri.log`.
- **Test login**: email `qa@test.com` / password `qa123`
- **Get token for curl**:
  ```bash
  TOKEN=$(curl -s -X POST http://localhost:8765/api/auth/login \
    -H 'Content-Type: application/json' \
    -d '{"email":"qa@test.com","password":"qa123"}' | python3 -c "import json,sys; print(json.load(sys.stdin).get('access_token',''))"
  )
  curl -H "Authorization: Bearer $TOKEN" http://localhost:8765/api/health
  ```

### First run in a fresh Codespace (verified end-to-end 2026-12-11)

A fresh Codespace clone has **no `uv`, no `bun`, no `.venv`, no `node_modules`, no `.env`, and an empty DB** — work through this list in order before expecting the app to run:

1. **`gh` identity first.** The Codespaces `GITHUB_TOKEN` env (account `gamerrohit999`) shadows any stored login. Verify who you are with `env -u GITHUB_TOKEN -u GH_TOKEN gh auth status`. For a device login on a chosen account: run `env -u GITHUB_TOKEN -u GH_TOKEN gh auth login --web --git-protocol https --skip-ssh-key` in the background with output to a log file under `/workspaces/`, read the one-time code from the log, and give the user `https://github.com/login/device` + the code (~15 min expiry). Credentials land in `~/.config/gh/hosts.yml` (plain text); `gh auth status` without the `env -u` prefix still shows the env-token account as active.
2. **Clone targets `main`, work happens on `develop`.** `main` lags badly (release PRs only). For PR review, fetch the PR head explicitly (`git fetch origin pull/<n>/head:pr-<n>` then checkout, or `gh pr checkout <n>` inside the repo) — merged PR branches are deleted, so their raw screenshot URLs 404 and must be repointed at `develop`.
3. **Install tooling.** `python3 -m pip install uv` and `npm install -g bun` (node/nvm is preinstalled). Check `cat /proc/loadavg` before heavy installs (2 vCPU is typical; keep the ≥30% idle floor).
4. **Backend venv (repo-local).** From `stock-screener-ui/`: `uv venv --python 3.12.13`, then `uv pip install -r ../requirements.txt -r <filtered api/requirements.txt>` where the filtered copy is `grep -v '^preciz' api/requirements.txt` written to a workspace artifact file (never edit the `preciz` line out of the tracked file). Smoke-test: `.venv/bin/python -c "import fastapi, uvicorn, pandas, dotenv"`.
5. **Frontend deps.** `bun install` (uses `bun.lock`); smoke-test `node_modules/.bin/vite` exists.
6. **TradingView cookies → live USA.** The app **never reads `tv_cookies.txt`** and browser extraction (rookiepy) is unavailable in Codespaces; anonymous scanner requests are refused (PR #649) and would be `delayed_streaming_900` anyway. Put a logged-in TV jar (JSON with `sessionid`/`sessionid_sign`) into the gitignored `stock-screener-ui/.env` as `TRADINGVIEW_COOKIES='<json>'`, `chmod 600`, and delete any plaintext `tv_cookies.txt` from the repo root (untracked **and not gitignored** — a live secret). Verify: `api.tv.auth` reports `source=env`, and a US scanner probe returns `update_mode=streaming`. Expectation: NASDAQ/NYSE/AMEX/CBOE are `streaming`, **OTC stays `delayed_streaming_900` even authenticated** — a mixed aggregate mode on the full `america` frame is normal.
7. **Run.** `./start.sh dev` in a background shell (API supervisor on :8765 + Vite UI on :5173). Verify `curl localhost:8765/api/health` → 200, `curl localhost:5173/` → 200, `./start.sh status` → all running. In Codespaces the user opens the forwarded-port domain (`https://<codespace>-5173.app.github.dev`) — never hardcode it. `OPENROUTER_API_KEY not set` news-analysis noise in `logs/alphashri.log` is non-fatal.
8. **Fresh DB has no QA user.** `qa@test.com` / `qa123` returns 401 until created — never by editing `db/alphashri.db` directly. Register through the API: `POST /api/auth/register {"email":"qa@test.com","password":"qa123","display_name":"QA Test User"}` → 201, then login → 200. (Browser console shows the 401 at the `fetch` in `AuthProvider.tsx` — that is the handled error path, not a frontend bug, when the account simply doesn't exist yet.)

## Tailwind 4 Financial Theme Rules
Single source is `src/ui/palette.ts`; `src/tailwind.css` mirrors it (guarded by `theme-single-source.test.ts`).

- **Never hardcode a hex outside `palette.ts`.** The guard scans every `.ts`/`.tsx` and fails on any `#RRGGBB`.
- **Derive tints, never restate them:** `alpha(palette.POSITIVE, 0.12)`, not `"rgba(0,200,83,0.12)"`. Three separate green/red pairs had accumulated and disagreed about what "positive" means.
- **Surface ramp** (each adjacent step ≥1.15:1, asserted): page `BG #000000` → panel `SURFACE #13161C` → raised `SURFACE_ALT #1F242D`, hairline `BORDER #2C313B`. Page == panel means the panel does not exist — that was the real cause of "everything looks the same".
- **Radius** `4` (small) / `6` (controls) / `10` (large); `--radius-fin: 6px` is the control alias. **Control heights** `xs 24 · sm 30 · md 34 · lg 38`. **Type floor is 12px** on the `text-ui-*` scale; no private `font-size` literals. All four are guarded by `design-scale.test.ts` — see `SUBAGENT_RULES.md § 7.1` and `docs/TYPOGRAPHY.md`.
- Use the local `@/ui` components (`Box/Flex/Stack/Group/Center/Grid/SimpleGrid/Paper/Card/ScrollArea`) + `CompactPanel/CompactStat/CompactStatGrid` (`components/common/compact.tsx`). They render semantic HTML + Tailwind.
- 8pt grid: outer `16`, inner `8`, table `8px 12px 12px`, header `48`, gaps `xs4 sm8 md16` — no raw `6px` slop
- `TanStackTable` `src/components/common/TanStackTable.tsx` `ROW_ESTIMATED 28` `cell 8/12/12` `sticky shadow` — dense but scannable (12px)
- Reference the local `@/ui` types; use `className`/Tailwind utilities, never `sx`; `size="sm"` inputs/buttons, `size="xs"` badges/tables only
- Tables — fin-app alignment is mandatory (text left, numbers right, badges/actions center; explicit `meta.align` per column, wrapper must match): rules + placement map in [TABLE_CHECKLIST.md](../TABLE_CHECKLIST.md)

## Contrast rules (MANDATORY)

- Use **`src/utils/contrast.ts`** for every filled cell, badge, chip or chart
  label. Do not re-implement WCAG maths in a component.
- **Text ≥ 4.5:1**, **meaningful graphics ≥ 3:1**. Decorative hairlines are
  exempt. Never put text directly on a solid saturated fill — use
  `pickTextColor(fill)` or a low-alpha tint + solid rail.
- Run **`bun run contrast`** and add every new fill/tint/text pair to
  `src/test/contrast.test.ts`. A filled cell you cannot read at 100% zoom is a
  bug, not a style choice.
- Follow **`docs/COLOR_SEMANTICS.md`** for side-vs-level token mapping and row
  highlight patterns. Do not invent colours or reuse a token for a different
  meaning.
- Screenshot the full/empty/loading states at **1600×1000** (390 legacy/optional) before calling a
  colour change done.

## Visualisation work

- Before building any chart/visualisation, consult the [D3 gallery](https://observablehq.com/@d3/gallery) and the [ECharts examples](https://echarts.apache.org/examples/en/) for the chart form, scale type and interaction; state which reference was used in the PR/report.
- Visualisations are **not** limited to the app's semantic theme colours: use the `VIZ_*` palette in `src/ui/palette.ts` — `VIZ_CATEGORICAL` (10 series), `VIZ_SCALE` (9-stop diverging), `VIZ_UP`/`VIZ_DOWN` and `VIZ_BG`/`VIZ_PANEL`/`VIZ_TEXT`/`VIZ_MUTED`/`VIZ_GRID` — so data colours are legible and distinct.
- The single-source rule still applies: never inline a `#RRGGBB` in a component; add new data hues to `palette.ts` and import them (this is why the palette lives there).
- Contrast rules still apply (text ≥4.5:1, meaningful graphics ≥3:1) — use `src/utils/contrast.ts` and never put text directly on a saturated fill.
- The 1600×1000 screenshot + read-back + A+ visual gate still applies to every visualisation state (default, each selector option, empty/loading/error; 390 legacy/optional).
- Register Market-tab visualisations through `VIS_OPTIONS` + `VIS_RENDERERS` (`src/components/market/MarketMapView.tsx`); never add an ad-hoc tab or renderer branch.

## UI Revamp Rules (MANDATORY — read before touching any tab/page)
Full rules: [UI_RULES.md](./UI_RULES.md). Checklist to tick for every revamp: [UI_CHECKLIST.md](./UI_CHECKLIST.md).
Judgement rules for any screen: [docs/UX_PRINCIPLES.md](./docs/UX_PRINCIPLES.md) — in-flow over overlay, one surface per concept, no dead ends, keyboard parity, measure before claiming.
**Design target — desktop only (user standing instruction, 2026-12-09): laptop and monitor widths are the design/verification target. Mobile layouts and 390px captures are NOT required for the visual A+ gate or PR evidence going forward; existing mobile code and frames stay as-is (do not break them gratuitously, but spend no verification or polish effort on 390). Where this file or the gate docs (`UI_RULES.md` §7, `docs/SCREENSHOT_EVIDENCE.md`) mandate 1600+390 pairs, read that as desktop-evidence-required with 390 legacy/optional until those docs are rewritten.**
**Theme target — night only (user standing instruction, 2026-12-09):** visual checks, evidence captures and Playwright theme variants run in the night (dark) theme only. Never add or run light-theme captures/checks; existing light-theme frames are legacy/optional like 390 frames — do not recapture, polish, or gate on them.
1. **`@/ui` is local semantic HTML + Tailwind.** Mantine-only props (`styles`) are dropped. Never pass `styles={{...}}` (guard test fails). Inputs honor `w`/`h`; when `w` is set the input stops being full-width.
2. **Inputs default to `fullWidth`.** In a row, give each an explicit `w={n}` or wrap it in a flex cell (`<Box className="flex-1 min-w-0">` + `style={{ width: "100%" }}`). Accidental full-width selects are a bug.
3. **Control rows use `<ToolbarRow>`** (from `@/ui`) — it forces `align-items:center` + explicit gap. `Group` defaults to `align-items: stretch`; if used for controls, pass `align="center"`.
4. **No nested bordered cards**; one border per section, inner separation via dividers. Panels/charts fill their flex container (`autoSize`, no fixed heights in flex panels).
5. **Verify visually, not just build.** After any UI change: `bun run build && bun run lint`, then a chrome-devtools screenshot at a real viewport in empty/loading/error/full states, then run the guard suite listed once in `SUBAGENT_RULES.md §8` (do not keep a second copy here) plus the feature's unit tests and its E2E spec.
   Build/lint do NOT catch alignment bugs — the screenshot is part of the definition of done.
   **DEFAULT TO VISUAL CHECKS FOR DATA-DRIVEN UI — do not wait to be asked.** Green unit/lint/tsc/E2E is not evidence that a screen works. On 2026-11-18 the Market heatmap's colour-by feature shipped 323 passing tests, a clean build, clean lint and `tsc 321` while **selecting any non-default metric threw `Cannot read properties of undefined (reading 'trim')` and blanked the whole screener**. Every test fed day-change-shaped inputs; the crash needed a 0–1 metric *and* a real render. `AGENTS.md` already said the screen must be verified — it was still skipped, so treat it as a hard gate, not advice:
   - **Screenshot every state of the control you touched**, not just the default: for a selector/dropdown, one shot per option. A default-only shot is what hid this bug.
   - **`read` the PNG back and look at it.** A screenshot you never opened proves nothing. Check that tiles/labels/legend show *plausible* values, not just that pixels exist — "every tile reads 1%" and "counter says 13, 12 tiles drawn" are only visible by eye.
   - **Distrust a suspiciously small PNG** (the crashing frame was 45KB vs ~105KB for working ones) and any error text in the frame (`hit an error`, `undefined`, `NaN`).
   - **Exercise the non-default branches explicitly**: every option in a metric/mode selector, empty result, and a value that is 0/negative/undefined in the data. Those are where the branch-only bugs live.
   - A crash found by eye that the suite missed means the suite has a **missing range case** — add the regression test (per `TEST_RULES.md §0`, prove it fails first), do not just fix the crash.
6. **A page is not "done" until it is measured, not eyeballed.** The Index Report chrome was 800px above the chart (walls card 475px) with the chart permanently below the fold, and it survived review because nothing measured it. If a fix claims "now it fits", take the `getBoundingClientRect()` numbers before/after and put them in the commit message.
7. **Visual Review Gate.** Build, lint, tests, typecheck and green CI are not visual approval. An independent verifier grades the actual PNGs + running UI, fixes every defect it finds in the same session, recaptures and regrades; the main agent records A+ as approver and is the sole git actor. Only A+ ships; a user rejection voids it and any later UI change is re-reviewed. Roles, seven-dimension rubric, caps and verdict: [`UI_RULES.md` §7](./UI_RULES.md). Capture/naming/manifest/replacement: [`docs/SCREENSHOT_EVIDENCE.md`](./docs/SCREENSHOT_EVIDENCE.md).

## State Management
- All stores in `src/state/` — custom `createSubscriber` pattern + `useStoreSubscription` hook
- Solid `createStore` slices in `src/state/store/` (appSlice, notificationsSlice) — legacy, minimal usage
- Never call `useState` for data that lives in a store

## Component Patterns
- Page-level routing components in `src/pages/<feature>/` (e.g., `pages/chart/ChartView.tsx`, `pages/sector/SectorPage.tsx`)
- Shared components: `SortableHeader`, `BadgeComponents`, `PnlText`, `DataTable`, `compact.tsx`, `states.tsx` in `src/components/common/`
- Shared utilities: `formatNumber`, `formatSignedPnl`, `formatPercentage`, `formatCurrencyCompact`, `formatTimeOnly`, `formatElapsed`, `getPnLTextColor`, `getNextSortDirection`, `sortByField` in `src/utils/ui-helpers.ts`
- Config/constants/theme consolidated in `src/config/` (constants.ts, theme.ts, backtestDefaults.ts)
- ECharts: never wrap chart container in `ScrollArea` — ECharts needs explicit dimensions via `flex: 1` on a flex parent
- **List keys**: never use `symbol` alone as key — always composite (`${strategy_id}-${symbol}`) or unique ID. Positions can have same symbol across strategies.

## Decoupling / no hardcoding
- **One descriptor per concept.** Universes (India/US), currencies/units, cap tiers, exchange filters, market sources, labels and limits live in a config/registry — never as scattered `if (universe === …)` branches or duplicate literals.
- **Derive display from data metadata.** A row carries `currency`/units; formatting (₹ vs $, Cr vs B) reads that, not the screen name.
- **Inject, don't inline.** Backend adapters receive thresholds/exchanges/field maps from the descriptor; UI receives labels/options from the same source.
- **One contract per payload.** Import shared types/pure modules across layers; do not restate a DTO or formula in a component.
- **No magic route strings, IDs, keys or limits** in components/tests; use the constants/registry.
- **Data is the same everywhere.** Centralize it (levels module, snapshot store, analytics client); a new consumer reuses it instead of re-deriving.

## Folder Structure
```
src/
  api/          # one module per feature, typed calls over fetchWithAuth (src/state/auth.ts)
  assets/       # static assets (svg, images)
  components/   # feature UI; common/ holds shared widgets (TanStackTable, tableCells, compact)
  config/       # constants, theme, backtestDefaults, colors, patternCatalog, tvSymbols
  hooks/        # useFetch, usePolling, useStoreSubscription, useScreenerState, useOptionsState, …
  pages/        # route entry points (21 of 28 routes; 7 live under components/ — see docs/MAP.md)
  state/        # createSubscriber stores; state/store/ holds Solid createStore slices
  test/         # shared guard specs (style-keys, no-react, design-scale, …)
  test-utils/   # shared render/test helpers
  types/        # TypeScript type definitions
  ui/           # local design system (Box/Flex/Paper/inputs) + palette.ts = single colour source
  utils/        # pure helpers (chartUtils, color, marketClock, reportParsers, …)
```

**Agent navigation map: `docs/MAP.md`** — "to do X, go to Y", verified paths, and the two things named "patterns".

## Replay Trading
- Components: `src/components/replay/` — page-level feature, uses SSE from `api/replay_api.py`
- Cache: `experiments/data/replay_cache/{date}/{symbol}.pkl` (gitignored)

## Live Price Streaming (SSE)
- **Backend**: `api/paper/live_stream.py` — `GET /api/paper/live/stream`
  - Reads open positions from DB → resolves instrument keys via `instruments` table (fallback to JSON file)
  - Connects to Upstox `MarketDataStreamerV3` WebSocket (`wss://api.upstox.com/v3/feed/market-data-feed`)
  - Mode: `ltpc` (LTP + close price only, max 5000 instrument keys per connection)
  - Streams `event: price` with `{symbol, ltp, ltq, instrument_key, ts}` via SSE
  - Uses `threading.Queue` bridge between WS thread and async SSE generator
  - 30s heartbeat if no data; auto-cleanup on client disconnect
- **Frontend**: `src/hooks/useLivePrices.ts` — `fetch` + `ReadableStream` (supports auth headers, unlike `EventSource`)
  - `<LivePriceUpdater />` component in `PaperTradingView2.tsx` subscribes to live prices
  - On each tick, updates `current_price` + recalculates P&L for matching positions via `setPositions()`
  - Falls back to 20s polling on disconnect/error
- **Price vs Polling**: WebSocket delivers first tick in ~30ms vs REST ~174ms. Live ticks stream at ~4/sec during market hours.

## Behavioural guards (UI)
- **Toasts**: `solid-notifications/index.css` must stay imported in `src/main.tsx`, and `.sn-*` must not be restyled. Details: [docs/NOTIFICATIONS.md](./docs/NOTIFICATIONS.md).
- **Options dock sizing**: use flex for height, never percentage heights or `h-full` through a flex-stretched chain. Details: [docs/OPTIONS_CHAIN_COMPONENT_PLAN.md](./docs/OPTIONS_CHAIN_COMPONENT_PLAN.md).

## CSS
- `style.css` holds only flash animations + `box-sizing` + body tokens; `divider` is no longer used as text color (was grey wash — win/loss same)
- Semantic P&L: `success #16A34A` / `error #DC2626` distinct, `toast` left-border `success/error/warning/info`, `table th` `paper + text.secondary`
- Remove dead CSS classes when removing old components (verify with grep before deleting)
- No CSS modules — global CSS + Tailwind utilities; no `sx` overrides

## Backend (Python)
- Single source of truth for IST timezone: `config.IST` (root `config.py`, re-exported in `stock-screener-ui/config.py`)
- Use `datetime.now(config.IST)` everywhere, never `datetime.now()` without tz
- Pandas date filtering: use `pd.Timestamp(date_str, tz=config.IST)` not raw strings — Timestamp vs string comparison raises TypeError
- **Daily bars are stamped 18:30 UTC of the PREVIOUS calendar day** (IST midnight = 18:30Z the day before). Never format `df.index[-1]`'s UTC date for display — it names the wrong session. Convert to IST first: `frame_last_date()` and `fmt_date()` are the correct references. This produced a live "charts show two-day-old data" report on 2026-11-18 when the data was one session old.
- `fetch_intraday_data_v3` for today, `fetch_historical_data_v3` for past dates
- API routes in `stock-screener-ui/api/`, DB models in `db/models.py`
- **Trades endpoint** (`/api/paper/trades`): queries PostgreSQL first, falls back to journal files. The `get_trades` and `_get_trades_from_db` functions handle this.
- **Chart endpoint** (`/api/paper/chart/{symbol}`): has a known timezone mismatch bug in hosted runs — `fetch_historical_data_v3` returns data with UTC index but filtering uses `config.IST` (UTC+5:30), causing 0 rows after date filter. Works in some local runs because the runtime config differs. Investigate: compare `df_1m_full.index.tz` vs `config.IST` in the affected environment.
- **Local dev data**: prod DB can be dumped to local SQLite via `python scripts/dump_prod_to_local.py`. Note: trades have `user_id=1` in prod, local user may be different — update `user_id` after dump.
- **Trading costs**: `backtest/costs.py:calculate_trading_costs()` is the single source of truth. Both `runner_signals.py` and `paper_portfolio.py` use it — never use flat `trade_value * 0.0006`.
- **Background screener tasks**: the prewarm task is started in the lifespan and gated to market hours. The scheduled 52W range batch was removed — data arrives via the release-sync watcher or an admin-triggered hard refresh — see the dedicated 52W section.

## Backtest Engine (`backtest/candle_engine` + `backtest/adapters`)

- **Single engine: `candle`**: with `BACKTEST_ENGINE` unset,
  backtests run the array adapters (`backtest/candle_engine.py`) for every
  strategy that has one — measured faster than legacy on large intraday
  frames (small/daily frames are noise-scale; the week42 delegating adapter
  claims no speedup — see its bullet below); results are identical to legacy
  (see parity guarantee below), and apart from the two deliberate logging
  changes noted below only the execution path/speed changes. `BACKTEST_ENGINE`
  is retired: unset or explicit `candle` both run candle (the explicit value
  stays accepted for one release), and any other value fails loudly.
  `backtest/candle_engine.py` imports no external trading package
  (NumPy/pandas/`backtest/costs.py` only).
- **Pool stays off in production**: the `/run` path runs sequentially
  (`PROCESS_POOL_ENABLED=False` for the run) and the pooled runner remains an
  env-gated draft, default-off pending a Redis-up soak — pooling stays off
  while the Redis-down limiter fail-opens.
- **Env validation has two readers**: `backtest/strategies/__init__.py` reads
  `BACKTEST_ENGINE` **once at import** (default `candle`; only `candle` is
  accepted), while `backtest/adapters/__init__.py:get_engine_name()`
  **re-reads the env on every call** (`ValueError` on a non-candle value) and
  each strategy's dispatch checks it per run. Bogus values fail loudly in
  both layers: `RuntimeError` at import, `ValueError` from
  `get_engine_name()`.
- **CandleData semantics** (`backtest/candle_engine.py:CandleData.from_frame`):
  flat `float64` OHLCV arrays (volume zeros if the column is absent), aligned
  UTC `DatetimeIndex`, and precomputed `ist_hour`/`ist_minute`/`ist_date`.
  **Invariant**: `ts_ns` is int64 UTC nanoseconds with **no other timezone
  conversion** — a naive index is tagged UTC (`tz_localize`, never
  reinterpreted as IST wall time), a tz-aware index is converted to UTC, and
  the unit is normalised to ns; IST fields are the `Asia/Kolkata`
  wall-clock components of that UTC index — computed in `from_frame` by
  fixed +05:30 nanosecond arithmetic for instants >=
  1945-10-14T17:30:00Z (with a `tz_convert("Asia/Kolkata")` fallback for
  frames outside that guard), so they equal the pandas conversion — and
  `ist_datetime(i)` matches the IST hour/minute/date components of
  legacy `get_ist_time(ts_ns)` (`backtest/strategies/base.py`). Row order is
  preserved (no sorting) — callers normalise/sort first, as the strategies do.
  **NaT fail-fast**: an index containing NaT timestamps raises `ValueError`
  (with the NaT count) instead of building corrupt arrays — timestamps are
  never dropped or shifted. Direct `CandleData(...)` construction gets the
  same dtypes via `__post_init__` but does not re-run the NaT check.
- **Shared trade builder**: `backtest/candle_engine.py:build_trade_record()`
  is field-identical to `NautilusBacktestMixin._build_common_trade_record` /
  `_calc_pnl_and_costs` in `backtest/strategies/base.py` (costs via
  `backtest/costs.py:calculate_trading_costs()`, called with no side argument
  exactly as legacy; callers pass `sl_price`/`tp_price` explicitly). The
  module helpers `ema_array`/`sma_array`/`first_hit` and
  `CandleData.session_end()` are **keep-but-unused by the adapters,
  deliberately**: legacy exits are close-based (a wick/level-fill
  `first_hit` scan would change fills), and EMA Cross uses pandas-ta
  SMA-seeded EMA, not `ema_array`'s `adjust=False` recurrence. Do not wire
  them in without re-proving parity.
- **Adapter port, registry, and params contract**
  (`backtest/adapters/__init__.py`): `StrategyPort`
  (`run_on_candles(candles, params, symbol) -> list[dict]`),
  `register_adapter()` (raises `TypeError` without a callable
  `run_on_candles`; re-registration overwrites), `get_adapter()` (returns
  `None` if unregistered, performs **no engine gating** — dispatch checks
  the env first), `registered_ids()`, `get_engine_name()`. The registry
  package imports no strategy modules (no import cycles). The `params`
  dict handed to `run_on_candles` is the **resolved** dict built by each
  wrapper's `run_single_stock_*` — aliases are already resolved there
  (e.g. ORB canonical `take_profit_pct` over legacy `tp_pct` via
  `resolve_take_profit_pct`, `cooldown_minutes` converted to
  `cooldown_bars`); direct port callers bypassing the wrapper must resolve
  per strategy themselves (the ORB adapter additionally re-applies
  canonical `take_profit_pct` precedence for direct callers). Adapter
  `params.get(default)` fallbacks duplicate the wrapper `get_params()`
  defaults. `include_costs` and `timeframe` are wrapper/fetch-side keys:
  core adapters do not read `include_costs` (wrapper stats/summaries own
  it), and `timeframe` only drives fetching (ema/smc dispatch pass it
  through but their adapters ignore it) — week42 is the exception: its
  adapter forwards `include_costs` as its only param.
- **Registration and ids (post-flip)**: the six core adapters register at
  strategy-module import — `orb`, `sr_breakout`, `ema_cross`, `smc`,
  `52w_chaser`, `52w_target` (sr keeps its guarded registry import). The
  week42 adapter registers its 12 ids when `backtest.adapters.week42` is
  imported, which the week42 candle dispatch does with a local import on
  first candle run — so `registered_ids()` includes week42 only after
  that import/run, not after a bare `backtest.strategies` import.
- **Per-strategy adapters (core six)**:
  `backtest/adapters/{orb,sr_breakout,ema_cross,smc,week52_chaser,week52_target}.py`
  are array translations of each inner `*NautilusStrategy`
  `on_bar`/`_check_entry`/`_manage`/`_exit`. Fills are at the **signal
  bar's close**; each strategy's own same-bar SL/TP/EOD/trailing priority,
  cooldown counting, and session resets are preserved, including legacy
  quirks the shared builder alone would round away (unrounded PnL floats
  restored in orb/sr/ema/smc exits, `bars_in_trade * 24 * 60` hold duration
  in the 52W pair, open positions at end-of-data dropped, never
  force-closed). Intraday adapters timestamp trades via `ist_datetime()`;
  the 52W adapters format bar times from `ts_ns` in UTC (legacy
  `get_date_from_ns`) — preserved deliberately, do not "normalise" it.
  **SR grouping parity**: the SR adapter pools prior-day HLC by the frame
  index's **UTC date** (not IST groups), matching legacy
  `_get_previous_day_hlc`/`get_previous_day_data` (`df.index.date`
  grouping); the resulting pivots are then applied by IST session date.
- **Week42 delegating adapter** (`backtest/adapters/week42.py`, 12 ids:
  `accum_breakout`, `accum_adx_gated`, `gap_and_go`, `high52w_vol`,
  `failed_breakdown`, `ema_stack`, `ema_stack_nogate`, `adx_breakout`,
  `adx_breakout_nogate`, `rsi_thrust`, `base_20d`, `base_52w`): the week42
  strategies are pure-pandas frame functions, so this one parametrized
  adapter **delegates** instead of reimplementing them — it reconstructs
  the `fetch_daily`-shaped frame from `CandleData` (OHLCV arrays +
  `candles.index` + `_sess` IST session dates via week42's own
  `_ist_session_dates`) and calls the existing `_run_symbol`. Trade dicts
  are returned verbatim in native week42 shape (do not normalise through
  `build_trade_record`). `run_on_candles` is the plain trades-only port;
  `run_symbol_result` is the documented extension the week42 `run()`
  aggregation needs (`result`, last-30 `candles`, `n_signals`/`n_unfilled`).
  A fresh strategy instance is used per call (deliberate: removes a legacy
  cross-symbol `_last_adx` detail leak). `lookback_min` gating stays with
  the caller (`run()` skips short frames before dispatch) and exceptions
  propagate to dispatch's per-symbol `skipped_stocks` handling.
- **Dispatch**: Core six
  (`backtest/strategies/{orb,sr_breakout,ema_cross,smc,week52_chaser,week52_target}.py:run_single_stock_*`):
  `get_adapter(id).run_on_candles(CandleData.from_frame(df_copy), resolved_params, symbol)`
  with `validate_trades` at the boundary.
  Week42 (`new_patterns_week42.py:_DailyBreakoutBase.run`):
  `get_adapter(self.strategy_id).run_symbol_result(CandleData.from_frame(df), params, sym)`.
- **Parity guarantee**: on the same frame + params, candle `trade_list` ==
  legacy `trade_list` field-for-field (exact floats, times, costs, hold
  duration, and strategy extras such as `pp`/`or_high`/`ema_*`/`52w_high`/`note`)
  and the `result` dicts are equal. Guarded by `tests/test_candle_engine.py`
  (CandleData semantics incl. NaT fail-fast, builder vs mixin, registry,
  fresh-interpreter no-nautilus import), the seven
  `tests/test_{orb,sr_breakout,ema_cross,smc,week52_chaser,week52_target,week42}_candle_parity.py`
  (candle-only now: the six core files assert embedded legacy goldens on the
  candle leg; week42 pins `candle` explicitly since its delegating adapter
  needs no shim binding), and
  `tests/test_backtest_engine_switch.py` (subprocess env selection).
- **Logging note**: the candle path accepts two deliberate logging changes
  vs legacy. `week52_target`'s legacy inner class `print`s (started /
  per-bar DEBUG / every-50 Bar / ENTER, ~1 line/bar/symbol into the server
  log) are **dropped deliberately** — the adapter emits none; the lines
  duplicated `trade_list` fields and are not a progress signal. The
  `week52_chaser` filter-veto reasons are **retained** in the candle
  adapter as `logger.debug` on the legacy logger name (`backtest.strategies.week52_chaser`:
  indicators-not-precalculated / no-bar / ADX-NaN / RSI-NaN / volume-NaN);
  threshold vetoes (ADX/RSI/volume) stay silent in the adapter.
  Lookup-error handling is also retained fail-closed: the adapter's
  `filters_pass` try/except logs `logger.exception` ("lookup error
  (fail closed)") and returns false, mirroring legacy.
- **Retirement note**: `BACKTEST_ENGINE` is a no-op for one release
  (explicit `candle` accepted); the env is removed entirely afterwards.
  The sim shim, the legacy nautilus runtime and the nautilus helpers in
  `backtest/utils.py` were deleted in waves 3-4 (2026-12-22/23) —
  explicit-`sim` rollback no longer exists.
- **Walk-forward**: `POST /api/backtest/walkforward`
  (`backtest/walkforward_api.py`, route in `api/backtest_routes.py`) runs
  rolling walk-forward validation over the candle adapters — parameters
  are selected on each train window only and applied to the following
  test window (bar-based or IST-session-aligned day windows, warmup
  filtered by bar index; no look-ahead in selection). Adapter outputs
  are validated at the boundary (`validate_trades`); week-42 strategies
  ignore `days` (full cached history, mirroring their `run()`) and their
  date-only trades are attributed by session date. Tests:
  `tests/test_walkforward_api.py`; schema in `openapi.yaml`.
- `pyarrow` is still used by `scripts/wall_replay/hist_convert.py` (it was never a
  nautilus-only dependency; not declared in the requirements files searched
  2026-12-15).

## Signal Generator Architecture

```
BaseSignalGenerator (base_signals.py)
  ├── SRBreakoutSignalGenerator (sr_breakout_signals.py)
  ├── EMACrossSignalGenerator (ema_cross_signals.py)
  └── Base52WSignalGenerator (week52_utils.py)  ← swing base, is_eod_exit_time() → False
        ├── Week52ChaserSignalGenerator (week52_chaser_signals.py)
        ├── Week52TargetSignalGenerator (week52_target_signals.py)
        └── Blind52WSignalGenerator (blind_52w_signals.py)

ORBSignalGenerator (orb_signals.py)  ← extends BaseSignalGenerator (no longer standalone)
```

### Shared helpers on BaseSignalGenerator
- `_calc_sl_tp(side, entry_price, sl_pct=None, tp_pct=None)` → `(sl, tp)` tuple — handles LONG/SHORT formulae
- `_safe_float(market_data, key, default=0.0)` — safely extracts float from dict (handles None)
- `_format_exit_note(reason, pnl_pct)` → `"reason (PnL: +x.xx%)"` — standardizes exit note formatting
- `_calc_pnl_pct(side, entry, current)` — handles LONG/SHORT sign, div-by-zero guard

### 52W swing strategies (Base52WSignalGenerator)
- `is_eod_exit_time()` always returns `False` (swing = multi-day holds, no EOD exit)
- `_extract_exit_kwargs(kwargs, current_price)` — extracts `days_in_position`, `max_holding_days`, `highest_price_since_entry`, `entry_52w_high`, `trailing_stop_pct` with instance-aware defaults

### DRY rules for signal generators
- Always use `_calc_sl_tp()` for SL/TP arithmetic, never inline
- Always use `_safe_float()` for market_data extraction, never `get(..., 0) or 0`
- Always use `_format_exit_note()` for exit signal notes
- Always use `_calc_pnl_pct()` for PnL calculations, never inline formula

### SR Breakout strategy specifics
- `max_distance_from_r1_pct=5.0` — skips entries where price is >5% above R1 (prevents late breakout entries)
- `breakout_buffer_pct=1.0` — minimum breakout trigger threshold (was 0.1%, now meaningful)
- `eod_entry_cutoff_minutes=15` — blocks entries within 15 min of EOD exit (prevents wasted trades)
- `max_consecutive_losses=3` — pauses strategy for the day after 3 consecutive losses
- Uses **candle-close breakout detection**: checks last 3 completed 1-min candles for R1 cross instead of live LTP
- Scan interval: **5s** (globally reduced from 60s for faster signal detection)

## Strategy Config Pipeline
- **DB Model** (`db/models/bot.py:StrategyConfig`) → **Dataclass** (`trading/config_loader.py:StrategyConfigData`) → **Dict** (`runner.config`) → **SignalGenerator** / **RiskManager**
- All strategy params flow through this pipeline. Adding a new param requires touching all 4 layers + API models + CRUD + migration.
- `base_signals.py` is the abstract base for ALL signal generators — owns `sl_pct`, `tp_pct`, `eod_exit_hour/minute`, `is_eod_exit_time()`, `_calc_sl_tp()`, `_safe_float()`, `_format_exit_note()`, and `_calc_pnl_pct()`. Each subclass overrides before `super().__init__()`.
- **ORB** now extends `BaseSignalGenerator`. SL/TP passed as constructor args from `StrategyRunner`.
- Each strategy has its own per-generator SL/TP defaults. Config comes from DB (seed_qa_data.py), not hardcoded here.
- **StrategyRunner.ORB** passes individual params (not config dict): `self.config['sl_pct']`. All other strategies pass the full dict.
- **DB model defaults** (`sl_pct=1.0, tp_pct=1.5`) apply when creating a new StrategyConfig row via API without explicit values.
- **`CompletedTrade`** now carries `sl_price`/`tp_price` from the position (fix: `portfolio_core.py:close_position()` sets them). Previously always stored 0.0.
- **Risk params**: `risk_per_trade_pct`, `max_capital_per_trade_pct` flow from `runner.config` → `global_risk_manager.validate_trade()`.
- **ORB Best strategy**: optimized via autoresearch (PF=1.61 on 5-min benchmark). Key params: `sl_pct=1.0`, `tp_pct=1.5`, `breakout_buffer_pct=0.3`, `cooldown_minutes=75`, `eod_exit=(15,0)`, `enable_shorts=False`, `min_or_range_pct=0.8`. Validated on 13 days with replay engine (PF=1.19). TP rarely hit — real edge is SL1.0 + 75min cooldown + 15:00 EOD exit.
- **Hardcoded values audit** (all strategy-specific values are now configurable):
  - `runner_core.py:run(interval=5)` — global scan interval. Safe to keep but impacts all strategies.
  - `trading/utils.py:FORCE_EXIT=(15,10)` — global safety-net exit, NOT strategy-specific. Was 15:30 until NSE's Closing Auction Session (Aug 2026) made 15:30 non-continuous, so a forced market order there would execute in the auction; it now sits inside continuous trading. `MARKET_CLOSE=(15,30)` is still the session close and `CONTINUOUS_CLOSE=(15,15)` the end of continuous trading. A strategy's own `eod_exit_hour/minute` takes precedence.
  - `runner_signals.py:178` — `day_change_pct > 2.0` ORB skip filter. Generic safety, could be config in future.
  - `week52_chaser_signals.py:128-132` — ADX<25, RSI 50-70 filters. 52W-specific, could be config.
  - `runner_signals.py:581` — `0.8` daily loss alert multiplier. Could be global risk param.
  - Fibonacci pivot constants in `sr_breakout_signals.py` — mathematical constants, never change.

## Telegram Notifications
- Module: `trading/telegram_notifier.py` — all calls are non-blocking via `ThreadPoolExecutor`
- The separate `upstox_trader/screeners/tv_alerts.py` Telegram system is **unrelated** — that's for TradingView screener webhooks

## Bot Architecture
- Bot runs as **separate subprocess** via `runner_cli.py` — NOT in the API process
- API and bot communicate via: **DB** (positions/trades/runtime state), **Redis** (heartbeat/status/PID)
- State persistence: `persist_state()` in `runner_core.py` writes to `BotRuntimeState` + `StrategyRuntimeState` DB tables. No JSON snapshot files.
- API reads bot state via `api/bot_state.py:get_bot_state()` — queries DB + Redis, returns same shape as old snapshot
- Bot's in-memory `SharedPortfolioManager` is the source of truth for open positions — the API reads from DB
- **Close All Positions**: API closes positions directly from DB (no command file). If bot is running, it detects the closed positions next cycle.
- **Scan items**: persisted to `bot_runtime_states.scan_items` DB column. `/api/bots/{bot_id}/scan` reads from DB first, Redis as fallback.
- **Position restore on restart**: `_load_positions_from_db()` in `runner_core.py` — force-closes positions from previous day with `FORCE_CLOSE` reason. `low_price` resets to `entry_price`.
- **Force exit**: `trading/utils.py:FORCE_EXIT=(15,10)` is the global safety-net exit — NOT 15:30 market close (see the Closing Auction Session note in the hardcoded-values audit). `runner_core` gates its main loop on `is_force_exit_time()`, so bots stop scanning at 15:10.
- **Orphan bot stop**: `get_bot_pid()` reads PID from Redis key `bot:{user_id}:{bot_id}:pid` (24h TTL), sends SIGTERM
- **Pipe deadlock fix**: bot stdout goes directly to log file (not PIPE) — prevents buffer fill on uvicorn reload
- **Crash notification**: bot's `run()` wraps main loop in try/except, sends Telegram alert with open positions count + P&L on crash
- **`_TimestampedConsole`**: prepends `[HH:MM:SS]` to all bot log lines

## Market Data Auth
- **Market data endpoints** (`/api/chart/preview`, `/api/paper/chart`, `/api/backtest/run`) use `UpstoxAPI` with `UPSTOX_API_KEY`/`UPSTOX_API_SECRET` — **no OAuth broker token needed**
- **`/api/market/snapshot` is app-auth protected** (route `Depends(get_current_user)`) so an anonymous `force=1` cannot trigger a full TV scan; the UI sends the normal bearer token. It is still **not** broker-OAuth gated.
- **Options, broker and live-price read paths** (`/api/options/*`, `/api/brokers/*`, `/api/paper/live/stream`) resolve the single `UPSTOX_ANALYTICS_TOKEN` via `api/upstox_token.py:get_upstox_token()`; no OAuth connect is needed for GET-only reads (the app places no orders)
- Never gate market data behind broker OAuth check

## Upstox Token (single source: Analytics Token)
- **Sole credential**: `UPSTOX_ANALYTICS_TOKEN` — a 1-year, GET-only Analytics Token used by every Upstox read (app and EOD jobs). Set it in the environment / GitHub secret; a missing or blank value fails loudly with `HTTPException(503)` telling you to configure it. No OAuth row, token file, legacy env var, cache or validation call is consulted.
- **One resolver**: `api/upstox_token.py:get_upstox_token()` is the only implementation. `resolve_analytics_token`, `resolve_upstox_token(use_env=..., cache_ttl=...)`, `require_upstox_token(...)` and `clear_upstox_token_cache()` are deprecated API-compatible shims with no logic of their own; Wave 5 deletes them.
- **Config**: root `config.py` defines `UPSTOX_ANALYTICS_TOKEN` from that single env read. `UPSTOX_ACCESS_TOKEN` and `UPSTOX_CONFIG["access_token"]` are deprecated mirrors of the same value, never a second source; `stock-screener-ui/config.py` re-exports them.
- **EOD job** (`refresh-levels.yml`) passes `UPSTOX_ANALYTICS_TOKEN: ${{ secrets.UPSTOX_ANALYTICS_TOKEN }}` directly. `scripts/compute_52w_ranges_upstox.py` reads it (env or config) and injects it into its token-only `UpstoxAPI` client; no env alias is involved.
- **Why**: OAuth access tokens expire daily at 03:30 IST with no refresh token, so they cannot power unattended jobs; Upstox validation hits a User-category endpoint needing a whitelisted static IP. The Analytics Token covers candles, quotes and option-chain GETs but **cannot place or modify orders**.
- **Migration waves**: Wave 1 defines the resolver, config, CI/script and test contract. Later waves migrate read-only consumers (`api/options.py`, `api/paper/live_stream.py`, `chart_patterns/watch.py`, reports and broker-hub callers), remove the OAuth/DB/file fallbacks, and finally delete the deprecated shims and aliases. `upstox_auth.py`'s DB→file loader is legacy plumbing until those waves — no app read path may use it. Never call `UpstoxAuthHandler.validate_token()` on the Analytics Token.

## Market Data Sources (provider order + honesty)
- **Upstox is preferred** for Indian market data (candles, quotes, option chain, futures, reports) and now for global indices/indicators via the **Global Instruments file** (`market_data/global_instruments.py` → `market_data/providers/upstox_global.py`). The per-surface map is `docs/MARKET_DATA_SOURCES.md`.
- **Yahoo/yfinance is a fallback only** (US stocks when Alpaca is unconfigured, US futures, the global commodity ticker, India sector-index history, the Nifty 15 m report chart). Never present a fallback as the primary feed; label it.
- **Every response/UI must label its source and delay** (`source`, `feed`, `delay_label`, `latency_seconds`, `delayed`, `quotes_live`, `update_mode`, `as_of`).
- **Never claim live when `latency_seconds > 30`** (30 s matches `CHAIN_STALE_AFTER_MS`). Unknown delay is not zero: emit null plus an explicit delayed/unknown label. Use the feed's declared delay, not HTTP round-trip time, to decide.
- **Never silently return empty on provider failure**: return a typed error, `available: false`, `stale: true` with a reason, or a warning code. An empty list is only honest when the source really has no rows.
- Fallbacks are per row/field and labelled; never merge providers into one unlabelled series.
- Missing credentials fail loudly (Upstox `503` from `get_upstox_token()`, TradingView cookies required); no anonymous or delayed fallback without saying so.

## Upstox Data Debugging
- `scripts/test_upstox_data.py` — quick V3 API health check: tests LTP + intraday for 5 symbols, detects Cloudflare 1015 blocks and token expiry
- Run with: `python scripts/test_upstox_data.py` (no venv needed, uses only `requests`)
- Common errors:
  - **HTTP 429 / Cloudflare 1015** — IP/network blocked by Cloudflare WAF. Wait or use VPN.
  - **HTTP 401** — expired token. Re-authenticate via OAuth login.
  - **HTTP 404** — check instrument key format or market hours
- Token file: `.upstox_token.json` in project root

## Benchmark
- `scripts/benchmark_upstox_data.py` — benchmarks REST LTP V3 vs WebSocket V3 MarketDataStreamerV3
- Usage: `source .venv/bin/activate && python scripts/benchmark_upstox_data.py`
- Token resolution: DB → file → env var (loads dotenv from `.env`)
- Loads 15 liquid NSE_EQ symbols from 56MB instruments JSON
- REST: tests 1-symbol and 15-symbol batch (5 iterations each, reports avg/min/max)
- WS: connects `MarketDataStreamerV3` in `ltpc` mode, collects 15s of ticks, reports first-tick latency + tick cadence

## Market Research Scripts (TV scanner + yfinance)
- `scripts/market/` — **read-only** market research tools. No API keys, no auth, no DB writes, no broker calls.
- **`dukascopy-node` is a devDependency on purpose — do not delete it.** knip reports it as unused because the only consumers reach it from inside Python f-strings (`require('dukascopy-node')` in `scripts/smc_tick_eval.py:42`, `experiments/timeless_reversion.py:447`, `experiments/research/nq_lrl_liquidity/render_sep15_ict_audit.py`), which knip cannot parse. It is dev-only (research tooling, never imported by `src/`), which is why it lives in `devDependencies` and is listed under `ignoreDependencies` in `knip.json`. Removing it breaks the `timeless_reversion` family at default settings.
  - `tv_client.py` — shared client: TradingView scanner wrapper (`scan` / `scanner_frame`), options straddle-implied move (`implied_move`), earnings history (`earnings_table`)
  - `us_earnings.py` — earnings prints: est vs reported, surprise %, day-1/5d/20d reaction, per-name post-earnings drift tally ("does the market pay for beats?"), forward calendar + implied moves
  - `us_scorecard.py` — business quality + earnings quality + **peer-relative** value scorecard for ~110 US large caps. Deliberately no price/technical inputs (no SMA/RSI/gap) — it scores earnings history, margins, growth, FCF, cash, dividend and multiples *relative to each name's own peer bucket*
  - `screens.py` — the three composite screens: `--mode quality` (quality-at-a-discount; `--universe sp500` for the >$15bn proxy), `--mode ai-resilient` (excludes industries where generative AI is a direct substitute), `--mode tradable` (liquid + volatile + sold off)
  - `correlations.py` — 6-month daily-return correlation + beta matrix vs a reference/benchmark, plus a "best diversifiers" list (the check that stops you adding the same factor twice)
  - `ai_infra.py` — neoclouds / GPU miners / networking / power / storage / data-centre REITs panel. Shows FCF yield and debt because these names are usually unprofitable and cash-burning — a low P/S is not value here
  - `session_shape.py` — intraday session shape + after-hours move with the **session-date pinning fix** (the after-hours trap that mis-read IBM/TSLA/META)
  - `qa_value_engine.py` — runs the production `api/value_scan` scoring engine against the live universe (sanity-check the ranking before trusting the UI)
  - `ai_value.py` — value screen over the AI complex (accelerators, memory/HBM, interconnect/optics, power, foundry/semicap, AI software) with an explicit "expensive end" contrast table
  - `india_session.py` — next-session NSE setup: index close, classic pivots + fibs, Nifty 50 breadth, mcap-weighted sector rotation, and watchlists built with the **same filters** as `upstox_trader/screeners/modes/pre_breakout.py` and `upstox_trader/intraday_breakout_scanner.py`
  - `futures_cue.py` — global cue snapshot: NQ/MES/ES/YM/RTY, crude, GIFT Nifty, cash indices, VIX, and the QQQ/NDX weight×change contribution table
- Run with the project venv: `.venv/bin/python scripts/market/<script>.py` (needs `tradingview_screener`, `yfinance`, `requests`, `pandas` — all already in `requirements.txt`)
- Useful flags: `us_scorecard.py --peer-bucket "Semicap equipment" --top 20` · `us_earnings.py --days 4 --implied` · `ai_value.py --bucket "AI memory/HBM"` · `india_session.py --watchlists-only`
- Data sources: TradingView public scanner `https://scanner.tradingview.com/{market}/scan` (markets: `america`, `india`, `futures`) + Yahoo Finance option chains.
  - Symbol conventions: `NSE:NIFTY`, `NSE:BANKNIFTY`, `NSE:INDIAVIX` · GIFT Nifty = `SGX:NI1!` (in the `futures` market) · US index futures = `CME_MINI:NQ1!`, `CME_MINI:MES1!`, `CBOT_MINI:ES1!` · crude = `NYMEX:CL1!`
- **Gotchas (learned the hard way — read before trusting output):**
  - The `futures` scanner market rejects `CME_MINI` as a market name — use market `futures` with `CME_MINI:*` tickers.
  - TV returns `null` for unsupported columns → they arrive as NaN, not 0. Never treat NaN as a value.
  - yfinance after-hours rows: filtering `h.index.hour >= 16` without also pinning the **session date** silently mixes in the *previous* day's post-close bars. Always group by session date first.
  - `yfinance.get_earnings_dates()` leaves `Reported EPS` as NaN for ~15 minutes after a print — treat a NaN surprise as "not yet ingested", not "missed".
  - `get_earnings_dates()` returns a `DatetimeIndex`; call `.reset_index()` before column access or the field name changes to `index`.
  - **`america` includes OTC/foreign listings** (`IPOAF`, `SGIOF`, `CILJF`…). Every US screen must filter `exchange in {NASDAQ, NYSE, AMEX}`.
  - **`global` is not a stocks market.** Use an explicit country list. De-duplicate by **`description`** (the company), not by ticker — Ageas SA/NV trades under 4 different tickers across Amsterdam/Paris/Milan/Brussels. There is also a **`country`** column: use it to drop US-domiciled names from GLOBAL (they belong to the USA tab).
  - **`free_cash_flow_ttm` coverage is market-dependent and brutal: ~3.5% of Indian names (69/1974) vs ~85-90% in the US.** A hard FCF gate therefore empties India. The engine treats a metric as **UNAVAILABLE for the whole bucket when coverage < 25%** (`MIN_METRIC_COVERAGE`), redistributes its points, and skips its gates. This was the single biggest bug: India returned 2 names until coverage-awareness was added.
  - **Absolute thresholds do not travel between markets.** `P/E ≤ 12 + P/S ≤ 1.5` passed **3 of 677** US names and **2 of 1974** Indian ones. Presets are now **percentile gates** (cheapest 35% of the name's own sector bucket), and percentiles are computed on the **pre-gate frame** — computing peer medians after the gates makes the ranking self-referential.
  - **pandas gotcha:** `Series.name` is the index name, not a column called `"name"`. `row.name` returns an int/None — always use `row["name"]` (this crashed a screen once).
  - **yfinance `prepost=True` trap:** pin the **session date** before splitting regular vs after-hours, or you silently mix in the *previous* day's post-close bars. And the **first hour of after-hours is a liquidity vacuum**: on 2026-10-21 IBM printed **+7.9%** then finished AH **−4.6%**, TSLA went **+2.2% → −3.3%**, META **+7.2% → +2.0%**. Never judge a print from a 16:15 snapshot.
  - **TV's futures feed is delayed 10 minutes** (`update_mode = delayed_streaming_600`). Never quote it as live.
  - **Futures-vs-cash basis is a *stress* gauge, not a forecast:** a normal Dec basis is **+0.3% to +0.5%**. On 2026-10-21 NQ sat at +0.36% (no crash priced) and the index still fell **3.2%** the next day on an Iran/oil headline. Basis prices **known** risk, never headlines.
  - **Earnings-day tails are fat:** APP printed **−19.7%** on two separate earnings days in 2026. A −6% stop cannot protect through an earnings gap — **size for the tail (a −20% day), never for the stop.**
  - **Screen artifacts to exclude by hand:** preferred-share lines (`ALL/PH`, `ALL/PI` show P/E 0.3), one-off EPS gains (`LYFT` P/E 2.4; `AU` EPS +9,057%), and buyback-inflated ROE (`HRB` 707%).
  - **NSE APIs are blocked in this environment (403/404)** — take the Nifty 50 constituent list from Wikipedia instead of `get_nifty_stocks_from_nseindia()`. India also has **BSE duplicate rows with different tickers** (`M_M`, `J_KBANK`) → keep NSE only.
  - **Do not inspect `app.routes` to check router registration in this FastAPI version.** Included routers are stored as `_IncludedRouter` wrappers (no `.path`), so a naive `[p.path for p in app.routes if "value" in p.path]` returns `[]` even when the route works. Verify with `TestClient(app).get(...)` — never by path introspection.
- These scripts are for analysis only — never wire them into the API, bots, or the UI without a separate review.

## Deep Value tab (seriously undervalued stocks — India / USA / Global)
- **Where**: a new tab inside the Screener page (`?tab=deepvalue`), next to Dashboard / Screener / Correlation / Config. Wired in `src/components/screener/ScreenerPage.tsx`; the panel lives in `src/components/value/`.
- **Why a tab and not a rail entry**: the existing screener pipeline (`api/screener_api/screener_scan.py` → `trending_upside.fetch_trending_stocks`) is **NSE/Upstox-centric** (live Upstox prices, 52w touch logic, NSE symbols). US/global names have no Upstox quote path, so Deep Value owns its own data path end-to-end.
- **Backend**: `api/value_scan/` — `tv_source.py` (scanner I/O), `scoring.py` (pure scoring), `filters.py` (pure filters/presets), `cache.py` (redis), `router.py` (`GET /api/value/scan`). Router is registered in `api_server_fastapi.py` in the standard try/except block.
- **Data source**: TradingView public scanner, **markets**: `india` → `…/india/scan`, `usa` → `…/america/scan`, `global` → `…/global/scan` with an explicit country list.
- **Scoring**: 0-100 = 4 sub-scores (value / quality / growth / health, 25 each), each **peer-relative to the row's own sector bucket** (median computed on the **full pre-gate frame** — computing medians after the gates makes the ranking self-referential). Sub-scores and peer medians travel in the row payload so the UI can explain a row without recomputing.
- **Hard quality gates** (a name that fails is excluded, not just penalised): P/E band, EPS growth, ROE, positive FCF, D/E, market cap, volume, and price vs SMA200 (default ON = "cheap *and* basing"). Presets: `SERIOUS` / `DEEP` / `GARP_VALUE` / `YIELD` / `TURNAROUND` / `NO_GATE` — ids, labels, descriptions and gates live once in `api/value_scan/presets.json`; `api/value_scan/filters.py` loads its gates from there and `src/api/valuePresets.generated.ts` is generated from the same file by `scripts/gen_value_presets.py`. No preset is applied by default (UI selector starts empty, API `preset` param defaults to `None`).
- **Field coverage (measured — `scripts/market/field_coverage.py`)**: `india` and `america` expose 53 usable columns. **Not available anywhere: `total_cash`, `total_cash_flow_ttm`, `enterprise_value`, `price_ebitda_ttm`, `price_enterprise_value_ebitda_ttm`, `price_target`, `analyst_rating`, `total_analyst_opinions`, `basic_average_shares`.** So: no net-cash filter (use `debt_to_equity_fq` + `current_ratio` + FCF), no EV multiples, no analyst target column in v1.
- **`global` gotchas** (measured): `global` is **not** a stocks market — it returns 0 rows for stocks and only works for futures. Global stocks need an explicit country list (16 markets → ~88k names). The same company is listed on many exchanges (NVDA appeared 8+ times with different currencies and P/Es) and ~20% of rows are `type: "dr"` → **de-duplicate by root symbol, keep `type == "stock"`, keep the listing with the most non-null fundamentals**. Market cap on a foreign listing is already in the primary currency (USD) → no FX maths. Global fundamentals coverage is ~85-90% → the response carries `fields_complete` for a "partial fundamentals" badge.
- **Performance invariants (unit-tested)**: exactly **1 HTTP request per market per cache window** — user filters are applied in Python, never pushed to the network. The redis cache stores the **scored frame per market** (NOT the filtered result; key must not include filters) with TTL 900 s (india) / 3600 s (usa/global), a `_try_acquire_lock` stampede guard and stale-while-revalidate.
- **Table rule**: the panel MUST use the shared `src/components/common/TanStackTable.tsx` with explicit `meta: { align }` per column (text left, numbers right, score/flags centre) — see `TABLE_CHECKLIST.md`. No bespoke table component.
- **Charts/links**: `/chart/:symbol` is Upstox/NSE-backed, so chart links are only rendered for NSE/BSE rows; other markets show the TV symbol instead of a broken link.
- **Tests**: `tests/api/test_value_scan/` (pure scoring/filters + mocked scanner + router), `src/components/value/*.test.tsx`, `src/api/valueScan.test.ts`, `src/hooks/useValueScan.test.ts`, `tests/e2e/deep-value.spec.ts` (mocked via `setupValueScanMocks`). Guards: `npx vitest run src/test/ui-guard.test.ts` + `npx vitest run src/ui/inputs/inputs.w-h.test.tsx`.

## API Docs (Swagger / OpenAPI)
- **Live docs**: FastAPI serves them by default on the API process — `http://localhost:8765/docs` (Swagger UI), `/redoc` (ReDoc), `/openapi.json` (raw schema). They are public in production (no auth to view; auth is still required to call protected routes). `api_server_fastapi.py` prints the `/docs` URL on startup.
- **Auth in the UI**: the schema declares one HTTP bearer scheme, `bearerAuth` (`api/auth.py`). Use **Authorize** with the `access_token` from `POST /api/auth/login`; Swagger adds `Authorization: Bearer <token>` to try-it-out requests. 122+ of ~281 operations are protected.
- **Schema metadata** lives in `api_server_fastapi.py`: `OPENAPI_TAGS` (ordered tag groups + descriptions) and `_API_DESCRIPTION` (markdown quickstart). `version` comes from `APP_VERSION` (default `0.1.0`).
- **Checked-in spec**: `openapi.yaml` at the repo root is generated, not hand-written — **never edit it by hand**. Regenerate after any route/schema change:
  ```bash
  .venv/bin/python scripts/export_openapi.py          # write openapi.yaml
  .venv/bin/python scripts/export_openapi.py --check  # exit 1 when stale
  ```
- **Drift guard**: `tests/contract/test_openapi_sync.py` fails when `openapi.yaml` differs from `app.openapi()`, when any operation is missing a tag, when `bearerAuth` disappears, or when the path count drops below the floor. Run:
  ```bash
  .venv/bin/python -m pytest tests/contract/test_openapi_sync.py -q
  ```
- **Adding an endpoint**: always pass `tags=[...]` (pick an existing tag from `OPENAPI_TAGS`, or add a new tag entry there with a description), add `summary=`, and set `response_model=` where practical. Then run the export script and the drift test in the same commit.
- **Not in the schema**: WebSocket routes (`/ws/orderflow`, `/ws/nifty/*`) never appear in OpenAPI; document them in the router docstring instead.
- **Agent rule — API discovery starts at the schema, not the source**: to learn endpoints, params or response shapes, read `openapi.yaml` (or `GET /openapi.json`) first and filter to the tag. Do **not** read `api/**/*.py` end-to-end just to discover a route — that is the failure this section exists to prevent. Only open a router file when the schema is demonstrably incomplete (then add `summary`/`description`/`response_model` and re-export), or when debugging handler behaviour after the call shape is already known.
- **Agent rule — never hand-type a token**: protected routes (`security: [{'bearerAuth': []}]`, padlock in Swagger) return `401` without `Authorization: Bearer`. Mint a real one with the QA account instead of copying a token literal from a prompt or previous run (that token will be rejected as invalid):
  ```bash
  TOKEN=$(curl -s -X POST http://localhost:8765/api/auth/login \
    -H 'Content-Type: application/json' \
    -d '{"email":"qa@test.com","password":"qa123"}' \
    | python3 -c "import json,sys; print(json.load(sys.stdin).get('access_token',''))")
  ```
  Public reads that need no token: `/api/chart-patterns/symbol/{symbol}`, `/api/chart-patterns/results`, `/api/chart-patterns/timeframes`, `/api/chart-patterns/patterns`, `/api/chart-patterns/market-status`, `/api/market-ticker`, `/health`. Auth-gated: `/api/chart-patterns/detect`, `/api/chart-patterns/scan`, `/api/paper/*`, `/api/bots*`, `/api/screeners*`.

## Index Report — generic underlyings (SENSEX / RELIANCE)

- **Routing**: NIFTY uses `/api/reports/nifty/*` (recorder, tape, replay, bursts). SENSEX/RELIANCE use the generic namespace `/api/reports/options/{symbol}/live|tape|chain10s|replay|snapshot|bursts`; never call the NIFTY recorder for another symbol.
- **Candles**: the generic `live` payload (and `?candles=1`) can return `intraday: []`/`candles: []`, and a cold fetch may return the previous session. `src/pages/report/niftyChartData.ts` owns the fallback:
  - `sessionDateOf(report)` = `report.date || report.market.session_date`
  - `candlesFromTape(rows, sessionDate)` builds 1-min OHLC from consecutive tape spots (`open = prev spot`, `close = current`), skipping invalid spots
  - `candlesFromSpotPoints(points, sessionDate)` builds **true 1-min OHLC from the 10-second chain snapshots** (6 points/minute during session): `open` = first spot, `close` = last spot, `high`/`low` = extremes — so **wicks exist**. This is the **preferred** source when the 10s chain is available; the tape fallback (`candlesFromTape`) produces no wicks.
  - `selectBaseCandles(...)` = intraday > EOD candles > tape/spotPoints, each session-filtered; `clipToAsOf` applies the replay playhead
  - This prevents the two-day chart (previous session + today's tape → overnight jump).
- **Flow windows**: NIFTY gets `flow_window` server-side; generic underlyings don't. `src/pages/report/niftyFlowRead.ts` `flowWindowFromTape(rows)` derives the 5m/15m CE−PE OI windows from `tape.rows` (`ce_oi`/`pe_oi` must survive `normalizeTapeRow`). `NiftyReportPanel` uses `report.flow_window ?? flowWindowFromTape(tapeRows)` for the strip, `FLOW FLIP` badge, chart dot and heatmap line.
- **Generic live poll**: NIFTY uses a WebSocket (`useNiftyReportStream`) for live updates. **Generic underlyings (SENSEX/RELIANCE) have no WebSocket** — they poll the generic `/options/{symbol}/live` + tape + bursts endpoints every **~15 s** in live mode (see `NiftyReportPanel.tsx` lines 1487–1550). Each poll uses an `AbortController` with a 15 s timeout.
- **Units**: `control.flow_bias` is ₹ crore for NIFTY only; generic underlyings use a different premium unit, so `NiftyFlowWindows showSessionValue={symbol === "NIFTY"}` hides the amount and keeps the verdict.
- **Walls**: the decision strip's `MAX-OI CALL/PUT` and the chart's `CW/PW` lines use the **walls payload** (`fetchOptionsWalls`) — the same source as the walls card. `report.walls` is only a fallback. The chart adds dotted `NEAR CW/PW` for `wallsNear` when it differs.
- **0-DTE**: SENSEX expiry can be today; its tape starts when the recorder starts, so heatmap/flow history may be only a few minutes at the open. Show what exists; never fabricate earlier minutes.
- **Tests**: `niftyChartData.test.ts`, `niftyFlowRead.test.ts`/`NiftyFlowWindows.test.tsx`, `NiftyChartPanel.test.tsx`, `niftyOiHeatmap.test.ts(x)`, `NiftyReportPanel.test.tsx`.

## niftyChartData.ts — pure chart data helpers

- `sessionDateOf(report)` — extracts the session date from `report.date` or `report.market.session_date`
- `isOnSession(time, sessionDate)` — guards candle inclusion to the correct session
- `candlesFromTape(rows, sessionDate)` — last-resort spot path: folds consecutive 1-min tape spots into bars where `high`/`low` never exceed the body (no wicks). Kept only when 10s chain is absent.
- `candlesFromSpotPoints(points, sessionDate)` — **builds true 1-min OHLC from 10s chain** (6 points/min). `open` = first spot, `close` = last, `high`/`low` = extremes (wicks). Filters to `sessionDate`, drops non-finite/non-positive spots, sorts by `t`, groups by minute key (`t.slice(0,16)`). **Preferred over tape fallback** whenever chain feed is available.
- `selectBaseCandles(report, tapeCandles, sessionDate)` — priority: intraday > EOD candles > tape/spotPoints (each session-filtered). A source whose rows all fall outside the session is skipped entirely.
- `clipToAsOf(candles, asOf)` — stops the series at the replay playhead (ISO string comparison).

## niftyFlowRead.ts — two-layer flow read

- **Layer 1 (1-minute read)**: `OiPoint`, `FlowRead`, `readFlow`, `rollingRead`, `premiumResidual` — reads the dominant side of the 1-minute OI move, using premium change as tiebreaker (OI direction alone is ambiguous).
- **Layer 2 (Rolling 5m/15m OI windows + flip lifecycle)**: `flowWindowFromTape`, `classifyFlowLeg`, `detectFlowFlip`, `detectFlipChange`, `loadStoredFlip`, `saveStoredFlip`, `sessionTone` — derives 5m/15m CE/PE OI windows from a generic underlying's tape (NIFTY gets `flow_window` server-side; generic underlyings compute it here). The flip watcher seeds on first sight and only reports a real sign change / newly-disagreeing 5m leg afterwards. Persisted per symbol/mode/date with 30-min TTL.

## Chart Cache
- `api/paper/chart_cache.py` — pickle-based disk cache at `experiments/data/chart_cache/{date}/{symbol}.pkl`
- Returns `(df, is_cached)` tuple — chart response includes `"cached": true/false`
- Cache is checked **before** any fetch (intraday or historical)
- **Today's data**: 60-second TTL via `.meta` file — prevents stale pre-market data poisoning
- **Historical dates**: no TTL — data never changes
- Today's intraday fetch that returns empty (pre-market) does NOT fall through to historical — returns empty to avoid caching wrong day's data
- Pre-market cache poisoning fix: when `date == today` and `fetch_intraday_data_v3` returns None/empty, early return (no fallback to historical)

## Chart-patterns caching
- **Candle cache** (`chart_patterns/candles.py`): disk at `experiments/data/pattern_cache/candles/{tf}/{SYMBOL}.pkl` (+ `.meta`). Cleared via `clear_cache(symbols?, timeframe?)`.
  - **Session-aware**: today's data has a 60s TTL while the market is open (`TODAY_TTL_SECONDS`, `trading.utils.is_market_open()`). When closed, the entry is pinned to `meta["session"]` = `_last_completed_session()` (last NSE session past 15:30 IST, walking back over weekends/holidays) — weekends/holidays never churn the cache. Historical/`as_of_date` files never expire. Lookback variants (`SYMBOL.lb250.pkl`) are namespaced so they never poison the default cache.
- **Scan freshness** (`chart_patterns/scan.py`): a non-forced scan for a universe/timeframe whose last completed job is still fresh is a no-op (`_is_fresh`, `SCAN_FRESH_SECONDS`, default 300s, env `PATTERN_SCAN_FRESH_SEC`) — fresh = younger than TTL while open, same completed session while closed. `force: true` always recomputes. Frontend store additionally auto-refreshes combos whose `last_scan_at` is older than `STALE_SCAN_MINUTES` (30) (`src/state/chartPatterns.ts`).
- **Force refresh**: `POST /api/chart-patterns/scan` with `refresh: true` clears the candle cache for the scope + timeframe and forces the scan. UI: "Force refresh" button in the patterns results toolbar → store `forceRefresh()` → `triggerScan(true, { refresh: true })` → `startScan` (`src/api/chartPatterns.ts` `ScanRequest.refresh`).

## 52W Range Screener Background Job
- The screener prewarm task is started from the FastAPI lifespan and gated to market hours via `_is_market_hours()` (delegates to the canonical `trading.utils.is_market_open()` for precise 9:15-15:30 IST trading days + holidays; always use `config.IST`; has a simple hour fallback).
- **Scheduled local compute was removed**: `compute_52w_ranges_task` has been **removed** in the single-source refactor — there is no scheduler task and no duplicate orchestrator. Published release assets arrive through the automatic watcher below; a full local NSE recompute is admin-triggered (hard refresh below).
- **Automatic release-sync watcher** (`release_sync_task`, mirroring `db_backup_task`): spawned in the lifespan, never blocks startup, skipped in `CI_MODE`. It lists GitHub releases with `GITHUB_TOKEN` / `GH_TOKEN` when set (anonymous public access otherwise) and dedupes by asset fingerprint against `reports/refresh_runs.json`, not by date alone: a same-date 21:00 re-upload is applied when its content changes, and both agri and 52W pointers are checked, so an agri-only update triggers `run_sync(mode="latest", allow_empty=True)`. `run_sync` takes a file lock (`SyncBusy`): a concurrent watcher or CLI sync returns `busy` and the watcher retries next poll; an agri failure after 52W applied is recorded `partial` in the ledger. Only published assets are imported; ranges are never computed locally.
- Watcher env (alongside the SCREENER_52W / DB backup settings): `RELEASE_SYNC_ENABLED` (default `1`; `0` disables), `RELEASE_SYNC_POLL_SEC` (default `900`), `RELEASE_SYNC_STARTUP_DELAY_SEC` (default `30`, delay before the first poll); invalid `RELEASE_SYNC_*_SEC` values fall back to the defaults instead of busy-looping.
- **On-demand hard refresh**: admin "Clear cache + DB" (`DELETE /api/admin/52w-range/cache?clear_db=true`) then "Run batch" with Full refresh (`POST /api/admin/52w-range/run`, `api/admin_routes.py:255-277`) launches the local subprocess script (~5-15 min at 3 workers × 0.35s delay). This is the only local-compute path now and is separate from the `run_sync` asset-apply lock; `scripts/sync_refresh_assets.py --latest` remains available for manual release-asset apply.
- The 52W release workflow refuses to upload or prune an older date when the monthly release already holds newer 52W data; smoke runs publish/prune nothing.
- The admin 52W panel shows the last job result from Redis. The live progress bar appears while an on-demand job is actively "running" (full refreshes take ~5-15 min, so it is visible on the panel's 5s poll). "Latest DB update" (max row `updated_at`) only moves forward when the script actually inserts or changes range data for a symbol (not on every job execution).
- Prewarm keeps the 52w_high screener (and others) responsive during market hours.
- Logs for the jobs appear in `logs/alphashri.log`.
- **Single source (canonical package: `trading/week52/`)**: `config.py` is the only env reader + constants; `math.py` holds pure 52W math/classifiers; `ranges.py` owns the bulk `52w_range:all` Redis key with fallback to the four `*_52w` columns on the `stock_level_book` `1D` row and `updated_at`; `job.py` owns job status/staleness; `keys.py` owns keys/TTLs/paper cache dir; `upsert.py` is the one change-only update of the 52W columns (`high_52w` / `low_52w` / `close_52w` / `days_ago_52w`) on existing `stock_level_book` 1D rows — it never inserts — used by both `scripts/compute_52w_ranges_upstox.py` and `scripts/sync_refresh_assets.py`; `defaults.py` holds canonical Chaser/Target defaults.
- The flat `trading/week52_range_lookup.py` and `trading/week52_job_status.py` are pure re-export shims, and `api/screener_api/screener_models.py` re-exports 52W math/config for existing callers. No new logic belongs in those surfaces. The admin route is the only batch orchestrator; no second 52W table/view/write path, cache key/TTL, env reader or defaults table.
- Canonical map, rules and test map: [`docs/WEEK52_SINGLE_SOURCE.md`](./docs/WEEK52_SINGLE_SOURCE.md).

## Trade Entry Reason Pipeline
- Signal generators set `signal.notes` with detailed calculations (ORB: range%, SL%, ATR, ADX, RSI; SR Breakout: pivot type, buffer%; EMA Cross: gap, SL%; 52W Chaser: ADX, RSI; 52W Target: SL%, trail%)
- `runner_signals.py:453` stores `signal.notes` in `position.metadata['entry_reason']`
- On trade close, `position.metadata['entry_reason']` → `CompletedTrade.reason` → `_persist_trade_to_db` → `Trade.reason` column
- Exit notes include PnL% and price level: "Stop loss hit ₹1340.00 (PnL: -0.40%)"
- `CompletedTrade` has `reason`, `peak_price`, `low_price`, `sl_price`, `tp_price` fields — propagated from `SharedPosition` in `portfolio_core.py:close_position()`
- `signal.notes` can be `None` — always use `signal.notes or ''` when assigning to scan items

## Paper Trading UI Defaults
- **Trade history**: defaults to "Today" filter (`filterFromDate`/`filterToDate` = today) instead of all-time
- **Field naming**: `PaperPosition` and `PaperTrade` both use `stop_loss`/`take_profit` — never `sl_price`/`tp_price`
- **Close All button**: in positions header, calls `POST /api/bots/{bot_id}/close-all` with current prices, shows loading state + error alert
- **Expandable trade rows**: click to expand with TradeStats (SL, TP, Peak, Low, Costs, Gross/Net P&L) and TradeNotesEditor (editable Reason + Notes with Save)
- **PATCH endpoint**: `PATCH /api/paper/trades/{trade_id}` — update notes/reason, max 500 chars

## Deployment & Production

GitHub Actions may be used for scheduled batch compute, but it cannot write to a local SQLite file. Any Actions-based refresh needs an explicitly agreed durable target (a remote Postgres/Redis/object store, a checked-in handoff, or a self-hosted runner on the personal machine).

## Agri data (mandi prices)
- Read **[`docs/AGRI_DATA_USAGE.md`](./docs/AGRI_DATA_USAGE.md)** before touching agri data, `/agri`, or `/api/agri/*`. Be honest about sources, ₹/quintal + qtl units and partial days: a commodity missing from a partial day keeps its own latest date — never advance every key, never invent a price, MSP or OHLC.
- **NEVER write to or delete `reports/agri/agri_prices.db`** by hand — it is a read-only local cache; only the importer/collector and `scripts/sync_refresh_assets.py` own writes.

## Testing
- **Default to programmatic verification** (targeted Vitest/pytest, API probes, typecheck, lint, build); ad-hoc Chromium/browser testing is rare — see *Browser / screenshot policy* below.
- Frontend: vitest, files co-located as `*.test.ts` / `*.test.tsx`
- Backend: pytest, files in `stock-screener-ui/tests/`
- Run both before committing
- **Backtest horizon default (MANDATORY):** default backtest window = **maximum available Upstox history up to 6 years (2190 days)** (`DEFAULT_DAYS = MAX_BACKTEST_DAYS = 2190` across UI, API and `scripts/backtest_auto_judge.py`). Never evaluate, judge, or lock a strategy or variation on a short 90-day slice; report full-window numbers plus train/test split numbers for every judgment.
- **Automatic per-symbol backtest judgment (MANDATORY every run/strategy change):** aggregate win rate, PF and net P&L are never sufficient. After EVERY backtest or strategy/parameter change, run `scripts/backtest_auto_judge.py` (or equivalent programmatic audit) across **all** tested symbols and judge each one: trades, net WR, net P&L, max drawdown, concentration (top/bottom contributors), and **causal regime fit at entry** (long-only in a structural downtrend, direction/side vs regime, consolidation vs trend, relative volume). Flag every symbol where the strategy's directional bias fights its regime (e.g. long-only entries below a falling 200-day EMA) and report an explicit `FIT / WATCH / AVOID` verdict per symbol plus an overall judgment. Do not ship a strategy or lock a variation until this audit is green or its per-symbol exclusions/gates are explicit. All regime features must use bars ≤ entry (no look-ahead; verify with a future-corruption probe).
- **Read `TEST_RULES.md`** before writing or modifying any test — covers assertion conventions, mock patterns, accordion interaction, data-testid naming, and coverage requirements
- **E2E tests**: Never run the full E2E suite (`npx playwright test` without file filter) — it takes >10min. Only run spec files that failed in CI. Use `--workers=4` (runner has 4 vCPU) and `--output=/workspaces/test-rag/.agent-artifacts/<task>/pw-output` (workspace path in Codespaces — never `/tmp`) to avoid clobbering. Verify locally before pushing.

### CI E2E architecture (learnings — 2026-09)
- **20 shards max.** GitHub Free allows **20 concurrent jobs**; the repo is public so `ubuntu-latest` = 4 vCPU/16 GB. More shards than 20 just queue. `workers: 4`.
- 16 shards use a measured file-duration planner (`scripts/ci/plan_e2e_shard.py` + `perf/e2e-file-durations.json`), so shard test time is balanced; the 20-job GitHub cap still applies.
- **No `waitForTimeout`.** Use web-first assertions (`expect(...).toBeVisible()`), `expect.poll(...)`, `page.waitForResponse/Function`. Fixed sleeps are the #1 source of slowness and flakes.
- **No pixel screenshot tests.** `toHaveScreenshot` was removed (env-sensitive, redundant with DOM assertions). Storybook **does** exist (see "Storybook / design-system catalog" above) — use it for primitive-level visual review; wire a visual-diff tool only if automated diffing is actually needed. PR screenshots still come from the real app at **1600×1000** (390 legacy/optional; rule 5 of the PR cycle), not from Storybook alone.
- **No `globalSetup`.** `playwright.setup.ts` was deleted — it launched a browser to write a `storageState` file nothing read. Auth is seeded per-page via `loginAsTestUser` (`addInitScript`).
- **Backend in CI**: set `CI_MODE=1` so `api_server_fastapi` skips news/Redis/background tasks and creates the SQLite schema from models (`SKIP_ALEMBIC=1` leaves it empty otherwise).
- **Readiness probe**: `/health` also supports `HEAD`; wait with `wait-on http-get://127.0.0.1:8765/api/health` (plain `http://` uses HEAD).
- **`setup-uv` cache requires a lockfile**: the repo has no `uv.lock`, so `enable-cache: true` **fails** unless you set `cache-dependency-glob: "**/requirements.txt"`.
- **Unit jobs don't gate E2E**: E2E runs in parallel (no `needs`). PR-to-`develop` gates only changed frontend test files (no transitive closure); the full suite runs on push / PR-to-`main`. Full builds run 4 Vitest `--shard=N/4` jobs; PR-to-develop keeps the single changed-test-file job.
- **Dedupe push vs PR**: workflow `concurrency.group = ${{ github.workflow }}-${{ github.head_ref || github.ref_name }}` cancels the duplicate run for the same branch.

### Running Targeted Tests (Fast)
Use glob patterns to run only the changed feature's tests during development:
```bash
bun test -- --run src/components/screener/Correlation  # component tests only
bun test -- --run src/state/correlation.test.ts         # state tests only
bun test -- --run src/components/screener/CorrelationMatrix.test.tsx  # single file
source .venv/bin/activate && python -m pytest tests/test_correlation.py -v  # backend
```
**Do NOT run the full suite locally** (15,685 backend node ids in the full exclusion sweep / frontend full suite, 8 cores, >15 min backend). It starves the API/tape writer during market hours and the
feedback is too slow to be useful — which is how tests stop being run at all. Local = the touched
files only (or `npx vitest run --changed`). The full pass belongs to CI (checkout: Python 6 shards × 4
workers; E2E 16 shards × 4 workers; 10-shard Python patch prepared but NOT YET APPLIED pending workflow-scoped token). Run it locally only for a `develop → main` release check.

**Scope the test run to the change, not to the suite.** "Verify" does not mean "run everything":

| Change | Run this |
|---|---|
| One source file edited | `npx vitest run <that file's test>` + `npx tsc --noEmit \| grep -c "error TS"` (must not rise) + `npx oxlint <dir>` |
| Config / docs / JSON only (`knip.json`, `AGENTS.md`, a `.md`) | **No test run.** Validate the file parses and, if it drives tooling, run that tool once (`npx knip`, `--frozen-lockfile` check). Nothing under `src/` changed, so a suite run proves nothing. |
| A file deleted | Run the specs that imported it (grep for the path first), not the suite. The deleted spec's own cases are the only legitimate drop in the total. |
| Dependency removed from `package.json` | `bun install --frozen-lockfile` (must pass) + `bun run build` + one import smoke of the affected module. Do **not** run the suite. |
| A shared module (`src/ui/`, `src/state/`, a store) | Its own directory's suite only — `npx vitest run src/ui/` etc. |
| Test infrastructure (`test-utils/`, `vitest.config.ts`, `setupFiles`) | `npx vitest run src/test/` — this one is a genuine exception, since everything depends on it |

Corollary for subagents: state the **narrow** command in the brief and require the exact count
back — never "run the suite to be safe". A 10k-case run while other agents are writing is also
worthless as evidence, because a difference may come from their edits (this happened: three
full-suite runs reported three different totals, none attributable).

**Note**: Use `npx vitest run <file>` for tests using `vi.mock` — `bun test` does not support `vi.mock`.
```bash
npx vitest run src/components/common/SymbolAutocomplete.test.tsx  # use vitest for vi.mock tests
```

### Backend Test Gotchas
- **`@patch` decorator ordering**: When using `@patch` as a decorator on test methods, mock arguments are injected **before** pytest fixtures. Order is bottom-to-top for decorators, left-to-right for args:
  ```python
  @patch('module.b')  # mock_b — second arg
  @patch('module.a')  # mock_a — first arg
  def test_foo(self, mock_a, mock_b, client, db):  # mocks first, then fixtures
      ...
  ```
  Getting this wrong causes `fixture 'mock_X' not found` errors.

## Ephemeral filesystems and task artifacts

**Worktrees are Codespaces-only.** Create `git worktree` checkouts only when running in a Codespace (`CODESPACES=true`, or the workspace is under `/workspaces/`). In every other environment, work in the current clone and do **not** create `.agent-worktrees/`.

Container/sandbox rebuilds erase `/tmp` — a server restart has already destroyed verifier screenshots that lived there. In Codespaces, **never put anything in `/tmp`**, not even throwaway capture scripts, Playwright output, logs or one-off copies. Every artifact goes under `/workspaces/`:

- Codespaces worktrees: `/workspaces/test-rag/.agent-worktrees/<task>/`.
- Everything else (venvs, fixtures, captures, screenshots, logs, benchmark JSON, temporary scripts, E2E output, failing-first source copies): `/workspaces/test-rag/.agent-artifacts/<task>/`.
- Downloaded datasets/raw inputs are artifacts too: store them under `/workspaces/test-rag/.agent-artifacts/<task>/data/` with a manifest (source command/URL, row count, sha256) and never read RAW inputs from `/tmp` in Codespaces (see `SUBAGENT_RULES.md` §2).
- Both sit outside the repo, so they never dirty `Alphashri/`.
- `/tmp` and `/tmp/opencode` are only usable outside Codespaces. "Single-use" is not an exemption: a restart can erase a file before the command that consumes it finishes.
- Anything that must survive belongs in the repo (committed code/docs/evidence) or under `.agent-artifacts`; use `.agent-worktrees` only in Codespaces. Clean up only the task's own artifact dir after the PR is merged and evidence is committed.
- **Remove worktrees when they are no longer needed.** A worktree is for an active task only. After merge, abandonment, or when you stop working the task, stop its servers, preserve any uncommitted diff/untracked artifact under `.agent-artifacts/worktree-preserved/<name>/`, and `git worktree remove <path>` + `git worktree prune`. Keep the branch ref if it is unmerged; delete it with `-d` only after containment is confirmed. Run `git worktree list` at the start of a task and clean stale entries first.
- Perf scripts use the workspace artifact dir when `CODESPACES=true` (`/workspaces/test-rag/.agent-artifacts/chart-perf`) and honour `CHART_PERF_ARTIFACT_DIR`; do not configure a `/tmp` fallback in Codespaces.

### Codespaces git authentication

**Mandatory:** from Codespaces, code is pushed **only as the `syntaxhacker` GitHub account, using a token obtained through `gh`** — never with the Codespaces `GITHUB_TOKEN`/`GH_TOKEN` environment token and never as any other account. Do not trust the default `origin` credential or VS Code `askpass.sh`; it can resolve to another account or hang on an invisible username prompt.

1. **Before any push/PR:** `env -u GITHUB_TOKEN -u GH_TOKEN gh auth status` must show `Logged in to github.com account syntaxhacker`.
2. **If it does not,** run the device-flow login as `syntaxhacker` and wait for success:
   ```bash
   env -u GITHUB_TOKEN -u GH_TOKEN gh auth login --hostname github.com --git-protocol https --web
   ```
   It prints a one-time code + https://github.com/login/device (clipboard warning is harmless). Relay **only** the code + URL to the user; the user signs in as `syntaxhacker` and authorizes. The code expires in ~15 min — restart the flow for a fresh one if expired. Verify step 1 again before pushing.
3. **Get the token only via `gh`:** `TOKEN=$(env -u GITHUB_TOKEN -u GH_TOKEN gh auth token)`. Never print, log, commit or paste it.
4. **Push feature branches** with prompts disabled and explicit token auth; run `gh pr ...` with the same `env -u GITHUB_TOKEN -u GH_TOKEN` prefix:
   ```bash
   GIT_TERMINAL_PROMPT=0 GIT_ASKPASS=/bin/false git push \
     "https://x-access-token:${TOKEN}@github.com/syntaxhacker/Alphashri.git" \
     HEAD:refs/heads/<branch>
   ```
5. **Never use the Codespaces-injected `GITHUB_TOKEN`** for git/gh in this repo (it can belong to another account), and **never push to `develop`/`main`**.

If a push shows no progress for >30s and an `askpass.sh` child exists, kill it; do not wait. Never ask the user to paste a token.

## Performance budgets and checks

- **Last checked: 2027-01-01**
- **Next check: 2027-01-08**
- Short index + measurement methodology: [docs/PERFORMANCE.md](./docs/PERFORMANCE.md). Machine-readable budgets: [`perf/budgets.json`](./perf/budgets.json) (test/wall budgets), [`perf/api_budgets.json`](./perf/api_budgets.json) (API latency budgets) and [`perf/chart_ui_budgets.json`](./perf/chart_ui_budgets.json) (interactive chart/UI, initial targets). Detail docs: [docs/TESTING_SPEED.md](./docs/TESTING_SPEED.md), [docs/API_LATENCY.md](./docs/API_LATENCY.md), [docs/CHART_PERFORMANCE.md](./docs/CHART_PERFORMANCE.md), [`scripts/test/run_changed.py`](./scripts/test/run_changed.py).

  **Denominators (do not mix):** **16,058** node ids collected with no marker filter → **15,685** after the full exclusion marker (`-m "not (slow or … or postgres)"`, push/nightly sweep) → **11,975** in the PR fast tier (`-m "unit and not slow"`, historical local count measured 2026-12-22). The current CI PR fast tier is **13,685 tests across 6 shards** (~2,281/shard × `-n 4`) and is the PR gate; the 15,685 sweep is a push/nightly debt alarm. A **10-shard patch is prepared but NOT YET APPLIED**; checkout remains 6 shards pending a workflow-scoped OAuth token. CI can differ by a few module-level skips.

| Surface | Budget |
|---|---|
| Backend PR fast tier (current CI: 13,685 tests, `-m "unit and not slow"`, checkout 6 shards × `-n 4`) | **< 5 min** wall per shard |
| Backend full exclusion sweep (15,685 tests, push / nightly) | **< 20 min** wall per shard |
| Backend per-test fixture setup | **p95 < 50 ms** |
| Backend test collection (`pytest --collect-only -q`) | **< 30 s** |
| Frontend changed-only (`vitest run --changed`) | **< 2 min** |
| Frontend full suite | **≤ 10 min on a 16 GB runner; ≤ 25 min on an 8 GB host with `--maxWorkers=1`** |
| API warm reads | per-endpoint **warm p95** budgets in [`perf/api_budgets.json`](./perf/api_budgets.json) (e.g. health 100 ms, login 500 ms, agri filters 500 ms), measured in [docs/API_LATENCY.md](./docs/API_LATENCY.md) |
| API cold agri filter path | **API_COLD** exception = the `cold` budget for `agri_filters` in [`perf/api_budgets.json`](./perf/api_budgets.json): **10,000 ms**. Other routes have `cold: null` (INFO, not enforced). Re-measured **PASS** on 2026-11-28 — the former breach is resolved (only the agri cold path was re-measured in that pass); see [docs/API_LATENCY.md](./docs/API_LATENCY.md) and [`scripts/perf/bench_agri.py`](./scripts/perf/bench_agri.py) |

### Interactive UI & chart performance (mandatory for chart work)

Any change to chart/canvas rendering, indicators, overlays, S/R zones, timeframe handling, pattern-chart data mapping, or data-dense UI must follow [`docs/CHART_PERFORMANCE.md`](./docs/CHART_PERFORMANCE.md) and the machine-readable initial targets in [`perf/chart_ui_budgets.json`](./perf/chart_ui_budgets.json). Before a chart PR is called done, run `bun run perf:chart:fixtures` (refresh real POWERGRID.NS fixtures), `bun run perf:chart:matrix` (11 TFs × 1600×1000 functional matrix; desktop-only — 390 matrix removed under the desktop-only policy), and `bun run perf:chart`; put the measured **median/p95 numbers** and the verdict in the PR/evidence, never "looks fast". Budgets are initial targets pending baseline: a miss is an optimization task and re-measure, not a doc edit. Required exception format is in the chart doc.

The fast tier is the PR gate because the full suite carries a known **~230-failure debt** and is **not a gate until green**; the 15,685-test sweep is a debt alarm on push/nightly, not a branch blocker.

**If a budget is not met, do not lower it silently.** Optimize the code/test, mark the slow test (correct marker/category), or record an explicit exception with **owner + date** in the relevant budget file — `perf/budgets.json` for wall/test budgets, `perf/api_budgets.json` for API latency (API budget changes must also update the contract test; see [docs/API_LATENCY.md](./docs/API_LATENCY.md)). Update **last-checked** and **next-check** on every review, even when no number changed.

Mandatory commands (run the narrow one, never a full sweep as a PR gate):
```bash
# Fast changed-test runner (backend, local) — see docs/TESTING_SPEED.md
.venv/bin/python scripts/test/run_changed.py --dry-run   # preview selection, runs nothing
.venv/bin/python scripts/test/run_changed.py             # map diff -> tests, run them
# Nightly full exclusion sweep (the CI debt alarm, not a PR gate)
.venv/bin/python -m pytest -o addopts="" \
  -m "not (slow or slow_testcontainers or integration or contract or e2e or testcontainers or postgres)" \
  -n 4 --dist loadfile -q --tb=short
# Frontend changed-only
bun run test:fast          # or: npx vitest run --dir src --changed
# API benchmark / warm-p95 check — see docs/API_LATENCY.md
.venv/bin/python scripts/bench_api.py --in-process --mode warm           # report (exits 0)
.venv/bin/python scripts/bench_api.py --in-process --mode warm --enforce # gate (exits 1 on FAIL)
# Interactive chart/UI — requires a preview server on 127.0.0.1:4174; see docs/CHART_PERFORMANCE.md
bun run perf:chart:fixtures   # real POWERGRID.NS 11-TF fixtures + backend indicator timings (network)
bun run perf:chart:matrix     # 11 TFs × 1600×1000 functional matrix (desktop-only); writes PNGs + JSON
bun run perf:chart            # budget gate (exit 1 on blockers; add -- --report for report-only)
```

## Integration & audit gates

Large features fail at the seams, not in the lanes. A green lane report is not an integrated PR. Schedule integrated verification around the active pool and lane transitions rather than requiring a permanently quiet pool; use planned verification windows and re-run affected checks if files change during a run, and record the actual numbers in the PR body.

### 1. Test audit
- Every P0/P1 review finding gets a regression test named for the failure mode. A fix without a failing-first test does not close the finding.
- UI features need a **composed render test**: render the real page; mock only the network module and the shared chart wrapper. Mocking every visual proves wiring, not composition.
- Async data needs an **abort/stale test**: switch market while a request is in flight; a late response must not overwrite the new market, and unmount must abort.
- Every new tab/route gets its own Playwright spec (loaded, loading, error, empty, selector changes) with web-first assertions and no `waitForTimeout`.
- `--changed` misses filesystem-scanning guards. Run them unconditionally on every PR: `theme-single-source`, `design-scale`, `style-keys`, `numeric-typography`, `ui-guard`, `table-structure`, `no-props-destructure`. Add new scanners to this list and to CI.
- After backend model/route changes, run `python scripts/export_openapi.py` and `pytest tests/contract/test_openapi_sync.py`; never hand-edit `openapi.yaml`.
- A full suite is justified only for a large cross-cutting refactor. On a <16 GB host use `--maxWorkers=1`; two 8 GB forks get killed. A worker exit is an infrastructure error, not a pass: rerun the missing files and get a clean file count.
- Subagent test counts cover their files only. The integrated count comes from the main agent after the last lane lands.

### 2. Performance audit
- Measure before and after; never report only a code-review estimate. Build production (`bun run build`), serve `vite preview`, and profile the real route.
- Frontend record: first chart, mode toggle, time-window switch, DOM nodes, canvases, observers/listeners, long tasks, heap, and the lazy chunk's raw/gzip size. Confirm the feature is not in the initial route chunk.
- Backend record: upstream call count/concurrency, shared-resource parse/download count, cache key/TTL/schema, single-flight, `force`, stale fallback, payload raw/gzip, event-loop offload, cold/warm p95.
- Add budgets before optimizing; if a budget is missed, optimize or record a dated exception — never lower it silently.
- Keep the measured baseline in this file or [`docs/PERFORMANCE.md`](./docs/PERFORMANCE.md) so the next agent can detect a regression.

### 3. Evidence audit
- Curate, don't accumulate: one state per mode at 1600×1000 (390 legacy/optional), plus the required loading/error/empty. Target ≤24–30 files; no duplicate hashes.
- Re-read every PNG before attaching. Reject clipped axes/labels, missing scroll hints, overlapping ticks, `-0.0%`, blank canvases, and tables clipped without an affordance.
- Manifest + sha256 + `head`; `bun run audit:evidence`; `node scripts/check-evidence-urls.mjs <pr>` for 200/404/tracked-set match.
- Replace superseded files in the same commit; PR body/comments name only the current set. Any UI change voids A+ and requires a full recapture + regrade.
- before/after: pair each changed state's new capture with its base-commit capture at the same 1600×1000 night-theme state, list both in the manifest and embed both in the PR body as openable URLs (`state | before | after`); stills required, video optional.

### 4. Large-refactor orchestration
- Dependency order: foundation lanes first (shared math, chart base, matrix primitives), then consumer lanes, then tests/evidence/docs. Do not let consumers invent their own primitives.
- One owner per file set; list new files explicitly. Docs and rules are a separate lane.
- **Concurrency is a MAXIMUM of 10 active subagents per task.** At each lane transition, the main agent assesses the remaining disjoint work and decides whether backfill is useful or whether lanes should drain. The main agent may state that assessment and proceed with useful backfill within the cap without asking a confirmation question; the user can redirect at any time. One owner per file still applies. Use genuine disjoint work slices; read-only research/audit/verification lanes may be used within the cap. Never manufacture lanes or exceed 10 active subagents, and never overlap ownership. Any backfill uses remaining disjoint work, replaces finished/interrupted lanes, and stays at or below 10.
- Reserve one integration lane for cross-file wiring (API type → UI prop → tests). Product defects go back to the owning lane; the main agent merges and verifies, and is the sole git actor.
- Remove agent artifacts (`*.log`, `tsc-*.txt`, `run-*.txt`) from the repo root before the first commit.
- Do not commit lane-by-lane before A+ on UI work; one coherent commit/PR after the integrated gates and regrade.

### 5. Fast path (same gates, fewer passes)

Use this when several lanes feed one PR. It compresses passes, never gates.

1. **One full suite, at the end.** Scoped tests run per lane while agents work; no full suite
   between waves. On a <16 GB host use one worker. The final full suite (or CI equivalent) is
   non-negotiable.
2. **Visual freeze before capture.** No capture until every UI lane reports `VISUAL FREEZE`;
   capture the final set once. A blocker fix recaptures only the affected states via
   `--only <state>`, never the whole set.
3. **Mechanical checks before the verifier.** Run the automated visual invariants owned by
   `UI_RULES.md` §7.2; the verifier sees only a set that already passes.
4. **Canonical fixtures, sliced by lookback.** One longest-window fixture per feature, sliced to
   3Y/5Y/10Y; slice coherence is asserted per
   [`TEST_RULES.md` §2](./TEST_RULES.md#test-process-rules-fast-path).
5. **One owner per shared file.** Pre-assign shared files and list `OWN` / `DO NOT TOUCH` in
   every brief; ownership and integration lanes are defined in
   [`SUBAGENT_RULES.md` §3](./SUBAGENT_RULES.md#fast-path-dispatch-contract).
6. **Serialize heavy work.** One build, one preview, one capture. Stop dev/preview before the
   full suite; never run Vitest + Playwright + preview together on one host.
7. **Fast runbook.** Relative budgets, not task logs.

| Phase | Gate | Owner · budget |
|---|---|---|
| Scope | Shared files assigned; `OWN` / `DO NOT TOUCH` | Main · ~5% |
| Lanes | Dependency-ordered; scoped tests green per lane | Lane owners · ~40% |
| Integration | Typecheck + targeted tests + build | Integration lane · ~20% |
| Full verification | One full suite + feature E2E | Main · ~20% |
| Visual gate | Freeze → capture → mechanical checks → independent verifier | Implementer + verifier · ~10% |
| Ship | Blockers fixed, changed states recaptured, regrade, commit/push/PR, evidence URL check | Main · ~5% |

8. **Do not cut:** final full suite or CI equivalent, independent verifier, 1600×1000 captures for changed states (390 legacy/optional), unconditional filesystem guards, A+ gate.
9. **Quality-preserving time optimization.** When a gate is slow, optimize the process first —
   batch or automate the check, reuse the last valid result, run it selectively, or move it to
   CI. Measure where the wall time actually goes; prefer incremental deterministic checks over
   repeated full passes. Never remove or weaken a gate for speed; rule 8 is not tradeable.
10. **Process-lag decisions (verified 2026-12-09).** If the process itself is the bottleneck —
    ready groups queued behind serial PR → CI → fix → merge cycles, or the same gate remedy
    (tier marks, evidence-audit manifest refresh, OpenAPI regen) repeating per PR — do not just
    endure it: name the bottleneck, choose the fastest gate-preserving optimisation, and apply
    it. Verified levers: pre-apply repetitive gate fixes before the first CI watch (tier marks
    on touched suites; `audit:evidence --fix` in a clean worktree on the PR branch; regenerate
    OpenAPI once for the combined tree); overlap CI by creating ready PR branches without
    waiting for each previous merge when files are disjoint; and, with explicit user approval,
    bundle ready groups into one PR (body must say bundle; superseded PRs close only after the
    bundle merges as their merged equivalent). Record the measured saving (cycles/time avoided)
    in the PR body or report. Never skip or weaken a gate (rule 8); if no gate-preserving
    speedup exists, say so with the measured bottleneck instead of silently lagging.
11. **`plan.md` hygiene.** The repo-root `plan.md` is a living current+next doc, never an
    archive: when an item merges, delete it from the plan the same day and rewrite the
    Current section (where things stand, what's in flight, running-app state) plus the Next
    queue. History belongs in git log / PRs / changelog, not in `plan.md`.

Capture mechanics and manifest/URL checks: [`docs/SCREENSHOT_EVIDENCE.md`](./docs/SCREENSHOT_EVIDENCE.md). Gate roles, rubric and verdict: [`UI_RULES.md` §7](./UI_RULES.md#7-visual-review-gate-independent-verifier--approver).

## Mutation Testing
- See [MUTATION_TESTING.md](./MUTATION_TESTING.md) for advanced testing guide

## Agent Fleet / Subagent Routing
- **Session default model:** Subagents use the **SESSION DEFAULT MODEL** unless the user explicitly approves another model; do not mix or substitute models. Where the harness supports explicit selection, select the session default; where it only supports inheritance, omitting an override is correct.
- **Concurrency is a MAXIMUM of 10 active subagents per task.** At each lane transition, the main agent assesses the remaining disjoint work and decides whether backfill is useful or whether lanes should drain. The main agent may state that assessment and proceed with useful backfill within the cap without asking a confirmation question; the user can redirect at any time. One owner per file still applies. Use genuine disjoint work slices; read-only research/audit/verification lanes may be used within the cap. Never manufacture lanes or exceed 10 active subagents, and never overlap ownership. Any backfill uses remaining disjoint work, replaces finished/interrupted lanes, and stays at or below 10.
- **Prefer reusing an existing owner session over spawning a new one:** send the defect back to the subagent that owns those files (a follow-up keeps its context and file history). Spawn a new session only when a genuinely new file set needs an owner, the previous session is unusable (closed or unavailable), or its work is done and independent verification needs a fresh reader. The canonical dispatch contract is `SUBAGENT_RULES.md §9`.
- **Poor mode (user-triggered).** When the user says **"we poor"**, do not read/open/create/capture images or screenshots and do not call image tools. Verify programmatically only; state that the visual A+ gate is uncertified until the user changes it.
- **Always dispatch subagents in the background by default** (`background: true`). Do not wait on a foreground subagent unless the user explicitly asks for a blocking result. Keep working on non-overlapping integration/tests; merge when each lane reports.
- If the session default model is unavailable or returns `Free usage limit reached`, report it and retry later or escalate that one agent, stating why; do not substitute another model without explicit user approval.
- Correctness-critical work still uses the session default model; any different model requires explicit user approval.
- Long-running loop protocol (waves, ledger, gates, **fill-honesty audit**) lives in the **`non-stop`** skill.

### Continuous improvement loop (MANDATORY for graded goals)

Use this for any task with a measurable gate — the A+ design system, coverage, performance,
accessibility, a migration, or “keep improving until X”. Do not run a one-shot edit and call it
finished because time is up or CI is green on one lane. The loop runs until the gate is met.

1. **Write the gate before touching code.** A durable scorecard names every dimension, its target,
   the evidence that proves it, and the current measured value. For the design system that is
   [`docs/DESIGN_SYSTEM_A_PLUS_GATE.md`](./docs/DESIGN_SYSTEM_A_PLUS_GATE.md); for another domain,
   create the equivalent tracked doc. Ephemeral task breakdowns may stay in an untracked `plan.md`,
   but findings, measurements and decisions belong in the tracked doc so a context loss does not
   erase the work.
2. **Keep a live lane list.** At the start of every turn, read the ledger and state the list:
   `DONE / RUNNING / BLOCKED` per lane, with the exact files or metric owned. Never re-dispatch a
   lane that is already running, and never let two lanes own the same file set.
3. **Dispatch several lanes in parallel.** One agent, one file set, one measurable outcome. **Concurrency is a MAXIMUM of 10 active subagents per task.** At each lane transition, the main agent assesses the remaining disjoint work and decides whether backfill is useful or whether lanes should drain. The main agent may state that assessment and proceed with useful backfill within the cap without asking a confirmation question; the user can redirect at any time. One owner per file still applies. Use genuine disjoint work slices; read-only research/audit/verification lanes may be used within the cap. Never manufacture lanes or exceed 10 active subagents, and never overlap ownership. Any backfill uses remaining disjoint work, replaces finished/interrupted lanes, and stays at or below 10. Subagents use the **SESSION DEFAULT MODEL** unless the user explicitly approves another model; do not mix or substitute models. Where the harness supports explicit selection, select the session default; where it only supports inheritance, omitting an override is correct. Give
   each a self-contained brief with the token/API contract,
   the target mapping, verification commands and a required before/after count. The main agent keeps
   working on non-overlapping review, gates or evidence in windows scheduled around lane reports and the active pool.
4. **Integrate small, verify by lane.** Review each report, run its targeted tests/typecheck/lint,
   then commit that lane on its own. Do not accumulate a 2,000-line unverified branch. A lane report
   without exact test counts is rejected.
5. **Report progress every time — not just at the end.** Every status update to the user includes:
   the gate and the **last independently certified score**; the **current measured value** (not an
   opinion); the lane list; the concrete next gate; and any blocker. Use the honest form
   “8.0 certified / 9.0 required” rather than a self-awarded A+.
6. **Schedule integrated verification around the active pool.** Use planned verification windows as lanes report rather than requiring a permanently quiet pool. Then: typecheck, lint, affected tests, the
   browser/a11y/visual evidence, and a fresh screenshot read-back at 1600×1000 (390 legacy/optional) for UI work. A
   passing unit test is not visual evidence.
7. **Use one independent verifier, not the implementers.** The verifier scores the gate from source,
   tests, catalog and screenshots; the main agent records the verdict as approver. Self-scoring does
   not count. Do not average multiple raters and do not target A++ — only A+ ships.
8. **If any dimension is below target, or any P0/P1 remains, launch the next wave.** Fix the actual
   gap, re-run the gates, re-rate. Never lower a target, add an allowlist, delete a failing test,
   hide text/overflow, or mark “accepted debt” to clear the gate.
9. **Definition of done is evidence, not effort.** Done means: every in-scope dimension at or above
   target, zero P0/P1, integrated gates green, evidence recaptured at the final HEAD, and independent
   raters agree. Until then the task stays open, even past a requested deadline.

### Subagent contract (enforced by the main agent)
- **One agent, one file set.** Every prompt lists the exact files the agent owns; it must not edit anything else. Parallel agents share one worktree, so overlapping scopes corrupt each other. Test-only agents may create test files but must not edit sources.
- **Read-only git.** Subagents never run `add`, `commit`, `checkout`, `switch`, `stash`, `reset`, `clean`, `rebase`, `merge` or `push`. The main agent is the only git actor.
- **No builds, no servers.** Agents run only their targeted tests (`npx vitest run <file>`, `.venv/bin/python -m pytest <file> -q`). `bun run build`, `./start.sh`, dev servers and browser/devtools sessions belong to the main agent.
- **Protected paths.** Never edit `db/alphashri.db`, `.github/workflows/test.yml`, or unrelated files already dirty in the worktree.
- **Return contract.** Report changes, files touched, the exact test command with pass/fail counts, and anything not done. A report without test counts is rejected.
- **Review gate.** The main agent reviews each diff and reopens the owning subagent for product gaps. Reserve one integration lane for cross-file wiring (API type → UI prop → tests); cross-file stitching is not a product fix. Main runs the integrated suite + `oxlint` + `bun run build` + the UI guards before committing. Agents never commit.
- **Session default model:** owned by `SUBAGENT_RULES.md §9` — use the session default for every subagent unless the user explicitly approves another model; do not mix or substitute models.

### CPU budget — check before heavy tests (MANDATORY)
Vitest spawns a worker per file and a worker pool can saturate the box; a stranded worker once held **8.4 GB** and pushed an 8-core machine to **3% idle / load 72**, which silently turns every other gate into a timeout.

- **Before** running a full suite, `bun run test`, Playwright, or anything that fans out: check `cat /proc/loadavg` and `top -bn1 | grep "^%Cpu"`.
- **Required floor: ≥30% idle** (or load average below core count). If it is lower, **wait** — sleep in short increments (10–20 s) up to a minute — and re-check before starting. Report the number you waited for.
- Prefer targeted runs (`npx vitest run <file>`, `-p no:xdist`) over full sweeps; that is the cheap way to stay under the budget.
- **After** any cancelled or failed test run, confirm nothing was orphaned: `pgrep -af "vitest|pytest|playwright"`. A cancelled lane's worker keeps consuming CPU and memory and will corrupt the next run's timing.
- Never run two full suites concurrently (across lanes too), and never run Playwright at `--workers` above what idle CPU can absorb.

### Subagent wait policy (MANDATORY)
- Never `sleep`, poll, or repeatedly inspect a running subagent's files/processes. It reports automatically when it finishes.
- While an agent runs, do independent work. If nothing is independent, end the turn.
- A backgrounded shell is not a reason to poll either; wait for its completion notification.

### Browser / screenshot policy (MANDATORY)
- **Prefer programmatic verification; Chromium/browser runs are rare.** Default to targeted Vitest/jsdom/happy-dom tests, API/curl probes, typecheck, lint and build. Launch headless Chromium/Playwright only when a real-browser layout/render behaviour cannot be proven programmatically — this does not weaken the visual A+ gate when that gate is required.
- Never resize or emulate the user's live browser/page (`resize_page`, `emulate` viewport). Leave their viewport exactly as-is.
- **Local (non-Codespaces) manual captures and visual verification use the chrome-devtools MCP — not Playwright.** Playwright locally is only for the E2E suites themselves (CI/local test execution), never ad-hoc screenshot/verification sessions.
- DevTools work happens on agent-created NEW pages; never resize/emulate/navigate-away the user's live tab/page. Viewport emulation (incl. evidence sizes) applies only to the agent's own new page; close agent pages when done.
- **Never `bringToFront` (chrome-devtools `select_page` with `bringToFront: true`) — not on agent pages either.** Agent pages stay background; the user switches tabs themselves. (New pages: `background: true`; never focus-steal.)
- **Codespaces unchanged:** Playwright's isolated browser + `/workspaces/test-rag/.agent-artifacts/<task>/` rules still apply there.

### Comment policy
- Comments explain **why**, never **what**. No narration (`// set the value`), no docstrings that restate the signature, no changelog comments.
- Keep a comment only where the code is surprising: a non-obvious constraint, a workaround, an ordering/protocol requirement.
- Prefer a clear name over a comment. In tests, one short line above a non-obvious fixture is enough — do not annotate every assertion.

## Committing (SMALL COMMITS ALWAYS)
**Rule: Commit small, commit often — on a feature branch. Pushing a feature branch is fine; pushing `develop`/`main` is forbidden.**

- **Branch first:** on `develop`, `git switch -c <type>/<name>` before committing. Never commit then push `develop`.
- **UI gate first:** no commit or push for a UI change until the independent verifier records **A+** (`UI_RULES.md` §7.6). WIP commits do not bypass this.
- **Size:** One logical change per commit, max ~80-120 lines / one `src/ui/*` group / one component family.
- **Frequency:** After each green checkpoint (`bun run build` + `bun run lint` pass, or `bun run test` + `bun run typecheck` pass for UI). Do not accumulate >30 min or >100 lines without a commit.
- **Format:** Conventional `type: scope` — `feat`, `fix`, `refactor`, `chore`. No `Co-authored-by` line unless user asks.
- **Push policy:** `git push -u origin <feature-branch>` is allowed. Pushing `develop`/`main` requires explicit user approval and is normally a PR merge (`gh pr create --base develop`).
- **Checkpoint type:** Use `wip:` prefix if not yet green: `wip: tailwind scaffold — Box/Stack`.
- **Safety net:** Before any `reset`/`clean`, `git stash push -m "pre-<task>"` or commit — never lose working tree.
- Lint + build must pass: `bun run lint && bun run build`

## DB Backups (local SQLite)
- `scripts/backup_db.py` writes **consistent** snapshots (SQLite online backup API, safe while bots/API write) to `backups/db/alphashri_<YYYYmmdd_HHMMSS>.db`, then prunes copies older than the retention window.
- **Automatic**: `db_backup_task()` in the API lifespan creates one backup per calendar day (`skip_if_today`), then re-checks every `DB_BACKUP_INTERVAL_SEC` (default 6h). Started by `./start.sh`.
- **Manual**: `python scripts/backup_db.py` (also `--retention-days 3`, `--backup-dir /path`, `--skip-if-today`, `--quiet`).
- Env: `DB_BACKUP_ENABLED=0` to disable, `DB_BACKUP_DIR` (default `backups/db`), `DB_BACKUP_RETENTION_DAYS` (default 7), `DB_BACKUP_INTERVAL_SEC` (default 21600).
- `backups/` is gitignored. Skipped automatically when `DATABASE_URL` is not `sqlite://` (e.g. Postgres) and in `CI_MODE`.

## DB Migrations (Alembic)
- Location: `db/migrations/versions/`
- Chain: `e5f6a7b8c9d0` → `f6a7b8c9d0e1` (add notes) → `g7b8c9d0e1f2` (add peak/low price) → `2026_04_16_add_reason_to_trades` → `2026_04_20_snapshot_to_db` (BotRuntimeState, StrategyRuntimeState, Position new columns)
- **Validation**: `python scripts/validate_migrations.py` — CI runs this automatically on PRs touching `db/migrations/**`
- **Rule**: `down_revision` must be the actual revision ID (e.g., `'h8b9c0d1e2f3'`), never the filename
- **How to find parent revision**: Look at the parent migration file's `revision = '...'` variable, not its filename
- Trade model columns: `notes` (String 500), `reason` (String 500), `peak_price` (Float), `low_price` (Float), `bot_id` (Integer FK)
- `Trade.to_dict()` includes all columns including `bot_id`, `peak_price`, `low_price`
- Position model has NO `peak_price`/`low_price` — restore defaults to `entry_price`. Position HAS `strategy_type`, `peak_price`, `low_price`, `metadata_json` columns (added in snapshot-to-DB migration).

## Changelog (MANDATORY)

- **One file per day:** `changelog/YYYY-MM-DD.md` (newest first in `changelog/README.md`). There is no monolithic root changelog.
- Every completed task or PR appends to **today's** file under `Added`, `Changed`, `Fixed`, `Removed`, `Data / Ops`.
- Mention user-facing behavior, data/recorder changes, migrations and deliberate non-changes; do not duplicate the full commit message.
- Update it before the final response or commit. A task is not complete until the day’s changelog and `reports/index.html` are both current.
- If a change is intentionally not recorded (e.g. private scratch), say why in the entry.

## Reports Index (MANDATORY)

- **`reports/index.html` is the single entry point.** Whenever a report HTML is added, renamed or removed under `reports/**`, regenerate it:
  ```bash
  .venv/bin/python scripts/market/reports_index.py
  .venv/bin/python scripts/market/reports_index.py --check
  ```
- **Never hand-edit `reports/index.html`.** The scanner owns titles, groups, source windows and links; extend its registry in `scripts/market/reports_index.py` if a new report needs custom metadata.
- A new report is not done until the index `--check` passes, every link resolves, and the index renders at 1600×1000 with no overflow (390 legacy/optional).
- If a report must stay out of the index, add an explicit exclusion in the scanner and say why; do not silently leave a dead/orphan HTML.
- **Never delete report artifacts** — overwrite in place; the user removes their own reports.

## Stock EDA Reports (research skill)

- Reusable procedure for producing a volume / big-player / fundamentals EDA report for any NSE ticker:
  **`.prime/agent/skills/stock-eda-report/`** (Prime Agent skill `stock-eda-report`).
- One-shot generator (run from repo root, project venv):
  ```bash
  .venv/bin/python .prime/agent/skills/stock-eda-report/scripts/generate_stock_eda_report.py --symbol NETWEB
  ```
  Or reuse cached CSVs with `--daily-csv` / `--minute-csv`. Output → `reports/<SYMBOL>_EDA/`
  (self-contained HTML + Markdown + figures + CSVs).
- Reference thresholds & formulas: `.prime/agent/skills/stock-eda-report/references/analyses-and-thresholds.md`.
- Data sources: Upstox V3 candles (`market_data.market_data.fetch_candles`) + `yfinance` (`TICKER.NS`
  for earnings, results, ownership, analyst). A worked example exists at `reports/NETWEB_EDA/`.

## Earnings History & Event Playbook (research skill)

- Reusable earnings-reaction study + pre-results plan for any NSE ticker:
  **`.prime/agent/skills/earnings-history/`** (Prime Agent skill `earnings-history`).
- One-shot generator (run from repo root, project venv):
  ```bash
  .venv/bin/python .prime/agent/skills/earnings-history/scripts/earnings_history.py \
    --symbol MANKIND --next-date 2026-10-26
  ```
  Output → `reports/earnings/<SYMBOL>/` (`_earnings_history.md`, `_earnings_events.csv`, `.json`).
- Computes: EPS surprise vs **T+1** move, beat rate, **beat-and-fade rate**, gap vs intraday fade,
  pre-20d run-up, T+5/T+10 drift, expected move (last 8 events + ATR), SMAs/RSI/MACD/ADX, ±1×/±2× levels.
- Preparation procedure: `references/earnings-play-checklist.md` (10 steps, quality-of-earnings checks,
  scenario table, execution rules). Worked example: `references/mankind-q2fy27-playbook.md`.
- Always pass `--next-date` from the **BSE/NSE board-meeting filing** — vendor dates drift
  (yfinance said 29 Oct for Mankind Q2 FY27; the filing says 26 Oct).
- Tests: `.venv/bin/python -m pytest .prime/agent/skills/earnings-history/tests -q`.

## Failure modes (read before debugging "wrong data")

- Never let a failure surface as `None`/`0`/empty — blanket-`except` and silently-`None` fields hide it. Log with context, keep it observable; a `None` field is a failure, not a cue to fall back.
- Avoid confusing an empty result with a failed one: a job where every unit failed is `failed`, never `completed`, and a gate must not reuse "0 results" as success.
- Measure cache staleness in sessions, not calendar days.
- Never trust a type annotation for a payload shape — verify against the live response.
- Verify a suspected upstream failure against the raw source before concluding "no data".
- A green suite proves the code, not the screen: render data-driven screens and look.

## Timezone / date helpers

- Reuse these; do not fork (several competing copies exist).
- Backend: `config.IST` (only constant); `frame_last_date()` (IST session date of a frame's last bar), `fmt_date()` (IST display date).
- Frontend: `TZ_IST`, `sessionDateKey()`, `istChartTime` (Intl, explicit `timeZone`), `istClock`.
- **One user-facing gate:** `isMarketOpenNow()` (`src/state/holidays.ts`) — IST 09:15–15:30 session *plus* the exchange holiday calendar. Every user-facing open/closed badge, poll and gate uses it; `isMarketClosedToday()` answers only "is today a holiday".
- `isMarketOpenIst()` (`src/utils/marketClock.ts`) is a **session-clock primitive**, not a trading gate: weekday + IST window only, no holiday calendar. Keep it for pure session/derivatives window maths (`isDerivativesOpenIst`, `isUsMarketOpen`); never wire it into a user-facing gate.
- Backend canonical gate: `trading.utils.is_market_open()` (weekends + exchange holidays + 09:15–15:30 IST). `api_server_fastapi._is_market_hours()` and app-adjacent scripts such as `scripts/daily/daily_runner.py` delegate to it instead of restating the window.
- `india_board/**` is a **separate product** with its own market-open helpers — leave it out of this single-source rule.
- **Human-readable date-times (MANDATORY):** all user-facing date-times in reports, HTML, charts, evidence manifests and summaries must be human-readable with an explicit zone, e.g. `29 Dec 2026, 10:11 AM IST / 28 Dec 2026, 11:41 PM ET`. Never show raw `2026-12-29 10:11 IST` or bare ISO timestamps (`2026-12-29T10:11:00`) in user-facing text; chart axis ticks also use short human-readable labels (`Dec 29, 4:07 PM IST`). Keep ISO only in machine-readable JSON/API fields and logs.

## Backend ↔ frontend vocabulary parity (MANDATORY)

When a backend `Literal` mirrors a frontend registry (`colorBy`, universes, views), a frontend widening silently breaks writes — add a parity test that parses the TS source and asserts the backend accepts every frontend id. Extend the existing pattern in `tests/api/test_user_configs.py`; don't hand-maintain a second list. Keep legacy ids accepted on write (old saved rows) and normalise on read.

## When the running process is stale

`start.sh` runs without `--reload`. After editing `api/**`, run `./start.sh restart` before testing or debugging — the source can be correct while the server runs old code. Confirm with a real request, not by reading the file. Symptom: an error lists values that no longer exist in the source.

## Schedule gates around the active pool

Schedule test/typecheck/E2E gates in planned verification windows around the active pool rather than requiring a permanently quiet pool; re-run affected checks before believing a red result if files changed during the run. A failure that passes in isolation, or whose count changes between runs, may indicate a concurrent edit — verify before fixing.

## Release PRs and red-CI recovery (MANDATORY lessons)

Use this when fixing CI on an open PR or merging a release:

- **Check every open PR and its base first.** A `develop → main` release PR runs the full E2E suite; do not confuse it with green PR-to-`develop` smoke checks.
- **Merge small, independent fixes first and the large design wave last.** Between merges, re-query `mergeable`/`mergeStateStatus`; GitHub recomputes after every base merge.
- **A feature branch that conflicts with `develop` must be updated.** Merge `origin/develop` into the feature branch, keep both changelog sections, rerun typecheck/lint + the affected suites, wait for fresh checks, then merge.
- **`gh pr checks` output can hide failures.** Always summarize by state (`... | awk -F'\t' '{print $2}' | sort | uniq -c`) and inspect every non-pass line. `E2E Full` is intentionally skipped on PRs to `develop`; it is mandatory on PRs to `main`.
- **Never trust a local `vite preview` after source edits.** Rebuild, start/restart preview, and wait until `curl 127.0.0.1:5173` returns 200. A stale `dist` makes axe/e2e pass locally while CI fails. Do not put `pkill …` and `bun run preview` in one background shell — the new server can be killed by the same command.
- **App-route axe failures are usually real semantics.** Scrollable regions need `role`, `aria-label` and `tabIndex=0`; do not put `aria-label` on a span wrapping an icon button; pass a native `<button>` (not a component wrapper) to `MenuTarget` so the trigger is not a button nested inside a fallback button.
- **Full frontend runner memory:** 4 forks × 8 GB exceeds a 16 GB runner. Keep `maxWorkers: 2` in `vitest.config.ts`; split mega test files (one heavy render per file if necessary) instead of raising `maxDiff`/ignoring worker errors.
- **Visual baselines must not depend on host fonts.** Bundle the WOFF2 faces used by a dense typography specimen (or use fixed-size specimens); regenerate only the affected baselines. Never raise `maxDiffPixels` to hide font drift.
- **E2E mocks must mirror the request.** A static preview fixture with two legs made the replay page correctly re-fetch a one-leg structure and fail a “zero extra requests” assertion. Build preview/echo mocks from the request body, not a fixed sample.
- **Intentional design changes require stale-test updates.** The 12px floor changed old `11px` assertions and the A++ hero hides stat cells behind `MORE STATS`; update the assertion to the new contract, never lower the floor or re-open the old UI just to satisfy a stale test.
- **Definition of green is the head SHA.** Confirm every required check passes on the current PR head after the last commit; then merge. After merging #266/#267/#269 etc., sync local `develop`, verify the merge commits, and confirm no open PRs remain.
- **Report the final order and merge commits** (`#266` → `#267` → `#268`, then any CI-recovery PR), plus the exact checks. Do not call a release green from a local run.

## Market levels (LevelBook)

- Additive single-source contract for trading levels lives in `market_levels/`; see [docs/LEVELS_ARCHITECTURE.md](./docs/LEVELS_ARCHITECTURE.md) before touching it.
- Detectors are one file per source with a `DetectorSpec` + pure `detect(ctx)` that only wraps upstream math (`compute_sr_zones`, `calculate_pivot_points`, `api.options_levels.build_levels`). No I/O, no clock, no network, no DB, no second formula.
- There is one `market_levels/registry.py` and one `market_levels/service.py`: detectors only register and return levels; they never fetch data or fuse. Registration and orchestration/fusion have no second implementation.
- Fusion (`fuse_levels`) is backend-only: no cross-source merge, provenance/evidence preserved, sides filled from spot, deterministic source → strength → distance → id rank. Do not re-fuse in the UI.
- Phase 1 is read-only: existing chart/report/API outputs are unchanged. Parity + integration tests pin every raw field; `scripts/perf/bench_levels.py` is the deterministic perf check.

## Known Issues / Deferred
- **Replay system name→ID migration** (Phase 3) — deferred, known limitation
- **Portfolio summary compact redesign** — mentioned but not started
- **52W daily data caching** — fetches 400 days per chart request with no caching
- **52W range batch progress in admin UI**: Scheduled compute was removed — the admin route is the only local orchestrator; an on-demand Full refresh refreshes the full NSE_EQ universe (~5-15 min at 3 workers × 0.35s delay), so the progress bar is visible during that window. Use the admin panel's "Clear cache + DB" then "Run batch" with Full refresh to trigger it; release freshness otherwise comes from the automatic watcher.
- **`_filter_to_date_or_recent` timezone bug** — see [PRODUCTION.md](./PRODUCTION.md) (known production issue)
- **TypeScript is clean.** `bun run typecheck` (TypeScript 7 native) reports **0 errors**; `bun run typecheck:ratchet` also reports 0. CI gates both. Do not reintroduce the old bare `npx tsc --noEmit | grep -c` check (it measured help output). Type-aware lint is report-only: `bun run lint:types` (138 warnings at the 2026-11-22 baseline, not a PR gate).
- **Index Report chart focus (LEVEL 1/2)** — specified in [docs/INDEX_REPORT_REDESIGN.md](./docs/INDEX_REPORT_REDESIGN.md) but not built. The walls card is now 5-column and 216px (was 475px single-column), so the chart is visible; the drawer and focus mode are still pending.
