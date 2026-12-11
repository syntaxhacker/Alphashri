# Current

- **Palette MVP lives in Storybook only** (uncommitted working-tree state as of 2026-12-10).
  `src/ui/palette.ts` carries vendored Radix dark scales + `MVP_PALETTES` — **Purple Mono is
  now the only selectable family** (the other 15 variants were removed from the picker,
  toolbar switch and All Palettes story on 2026-12-10; their scale tuples remain in
  `palette.ts` pending the cleanup in step 6 below).
  `src/stories/design-system/PaletteMvp.stories.tsx` shows it with a chip picker;
  `.storybook/preview.ts` has a global "Palette MVP" toolbar switch applying it at `:root`
  to every story. **Live app tokens are unchanged** (still amber-on-black).
  Submitted as PR #629 (Storybook-only); promotion remains the future task below.
- Storybook static server may still be running on port 6106 (`storybook-static/`, gitignored).
  Screenshots from the MVP session: `/workspaces/test-rag/.agent-artifacts/palette-mvp/`.
- Warning: this tree was reset externally once already (2026-12-10 evening) and wiped the
  uncommitted MVP sources. Checkpoint/commit before building on them again.

# Next — Finalize Purple Mono only (deferred)

Goal: promote **Purple Mono** into the live palette and discard every other variant.
No green/red/amber semantics: violet = accent + positive, mauve-grey = negative
(meaning carried by `−` sign), white = primary action, amber removed entirely.

## Target values (from `mvpPaletteFields`/`mvpPaletteCssVars` for purplemono)

Anchors (`palette.ts` + mirror in `tailwind.css @theme`, guarded by
`theme-single-source.test.ts`):

| Token | Value |
|---|---|
| BG / SURFACE / SURFACE_ALT | `#121113` / `#1A191B` / `#232225` (mauve 1/2/3) |
| BORDER | `#3B393E` (mauve 6) |
| TEXT / TEXT_MUTED | `#EEEEF0` / `#B5B2BC` (mauve 12/11) |
| PRIMARY (accent) | `#BAA7FF` (violet 11) |
| POSITIVE | `#BAA7FF` (violet 11 via `textOn` — step 10 fails at 3.98:1) |
| NEGATIVE | `#B5B2BC` (mauve 11 via `textOn`) |
| WARNING / INFO | `#BAA7FF` (violet 11 — mono by design) |

Component tier (port `mvpPaletteCssVars(purplemono)` into the `:root` tier in
`tailwind.css`): button primary = white `#EEEFF0` + dark ink; positive/warning/info
tones = violet step 9 solid / step 3 tint / step 4 hover / step 7 border / step 11 text;
negative/muted tones = mauve equivalents (solid step 9/10, tint step 3, text step 11);
badge mains = step 9 (primary badge = white); alert mains = step 11, wash = step 3,
border = step 7. State/border rgba lines derive via `alpha()` from the new anchors —
update the literals to match (`rgba(186, 167, 255, …)` family).

## Steps

1. Checkpoint first: feature branch (`feat/palette-purple-mono`) from latest `develop`;
   commit or stash the current MVP state so another tree reset cannot erase it.
2. Swap the anchors above in `palette.ts`; mirror every value in `tailwind.css @theme`
   (borders must match `alpha()` derivations exactly). Leave the light-theme block
   unchanged (night-only standing rule; guard only requires values differ from dark).
3. Port the component tier per the table above, including badge text hexes
   (move them into `palette.ts` as badge-text anchors — they currently live only
   in `tailwind.css`, a second source of truth).
4. Align viz anchors: `VIZ_BG/PANEL/TEXT/MUTED/GRID` → mauve steps,
   `VIZ_UP` → violet 9 `#6E56CF`, `VIZ_DOWN` → mauve 10 `#7C7A85`
   (`VIZ_SCALE_PNL` re-derives automatically). Fix the report chart's white candles:
   audit `TradingViewChart.tsx` (`c.bull`), `PatternTradingViewChart.tsx` (`bull`),
   `NtChart.tsx`/`ReplayChartHost.tsx` (`NT_CANDLE_BULL/BEAR` in `palette.ts`) and point
   them at the positive/negative tokens. Categorical/orderflow/sector/agri data palettes
   stay unchanged unless explicitly decided otherwise.
5. Per-tone ink fix (known gap): filled deep-violet/grey buttons/badges use the single
   dark `--ui-button-solid-ink` at ~3.5:1. Introduce per-tone on-solid tokens
   (white ink on violet-9/mauve-9 fills) as part of the tier port.
6. Remove the experiment: delete `PaletteMvp.stories.tsx`, revert `.storybook/preview.ts`
   global switch, and delete the `RADIX_*` scales / `MVP_PALETTES` / `mvpPalette*`
   namespaces from `palette.ts` (keep only if a consumer remains — run `knip`).
   Existing Foundations/Inputs stories then show the live theme directly.
7. Update stale test expectations pinning old hexes (grep `D9902A`, `217, 144, 42`,
   `#2FA36B`, `#E5606A`, `#13161C` in tests — e.g. `PatternSymbolMatrix.test.tsx`).
   Intentional design change: update assertions to the new contract, never lower guards.

## Verification (all required before commit, per AGENTS.md / UI_RULES.md §7)

- Unconditional guards: `theme-single-source`, `design-scale`, `style-keys`,
  `numeric-typography`, `ui-guard`, `table-structure`, `no-props-destructure`, `contrast`
  (every new text pair ≥4.5:1, graphics ≥3:1 — adjust lightness, not hue).
- `bun run typecheck`, `bun run lint`, `bun run build` + bundle-size diff
  (`perf/bundle-sizes.json` — token swap must be size-neutral, no perf decrement).
- `bun run build-storybook` + catalog guard; regenerate the 6 visual baselines
  (`bun run visual:update`) since colours change everywhere.
- App screenshots at 1600×1000 (home / report / screener / patterns, loaded/empty/error),
  read back by eye; independent verifier records A+ before any commit/push/PR.
- PR to `develop` via feature branch; never commit directly to `develop`/`main`.
