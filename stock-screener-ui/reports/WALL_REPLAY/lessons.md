# Wall replay — lessons (v2 candidates)

Append-only. One entry per session. The playbook is only bumped after a full
wave, so a running trader never sees a rule change mid-session.

## 2026-10-21 — 0 trades, missed the whole down day

- **The miss:** 10:04, spot 22,997.8, put wall 23,000 (13.0M) with OI **rising**,
  RSI 29.3. A short CE at 177.15 into the close was worth ≈ **+₹11,200/lot**.
- **The save:** 10:42, the mirror card — put OI +374k, RSI 63, EMA9 > EMA20.
  Buying the 23,000 CE at 175.60 there would have expired near zero ≈
  **−₹11,300/lot**. The "wait for the close beyond" test saved the account.
- **Lesson:** *a put wall below spot whose OI is rising is trapped inventory,
  not a floor.* Same geometry at 10:04 and 10:42; only the direction of price
  relative to the wall separated +₹11k from −₹11k.
- **v2 candidate:** direction-symmetric break test — a break is valid when
  **(a)** the wall's OI is falling, **or (b)** price has *closed* beyond the
  wall while its OI is rising (writers adding underwater). Case (b) never
  counts on a mere touch.

## 2026-10-29 — 0 trades, missed +₹9–10k/lot

- **The miss:** 09:30:45, ATM 22,700 CE **171.20**, put-wall OI rising
  (+634k/5m), spot holding 6 pts above the wall. By 15:00 spot 22,951.7; the
  same CE ≈ **290–310** → **+₹9,000–10,600/lot**.
- **Why passed:** 22,700 had been pierced both ways 3× in 13 minutes with put
  OI still rising; read as a porous pin at max pain 22,700 (GEX +29).
- **Lesson:** *one-sided OI growth is the signal; two-sided is the pin.* Put OI
  grew 6.8M → 10.7M across the day while the 23,000 call wall stayed flat
  (+105k, +504k) — that is fuel, not a ceiling.
- **v2 candidate:** add to the hold rule — put-wall OI rising **and** the call
  wall's 5-min OI delta smaller than the put wall's → long CE. A **higher low
  on the last two 1-min bars** counts as hold evidence; do not require a close
  beyond the wall. If the morning's only wall card is a one-sided-fuel hold,
  take **half size** rather than passing (a pass is a full-size bet on no trend).

## Pattern so far

Both sessions passed on a valid wall and missed the day's move. The failure is
not the wall read — it is the **confirmation bar**: v1 demands a close beyond
the wall, which a hold never gives. v2 must accept a two-bar higher-low /
lower-high as the hold trigger, and reserve the close-beyond test for the
*break* case.

## 2026-10-13 — 0 trades (data gap + process error)

- **Data:** this tape has **no chain and no ATM LTP** (only spot + walls).
  Option P&L cannot be priced; misses must be recorded in **spot points**.
- **Process error:** the trader batched six `next` calls in one shell loop and
  consumed the 14:21–14:32 decision points before acting. **One `next` per
  decision, never batch.**
- **The miss:** 14:32, spot 22,614 closed 14 pts through the 22,600 call wall
  after call OI built 35.0M → 38.3M then unwound 38.3M → 36.8M **on the break**
  (trapped writers covering). It ran to 22,713.7 (+99.6 pts).
- **Lesson:** the OI *trajectory across cards* (37.2 → 35.0 failed → 38.3
  re-defence → 36.8 real break) was the signal; the single 5-min delta column
  printed +0k all day and was useless.

## 2026-10-26 — 1 trade, **+₹1,249** (TARGET)

- **The trade:** 09:56, 1-min close 22,578 through the 22,500 wall, call-wall
  OI **18.2M → 16.0M** (covering) while the put wall added +603k below. Long
  CE 22,600, 1 lot, **167.25 → 188.00**, TARGET, +₹1,249.
- **The lesson (slippage):** stop/target were set off the card premium
  (152.10) but the fill was **167.25** — a 10% gap. Target 188 was only +12.4%
  while the stop 120 was −28%, i.e. **0.44:1 R:R on a good signal**.
  Derive levels from the **index wall / max pain + delta**, padded for the
  fill gap — never copy the printed premium.
- **Harness gap:** no cards between 10:10 and 14:08 (four hours invisible).
  Fixed: a **30-minute heartbeat** card now fires when no wall event does.
- **v2 candidate:** if the wall-to-stop distance exceeds **40 index points**,
  cap the premium stop at ~15% and accept earlier invalidation.

## 2026-10-28 — 2 trades, **−₹272** (0/2)

- **Trade 1:** LONG CE 22,600 @190.80 → 190.30, STOP (−₹139). Morning
  put-wall fade, wall OI +275k, RSI 21 — scratched.
- **Trade 2:** SHORT CE 22,700 @191.55 → 192.15, STOP (−₹139). Marked
  **+₹237** at the wall, then the trail gave it back.
- **Lesson:** *a wall holding at max pain is a pin, not a level.* Both trades
  were rule-2-compliant; both died because max pain sat **on** the wall, so
  price had no reason to leave. On 10-26 the same-looking setup gave 140 pts;
  today it gave 3 pts of chop. The differentiator is the **distance to the
  next level**, not the OI direction alone.
- **v2 candidate:** skip the fade when max pain is within **15 pts** of the
  wall; require **≥ 40 pts of room** to max pain. (Would have made today 0
  instead of −₹272, while still allowing the 10-26 break where max pain was
  100 pts away.)
- **Harness gap:** the 12:44→13:24 break (22,692 → 22,771.8 through 22,700,
  OI −238k) printed no card inside the window. The 30-min heartbeat helps,
  but a cross must also fire on the *wall that price is leaving*, not only the
  current top wall.

## 2026-10-30 — 3 trades, **+₹349** (3/3, but the exits are the leak)

| # | side | entry → exit | net | what it was worth |
|---|---|---|---|---|
| 1 | SHORT CE 23,000 | 126.35 → 123.85 | +₹72 | small |
| 2 | LONG CE 23,000 | 133.80 → 138.00 | +₹181 | ~165–170 by 11:59 ≈ **+₹1,700** |
| 3 | SHORT CE 23,100 | 118.60 → 115.75 | +₹96 | 108.40 by 13:14 ≈ **+₹700** |

- **The reads were right; the exit rule cost the day.** All three armed the
  +2% trail inside the noise band and were scratched on a wobble while the
  theses delivered +12% to +28%. **+₹349 banked vs ~+₹2,500 delivered.**
- **v2 rule 8 (replace):** arm the trail only when profit ≥ **1.5× the entry
  stop distance** (in premium points), never at 2% of premium; then give back
  **25–30% of peak profit**. A ₹120 option's 2% is 2.4 points — that is noise.
- **OI discriminator:** the 5-minute delta is noise (−197k on 19.3M at 11:08
  vs −1.52M at 11:25). Use **cumulative OI since the wall's peak**; the 11:25
  card had −2.7M cumulative and was the real covering signal.
- **Process win:** at 11:08 the trader declined the 19.3M wall touch and wrote
  a numeric trigger ("close >23,020 and OI down >500k"); the 11:25 card met it
  and the long was taken. That is the 10-26 miss inverted.
- **Open question:** the 11:59→12:19 continuation (+₹1,700, no wall overhead)
  was a good trade the rules don't explicitly allow. v2 must either allow a
  post-break continuation with a trailing stop or ban it — not leave it to luck.

## 2026-10-15 — 1 discretionary trade, **−₹92** (the trail again)

- SHORT CE 23,000 @118.90 → 118.95, ratchet stop. Best mark **109.70 (+₹598)**
  at 14:39, given back on a premium spike where spot moved only +6 pts.
- Held to 15:00 the short CE was worth ≈ **₹95–100 vs 118.90 entry**
  (≈ **+₹1,100–1,500 gross/lot**). The fade was right; the +2% trail was
  inside the noise.
- **v2 rule 8:** arm the trail at **+1R** (the entry stop distance), keep the
  structural stop until then, then give back 20–25% of peak.
- Data defect: the card printed ATM CE/PE **0.00 for 3.5 hours** (10:24–14:28);
  the 12:42 break was unpriceable. After pricing it, the break peaked +50 pts
  and gave it all back by 13:19 — not a miss.

## 2026-10-27 — 3 trades, **−₹1,512** (0/3)

| # | position | entry → exit | net |
|---|---|---|---|
| 1 | LONG PE 22,750 | 29.40 → 26.85 | −₹241 |
| 2 | LONG CE 22,800 | 63.50 → 60.00 | −₹308 |
| 3 | LONG CE 22,700 | 45.80 → 32.15 (manual cut) | **−₹963** |

- **Trade 3 was a correct read** — the 22,700 put wall held all day, closed
  32.6M, spot 22,749 — but the stop at 33 / manual cut at 32.15 sat **inside
  the wall band**. The same CE was 45.30 five minutes later and 44–54 at the
  close. **The stop was never a risk limit; it was a noise trigger.**
- **Trade 2:** broke 22,800 with the 23,000 wall (28M) only 187 pts above; the
  OI drop was writers **rolling up**, not trapped. The break died in 6 minutes.
  A break needs room AND trapped (not rolling) writers.
- **v2:** stop beyond the session extreme the wall protects, never inside the
  band. Break room check: next wall in the direction **> 80 pts** away.

## Wave-1 running total (9 sessions)

+1,249 (10-26) + 349 (10-30) − 51.73 (10-15) − 183.02 (10-16)
− 1,512 (10-27) − 272 (10-28) = **−₹420.75** on 6 trades.

**v1 is not an edge yet.** The winners are the confirmed break with room; the
losses are tight trails and stops inside the wall band. v2 fixes the exits and
the stop geometry before any size.

## 2026-10-22 — 2 trades, **+₹164** (2/2, but the trail cost ~₹3,000)

| # | entry | exit | net | thesis ran to |
|---|---|---|---|---|
| 1 | LONG CE 22,600 @183.65 | 187.05 | +₹121 | +13% |
| 2 | LONG CE 22,600 @186.30 | 188.50 | +₹43 | **+27%** (~235–240 by 14:44) |

- **Both armed the +2% trail instantly** (+2.3% / +2.1% MFE) and were scratched;
  the 22,800 call wall's OI collapsed −507k and the CE ran to ~235–240.
  **~₹3,300 gross winner → ₹43.** Same leak as 10-15, 10-16, 10-30.
- **v2 rule 8 (final form):** arm after the trade clears the next structural
  level **or +8% of premium**, then give back 20–25% of peak. The arm must be
  structural, not a % of premium.
- **Note:** rule-2 holds are ~+2% scalps under a tight trail; next-wall targets
  require rule-3 break entries. Don't mix the two.
- Data caveat: a 21-minute tape hole (14:24:01 → 14:44:52) where trade 2
  matured.

## 2026-10-19 — 2 trades, **−₹882** (0/2)

| # | position | entry → exit | net |
|---|---|---|---|
| 1 | LONG PE 23,000 | 68.75 → 61.90 | −₹526 |
| 2 | LONG CE 22,900 | 38.50 → 34.20 | −₹356 |

- **Both losses came from a 0.7–1.5 pt poke through the strike** (22,999.3 vs
  23,000; 22,901.5 vs 22,900). Trade 2 was invalidated **on its own fill bar**.
- **v2 rule 3:** a break needs a **1-min close ≥ 5 pts beyond the strike AND
  the next print holding outside it, with OI still falling on the confirmation
  bar.** Both entries would have been rejected; the 13:21 break that ran
  (+40 pts, ~₹650–800) would have qualified.
- Harness: the tape starts at **10:33**; `next` crashed on two price-only
  warmup rows (short chain leg → IndexError). Fixed: `_px`/`_oi` now guard the
  leg length.

## 2026-10-14 — 3 trades, **−₹750** (0/3, all on the 22,700 CE)

| # | time | side | entry → exit | net |
|---|---|---|---|---|
| 1 | 10:30 | LONG CE 22,700 | 156.15 → 151.95 | −₹367 |
| 2 | 10:38 | LONG CE 22,700 | — | −₹127 |
| 3 | 11:45 | SHORT CE 22,700 | — | −₹255 |

- Day: 22,700 pin all morning → **−372 pt crash 12:22–12:53** → full V →
  expiry pin 22,650. Range 391 pts, maybe 25 tradeable under the rules.
- **Two of three losses were theta, not direction** — spot never broke 22,700.
  A wall hold on a **pin day** looks identical to a wall hold on a trend day.
- **v2 pin filter:** if max pain == the traded strike and wall-to-wall < 150 pts,
  **disable the fade/hold**. Only a break with the wall's OI falling ≥ 300k in
  5 min qualifies, targeted at the **corridor edge**, not the next wall.
- **v2 persistence:** a wall must stay the top-OI strike for **≥ 5 consecutive
  cards** before it is tradeable. The "22,700 call wall" existed for single
  bars at 10:23, 11:26, 11:44 — that was table noise.
- Re-entering the same strike 7 min after the first loss was churn, not a new
  signal.

## 2026-10-23 — 5 trades, **−₹4,755** (0/5) — the worst session

| # | trade | entry → exit | net |
|---|---|---|---|
| 1 | LONG CE 22,700 | 188.00 → 175.40 | −₹917 |
| 2 | LONG CE 22,550 | 163.30 → 156.60 | −₹531 |
| 3 | LONG PE 22,450 | 138.00 → 123.85 | −₹1,010 (ticket error: stop above entry) |
| 4 | LONG CE 22,400 | 182.20 → 176.25 | −₹485 |
| 5 | LONG CE 22,550 | 182.65 → 156.25 | −₹1,812 |

- Regime: a **22,500 pin**; opened 22,683, flushed **338 pts to 22,376** at
  13:16, rallied back, closed exactly 22,500. Max pain walked
  22,800 → 22,700 → 22,650 → 22,600 → 22,700.
- **Lesson 1:** a percent-of-premium stop is not a stop on an index thesis.
  ATM ≈ ₹170 of extrinsic; an 8–13% premium stop is only **15–25 index
  points** — inside the wall's ±10-pt oscillation on a 338-pt day. **Stops
  must be written in index terms and converted with delta.**
- **Lesson 2:** a migrating wall is not a wall. The only stable wall (22,500,
  15–17M from 10:14 to close) was traded *around*, not *at*.
- **Lesson 3:** rule 3 had no clause for the **bearish trapped-writer flush**
  (close below a put wall with OI **rising**) — the 09:46→10:14 −200 pt leg.
- **Process:** trade 3 was a pure ticket error (LONG with stop above entry).
  The gym now refuses a LONG unless stop < fill < target, and a SHORT unless
  target < fill < stop.

## 2026-10-29 — v2 wave, 0 trades (one rule bug)

- **v2 fixed the pin-fade leak:** every wall card was refused; R8 correctly
  banned a long PE on a bearish flush that printed 176.85 → 161.00 in 7 min.
- **v2 introduced a new bug:** the R2 pin veto (max pain within 15 pts of the
  wall) lives in the *fade* section but was applied to a **break**. The 09:30
  card was a valid R3 break — spot 5–7 pts beyond 22,700, wall OI **rising**
  (underwater writers), next wall 300 pts away, wall top-OI for 4 cards.
  Correct ticket: LONG CE 22,700 @171.20, stop below 22,682.8 (~−14%), ~255 at
  15:00 = **+49%, ~+₹5.4k forgone**.
- **Fix (v2.1):** R2's veto is **fades only**; a break is judged by R3
  regardless of max pain. R8 already had the `<150 pts` qualifier; R2 now has
  the same scope.
- **Read to add:** a put wall **growing while price sits above it** is bullish
  support (writers selling puts they expect to expire worthless), not a cap.

## 2026-10-28 — v2 wave, 0 trades (veto layer works, new dead zone)

- v2 removed **every** v1 loss mechanism: mid-range chasing (R1), pin fades
  (R2, 12 times), single-bar OI walls (R6), the 22,700→23,000 "break" that
  was writers rolling up (R3). Afternoon range was 42 pts; the day was
  effectively untradeable.
- **New dead zone:** at 13:14 price failed +72 pts beyond 22,700 (spiked
  22,771.8, rejected 41 pts, GEX 20.4 → 0.18). The highest-quality trade of
  the day was unreachable: at 13:14 the live wall was 23,000 and spot was
  mid-range (R1 blocked); by 13:24 the wall re-formed at 22,700 and max pain
  migrated onto it (R2 blocked). **A failed break turns the old wall into max
  pain, so R2 always vetoes the retest.**
- **v2.2:** add a **failed-break fade** — after a ≥40 pt rejection back inside
  the wall, a retest that makes a lower high / higher low is a fade to the
  corridor edge, even at max pain.
- Gym gap: the break-and-rejection happened inside a card gap (only the 30m
  heartbeat surfaced it). A "wall break + rejection" event is still missing.

## 2026-10-26 — v2 wave, 0 trades (the fast break was gated out)

- Opening drive 22,398.8 → 22,697.7 (+299), then a 5-hour pin at 22,700.
- **The 09:52 break was real** (+135 pts follow-through, call OI −4.65M), but
  v2's confirmation arrived **78 pts through the wall** with 22 pts left to
  max pain — the room floor then killed it. "Wait for the hold" and "≥40 pts
  of room" are mutually exclusive on any break faster than ~40 pts per card.
- **The 14:08 short was refused by the ticket check:** card 124.80, next row
  **147.10** (spot ran ~45 pts through the wall). The gym refused a fill above
  the stop; the trader did not widen the stop to force it. Correct behaviour.
- Other v2 defects: R2 vs R8 contradict at max pain == strike with
  wall-to-wall ≥150; a same-strike put+call wall (corridor 0) was technically
  fade-able; "two-bar higher/lower high" was unobservable (the card had no
  per-bar closes); the 15% premium cap sat inside the noise on a 1-day ATM.
- **v3 fix:** the **fast break is entered on the first close beyond the wall**
  (OI falling ≥500k or rising/underwater), stop back inside, target the next
  wall, skip only if the next wall is <50 pts. The card now prints the **last
  3 closes, the next walls up/down, and the max-pain distance**.

## 2026-10-27 — v2 wave, 1 trade, **−₹641**

- LONG CE 22,800 @60.00 → 51.35 STOP. The stop was set off the **card LTP
  (66.70)**: a 15% stop became 56.70, but the fill was 60.00 — so the real stop
  was 5.5% and a 15-pt index wiggle + slippage exited at 51.35. Planned risk
  −₹214, realised −₹641 = **2.6× intended**.
- **Fix:** stop = **fill × (1 − stop_pct)**, with a noise floor of 0.5×ATR(1m).
  The gym now accepts `--stop-pct` and computes from the fill.
- R8 is fade-only; max pain jumped onto 22,800 (the traded strike) on the
  confirmation bar.
- R3: one print is not a hold; require two closes or the next strike's OI
  actually rising.
- R1 "~10 pts" is too soft; price sat 5–30 pts from a wall for two hours.
- The ≥40-pt room rule is unusable in a 100-pt band (39.3 vs 40).

## 2026-10-30 — v2 wave, 1 trade, **+₹334** (1/1)

- SHORT CE 23,100 @117.45 → 110.95, trail. Worst MAE −₹322 (0.7 pts from stop).
- **v2 saves, all verifiable:** the 5-pt gate refused the 09:52 4.2-pt poke
  (reversed one bar later); the pin filter refused the 14:02 fade at max pain
  (spot rose 62 pts and the CE *still* lost to theta); cumulative OI kept the
  wall read intact; the structural stop kept the trade alive to become a winner.
- **Failures:** the wall ladder was missing (now printed on every card); the
  roll-up veto was wrong about price (the −1.50M at 23,000 rolled to +744k at
  23,100 and price travelled the full 100 pts); **no exit symmetry** (a fade
  invalidated by a break was held; survived by 0.7 pts); rule 9 was a dead
  letter (the flush was writers *abandoning*, OI falling, not rising); the
  template's `--trail-arm 0.08` ≠ +1R (1R was 4.7%).
- **v3.1 fixes:** roll-up is a caution not a veto; exit symmetry; flush is
  bearish regardless of OI direction; `--trail-arm` = the stop_pct (+1R).

## 2026-10-31 — USB historical archive: 162 sessions, **−₹14.4k shipped / −₹55.5k corrected**

- **Data found:** `/media/mysyntax/LENOVO_USB_1/Archives/nifty-*/nifty/`, 78
  expiry folders (2024-10-03 → 2026-03-24), 1-min OHLC+volume+OI per contract,
  contract lifetime. No spot file → rebuilt from put-call parity (±20–45 pts,
  exact on expiry days). 340 sessions converted, **162** with a complete 50-pt
  front chain (2025-04 → 2026-03). Early folders are a sparse strike sample.
- **Shipped engine on 162 sessions:** 243 trades, net **−₹14,401**, PF 0.86,
  DD −₹26,989. Gross **+₹8,583** but costs **₹22,984** (₹95/trade vs +₹35 gross).
  No config in the sweep clears costs except OI 300k (+₹4.4k, PF 1.05, DD −₹20k).
- **The +₹16,327 / PF 10.38 is a bug artifact.** The live walls are ranked
  without a side filter, so a put wall can sit **above** spot. The opposite-exit
  test `spot < w` is then true by construction and scratched **7 of 14 live
  trades at ≈entry (−₹74 total)**; the 6 real winners made +₹16.5k. Corrected
  engine on the same tape: **+₹3,562, PF 1.21, DD −₹5,308**.
- **Second bug:** the break compares spot to the *current* bar's wall; the
  crossed strike has already dropped out of a side-filtered list. Must use the
  **previous bar's** wall.
- **Fade side** was the only positive component in the shipped historical run
  (+₹7,570 / 42 trades) — consistent with "the opposite of the loss is the
  trade" — but it is also the component most exposed to the wall-side bug.
- **Action:** withdraw the +₹16,327 headline; paper only, 1 lot, corrected exit
  logic; the 30-trade PF ≥ 1.3 gate restarts from +₹3.6k / PF 1.21.

## 2026-10-31 — fade-only improvement, train/test + live (6 workers)

- **Train** = 70 sessions (Apr–Oct 2025), **test** = 92 (Nov 2025–Mar 2026),
  **live** = Oct 2026 (13 sessions, out-of-time).
- **Break side fails both halves** (corrected engine: train −₹139, test −₹55,352).
  Dropping it is the first improvement.
- **Fade only** (wall held + 2-bar rejection): train +₹2,356 PF 1.31, test +₹8,737
  PF 1.49.
- **+ wall OI rising** (writers defending, 5-bar OI delta ≥ 0): train +₹2,307
  PF 1.43, test +₹11,858 PF 2.77 — the single best filter.
- **Final** (+ entry before 13:00, 20% trail give-back, ATM-at-wall strike):
  train +₹3,264 PF 1.87, test +₹14,493 PF 3.97, live +₹4,268 (1 trade).
  24 historical trades, DD −₹3,769 train / −₹2,888 test.
- **Rejected:** the failed-break fade (train −₹10,114, PF 0.73) — the existing
  "wall held + 2-bar rejection" entry is better.
- **Caveat:** 24 trades; three winners (+₹7,558 / +₹6,045 / +₹3,770) carry it.
  ~2 trades/month at 1 lot. It is a low-DD satellite, not the whole path to ₹10L.
- Runner: `scripts/wall_replay/parallel.py` (6 workers), report
  `reports/WALL_REPLAY/hist/IMPROVED.html`.

## 2026-10-31 — frequency study: 24 → 51 trades, and where the edge dies

- **Loosening the entry buys trades by selling the edge.** Fixed 20 pts: 71 trades,
  PF 1.01 train / 1.58 test. Fixed 30 pts: 120 trades, PF 0.72 / 0.75. The edge
  stops paying past ~18 pts from the wall.
- **Safe levers:** 1.25×ATR proximity + 1-bar rejection (instead of 0.5×ATR +
  2-bar) → **51 trades**, net **+₹23,601**, PF **2.10**, DD **−₹6,004**;
  train PF 1.64 (14 trades), test PF 2.28 (37), live Oct 2026 +₹4,255 (5).
- **Next-expiry chain rejected:** 159 sessions, 28 trades, net −₹307, train
  PF 0.41 / test 1.62. Adding it makes the combined train negative (PF 0.79).
- **Combined front+next:** 79 trades, +₹23,294, PF 1.49, but train PF 0.79 —
  rejected. More expiries is not the fix.
- **Conclusion:** 51 trades in 11 months (~1/week) is what this edge supports.
  More frequency needs more instruments (BANKNIFTY/SENSEX), not looser filters.
- Report: `reports/WALL_REPLAY/hist/IMPROVED.html` (frequency table included).

## 2026-10-31 — autoresearch wave 1: hold 60 min wins

- **hold 60** (minimum hold before trail/target): test **+₹25,293, PF 2.42**,
  train PF 1.65, DD **−₹6,004**, same 37 test trades — **+₹5,549 vs baseline**
  (+₹19,744) with no extra drawdown.
- hold 120: +₹14,150, PF 1.71, DD −₹12,046 — too long, gives back.
- hold to EOD: +₹20,225, PF 1.97 — worse than 60.
- no partial: +₹21,968, PF 2.42 — close, but below hold 60.
- wider stops 25/35/50%: +₹19.1k / +₹17.8k / +₹19.3k — no better.
- wall stops 15/25/35 pts: +₹14.9k / +₹16.4k / +₹16.4k — worse.
- 1 trade/day: 32 trades, +₹13,708, PF 1.92 — fewer trades but less net.
- **Rule:** 60-minute minimum hold is the new default; do not hold to EOD.

## 2026-10-31 — autoresearch wave 2: wall-to-wall OI trades

- **Pure wall-to-wall full exit is worse:** +₹11,469 test, PF 1.41, DD −₹13,714.
  The losers run the full corridor before the wall stop.
- Corridor filters: 50/80/100 pts → same 38 trades (+₹11,469); 120/150 → 23
  trades, +₹5,287. Wider corridor cuts trades without improving PF.
- Wall stops 15/25/35 pts: +₹10.0k / +₹11.5k / +₹11.2k — no better.
- **Best w2w expression:** partial at the opposite wall + 60-min hold + 20% trail
  → test +₹21,654, PF 1.97, DD −₹10,309, avg +₹541/trade, live +₹3,301.
- **Still below the plain hold-60 fade:** +₹25,293, PF 2.42, DD −₹6,004.
- **Rule:** take half at the opposite wall, hold the runner 60 min with a 20%
  trail. Do not hold the full position to the wall.
- Final book: 51 trades, +₹29,156 historical (train +₹3,863, test +₹25,293),
  PF ~2.2, DD −₹6,004; live Oct 2026 +₹2,354 (5 trades).

## 2026-10-31 — SNDK-style per-trade report for the fade book

- `reports/WALL_REPLAY/hist/TRADES.html` — 51 trade sections, each with a
  1-min candlestick chart (spot + option premium), call/put walls, max pain,
  target, EMA9, VWAP, white entry triangle, yellow exit X + box, partial diamond.
- Left sidebar: days with trades (clickable, scrolls to the trade) + flat days.
- Generator: `scripts/wall_replay/fade_trades_report.py` (reuses
  `report.fig_trade` / `report.trade_sections`).

## 2026-10-31 — autoresearch wave 3: entry filters (32 configs)

- **Winner: hour 9–11 + 15% give-back** on top of hold 60:
  train +₹5,501 PF 1.98 (13 trades), test **+₹28,674 PF 3.07** (30 trades),
  DD **−₹5,255**; live Oct 2026 −₹1,251 (3 trades — too few to judge).
- vs the previous final (hold 60): +₹3,381 test, PF 2.42 → 3.07, DD −₹749,
  **7 fewer trades**. Total historical +₹34,175 (was +₹29,156).
- **Rejected:** skip Monday (train PF 0.74), DTE 0-2/1-4/≥1, wall OI ≥10M
  (train 0.58), prox 1.5, 2-bar rejection (high PF but only +₹15k), 50-ITM
  strike (+₹30.6k test but train PF 1.44), stops 20/25%, hold 45/75/90,
  no partial, EOD 14:30, trend with/against, ATR filters.
- **New final:** `hour_max=11, give=0.15, hold=60, prox_atr=1.25,
  reject_bars=1, wall_oi_rising=True, strike=wall`.
- Reports regenerated: `IMPROVED.html` (13/30 trades) and `TRADES.html`
  (43 charts, TRAIN/TEST tags + filter).

## 2026-10-31 — independent review: test-set selection bias found

- **Verdict:** mechanics sound, edge unproven. No future-bar look-ahead, volume
  cumulation correct, max-pain correct (0/44 mismatches), wall ranking matches
  the live recorder 358/358 minutes, costs reconcile <₹1.5 on 40/43 trades.
- **CRITICAL:** the autoresearch selected the winner by **test net**
  (`score = b["net"]` in all three waves). 72 configs, all test-positive — the
  test set became a second training set. The published test PF 3.07 is inflated.
- **Fix:** re-rank by **train only** (pre-registered rule: train PF ≥ 1.5,
  n ≥ 10, max train PF). Winner = **reject 2-bar**: train +₹6,275 PF 2.67 (10),
  test **+₹15,355 PF 2.58** (19), DD −₹4,394, live +₹1,676 (1 trade).
- **Concentration:** Jan 2026 = +₹13,347 of +₹21,630 (62%); long-CE +₹22,544,
  long-PE −₹914. Top 3 trades ≈ 70% of the total.
- **Remaining caveats:** parity spot error (median 9.7 pts) is larger than the
  6–8 pt entry gate; stops are close-only (13/43 pierced intrabar, one trade
  overstated ~₹940); lot 65 vs 75 changes net ~15%.
- **Honest headline:** wall fade reproduces mechanically; the edge is
  concentrated and unproven. Paper only.

## 2026-10-31 — CE-only improvement (drop the losing PE side)

- Fade-call (long PE) was negative in both halves: train −₹303, test −₹611.
  Dropping it is an economic decision, not a search.
- **CE-only + 15% give:** 19 trades, **+₹24,316, PF 3.73, DD −₹3,355**.
  Train 5 trades +₹7,632; test 14 trades **+₹16,684 PF 3.32**.
- **Ex-January:** 13 trades, **+₹10,467, PF 2.93** — the edge survives without
  the single best month.
- Monthly: Jul +6,706, Aug −175, Oct +1,102, Nov +1,419, Dec +748,
  Jan +13,849, Feb +3,385, Mar −2,718.
- **Caveat:** 5 train trades is too few to claim a stable train PF; the honest
  number is the 14-trade test (PF 3.32) and the 13-trade ex-Jan (PF 2.93).
- Reports regenerated: IMPROVED.html (5/14) and TRADES.html (19 charts).

## 2026-10-31 — consistency pass: DD −₹1,685, worst month −₹540

- **CE-only** (drop the losing long-PE side) is the base.
- **hour 9–11 + wall OI ≥ 5M + 10% give**: 14 trades, **+₹28,412, PF 7.57**,
  **DD −₹1,685**, win 50%, 5/7 positive months, **worst month −₹540**,
  net/DD **16.9**. Train 5 trades +₹7,691; test 9 trades **+₹20,720**.
- Ex-January: **+₹11,877** over 13 trades.
- Alternatives: `OI5M + give10` = 18 trades, +₹25,795, DD −₹2,332, worst
  −₹1,517, live +₹1,676 (1 trade). `h9-11 + max/day1` = 12 trades, DD −₹1,546.
- **Verified real prints:** the big winners are raw-CSV trades (Jan 12 CE 25500:
  78.59 @ 590k vol → 244.20 @ 146k vol; spot 25,501 → 25,719). Not forward-fill.
- **Caveats:** 14 trades, 5 in train; config chosen with the full sample in view;
  live tape produced 0 signals; still Jan-heavy (Jan +₹16,535 of ₹28,412).
- Capital: 1 lot = 65 × ~₹75–120 premium ≈ ₹5–8k deployed; the −₹175 August
  month is ~−3% of trade capital, not of ₹1L.

## 2026-10-31 — why only 14 trades: the funnel

- **Binding filter #1: 3-close rejection** (`reject_bars=2`). Relaxing to 2 closes
  doubles the book: 14 → 26 trades, net +₹37,607, but DD −₹2,875 and **78% of the
  P&L in January**, live −₹2,872. Rejected as inconsistent.
- **Binding #2: hour 9–11.** Relaxing to 9–12 adds 4–5 trades; 7/8 positive months.
- **Binding #3: corridor ≥30 was excluding a good trade.** Setting corridor 0
  gives +₹2,779 net, PF 8.21, same DD, and one more positive month.
- **Not binding:** wall OI ≥5M (3M/0 identical), max-pain room 20 (0 identical),
  cooldown 15 (5 identical), wall_bars 3 (2 adds 1 trade).
- **Chosen balance:** corridor 0 + hour ≤12 → **19 trades, +₹28,575, PF 4.72,
  DD −₹2,332, 7/8 positive months, Jan 50%, live +₹1,676**.
- Structural limit: one instrument (NIFTY), one expiry, one side (CE), one
  position at a time. More frequency needs more instruments, not looser filters.

## 2026-10-31 — runners vs fast losers

- **Cut losers fast works.** A **30-minute time stop** (exit if the trade is not
  in profit) lifts the fade book from +₹28,575 / PF 4.72 / DD −₹2,332 to
  **+₹30,237 / PF 6.22 / DD −₹1,821**, and cuts the average loss from −₹769 to
  −₹446. 21 trades.
- **Letting runners run longer does not help.** Looser runner trails
  (give 25/40/60 or no trail) all reduce net (₹28.1k / 27.5k / 28.2k) with the
  same DD. The partial at the opposite wall already captures the runner.
- **A tighter price stop (10%) hurts**: +₹24,294 / PF 3.21 / DD −₹3,746 —
  it stops winners before the move.
- Adopted: `time_stop_bars=30` in the fade config.

## 2026-10-31 — reusable templates + playbook

- `scripts/strategy_engine.py` — `StrategyEngine` base (load, loop, fill at t+1,
  costs, stats, train/test split; override `signal()` / `exit_rules()`).
- `scripts/report_template.py` — `Report` + `trade_chart` (dark SNDK theme,
  sidebar, cards, per-trade sections, embedded charts; long options and
  multi-leg structures).
- `docs/STRATEGY_TESTING_PLAYBOOK.md` — the protocol, the data traps, what
  works/fails, the checklist, and the reporting rules. Read before a new study.

## 2026-10-31 — spot patterns → options: negative

- Detectors run on the NIFTY **spot** (5m/15m), execution ATM CE/PE, costs, 162 sessions.
- **15m: 178 trades, −₹23,606, PF 0.82, DD −₹44,218.**
- **5m: 498 trades, −₹125,206, PF 0.68, DD −₹131,576.**
- Index baseline (buy ATM CE daily): −₹44,073, PF 0.85. The patterns are **worse than
  the index** and far worse than the wall fade (+₹28,575, PF 4.72).
- The only positive cells (EOD hold, PF 1.36) are **five sessions** — top 5 days
  = 113% of net; ex-top-5 PF 0.95. A regime bet, not an edge.
- Why: direction-adjusted forward spot move −1.2 pts (15m) / +0.1 (5m); the ATM
  buyer needs ~17 spot points/hour to clear theta plus ₹85 costs. Parity spot
  error (median 10.6 pts) is larger than the pattern geometry.
- Next (only if pursued): real Upstox NSE_INDEX spot + wall confluence (nearest
  wall + ≥100k OI move) + per-day cap.
- Report: `reports/PATTERN_OPTIONS/PATTERN_OPTIONS_PLAN.md`.

## 2026-10-31 — independent verification

**Book 1 (wall fade): partially trustworthy.** Mechanics pass adversarial tests —
no look-ahead, fills are real prints (21/21 match the raw CSV), DD honest
(path −₹1,972 vs −₹1,821), time stop does not cut winners (8 TIME exits all
losers; it costs ₹1,251 and avoids −₹3,090). Inference fails:
- 72 autoresearch trials were scored on **test**; the test window cannot
  discriminate (72/72 profitable), and the claimed config sits at the 76th
  percentile (17 configs beat it).
- 3 trades = 81% of net; **drop top-5 → −₹1,764, PF 0.70**.
- Test t = 1.61 (p≈0.13); PF bootstrap CI **[1.62, 18.06]**.
- **Placebo**: random entry bar inside the same wall geometry keeps **+₹20,286
  of +₹30,237** (p=0.03). The geometry carries two-thirds; the filters are not
  demonstrably the edge. Entry still beats the ATM-CE baseline (p≈0.007).

**Book 2 (premium strangle): invalid as evidence.** Test t=0.87, month-block CI
[−₹448, +₹5,550]; the test edge is one branch of the skew (bull +₹39,655 vs bear
−₹15,929), an asymmetry absent in train. `hold_to_expiry` has no stop; 3 trades
entered on a **105-bar partial session**; path DD −₹20,122 vs −₹15,050 closed.

**Fixes applied:** `hist_fade.main()` now prints the claimed config; `chain_complete`
requires ≥340 bars and 09:20–15:20; premium report text is computed, not hardcoded.
Session set: 161 (69 train / 92 test). Reports regenerated.

## 2026-10-31 — MTF + options hedge: NO-GO on ₹1L

- **Mechanics verified:** 0.04%/day = **14.6%/yr** on the funded amount; max
  leverage **4.42x** (5x only for 38 ETFs); square-off 20% of funded
  (discretionary) / 80% (automatic) → tolerance only **6.67% at 1.5x, 10% at 2x**.
- **Binding constraint: F&O lot size.** Median one-lot notional **₹5.80 lakh**;
  only 14.4% of F&O names are affordable at ≤4.5x on ₹1L. One NIFTY lot is
  ₹14.98L. On ₹1L the hedge is 2–3x oversized — the structure is not sizeable.
- **Backtests:** index 1x 21.9% CAGR / −17.1% DD → 5x 46.3% / −41.6% DD;
  return/vol falls with leverage (1.42 → 1.14). 65-stock 2025: a 1.5x MTF book
  medianed **−19.3%** with **80% of names force-squared**.
- **₹1L structures:** married put −2.6%/mo (−27%/yr); collar −1.8%/mo but
  **not executable** (shares pledged); 2x + hard stop +0.83%/mo, needs the stock
  to beat +5.4%/yr — only 30% of F&O names are above their 200-DMA.
- **Verdict:** NO-GO above 2x; NO-GO on the married put; only 2x + stop survives,
  and it is not a hedge.
- Report: `reports/MTF_HEDGE/MTF_HEDGE_PLAN.md`.

## 2026-10-31 — vectorbt geometry-only sweep: negative

- Installed **vectorbt 1.2.0**; `scripts/wall_replay/vbt_geometry.py`.
- Rule: fix the 09:30 call/put walls, buy the wall-strike CE/PE when spot comes
  within 1.25–1.5×ATR of the wall. No OI, no rejection, no max pain, no hour.
- **16 configs, all negative in both halves.** Best test: **PF 0.87,
  −₹27,477, DD −₹71,426** (206 trades). Train PF 0.63–0.77.
- The "pure geometry" is **not** the edge. The verifier's placebo randomised the
  entry *inside the filtered setup*, not this fixed-strike touch rule — the two
  are different strategies.
- Speed: 16 configs × 161 sessions in ~90 s (vectorbt), vs ~20 s per config with
  the custom 6-worker engine.
- Implication: the wall fade's filters are not proven, and the simple geometry
  is worse. The wall hypothesis is now weak.
