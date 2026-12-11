# NIFTY Options Desk — Playbook & Living Learnings

> Living document. Update it **after every session** (or whenever a new tool /
> mistake is found). Two sections: **Usage** (how to check the market) and
> **Learnings** (what actually worked / failed). The ledger
> (`agent_ledger.md`) holds the narrative; this file holds the repeatable
> procedure.

---

## 1. Cadence (hard rules)

| Rule | Value |
|---|---|
| **Main session** | **trading only** — entries, exits, risk, market reads |
| **Code fixes** | spawn a subagent, model **`opencode/deepseek-v4.1-flash-free`** ($0/M); subagents are git-forbidden |
| Market poll | **≤ 15 s** between checks while a position is open (the manager polls at 10 s) |
| **Chopping tape** | **arm a background level watcher** (`scripts/watch_levels.py`) — **only when flat or the position is in a quiet range**; re-arm after every trigger |
| **Position on + price moving** | **actively read the chain**: `desk_check.py --unusual` + latest bursts every 2–5 min; the watcher alone is NOT enough |
| No new entry | first **20 min** after open (opening-drive veto) |
| Flat | **15:10** IST (force-exit safety net); EOD report after 15:30 |
| Holding period | **Intraday only** — every trade opens and closes in the same session. No overnight carry. Expiry is a **gamma/liquidity** choice, not a hold-to-expiry plan: judge `delta x expected intraday points` vs spread + costs, ignore expiry break-even and held-to-expiry `pop`. |
| Fill honesty | long buys at **ask**, long sells at **bid**; short sells at **bid**, buys back at **ask** |
| Stop placement | **beyond the level being traded**, never inside the path |
| Correlation | max **2** concurrent long-premium legs per side (CE/PE) |
| Record | every discretionary trade → `options_paper.manual` (`enter` / `exit`) |

If a check takes longer than 15 s, split it: spot first, then the rest.

---

## 2. Usage — copy/paste checks

> **Tooling rule (learned 2026-10-21): use the existing scripts.** Routine
> checks go through `scripts/agent_options_check.py`, `scripts/nifty_drivers.py`,
> `scripts/trade_audit.py` and the news endpoint — not ad-hoc heredocs. Position
> management goes through `scripts/agent_desk_manager.py` (live) and the
> `options_paper.manual` CLI (enter/exit/status/trigger). Reach for a one-off
> snippet only for genuine research, then fold the result back into a script.

All commands run from `stock-screener-ui/` with the project venv
(`.venv/bin/python`). Front expiry in this cycle: **2026-11-03** (6 DTE).
We still trade it **intraday only** — the expiry is chosen for liquidity and
responsiveness, never held to expiry.

### 2.1 Live spot + option chain (Upstox V3)

```bash
.venv/bin/python - <<'PY'
import sys; sys.path.insert(0,'scripts')
import agent_desk_manager as M
h={"Authorization": f"Bearer {M._token()}", "Accept": "application/json"}
ch=M._chain(h); spot=float(ch['spot']); print("SPOT", spot)
for row in ch['rows']:
    k=float(row['strike_price'])
    if abs(k-spot) <= 200:                      # window around ATM
        pe=row['put_options']['market_data']; ce=row['call_options']['market_data']
        print(int(k), "PE", pe.get('bid_price'), pe.get('ask_price'),
              "| CE", ce.get('bid_price'), ce.get('ask_price'))
PY
```

Notes:
- `_chain` is `GET /v2/option/chain?instrument_key=NSE_INDEX|Nifty 50&expiry_date=…`.
- `_quotes` only covers the configured strangle strikes; read `ch['rows']`
  directly for anything else.
- **Bid/ask is the executable price.** LTP and the 1-min tape lag 5–60 s.
- Thin strikes (e.g. 22,700 PE) can print a 5-point jump between reads — poll
  twice before calling a move.

### 2.2 One-shot desk check — **start here**

```bash
.venv/bin/python scripts/desk_check.py          # one command, one screen
.venv/bin/python scripts/agent_options_check.py # deeper greeks/SETUP view
```

`desk_check.py` prints spot / ATM / straddle / VIX, IV vs RV / 25Δ skew, GEX
regime + flip + resistance + fuel, the strike ladder, **breadth** (Nifty, Bank,
Midcap, Smallcap, Nifty 500), open positions with mark/P&L/stop, and the
realised manual-vs-coded split. Options: `--date`, `--strikes`, `--no-breadth`,
`--json`, `--base-url`.

Prints: spot / ATM / straddle, ATM greeks (Δ Γ Θ V), GEX regime + flip,
positioning, EMAs, 5m/10m momentum, TWAP proxy, session high/low, RSI, IV vs RV,
OI walls, max pain, P&L (realised / open / all-in), and a `SETUP:` verdict.

### 2.3 NIFTY movers / why the index moved

```bash
.venv/bin/python scripts/nifty_drivers.py
```

Constituent contribution table vs previous close **and** vs today's open
(`fade%`). Use it to explain a move (e.g. 2026-10-21: banks — BAJFINANCE −3.8%,
AXISBANK −2.1%, ETERNAL −3.4% — led the fade).

### 2.4 1-minute tape (structure, momentum, regime)

```bash
.venv/bin/python - <<'PY'
import json
from pathlib import Path
rows=[json.loads(l) for l in Path("experiments/data/nifty_tape/2026-10-21.jsonl").read_text().splitlines() if l.strip()][-15:]
prev=None
for r in rows:
    sp=r.get('spot'); ch='' if prev is None else f"{sp-prev:+7.1f}"
    print(r['t'][11:19], f"{sp:8.1f}", ch, "atm", r.get('atm_strike'))
    prev=sp
PY
```

Read the **whole run**, not just the last bar: higher-highs/lower-lows,
mitigation of prior levels, and where the unmitigated gaps sit (e.g. the
23,100–23,117 gap left at 09:44 was the day's upside magnet / failure point).

### 2.5 Discretionary ledger

```bash
.venv/bin/python -m options_paper.manual status
.venv/bin/python -m options_paper.manual enter --opt PE --strike 22700 \
  --premium 119.85 --stop 92 --target 230 --tag breakdown-fuel --reason "..."
.venv/bin/python -m options_paper.manual exit --premium 150 --reason "target"
```

`enter` stamps `best`/`be_trigger`/`trail_pct`; the manager ratchets the stop to
breakeven-after-costs at +8% and then trails 20% off the best print.

### 2.6 Autopilot

```bash
# status
ps aux | grep agent_desk_manager | grep -v grep
tail -f experiments/data/agent_desk/2026-10-21_manager.log
# restart
pkill -f agent_desk_manager.py
nohup .venv/bin/python scripts/agent_desk_manager.py --date 2026-10-21 \
  >> experiments/data/agent_desk/2026-10-21_manager.log 2>&1 &
```

Enforces: package TP/cut, spot covers (CE ≥ 23,220 / PE ≤ 22,780), premium
stops, the ratchet, and flatten-all at **15:10**.

### 2.7 NIFTY live report (GEX / positioning / walls)

```bash
curl -s "http://localhost:8765/api/reports/nifty/live" -o /tmp/nifty_live.json
```

Key fields (5 s TTL, live Upstox chain):
- `spot`, `pcr_oi`, `pcr_vol`, `max_pain`
- `walls.calls` / `walls.puts` (OI)
- `gex.regime` (`short`/`long`), `gex.zero_cross` (flip),
  `gex.levels.support|resistance|fuel_down|fuel_up`,
  `gex.top_positive|top_negative`
- `positioning.verdict|state|flow|initiated|bear_cr|split_pct`

**Bottom checklist (all must be true; a pause is not a bottom):**
1. Reclaim the 30-min mean **and** EMA20 (e.g. 22,829 / 22,843 today).
2. Higher low above the session low, then a higher high.
3. 5m momentum positive, 10m turning up.
4. GEX: a positive-gamma support forms below spot and the regime stops being
   `short` (or price reclaims the flip).
5. Positioning flow stops being one-sided (today `bear_cr` = 98.7%).

Until then, treat bounces as counter-trend and keep stops beyond the level.

### 2.8 Breadth — midcap / smallcap / Nifty 500 (sentiment)

Exact Upstox index keys:
`NSE_INDEX|Nifty 50`, `NSE_INDEX|Nifty Bank`, `NSE_INDEX|NIFTY MIDCAP 150`,
`NSE_INDEX|Nifty Smallcap 500`, `NSE_INDEX|Nifty 500`.
Last price: `/v2/market-quote/ltp`. Previous close: `/v2/historical-candle/{key}/day/{today}/{today-4}`
(the `ltp` feed's `close_price` is 0; the candle endpoint works).

**Read the gradient, not one number:**
- smallcap < midcap < Nifty 500 < Nifty 50 on a down day = **broad risk-off**,
  trend continuation, do not buy the dip.
- smallcap > midcap > large cap = risk appetite returning, possible bottom.
- Today (12:20): NIFTY −0.63%, Bank −1.27%, Nifty 500 −1.28%,
  **Midcap 150 −1.85%, Smallcap 500 −2.65%** → clean risk-off.

### 2.9 IV / vol surface (before every entry)

From `/api/reports/nifty/live`: `strikes[].ce.iv|delta|vega`, `strikes[].pe.*`,
`control.atm_ce_iv|atm_pe_iv|skew`, `regime.rv`.

| Signal | Rule |
|---|---|
| **IV / RV** | > 1.15 → long premium is rich: use debit spreads, take profit on longs; < 0.90 → naked long premium is cheap |
| **25Δ skew** (put IV − call IV) | > +2 vol pts = fear bid (puts expensive); < 0 = complacency |
| **Term structure** | front > back (backwardation) = stress; front < back = calm |
| **Event risk** | RBI / Fed / earnings: do not buy long premium into an IV crush |
| **Exit long premium** | when IV re-rates > 20% above entry **and** delta > 0.6 — gamma/vega are spent |

Today: ATM IV **15.26** vs RV **12.88** (ratio **1.19**), 25Δ skew **+0.7** →
rich, no panic. That is why half the 22,700 PE was sold at 157.15 (+₹2,211)
into the 22,700 level instead of holding the full size.

### 2.10 News (hourly)

```bash
curl -s "http://localhost:8765/api/news?limit=10"     # if the news modules are up
```

If the endpoint returns `News API not available` (no keys / Redis in this
environment), fall back to a web search for the session's macro headlines and
record them in the ledger. Cadence: **once per hour** (12:00, 13:00, 14:00,
15:00) plus before any new entry after a gap.

### 2.11 EOD

```bash
.venv/bin/python -m options_paper.runner eod --date 2026-10-21
```

Then append the day row to the ledger and update the **Learnings** below.

---

### 2.12b Full-chain scan — unusual activity (every 5–10 min + before every entry)

Never decide from spot + one strike. Pull **all** strikes and look for what
changed:

| Check | Field | Flag |
|---|---|---|
| **OI build** | `ce.oi_change` / `pe.oi_change` | ≥ 2M, or ≥ 15% of prior OI |
| **Turnover** | `volume / oi` | > 2× the chain median (this expiry runs 5–12× normally — compare *relative*) |
| **IV jump** | `ce.iv` / `pe.iv` | > 1.5× ATM IV, or a strike rank-shift vs the neighbours |
| **New wall** | top-3 OI per side | a strike entering the top 3 today |
| **Skew** | 25Δ put IV − 25Δ call IV | > +2 = fear bid; < 0 = complacency |
| **PCR** | `pcr_oi`, `pcr_vol` | a >0.10 shift in an hour |

**Read the sentiment label** (`ce.sentiment.label`, `pe.sentiment.label`):
- CE **SB** = call writers (cap above); PE **SB** = put writers (floor below).
- PE **LB** = put *buyers* (protection demand — not a floor).

Today's example: 22,800 CE **+4.63M** (new wall, 7.03M total), 23,000 +7.02M,
23,100 +6.46M → the bounce is capped at 22,800; 22,750/22,700 PE +2.26M/+1.85M
are buyers, not writers.

### 2.12 Levels that flip the trend (pivots + GEX + OI)

Hierarchy, top-down:
1. **Gamma flip** (`gex.zero_cross`): dealers short gamma below, long above.
   Above it, dips get dampened; below it, moves accelerate. Today 23,250.
2. **Daily pivot PP**: the session's bull/bear line. Today 22,969.73.
3. **Max pain / OI walls**: 22,900 max pain; call walls 23,000 / 23,200;
   put walls 22,500 / 22,000.
4. **Session swing**: S1/S2/S3 from the previous day's H/L/C.

**OI change tells you *who* is there** — read `strikes[].ce.sentiment.label`
and `.pe.sentiment.label`:
- CE **SB** (Short Buildup, price down + OI up) = call writers capping upside.
- PE **LB** (Long Buildup, price up + OI up) = put *buyers*, protection demand —
  **not** gamma support. Do not read rising put OI as a floor.
- PE **SB** (writers) = actual put support being sold.

Today: every CE is SB (+6.67M at 23,000), every PE is LB (+1.75M at 22,700) →
upside capped, downside hedged, **no put-writer floor**; 22,700 is a price level,
22,500 is the gamma fuel.

### 2.13 Background level watcher — the token-saving pattern

When price is chopping between two levels, **do not poll every 10 s in the main
session**. Start a background process that watches the **Upstox WebSocket** and
exits the moment a level is hit; the harness notifies the session, which then
acts. One command, no token burn while waiting.

```bash
.venv/bin/python scripts/watch_levels.py \
  --levels "below:22690:break_pe,above:22800:cut_ce" \
  --pre-pct 0.95 --min-buffer 2 --timeout 1800 \
  --out /tmp/opencode/watch_levels.json
```

Run it with the shell tool in **background mode** (`background: true`). The
process prints an `armed` line, then either:
- writes `{"triggered":true,"label":"break_pe","side":"below","level":22690,
  "trigger":22692,"spot":22691.7,"source":"ws|rest","ts":...}` and exits 0, or
- writes `{"triggered":false,...}` after `--timeout` and exits 1.

**Rules**
1. **Pre-trigger at 95%** (`--pre-pct 0.95`): fire at 95% of the distance from
   the *starting* spot, leaving a buffer for tool latency. `--min-buffer 2`
   keeps the buffer at least 2 pts on tight levels.
2. **WS first, REST fallback**: the WS runs a 20 s window, then REST at 1 s.
   The fallback still catches the break (verified 2026-10-21, 22,691.7).
3. **One watcher covers both sides**: pass both levels in `--levels`; the first
   hit wins and the label tells you what to do.
4. **After acting, re-arm** with the next levels (e.g. `above:22715:break_failed`,
   `below:22650:flush`). Never leave the desk without a watcher while a position
   is open.
5. **Do not poll the output file.** The harness notifies on completion; the JSON
   is the result. Polling it defeats the purpose.
6. **Stops are still the 60s loop's job** (`options_paper.manual.auto_manage`);
   the watcher is a *trigger* alert, not a stop-loss engine.
7. **Break entries need a 1-min bar close, not a tick.** The default watcher
   trigger fires on the live LTP (a pierce); a 2-pt pierce at a level tested
   5× is noise (2026-10-21: −₹878). Use `--require-close` for break entries;
   the tick trigger is only for sideways/exit alerts.
8. **Check the OI wall at the level before buying the break.** If the call side
   is adding at/below the level (CE SB), the break is likely to fail.
9. **Never let the watcher replace an active read while a position is open and
   price is moving.** Every 2–5 min run `desk_check.py --unusual` plus the last
   few bursts; OI can invalidate a break before the price stop does
   (2026-10-21: 22,700 CE +3.57M + a −670K put unwind = the break failed;
   the PE was cut at 160.9 before the 155 stop).

### 2.14 Upstox official analytics + exact costs (new)

```bash
.venv/bin/python scripts/upstox_intel.py --news-limit 5   # OI, ΔOI, max-pain, PCR, FII/DII, news
.venv/bin/python scripts/trade_cost.py --opt CE --strike 23000 --expiry 2026-10-27 \
  --side SELL --qty 65 --price 70.45                       # exact margin + round-trip charges
```

- `upstox_intel.py` uses the official `/market/oi`, `/change-oi`, `/max-pain`,
  `/pcr`, `/fii`, `/dii` and `/news` endpoints. Live 2026-10-21: ΔOI calls
  +96.4M vs puts +44.4M, **FII −₹1,149 cr / DII +₹3,201 cr**, max pain 22,900.
- `trade_cost.py` uses `/charges/margin` + `/charges/brokerage`. The live API
  charges **₹30/order** (the local model assumed ₹20); `options_paper/spec.py`
  is now aligned — local round-trip **₹81.71** vs API **₹81.65**.
- **No portfolio integration** — this Upstox account has no holdings; use only
  the options-relevant APIs (chain, greeks, analytics, news, expired contracts,
  charges).

### 2.15 HTF rule (must check every entry and every exit)

Read the **1h and 15m** structure before acting:
- 1h lower highs **and** lower lows = trend intact; do not fade it on a 15m
  bounce.
- With the HTF intact, a **single intraday reclaim** of a level is a *reduce /
  widen-stop* event, not a full exit. A full cut needs an **HTF close** beyond
  the level (1h above 22,800 for a short).
- 2026-10-21: cut the PE at 160.90 on a 14-pt bounce while the 1h was still
  making lower lows; the PE was 172.5 ten minutes later — the cut cost ~₹754.

### 2.16 Pin detection (root cause of the failed PE, 2026-10-21)

Before buying a break, check for a **pin**:
- the level has been touched **≥3×** and held;
- **max pain sits above** (for a downside break) or below (for a rally);
- a **call/put wall is at the level** (writers adding), not 200 pts away.

If all three are true, the market is being **pinned into expiry**: sell the range
(short premium) and do **not** buy the break. The failed PE was entered at the
**7th–8th touch**, at **94–98% of the day's range**, with max pain 22,900 above
and 22,700 CE +3.9M — a textbook pin. The PE lost −₹878/−₹918 while the CE made
+₹523/+₹518.

Corollary: a break entry needs a **decisive close (≥10 pts) + range expansion
(≥1.2×) + volume**, **two consecutive 1-min closes beyond the level**, and the
stop **beyond the range**, not inside it. At a pin, one close below is a sweep:
2026-10-21 14:47 closed 22,650.4 (12.6 pts below 22,663) and 14:48 closed
22,663.25 back above — the PE entered on the first close lost ₹301.

### 2.17 NSE Closing Auction Session (CAS) — the 15:15–15:30 freeze is BY DESIGN

Since **3 Aug 2026**, F&O stocks stop continuous trading at **15:15** and the
closing price is discovered in the **CAS** (3:15–3:35 pm):

| Window | What happens |
|---|---|
| 15:15–15:20 | reference price (VWAP of 15:00–15:15), transition |
| 15:20–15:25 | order entry (limit + market), no trades |
| 15:25–15:30 | limit orders only, random close 15:28–15:30 |
| 15:30–15:35 | matching → **official closing price** |
| 15:35–15:50 | transition / post-close 15:50–16:00 |

**There is no continuous matching between 15:15 and 15:30** — the NIFTY index
value is **constant** (it is based on traded values), while the exchange
broadcasts an *indicative* value separately. The official close is the CAS
print. On the first CAS days the Nifty close jumped **151–200 pts** during the
auction, distorting weekly settlements.

**Desk rules:**
1. **Flat by 15:10** — never hold index options into the blind CAS window.
2. A frozen index print after 15:15 is **normal**, not a feed bug; the 15:29/15:30
   jump is the **official closing value**.
3. EOD/backtests must use the **CAS close** (2026-10-21: 22,811.35), not the
   frozen 22,738.45.
4. Heavyweight closing orders in a thin auction (HDFC/Reliance/Bharti) can mark
   the index up; that is the CAS, not manipulation per se.
5. From **7 Dec 2026** SEBI's review moves the CAS to **15:30–15:40** and index
   derivatives to 15:45 — re-check the timings then.

## 3. Pre-entry checklist (30 seconds)

0. **The three gates — all must pass, in this order.**
   - **G1 Structure:** a 1-min **close** beyond a named level (never a tick).
     Name the level out loud: "close below 22,697", "close above the day high".
     No named level → no trade.
     **A level crossed ≥3 times in the session is demoted to a range mid** and
     can never be a G1 level again that day (it is fade-bait, not structure).
     Only the *edges* of the resulting range, or a clean supply/demand shelf,
     count. 2026-10-22: 22,650 was crossed four times (10:13, 10:33, 11:03,
     12:49 up; 13:33 down) and paid follow-through exactly once — both trades
     taken at it, in opposite directions, lost.
   - **G2 Fuel:** the reason must be **fresh money** (OI building) or a squeeze
     **with fuel left** (see §3.1). Fuel already spent → no trade.
   - **G3 Price:** the premium must not have already run. If it has moved
     **>25% in the last 5 minutes**, wait for a pullback entry (the retest of
     the broken level) — never chase the extension.
   Fail any gate → stand down. "It feels like it will go" is not a gate.

1. **Structure**: read the last 15–20 1-min bars. Where is the unmitigated
   level? Is the move extending or exhausting (RSI extreme, range expansion)?
2. **Level**: is the stop **beyond** the level (wall / prior swing), not inside
   the noise? If the stop sits before the test, don't take the trade.
3. **Convexity**: cheap OTM (e.g. 22,700 PE) for a break; ATM/ITM only when
   direction is already confirmed. Never buy the exact low/high.
4. **Correlation**: does this stack a third leg in the same direction? If yes,
   skip or wait for the first leg to close.
5. **Costs**: ~₹70 round trip/lot. A 20-point premium move = ₹1,300 gross;
   anything under ~4 points net is noise.
6. **Fill**: use the live bid/ask, not LTP.
7. **Breadth**: midcap/smallcap vs NIFTY 50 — is the move broad (risk-off
   continuation) or narrow (large-cap-only, reversal risk)?
8. **Level quality + speed**: tested ≥3× today? Demand a **decisive break**
   (1-min close ≥10 pts beyond, or a failed retest) **and speed** — 5m range
   ≥1.2× median (or ROC ≥1 ATR) with volume. A slow grind into a tested level
   is a liquidity sweep, not a breakout; the short-premium side is the trade.
9. **IV**: IV/RV and 25Δ skew decide the *structure* (naked vs debit spread vs
   credit), not just the direction. Rich IV + long premium = take profit into
   the level.

### 3.1 Fuel model — the 2×2 that explains every OI alert

OI is **fuel**; the premium is the market's opinion. Read the two together and
the four cases are unambiguous:

| OI | Premium | What it is | Verdict |
|---|---|---|---|
| **building** | up | **fresh buyers** — new money, fuel still in the tank | continuation, tradeable |
| **building** | down | **fresh sellers** — new money the other way | continuation (opposite side) |
| **unwinding** | up | **writers covering** — fuel being **spent** | ⚠️ squeeze: tradeable **only** with a structure break, and only *early* |
| **unwinding** | down | **longs liquidating** — fuel spent, capitulation | ⚠️ often the **end** of the move; look for the floor, don't chase |

**The trap (2026-10-22, 11:13):** a *call unwind* prints as "CE premium up →
BUY CE". At 11:13 the spot was at the **day high (22,779)**, call OI fell
−162k at the 22,700 strike, the CE premium rose +5.90 — that is **call writers
covering at the top**, fuel spent, and the market topped 22,780.35 **two
minutes later**. The same shape at 11:44 (put unwind, PE +6.85) **worked**,
because the spot had already **closed below the 22,697 pivot** — the unwind was
in the direction of a confirmed break.

**So the rule that separates them — and it is one line:**

> An unwind (premium up, OI down) is **only** a buy when the underlying has
> **closed beyond structure in that same direction**. Otherwise it is a
> **liquidity event**, and at the extreme of the range it is the **end** of the
> move, not the start.

Two extra guards from the same day:
- **Position in the range decides direction.** A covering squeeze at the day's
  high (with the wall above) is exhaustion; the same squeeze at a broken pivot
  is momentum. Same OI print, opposite trades.
- **Fuel spent ≠ fresh.** Two consecutive minutes of the same unwind = the tank
  is empty. A squeeze trades on the *first* unwind, not the third.

**The intuitive label grammar** (what an alert must say to be usable):

```
WHAT   fresh money | writers covering | longs liquidating
WHERE  vs WHICH level, and are we at the range extreme?
WITH   aligned with the structure, or against it?
GUARD  what invalidates it (the level), plus SL / TGT / qty
```

Example of a usable alert:

> `PUT UNWIND @ 22,688 (below the 22,697 pivot) · fuel spent, trend-aligned ·
> → BUY PE 22,700 while spot stays below 22,697 · SL 112.65 · TGT 225.30`

versus the unusable one we shipped today:

> `BUY PE 22,700 · qty 130 · ENTRY 150.20 · SL 112.65 · TGT 225.30`

The second one states a *conclusion* with no *reason*, no *location* and no
*invalidation* — so a covering event at the day's high and a real breakdown
print identically. A signal without its reason cannot be sized, and cannot be
not traded.

---

## 4. Learnings

### 2026-10-21 — the coded book's failures and the fixes

**Accounting trap:** the checker's "realized" is *all* `options_paper_agent`
trades, not just coded. Split by manual vs coded before drawing conclusions.

**Why the coded book lost (11 trades, −₹6,419):**
1. Payoff < win rate — avg win ₹1,241 vs avg loss ₹2,018 (0.62) at 50%.
2. Two entries, one risk — 09:32/09:33 longs were the same opening-drive bet,
   both stopped at 10:06 (−₹2,674, −₹3,398).
3. `TIME` was the losing exit — 8 of 10 exits at 15 min cut +₹2,013 / +₹1,753
   runners and held the losers.
4. The old trail (20% off peak) could sit **below entry** for small peaks.
5. Costs ₹70 × 10 = ₹700 (18% of the gross loss) at a 0.62 payoff.
6. Long premium in chop — the 10:40 trade lost ₹671 with spot −0.11%/5m.

**Shipped (63 tests green):**
- `be_trigger_pct=0.08` → stop lifts to **breakeven-after-costs**, then trails
  20% off the best print (monotonic; `strategies.py`, `manual.py`, manager).
- `TIME` only closes trades that never armed.
- `open_veto_min=20` on the spot scalp.
- `cap_correlated` — max 2 concurrent long legs per side.
- 30-min trend filter on the scalp (no CE below the mean / PE above it).

**Counterfactual on today's tape (dry-run, not booked):**

| book | trades | net |
|---|---|---|
| as booked (old code) | 11 | −₹6,419 |
| new exits | 9 | +₹791 |
| + correlated cap | 7 | **+₹3,934** |

The swing came from the 09:32 CE exiting at breakeven instead of −₹3,398,
which freed the strategy to take the **09:51 PE → 11:25 (+₹5,147, TP)**.

**Remaining leak:** the 11:05 CE long (−₹2,455) passed the 30-min mean filter;
candidate for an EMA-stack gate (EMA9 < EMA20 < EMA50). Not patched yet.

### Process mistakes (today)

- **Manager package-P&L bug (fixed 11:46):** `agent_desk_manager.py` scored the
  package from the static config `ENTRY` map, so a *new long* 22,700 PE was
  marked against the *old short* entry (64.5) → a false −₹2,395 "risk cut" that
  closed a +₹1,193 short CE. Fixed: package P&L now comes from the **ledger**
  (`direction`, `entry_premium`, `qty`), and TP/cut only applies when **every**
  leg is short. Lesson: never score new trades against a static config.
- **Slept 90 s while a trade was live** — violates the ≤15 s rule. The manager
  polls at 10 s, but the agent's own checks must not stall.
- Entered a long CE at 09:40 into a level (spot back through 23,088 TWAP) with
  the stop inside the path → −₹2,119.
- Bought the opening-drive top twice (coded) → the 25% SL pair.
- Checked the 5m momentum but not the **30-min trend** on the 11:05 CE.
- Took the 22,700 PE starter at 22,830 while price sat at the session low
  (22,821) — defended by a hard stop at 92, but it is a "buy the low" risk;
  the disciplined add is on a clean 22,800 break, not before.

### What worked

- Short CE 23,100 → 23,300 rotation as the index faded; the 23,300 short ran
  55.20 → 36 and the ratchet locked it.
- Reading the *whole* 1-min run + the 23,100–23,117 unmitigated gap before
  entry.
- GEX: SHORT GAMMA below the 23,450 flip + support null = trend continuation,
  not mean reversion.
- Drivers table: banks (BAJFINANCE, AXISBANK, KOTAK) explained the fade.

---

## 5. Improvement loop (after every close)

1. Run EOD; append the day row.
2. Split P&L: manual vs coded vs all-in (never trust the aggregate).
3. Run the dry-run counterfactual with any code change; compare trade-by-trade.
4. Add **one** learning here (what worked / what failed / the rule that changes).
5. Only then patch code; restart the runner **after** the close (replay
   backfills hypothetical trades if restarted mid-session).
