# Reading guide — SENSEX recorder replay, 2026-12-09

Companion to [`recorder-replay.html`](recorder-replay.html). Written for a trader who knows options basics but not this page.

**The one-sentence version:** press Play and watch one day's SENSEX options book build, churn and unwind, frame by frame, inside a 84,000–85,000 corridor — spot never broke out; it was rejected at the top in the morning, held at the bottom after lunch, and closed pinned near max pain.

Definitions below match the page's own [Methodology](recorder-replay.html#method) section. Where the page warns about a number, this guide repeats the warning.

**Day at a glance (2026-12-09, expiry 2026-12-10, 1-DTE):**

| | |
|---|---|
| Spot | 84,637 first tape frame (09:20:49) → range **84,233–84,912** → close **84,489** |
| Walls | Call wall **85,000** in all 375 frames · put wall **84,000** in 365/375 frames |
| Max pain | 84,400–84,800 through the day · close **84,500** |
| Net GEX | +0.79 at the open → range **−10.64 (13:17) to +31.96 (14:32)** Cr/pt · positive in 292/375 frames |
| OI | CE 29.1M → peak **54.2M (14:12)** → 37.4M close · PE 28.6M → peak **46.2M (13:11)** → 33.8M close |
| PCR | PCR-OI 0.98 → min **0.74 (14:09)** → 0.90 · volumes CE 1.300B vs PE 1.340B (PCR-vol 1.03) |

---

## 1. What this page is, and how to play it

The page replays one recorded options session. Every panel is driven by a single **playhead**: press Play and price, gamma, OI, volume, the strike ladder, the context strips and the heatmap all advance together, from the first tape frame (09:20:49) to the last (15:39:07). The faint lines are the full day; the solid lines are everything up to the playhead. Nothing beyond the playhead is "known" yet — that is the point of a replay.

| Control | What it does |
|---|---|
| **▶ Play / Space** | Play or pause. Speed 0.5×–8×, optional Loop. |
| **Scrub bar** | Drag to any frame. The clock shows time + frame number (375 frames, roughly one per minute). |
| **−1m / +1m, −5m / +5m** (or `←`/`→`, `Shift`+`←`/`→`) | Step one tape frame, or five (~5 minutes). Clicking any time chart also jumps the playhead there. |
| **⏮ / ⏭** (or `P` / `N`) | Previous / next highlight. Tick **Pause at highlights** to stop at each one. |
| **Chapter chips + narration card** | Chapters jump to the open, hourly snapshots and day extremes. The card under the transport narrates the current chapter and tells you what to watch. Full text is in the static Chapters table under [Highlights](recorder-replay.html#highlights). |
| **Highlights rail** | Coloured chips jump to computed events: amber = peak, violet = trough/wall test, blue = surge/unwind, green = regime change. Bands on the charts are squeeze episodes; ◆ marks a wall reaction; hatching means no tape that minute. Every row is explained in [Highlights](recorder-replay.html#highlights) and [Episodes](recorder-replay.html#episodes), with a "check / falsify" column giving the exact rule that produced it. |
| **Fit screen** | Opt-in (`#fit=1`, off by default). Compresses the film to exactly one viewport height: panels A–D left, ladder right, context strips along the bottom. On mobile the panel area scrolls inside the shell instead of shrinking. Turn it off for tall scroll mode with sticky transport. |
| **⛶ (per panel)** | Fullscreen that one panel (Esc exits). Panel G shows 12 strike bands only at fit size (plot <180px); in scroll mode (330px) and fullscreen it draws per-strike rows — see §2G. |
| **Compare** | Ghosts the previous tape day (dashed, same axes/units) on Panels A/B/C. |
| **Copy link / Copy summary / ⤓ PNG** | Hash link to this frame, a text summary of this frame, or a PNG of the visible charts. |
| **Hover** | Values on every panel. Hovering never moves the playhead; clicking a time chart does. |
| **Symbol tabs** | This build embeds SENSEX (hero) and NIFTY. Tabs switch dataset; Panel F2 always shows the *other* embedded symbol. |

**Hash links** encode state: `#f=<frame>&s=<SYMBOL>[&fit=1]` — e.g. [`#f=307&s=SENSEX&fit=1`](recorder-replay.html#f=307&s=SENSEX&fit=1) opens at the 14:32 GEX peak, fitting the screen. Frame numbers below refer to tape rows, 0-based: frame 0 = 09:20:49, frame 374 = 15:39:07.

**Reading order for a first pass:** Play at 2× from the open with the narration card in view, pause at each highlight (`N`). Then scrub the chapters in §3. Then read the static sections — [Verdict](recorder-replay.html#verdict), [Hourly](recorder-replay.html#hourly), [Recorder health](recorder-replay.html#health) — they are the page arguing with itself, caveats included.

---

## 2. Panel by panel

The KPI strip above the panels mirrors the playhead: spot, distance to each wall, distance to max pain and to the gamma flip, net GEX with its regime pill (Long / Short / Flat when |GEX| < 1), PCR-OI, PCR-vol, CE OI and PE OI. The CE/PE share bar underneath is the same balance as a percentage.

### A · Spot OHLC vs levels

- **Candles:** 1-minute bars built from the 10-second chain snapshots inside each IST minute (open = first spot, high/low = extremes, close = last). One honest wrinkle: the candle at the playhead may include up to 60 seconds of spots *after* the tape timestamp within that same minute; all earlier candles are complete and in the past. See §4.
- **Shaded corridor** between the call wall (above) and put wall (below). Today: 85,000 / 84,000. **Dashed line** = max pain (where the most options expire worthless for the combined book). **Dotted violet** = gamma flip level — the spot where net GEX would cross zero; when it falls off the chart scale, an edge marker shows its level and signed distance instead.
- **Background wash:** faint green/red by the **5-frame majority sign** of net GEX (smoothed, alpha ≈0.08, visual only — the per-frame sign data on Panels B/KPIs is unchanged). Today the morning wash is mostly red, the afternoon mostly green — the regime story of §3 in one glance.
- **◆ markers** sit on wall-reaction extremes (verdict in [Episodes](recorder-replay.html#episodes): REJECTED / HELD-BOUNCED / BREACHED / UNRESOLVED, judged on the +30-frame reaction). Hovering a wall marker appends the **CE/PE OI change over the following 30 frames** in plain language (e.g. call-wall test 09:48: CE written after = *resistance built*; PE: *writing rebuilt lower* / *support unwound*). **Bands** are squeeze/covering episodes. The pin gauge (top-right of the panel) plots spot minus max pain, clamped to ±300 pts; centre = exactly on max pain.
- **Episode callout boxes:** every squeeze/writing episode carries a two-line callout anchored to its end candle — line 1 type + end time (`PUT_COVERING 10:49`), line 2 absorption verdict + after15 spot pts (`ABSORBED · bounce +31`). Border colour follows the verdict: green (RALLY/ABSORBED/SQUEEZE), red (FELL/UNWIND/NO ABSORPTION), grey (FLAT). Boxes are recorded-day annotations (always visible, not playhead-gated) and hide at short fit plot heights (<140px), where the glyphs + tooltips remain. Hovering a marker/callout anchor shows type, ΔCE/ΔPE, end spot → +15m, verdict + reason. The [Episodes](recorder-replay.html#episodes) table mirrors this in its **Absorption read** column (chip + reason subtext) alongside the Spot +15m/+30m columns.
- **Absorption classification (heuristic — inferred, not observed flow):** type + +15m aftermath only: PUT_COVERING + rally → **ABSORBED · bounce**; PUT_COVERING + fell → **NO ABSORPTION · fell**; CALL_COVERING + rally → **SQUEEZE · rally**; CALL_COVERING + fell → **UNWIND · fell**; WRITING_SURGE → **WRITING · spot rally/fell/flat**; else **FLAT**. The reason line only enriches the label: CE OI change end→+30 frames ≥ +2M (`ce_after30`, "writers pressing" — reason text, not part of the classification), put-wall-strike PE Δ ≤ −200k ("support unwound"), in-window net-GEX trough ≤ −5. Today's seven reads: WRITING 09:25 spot rally **+104**; PUT 10:49 **ABSORBED · bounce +31** (CE after30 +2.41M noted); CALL 12:45 **UNWIND · fell −53**; PUT 13:20 **NO ABSORPTION · fell −79** (CE after30 +3.57M pressing · wall PE −0.35M unwound · GEX trough −10.6); CALL 14:35 **SQUEEZE · rally +92**; CALL 14:44 **UNWIND · fell −46**; CALL 15:24 **FLAT −8**.
- **Read it as:** is spot travelling inside the corridor, and does it bounce or break at the edges? Today: rejected at the top once, held at the bottom three times, never broke either wall.

### B · Net GEX (long vs short gamma)

Net gamma exposure in ₹ crore per point — how much hedging flow a one-point spot move would theoretically trigger, under this recorder's convention (see §4 before quoting the sign to anyone else):

- **Recorder formula:** Σ (γ~CE~·CE_OI − γ~PE~·PE_OI) · spot / 10⁷ Cr/pt. Call gamma counts positive, put gamma negative — a "dealers short both sides" bookkeeping assumption in `api/options_levels.py`, **not** observed dealer positions. Think "OI-weighted gamma proxy".
- **Above zero** = call gamma outweighs put gamma → labelled *long gamma*; **below zero** = *short gamma*. The two component fills show the tug-of-war: call-GEX above zero, put-GEX mirrored below; their separation is the net.
- **Toggle `Net + parts` (default) | `Net only`** (persists across symbol tabs): in Net + parts the components set the wide axis scale (today's are ~±110 Cr/pt), so net variations look small squeezed between them — read net *sign/structure* there, not magnitude. The net line is drawn **2.5px bold white** over faded-back components so it stays findable. **Net only** hides the components and rescales the axis to the net-GEX range itself (+15% pad), so the net line (today −10.64…+31.96) fills the panel — switch to Net only to judge net magnitude. Components remain readable either way via the hover tooltip's call/put values.
- **Flip** (Panel A's dotted line) is the spot level where this net crosses zero.
- **Today:** +0.79 at the open, negative through much of the morning (trough **−10.64 at 13:17**), then strongly positive into the afternoon (peak **+31.96 at 14:32**). Positive in 292 of 375 frames (77.9%).

> **NIFTY caveat:** on this build, NIFTY's tape `net_gex` does **not** reproduce from its greeks file (max error 10.91 Cr/pt, vs 0.08 for SENSEX). Treat NIFTY's gamma components — including the F2 dot colour — as approximate. Formula and reproduction check: [Methodology](recorder-replay.html#method).

### C · Positioning balance (CE/PE OI + PCR-OI)

- **Red = CE OI, green = PE OI** (millions of contracts still open). This is a *stock*: positions that exist right now.
- **Dashed violet = PCR-OI** (PE_OI ÷ CE_OI) on its own scale. Above 1 = more put OI than call OI; below 1 = call-heavy. It is a balance gauge, not a direction signal by itself (§4). At scroll/tall heights, playhead end-labels (11px) show the CE/PE totals (M) and the PCR value at the playhead.
- **Today:** balanced at the open (29.1M / 28.6M, PCR-OI 0.98) → put-heavy into midday (PE peak **46.2M at 13:11**, PCR-OI max 1.15 at 09:52) → call-heavy into the afternoon (CE peak **54.2M at 14:12**, PCR-OI min **0.74 at 14:09**) → both sides unwound into the close (37.4M / 33.8M, PCR-OI 0.90).
- Episode bands here match Panel A: OI rising = positions opened, OI falling = positions closed. Which side of the trade opened or closed it — buyer or writer — **cannot** be told from OI alone.

### D · Cumulative volume — read the slope

- **Cumulative traded volume** (billions), CE vs PE. Volume counts *every trade*, including churn that leaves no open position; OI (Panel C) counts only survivors. **Slope = trading pace.**
- **Lines together** = balanced two-sided churn (people trading, nobody building). **Steepening/kink** = a burst — check Panel C at the same minute: if OI also jumps, positioning happened; if OI is flat, it was closing churn or day-trading flow. The tooltip's Δ5f volume locates bursts precisely.
- **PCR-vol** (cumulative PE volume ÷ CE volume) is the *flow* ratio; PCR-OI is the *stock* ratio. They disagreeing is information: PCR-vol can surge while OI stays flat during an unwind.
- **Today:** volumes finished almost even (CE 1.300B vs PE 1.340B, PCR-vol 1.03). The loud kink is the afternoon unwind: the peak 5-minute combined burst was **~83M contracts ending 14:43** (frame 318); the detected call-covering episode window ending 14:44 (frames 314→319) traded **77.7M** while CE OI fell 5.57M — volume closing positions, not opening them.

### E · Strike ladder — where the OI actually sits

A diverging ladder around spot: **CE bars left (red), PE bars right (green)**, one row per strike. The grid is the 41 strikes closest to the day-median spot (today 82,500–86,500); a strike missing from a frame's recorder window contributes 0 for that frame — a gap in the bar is not proof the strike had no OI. Orange edge = call-wall strike, green edge = put-wall strike. Bars use the nearest chain frame at or before the playhead — never the future.

| Mode | Shows | How to read it |
|---|---|---|
| **Level OI** | Open interest per strike at the playhead | Where the walls are built. Fat CE bar at 85,000 = resistance inventory; fat PE bar at 84,000 = support inventory. |
| **ΔOI since open** | Current OI minus first frame, per strike | Solid = built since the open; **hatched = unwound since the open**. Shows the day's net positioning by strike. |
| **Strike GEX** | Per-strike net GEX, one signed bar | **Green right = positive, red left = negative** (same recorder formula as Panel B, per strike). Shows which strikes carry the gamma. |
| **Volume** | Cumulative per-strike volume | Where trading actually happened, as opposed to where positions survive. |
| **Δ5f** | OI change over the last 5 frames | The live-action mode. A **bright edge** flags a strike actively covering (ΔOI ≤ −25,000 in 5 frames here). Orange/bright = closing *right now*. |

Hover any bar for ITM/OTM/ATM tag, Δ since open, Δ last 5 frames (with covering flags), per-strike volumes and GEX.

### F · Context lanes (supporting cast, not the hero)

Aligned to the playhead by nearest frame at or before; **not scaled to the hero panels** — compare shapes and timing, not heights.

- **F1 · Futures basis.** Futures price minus spot. Today +351 to +660 pts (peak 660.4 at 14:30, frame 305). Useful as a "was futures leading or lagging spot at this moment" cross-check; it is context only — SENSEX spot is the hero tape.
- **F2 · Confluence mini-lane.** The *other* embedded symbol (NIFTY on this SENSEX page), normalised. The playhead dot is coloured by that symbol's net-GEX sign — remembering the NIFTY GEX caveat in §2B, treat the colour as approximate.
- **F3 · ATM IV.** At-the-money CE and PE implied volatility plus their spread. A widening CE–PE spread or a level shift tells you option pricing was moving put-call asymmetric; it does not tell you who was right.

### G · Strike × time ΔOI heatmap — the positioning X-ray

This is the panel to open fullscreen. Each cell is one strike × one frame (ΔCE + ΔPE together), in one of two modes:

| Mode | Cell value | Reading |
|---|---|---|
| **Δ5f** (default) | Net ΔOI over the last 5 frames | The live action: what was written/covered in the last ~5 minutes. Noisy, spiky. |
| **Since open** | Cumulative net ΔOI vs the first frame, per strike/band | The slower picture: net positioning built (or unwound) since the open. Choice persists across symbol tabs. |

- **x-axis = time →, y-axis = strike ↑.** **Teal/blue = positions added** (net ΔOI > 0, "writing" in the page's shorthand); **orange/red = positions closed** (ΔOI < 0, "covering"). Intensity is normalised by this panel's own maximum, **within this day/mode/symbol only** — colours are not comparable across days or pages. Brightness uses **sqrt scaling** (sqrt(|ΔOI|/max)) so mid values stay visible; the header legend gradient ticks are still **true contract values** (ticks at ±max/4 positions, labels `−max/0/+max` via `#hm-min/#hm-qneg/#hm-qpos/#hm-max`) and update on mode/symbol switch: today **SENSEX Δ5f ±727k**, **Since open ±2.6M**. Read value by the ticks, not by gradient position.
- **Horizontal band** = one strike zone repeatedly written or covered over many minutes (a level being built or dismantled). **Vertical bright column** = many strikes moving at the same moment (a market-wide event: open, news, unwind). In **Δ5f mode only**, the biggest columns (column-summed net Δ5f) also get labelled vertical ticks at the top: today **+5.41M @ 09:25** and **−5.01M @ ~14:42** (hidden in Since-open mode).
- **Overlays — read the cells against these lines:**
  - **White line = spot path.** Tape spot per frame mapped onto the strike axis: faint full-day ghost, solid revealed to the playhead. It shows where spot travelled through strike space — so "above/below spot" at any moment is read directly off the line, not the axis labels.
  - **Stepped amber/teal lines = walls.** Per-frame call wall (amber) and put wall (teal), stepping when a wall moves; right-edge labels give the playhead values (`CW 85,000` / `PW 84,000` today).
  - **Above the spot line** = strikes above spot then: teal there = writing above spot (resistance being built); orange there = covering above spot (resistance being removed — squeeze-prone). Below the spot line, teal/orange build/remove support instead.
- **Bands vs per-strike:** fit size (plot <180px) aggregates strikes into **12 bands** (values summed, labels are strike ranges); scroll mode (330px tall) and fullscreen draw **per-strike rows**, with y-label density adapting to height. Fit is where you lose strike precision — don't quote a band's edge as a strike.
- **Deadband, extremes & tooltips:** cells below 4% of the panel max (raw ratio) render as background (blank ≠ zero — hover still shows the true value), and the ATM cell at the playhead carries a white outline. Cells **≥60% of the active max get a white outline** (≥80% also glow); the single biggest writing and covering cells per mode/symbol carry a **◆ marker + value label** (header: `◆ = day extreme · white outline = ≥60% of max`). Tooltips on extreme cells carry **EXTREME / top-1% tags** and a forward-spot line (`spot X · +15m ±pts`) — recorded-day lookahead shown for analysis; the playback reveal itself is unaffected. The static **Heatmap extremes table** lists the top-5 writing + top-5 covering unique events per mode (deduped within 5 frames at the same strike); click a row to jump there (switching symbol/mode as needed). Hatched grey bands mark missing tape minutes.
- **Aftermath markers — what spot did *after* positions closed:** covering-episode end markers sit on the heatmap spot line (and Panel A), labelled with the +15m spot move: **▼ FELL** (red, +15m ≤ −20 pts) / **▲ RALLY** (green, +15m ≥ +20 pts) / **◆ FLAT** (grey). They are recorded-day annotations, always visible rather than gated by the playhead; the markers themselves are unchanged, but their tooltip now gains the **absorption line** (label — reason; see Panel A). The [Episodes](recorder-replay.html#episodes) table carries the same read-out with **Spot +15m/+30m columns + verdict chip** and an **Absorption read** column (chip + reason subtext) per episode. Today's verdicts: PUT_COVERING 10:49 **RALLY** (+31/+78); CALL_COVERING 12:45 **FELL** (−53/−202 — e.g. the hovered 12:44 cell, ΔCE −130,120, led into a −86 pts/15m spot fall); PUT_COVERING 13:20 **FELL** (−79/−69); CALL_COVERING 14:35 **RALLY** (+92/+52); CALL_COVERING 14:44 **FELL** (−46/−34); CALL_COVERING 15:24 **FLAT** (−8/−8). **Lesson to test, not a law:** put-covering tends to bounce *when absorbed*, call-covering splits (squeeze-up vs unwind-down) — aftermath markers + absorption callouts (§2A) let you score that per episode. ΔOI cannot prove the aggressor; one session's correlation ≠ causation.
- **The hard limit:** ΔOI cannot separate a writer exiting from a long exiting. Orange only proves positions closed. The page says this in [Episodes](recorder-replay.html#episodes) under every single row; believe it.

**Today's story on G:** in **Δ5f**, morning **teal** — the opening writing surge (09:20–25) built OI on both sides; midday **mixed churn**, with orange put-covering pockets (10:44–49, 13:15–20) over a generally two-sided book; from **14:30 an orange column concentrated between the spot line and the CW line** — call covering under the 85,000 wall into the close (14:30–35 and especially 14:39–44, top strikes 85,000 / 84,400 / 84,500). In **Since open**, today reads smoother and mostly **teal** (net writing vs the open across the traded strikes), with dark, untouched far wings early in the day. The ◆ extremes make the poles concrete — **Δ5f:** writing **+726,720 @ 84,700 (09:25**, opening surge), covering **−631,540 @ 85,000 (~14:42** unwind); **Since open:** writing **+2,599,940 @ 84,500 (13:11 area)**, covering only **−174,300 @ 84,700 at the close** — vs the open, almost everything net-wrote today.

---

## 3. The day in 60 seconds — 2026-12-09

Play it in order, or jump straight to each timestamp. Frame links open the replay at that moment.

| # | When | What happened | Jump to |
|---|---|---|---|
| 1 | **09:20–25** | Balanced open (spot 84,637; GEX +0.79; PCR-OI 0.98), then both sides build OI together into the open: CE +3.31M, PE +3.40M in 5 frames. Writing on both sides, spot +59 pts (**WRITING · spot rally +104** after). | [f=0](recorder-replay.html#f=0&s=SENSEX&fit=1) → [f=5](recorder-replay.html#f=5&s=SENSEX&fit=1) |
| 2 | **09:43–52** | First test of the call wall: spot reaches **84,912 at 09:48** — 88 pts under 85,000 — then falls −184 pts in 15 minutes, −230 in 30. Verdict: **REJECTED**. Net GEX was negative during the push: the rejection happened in a short-gamma tape. | [f=28](recorder-replay.html#f=28&s=SENSEX&fit=1) |
| 3 | **Morning–midday** | The book turns put-heavy (PCR-OI peaks 1.15 at 09:52), with a put-covering pocket at 10:44–49 (−2.27M PE OI; **ABSORBED · bounce +31**). Gamma oscillates around zero; spot drifts down from the rejection high. | [f=89](recorder-replay.html#f=89&s=SENSEX&fit=1) |
| 4 | **13:11–20** | PE OI peaks (**46.2M at 13:11**), then net GEX bottoms at **−10.64 (13:17)** — the day's most short-gamma frame, spot 84,406. Puts cover (−2.43M, 13:15–20; **NO ABSORPTION · fell −79**) and at 13:20 GEX flips positive and *stays* positive (100% of the next 30 frames) — the last, settling regime change of the day. | [f=237](recorder-replay.html#f=237&s=SENSEX&fit=1) |
| 5 | **13:40–14:01** | Three put-wall approaches (84,284 / 84,265 / **84,233**, the day low). All three **HELD-BOUNCED**: +30-minute reactions +98 / +77 / **+224 pts**. The floor at 84,000 was tested and believed. | [f=277](recorder-replay.html#f=277&s=SENSEX&fit=1) |
| 6 | **14:09–12** | Most call-heavy moment of the day: PCR-OI minimum **0.74**, then CE OI peaks at **54.2M (14:12)** with GEX already +25.6. The afternoon book is built on calls. | [f=292](recorder-replay.html#f=292&s=SENSEX&fit=1) |
| 7 | **14:30–32** | Net GEX peaks at **+31.96 Cr/pt (14:32)** — the strongest long-gamma reading of the session. Futures basis also peaks (660 pts, 14:30). Same minute, call covering begins (−2.29M by 14:35; **SQUEEZE · rally +92**). | [f=307](recorder-replay.html#f=307&s=SENSEX&fit=1) |
| 8 | **14:39–44** | The unwind burst: CE OI falls **5.57M in 5 frames** (top strikes 85,000/84,400/84,500) on ~78–83M of traded volume, while spot barely moves (−6 pts). Positions closed; price didn't care in the window (**UNWIND · fell −46** after) — pinning behaviour, in replay speed. | [f=319](recorder-replay.html#f=319&s=SENSEX&fit=1) |
| 9 | **Close** | Spot **84,489**, max pain **84,500**, GEX +2.23, CE/PE OI down to 37.4M/33.8M (−31%/−27% from their peaks), PCR-OI 0.90. A smaller call-covering episode runs 15:19–24 (**FLAT −8**). The day ends where max pain said it would. | [f=374](recorder-replay.html#f=374&s=SENSEX&fit=1) |

**The arc in one line:** balanced open → morning rejection with negative gamma → put-heavy midday → gamma builds long into the afternoon → call OI peaks, then unwinds violently → close pinned at max pain inside the corridor.

---

## 4. Caveats box — read before quoting any number

> - **GEX sign convention.** Positive here means *call* OI-weighted gamma exceeds *put* gamma (recorder formula in §2B). Other vendors flip this sign. GEX is an **OI-weighted model proxy, not observed dealer books** — "long gamma" on this page means "the tape's gamma imbalance reads long under this convention", nothing more.
> - **NIFTY GEX mismatch.** NIFTY's tape `net_gex` does not reproduce from its greeks file on this build (max error 10.91 Cr/pt; SENSEX: 0.08). SENSEX hero panels are internally consistent; NIFTY gamma components (incl. the F2 dot) are approximate.
> - **OI ≠ direction.** OI rising/falling shows positions opening/closing, never who initiated or which way they bet. PCR-OI above/below 1 is a balance of outstanding puts vs calls — in 1-DTE books it mostly measures where writers chose to stand, not a forecast. The page's own verdict: treat the balance as positioning inventory, not signal.
> - **One session ≠ proof.** The page tests itself: mean 5-minute spot moves by tape GEX sign were **38.3 pts when GEX > 5 (n=198)** vs **40.9 pts when GEX < 0 (n=83)** — barely different on this single 1-DTE day, with overlapping windows. It neither proves nor refutes pinning. The corridor held today; that is one observation, not a law.
> - **Recorder gaps.** 375 tape frames from 09:20:49 (09:15–19 missing — the replay starts at the first recorded frame, not the open bell); also missing 14:18, 14:19, 14:20, 14:22, 14:24. 56 gap-journal events (Upstox timeouts/429s). Chain+greeks: 1,779 frames each. Futures: 384 rows. Hatched bands mark gaps; missing minutes do not stretch the time axis, so a "5-frame" window can span more than 5 clock minutes across a gap. Detail: [Recorder health](recorder-replay.html#health).
> - **≤60s candle note.** Panel A's candle at the playhead aggregates chain spots up to the end of that IST minute — up to ~60 s beyond the tape timestamp. Earlier candles are complete. It does not affect OI/GEX panels, which use frames at-or-before the playhead.
> - **Heatmap colours are within-day/mode/symbol, sqrt-scaled.** Brightness is sqrt(|ΔOI|/max) normalised to this panel's maximum, so mid values look bigger than they are — read values off the header legend ticks (`#hm-min/#hm-qneg/#hm-qpos/#hm-max`, true contract values; e.g. SENSEX Δ5f ±727k vs Since-open ±2.6M today). A bright cell today and a bright cell on another day are not the same size. Blank cells under the 4% deadband are not zero — hover for the true value. Aftermath verdicts (FELL/RALLY/FLAT) and absorption reads (ABSORBED/SQUEEZE/UNWIND/NO ABSORPTION) are one session's correlation, not causation — absorption is a heuristic **inferred** from aftermath + neighbouring ΔOI, not observed aggressor flow: put-covering bounced when absorbed and fell when not today, call-covering split both ways.

---

## 5. Rebuild for another day or index

From the repo root (`stock-screener-ui/`). The generator is `scripts/market/recorder_replay_build.py`; it reads the recorder files under `experiments/data/…` and writes a self-contained HTML (no external requests; works from `file://`).

```bash
# This exact page (default: SENSEX, latest tape date ≤ today IST, SENSEX+NIFTY embedded, prev-day compare)
.venv/bin/python scripts/market/recorder_replay_build.py

# What dates exist?
.venv/bin/python scripts/market/recorder_replay_build.py --list-dates

# A specific day / index
.venv/bin/python scripts/market/recorder_replay_build.py --symbol NIFTY --date 2026-12-09
.venv/bin/python scripts/market/recorder_replay_build.py --symbol BANKNIFTY --date 2026-12-09
```

**Output layout:** `reports/<symbol>_<date>/recorder-replay.html` (lowercase symbol, e.g. `reports/sensex_2026-12-09/recorder-replay.html`) — exactly where this guide sits. `--out <path>` overrides. `--compare` accepts `auto` (default: latest earlier tape date), `off`, or an explicit `YYYY-MM-DD`. `--embed-symbols` sets which symbol tabs are embedded (filtered to dates with tape).

**Generic symbols (BANKNIFTY, RELIANCE, …)** use the generic recorder layout (`options_tape/<SYM>/…`, `<sym>_futures/…`) instead of the legacy SENSEX/NIFTY paths. For a single-name underlying like RELIANCE, OI magnitudes are far smaller than index books, so the default episode threshold (1.5M contracts per 5 frames) will almost never fire — lower it:

```bash
.venv/bin/python scripts/market/recorder_replay_build.py --symbol RELIANCE --date 2026-12-09 --episode-min-oi 150000
```

(`--episode-min-oi` is in contracts; it also scales the ladder's Δ5f covering flag, `max(25000, episode_min_oi/60)`.)

**What degrades gracefully:**

| Missing input | What happens |
|---|---|
| No tape file for the date | Build fails loudly (exit 2), listing every path it looked for. No page is written. |
| No chain or greeks file | Build succeeds; ladder/heatmap (or GEX modes) show "unavailable: no chain/greeks file". Tape-driven panels (A–D KPIs) still work. |
| No futures file / no basis rows | F1 shows "unavailable"/"no futures basis rows". |
| No ATM IV on tape | F3 blanks gracefully. |
| Symbol not embedded for the date | Simply absent from the tabs; the primary symbol is always embedded. |
| No previous tape day | Compare ghost is skipped. |

---

## 6. Glossary

| Term | Meaning on this page |
|---|---|
| **ΔOI** | Change in open interest over a window (last 5 frames, or since the open in the ladder/heatmap since-open modes); up = positions opened, down = positions closed. |
| **Writing** | New OI added (page shorthand: teal/positive ΔOI). Buyer-vs-writer not distinguishable from OI alone. |
| **Covering / squeeze** | OI falling fast (page: orange/negative ΔOI, "covering episodes"); long-exit vs writer-exit indistinguishable. |
| **Absorption read** | Heuristic label inferred from episode type + +15m spot aftermath (ABSORBED/SQUEEZE/UNWIND/NO ABSORPTION/WRITING/FLAT) — not observed aggressor flow. |
| **PCR-OI** | Put OI ÷ call OI at this moment — a stock (positions held), vs PCR-vol below. |
| **PCR-vol** | Cumulative put volume ÷ call volume — a flow (trading pace ratio). |
| **Max pain** | Strike where the combined options book expires worthless / loses least; the page's pin gauge measures spot's distance from it. |
| **Flip** | Spot level where net GEX crosses zero (long↔short gamma boundary); Panel A's dotted violet line. |
| **Wall** | Strike with the largest CE OI (call wall, resistance inventory) or PE OI (put wall, support inventory) in the tape frame. |
| **Gamma pinning** | The *hypothesis* (unproven on one day — see §4) that long-gamma regimes damp moves and pull spot toward max pain/walls instead of through them. |
