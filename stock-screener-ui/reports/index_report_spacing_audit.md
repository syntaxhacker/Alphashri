# Index Report — Spacing / Density Audit (desktop, 1704px)

**Scope:** `src/pages/report/NiftyReportPanel.tsx` and its compact children (WALLS card, flow windows, decision strip, toolbar, desk dock).
**Out of scope:** `LevelsInPlay.tsx` — the reported `LEVELS` panel (`gridTemplateColumns: "54px minmax(0,1fr) minmax(0,1fr) 52px"`, CE/PE groups stretched across two `1fr` tracks with the slack swallowed inside each group) is being fixed by another agent. Listed here only for cross-reference. Nothing in this audit edits that file.
**Constraints honoured:** no files edited, no git, no restart, no rebuild. Estimates are from code reading at 1704px assuming the DESK layout (`isDesk`) and a full-width `main` (`AppLayout` gives `p: 0`).
**Verdict up front:** the page is *not* globally airy — outer gap is 2px (`gap: 0.25`, NiftyReportPanel.tsx:3522), panel padding is 4px (`p: 0.5`, :3523), panel headers are 22px (:3560), table cells are 23px (:3592). The waste is concentrated in a few full-width rows whose children are content-width but whose containers stretch, plus one hard contradiction between a layout comment and the code.

---

## Do this first

1. **S1 — Decision strip dead band** (`NiftyReportPanel.tsx:179-190, 210-222, 4141-4146, 4254-4261`). Let the decision cells grow (`flex: "1 1 0"`) or drop `marginLeft: "auto"` in favour of distribution. Biggest free win (~400-700px of dead air at 1704px), zero height cost, low risk.
2. **S2 — DESK chart/chain rail is 200px wider than the panel's own comment allows** (`NiftyReportPanel.tsx:4536-4543`). Code gives DESK `minmax(0, 620px)` while the comment 5 lines above says "its rail only needs ~420px". Switch the DESK track to `minmax(0, 420px)` (or tie it to `sideTab === "heatmap"`). Reclaims ~200px for the chart, and makes the hardcoded sticky-strike offset (`OI_STRIKE_STICKY_LEFT_COMPACT = 152px`, :753) exactly right again.
3. **S4 — WALLS card `1fr 1fr` CALL/PUT tracks + unbounded strike column** (`NiftyWallsCard.tsx:72, 450-453`). Same anti-pattern family as the LEVELS bug: the flexible tracks absorb hundreds of px per table, pushing the DIST column far from the strike. Cap the strike track / table width.
4. Then re-screenshot at 1704px (empty/loading/full states) and tick the wiring: nobody should touch the LEVELS panel — it's owned by the other agent.

Everything else is either intentional breathing room or a cosmetic judgement call.

---

## Severity-ranked findings

### S1 — Decision strip: ~40% of the row is void at 1704px (HIGH)
**Where:** `NiftyReportPanel.tsx`
- `DECISION_CELL_SX` — `minWidth: { xs: 92, md: 96 }`, no `flexGrow` (:179-190)
- `CONTEXT_CELL_SX` — `minWidth: 64`, no `flexGrow` (:210-222)
- `<Box data-testid="nifty-decision-stats" sx={{ display: "flex", flexWrap: "wrap", flex: "1 1 auto", minWidth: 0 }}>` (:4141-4146) — grows, but children don't, so the slack sits *inside* this box
- `<Box data-testid="nifty-context-stats" sx={{ …, marginLeft: "auto" }}>` (:4254-4261) — pushes the context group to the right edge

**What/why:** Spot/Regime/γflip/Call wall/Put wall/Pin(/Squeeze) ≈ 7 cells × 96px ≈ 670-770px in a container that is ~1,300-1,400px wide at 1704px. The leftover ~500-700px is empty black between the last decision cell and the PCR/Max pain group. No information, no rhythm — just a hole with border-separated cells on both sides.

**Real problem.** (The two-group "left decisions / right context" split is intentional; the *size* of the gap is not chosen, it's a leak.)

**Minimal diff (do not apply yet):**
```diff
 const DECISION_CELL_SX = {
   display: "flex",
   flexDirection: "column",
   justifyContent: "center",
+  flex: "1 1 0",
   gap: "1px",
   minWidth: { xs: 92, md: 96 },
```
Optionally `flex: "1 1 0"` on `CONTEXT_CELL_SX` too, and delete `marginLeft: "auto"` (keep `flexShrink: 0`). Alternative with less reflow: `justifyContent: "space-between"` on `nifty-decision-stats` — same idea, but cells keep natural width.

**Expected density gain:** eliminates the void; strip reads as an evenly-distributed instrument row; no height change; Spot's value (15px anchor) keeps its `valueSize`. **Risk:** low-medium — values stay left-aligned in wider cells, `Sparkline` is fixed 44px (`Sparkline.tsx:12`) so no stretch artifacts; border-left separators still delineate cells. Visual check required at 1280/1440/1704px; E2E asserts testids, not widths, so test risk is minimal.

---

### S2 — DESK chart/chain rail: code contradicts the design comment by 200px (MEDIUM)
**Where:** `NiftyReportPanel.tsx:4536-4543`
```
              // The chain is a fixed-column table whose tracks are a hard
              // floor. DESK shows five tracks (396px) so its rail only needs
              // ~420px; RESEARCH keeps the seven-track chain at 624px. Every
              // pixel left over goes to the chart.
              lg: isDesk
                ? "minmax(0, 1fr) minmax(0, 620px)"   // ← 200px more than "~420px"
                : "minmax(0, 1fr) minmax(0, 624px)",
```
DESK chain tracks (`showLegChange={false}`, :2184): 88 + 64 + 92 + 64 + 88 = **396px** (+ panel chrome ≈ 400-420px). The rail grants **620px**. RESEARCH (616px tracks) matches its 624px rail; DESK does not.

**What/why:** at 1704px the chart column loses ~200px it was designed to get. Inside the rail, the `tableLayout: fixed` + `width: 100%` table (`TanStackTable.tsx:288`) stretches the five tracks proportionally, so there is no literal empty strip — instead the chain renders ~56% wider than its hard-floor tracks, and the hardcoded sticky-strike pin (`OI_STRIKE_STICKY_LEFT_COMPACT = 152`, :753 = 88+64) no longer matches the *rendered* strike position. The sticky pin only engages on h-scroll at narrow widths, so this is latent today, but it defeats the comment's own invariant.

**Real problem** (or at minimum an unexplained 200px regression from the stated design).

**Minimal diff:**
```diff
-                ? "minmax(0, 1fr) minmax(0, 620px)"
+                ? "minmax(0, 1fr) minmax(0, 420px)"
```
Or, if the 620px was added deliberately for the DESK `HEATMAP` tab (`sideTab === "heatmap"`), make it conditional: `isDesk ? (sideTab === "heatmap" ? "minmax(0, 1fr) minmax(0, 620px)" : "minmax(0, 1fr) minmax(0, 420px)") : …` — and update the comment to match whichever behaviour ships.

**Expected density gain:** +200px chart width at 1704px (≈ +18%), tighter chain; sticky offset correct. **Risk:** low-medium — if the extra width was for heatmap, gate on `sideTab`; verify chain fits without h-scroll (it will: 396 < 420) and screenshot both side tabs.

---

### S3 — LEVELS panel (KNOWN, another agent owns it) (MEDIUM, reference only)
**Where:** `LevelsInPlay.tsx:149` — `gridTemplateColumns: { xs: "1fr", sm: "54px minmax(0,1fr) minmax(0,1fr) 52px" }`. The two `minmax(0,1fr)` CE/PE tracks stretch to ~800px each at 1704px; each `LevelInline` (line 103, `display:flex; gap:0.4; whiteSpace:nowrap`) is content-width and left-anchored, leaving a ~400-500px void between the CE and PE groups.
**Status:** reported by the user; another agent is fixing it. **Do not touch.** The fix pattern should mirror S1 (cap the flexible tracks, e.g. `auto auto` + `justify-content: start/space-between`, or `minmax(0, max-content)`-style packing) rather than add margins.

---

### S4 — WALLS card: same 1fr-stretch class, milder dose (LOW-MEDIUM)
**Where:** `NiftyWallsCard.tsx`
- `WallTable` tracks: `const cols = "minmax(0,1fr) 48px 48px 40px 40px 44px"` (:72) — the strike column absorbs all slack; OI/NEW/5m/30m/DIST stay pinned right
- Panel grid: `md: "250px 1fr 1fr minmax(280px,1fr) minmax(120px,1fr)"` (:450-453) — CALL and PUT tables each get ~480px at 1704px; strike cell left, numbers right, hundreds of px between them
- Stats sub-grid `"1fr 1fr"` (:504) — same stretch, minor

**What/why:** not an empty *panel*, but every wall row reads as two clusters at opposite ends of a wide cell — exactly the "huge spacing" texture the user flagged, just inside tables instead of between groups.

**Real problem** (aesthetic/scannability; same root cause as the LEVELS bug).

**Minimal diff:**
```diff
-  const cols = "minmax(0,1fr) 48px 48px 40px 40px 44px";
+  const cols = "minmax(0, 210px) 48px 48px 40px 40px 44px";
```
and let the table hug content (`justifySelf: "start"` on the table wrapper, or keep `width: 100%` — fixed tracks simply stop growing). Alternatively cap the panel grid tracks: `"250px minmax(0, 340px) minmax(0, 340px) minmax(280px, 1fr) minmax(120px, 1fr)"`.

**Expected density gain:** rows read as one unit; DIST column sits next to 30m; card stops looking hollow at ≥1600px. **Risk:** low — fixed tracks are still ≥ content width (strike ≤ 6 chars + tag); check E2E `nifty-walls-call/put` testids still visible; no height change.

---

### S5 — SetupRadarStrip (research mode): PRE badge flung to the far edge (LOW)
**Where:** `SetupRadarStrip.tsx:83` — the `PRE n/m` badge uses `ml: "auto"` inside a `width: 100%` strip; five gate chips occupy ~700px of ~1690px, leaving a ~900px void before the badge.

**Real problem** (research view only; DESK hides this strip).

**Minimal diff:** drop `ml: "auto"` (badge flows after the gates) — or, if right-anchoring is wanted, give the strip `justifyContent: "space-between"` explicitly and accept the same gap. **Gain:** removes the void (research only). **Risk:** minimal.

---

### S6 — FlowWindows strip: FLIP/ALIGNED badge right-anchored into a void (LOW / mostly intentional)
**Where:** `NiftyFlowWindows.tsx:198` (`ml: "auto"` on the flip badge) and :217 (`ml: "auto"` on ALIGNED). Cells are content-width; at 1704px the badge lands ~700px from the 5m cell across empty header.

**Classification:** intentional right-anchor alert pattern — but the void it creates is the same visual bug. **Minimal diff:** make the three window cells `flex: "1 1 0"` with `justify-content: center` so the strip reads as an even 3-column instrument band (border-left separators already exist, :43-52), badge keeps `ml: "auto"`. Alternative: leave it.
**Gain:** void becomes three balanced cells (no new info — a wash). **Risk:** low; numbers stay centered under labels. Do not bother unless the other fixes land and the strip still reads empty.

---

### S7 — Toolbar spacer and movers strip: right-anchored actions (LOW / intentional — keep)
**Where:** `NiftyReportPanel.tsx:3772` (`<Box sx={{ flex: 1, minWidth: 8 }} />` between the control cluster and Refresh/Snapshot) and `IndexMoversStrip.tsx:329` (`justifyContent: "space-between"`) + :351 (`flex: "1 1 auto"` left group).

**Classification: intentional breathing room.** These are the standard "actions pinned right, content pinned left" toolbar idiom; at 1704px the residual void is modest (a few hundred px) and the two clusters have distinct meanings. The `flex: 1` spacer could technically be `marginLeft: "auto"` on the right group — zero visual change, not worth a commit. **Recommendation: no change.** If the user wants *zero* dead space, the correct move is a divider + `space-between`, not removing the anchor.

---

## Intentional breathing room — audited, keep as-is

| Region | Why it looks spacious | Verdict |
|---|---|---|
| Root panel `gap: 0.25` / `p: 0.5` (:3522-3523) | 2px/4px — already tighter than the 8pt grid allows | Keep |
| Panel headers `minHeight: 22px` (:3560); side-tab bar 20px (:4593-4602); dock bar 26px (`DeskDock.tsx:66`) | Chrome, not void | Keep |
| `nifty-main-row` `gap: 0` (:4546) | Terminal look, hairline borders butt | Keep |
| Toasts `maxWidth: 620` + `alignSelf: "flex-end"` (:4516) | Bounded alert lane, edge-anchored on purpose | Keep |
| `nifty-verdict-wrap` children `flex: "1 1 0"` (NiftyVerdictStrip.tsx:418) | Even distribution — the *correct* pattern S1 should copy | Keep |
| Context rail `flex: "38 1 0" / "34 1 0" / "28 1 0"` (:4399-4457) | Weighted distribution, no void | Keep |
| `justifyContent: "space-between"` in modal/stat rows (:4922, compact.tsx:48/100) | Label-left / action-right idiom | Keep |
| `minHeight: 300` floor on the chart row (:4555) | Prevents collapse, absorbs viewport height | Keep |
| `minHeight: 28/22/26/20` on banners/toolbar/dock | Touch targets, not padding | Keep |
| `IndexMoversStrip` space-between | See S7 | Keep |
| `NiftyIntelStrip`/`NiftyGammaStrip` trailing `▸` with `marginLeft: "auto"` (NiftyIntelStrip.tsx:534, NiftyGammaStrip.tsx:261) | Disclosure affordance pinned right; strips are full-width by design | Keep |
| Research rows `2fr/1fr`, `3fr/2fr`, `repeat(2, …)` with `gap: 0` (:4730, :4780, :4840, :4869, :4984, :5016) | Fills available width, no fixed holes | Keep |

**Also verified:** `CompactStatGrid` (compact.tsx:169-187) delegates to **MUI** `Grid` (`import SimpleGrid from "@mui/material/Grid"`), not the `src/ui/layout/SimpleGrid` wrapper — so there is no hidden `repeat(1, …)` collapse; stat cards are content-sized flex children of a wrapping container. No action.

---

## What this audit deliberately did NOT do
- No files were edited, no git, no restart, no build — double-check every diff sketch above against the working tree before applying (another agent owns `LevelsInPlay.tsx`; S1/S2/S4 touch different files).
- No screenshot was taken (no server was started). Estimates of void width are arithmetic from track sizes, not pixels measured. After applying S1+S2, verify at 1704px and 1440px in empty/loading/full states; the 23px cell / 22px header rhythm should survive unchanged.
- `DailyReportPage.tsx` (the `/report` page) was not audited — it has the same right-anchored spacer idiom (`flex: 1` at :362) but is a separate surface.

## Suggested commit sequence (if approved)
1. `fix(report): let decision cells grow — kill strip void (S1)`
2. `fix(report): DESK rail 620→420px per panel comment (S2)` (+ sticky-pin comment touch)
3. `fix(report): cap walls table tracks (S4)`
4. Optional: `fix(report): inline PRE badge in radar (S5)`
S1 and S2 are independently revertable; S4 is isolated to NiftyWallsCard.
