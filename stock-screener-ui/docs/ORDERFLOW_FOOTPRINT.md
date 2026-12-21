# Order Flow — footprint, book heatmap and replay

`/orderflow` is a session recorder and viewer for one index future. It shows
three things the brokers actually publish, and refuses to draw the rest:

| Layer | Source | Honest label |
|---|---|---|
| Candles | the same 1-minute bars, drawn **inside** the footprint at each column | OHLC from prints |
| Footprint (buy/sell volume per price per minute) | `ltq` + best bid/ask at print time | **side inferred** |
| Book heatmap (resting size at each price over time) | 5-level book snapshots, one per second | **5-level broker book** |
| DOM ladder / last / POC / delta | the same two feeds | 5 levels, no order ids |
| Big Orders rail + markers | walls ≥ p95 of published level size; prints > p95 of print size | aggregate size only |
| Wall labels | largest resting level vs the average of the 5 levels | current book + observed age |

The reference product (Bookmap / Hedgawall) draws a deep book (40+ levels),
individual big orders and a full historical footprint. Indian retail APIs do
not publish those, so this page does not pretend to. It labels every limit in
`payload.limits` and in the footer.

## Feeds

Both standard plans are enough.

### Automatic startup (market hours)

A background task started from the API lifespan (skipped in `CI_MODE`,
disabled with `ORDERFLOW_AUTOSTART_ENABLED=0`) polls every 60 seconds:

* market open + recorder idle + a valid broker token → it starts the
  recorder for the default underlying `NIFTY` on the fyers feed within a few
  seconds of boot (`ORDERFLOW_AUTOSTART_UNDERLYING` and
  `ORDERFLOW_AUTOSTART_FEED` override the defaults);
* market closed + the task auto-started the recorder today → it stops the
  recorder so the day file is finalized;
* a recorder left running overnight (`status.date` is not today) → stopped and
  restarted for today's session;
* `RecorderUnavailable` (token expired or missing, contract unavailable) is
  logged once per 5 minutes and retried; the task never crashes;
* after the cash close, the task runs a one-time EOD backfill of today's
  historical arming events (``api/reports_api/nifty_arming``) into
  ``experiments/data/nifty_arming/{date}.jsonl``, so the manual
  ``scripts/backfill_nifty_arming.py`` is no longer needed for today; it
  remains available for historical repair/backfill. The backfill only runs
  when today's chain10s/tape/report data exists, runs off the event loop,
  and is attempted once per day (retrying on the next poll after an error);
* a recorder that reports `running: true` but has not delivered a tick for
  `ORDERFLOW_STALE_TICK_SEC` seconds (default **90**) during market hours is
  stopped and restarted with a fresh socket. This fixes Fyers
  "Connection to remote host was lost" without a manual stop/start: the SDK
  socket can stay "up" with `last_tick` frozen and its own `reconnect=True`
  does not always recover. The check falls back to `started_at` when
  `last_tick` is null, restarts regardless of who started the recorder, and
  skips the restart outside market hours. If the start itself fails the task
  logs it and retries on the next poll rather than looping.

A manual `Stop` from the page marks today as manually stopped, so the auto
task does not restart the recorder that day. Reconnecting the broker in
Settings → Brokers and an explicit `Start` clears the marker; the next poll
(or the next market day) restarts the session. The marker resets on date
change and on API restart. A recorder that is still `running: true` but has
gone stale is restarted even after a manual stop: it is not delivering data,
and the stale watchdog treats it as dead rather than deliberately idle.

### Upstox (preferred)

* `MarketDataStreamerV3`, mode `full`: LTP, LTQ, cumulative volume and the
  5-level book arrive in **one** message. This is the cleanest print stream.
* The feed is subscribed by `instrument_key` (`NSE_FO|…`), resolved from the
  broker's `/v2/instruments/search`. The local `instruments` table is not the
  source of truth: it is refreshed by a separate job and still held May 2026
  contracts while the live near month was December 2026.
* Standard plan: **2 market-data sockets**. Do not start this while two other
  Upstox streamers are live; the API returns the broker's rejection.

### Fyers (default)

* One data socket, two subscriptions: `SymbolUpdate` (LTP/LTQ/volume) and
  `DepthUpdate` (5-level book). Indices are quote-only — Fyers rejects a depth
  subscription for an index with `Index does not have market depth`, which
  used to kill the whole shared subscription batch.
* Measured on the NIFTY future: ~2.3 ticks/s vs ~0.5/s on Upstox `full`, so it
  is the default for the live feel. The trade-off is the daily token expiry and
  that quote and depth arrive as separate messages (the recorder merges them).
* The session token expires at **06:00 IST daily**; an unattended recorder
  dies with the token. Upstox's analytics token is the sturdier credential.
* Fyers TBT (50-level) is not assumed: it is a separate entitlement and its
  depth mode carries no trade prints (`docs/fyers/fyers_gotchas.md` §3).

## Broker-token surfacing

When broker health reports a disconnected token, the page uses exactly two
surfaces:

* **Primary** — the persistent `Broker token` alert under the header. It keeps
  the full reconnect sentence and stays visible on every viewport until the
  token is fixed.
* **Inline** — the `FEED` stat hint (`token expired/missing · reconnect`) for a
  compact readout beside the feed name.

There is deliberately no toast for broker health: it duplicated the alert, and
a transient toast is the wrong shape for a state that persists until the user
reconnects. A failed **Start** still toasts (and shows the request error),
because that is a one-off action result rather than a persistent condition.

## Candles + absorption view

The `Candles` toggle is the Hedgawall-style view: green/red OHLC candles
(1/5/15m), the session profile's POC / VAH / VAL and day high/low as dashed
price lines, the volume histogram, big-print bubbles, and **absorption boxes**.

Absorption is a heuristic on the prints we have, not an exchange flag:

* a sell-dominant price at/under the candle low whose close recovers →
  `Buyers absorbed selling at …` (the bid held);
* a buy-dominant price at/over the candle high whose close rejects →
  `Sellers absorbed buying at …` (the offer held);
* a single large print at that edge is kept too, and the two sources are
  de-duplicated per candle/side.

The box shows quantity, candle delta and `price held above/below`. It never
claims order IDs, individual big orders or a depth estimate — the broker gives
us five aggregate levels, so the wording stays at that level. Boxes avoid each
other and are positioned with the chart's own time/price coordinate APIs, so
they follow pan/zoom.

## Live loop and the adjustable view

* The page polls `/api/orderflow/session` every **1 s** while live (running and
  market open) and every **10 s** while paused; the book history is the heavy
  part (~380 KB at 30 minutes), so it is fetched every **third** poll and
  cached client-side; the last price, ladder, stats and prints update on every
  poll.
* The header shows `tick Ns`, the age of the newest normalized tick. A feed
  that only publishes every 2 s will read `tick 2s` even with a 1 s poll — the
  poll cannot invent ticks. That is why the feed selector defaults to Fyers.
* The **Candles** toggle mounts `lightweight-charts` on the same bars: native
  drag-to-pan, wheel-to-zoom, price-axis drag, volume histogram and big-print
  markers. The custom footprint stays available and is not rewritten.

## Why most volume can be "unknown"

`volume` is cumulative for the day. The recorder stores the **delta** between
ticks. A delta can cover several fills, but the feed only reports the *last*
trade's `ltq` and price. The recorder therefore:

1. attributes `ltq` at the current price using the touch (buy at/above the
   ask, sell at/below the bid);
2. records the remainder (`delta − ltq`) as **volume-at-price with an unknown
   side**.

This is why the page can honestly show `61% unknown side` on a busy minute.
Attributing the whole delta to one side is how a fabricated sell (or buy)
tape is produced; the old `/orderflow` stack did that.

A print strictly inside the spread stays unknown too — guessing the mid would
invent a bias the feed never reported.

## Recording format

```
experiments/data/orderflow/<YYYY-MM-DD>/<SYMBOL>.jsonl
experiments/data/orderflow/<YYYY-MM-DD>/<SYMBOL>.meta.json
```

Records are append-only:

* `{"k":"b","t":…,"b":[[price,qty,orders],…],"a":[…],"last":…,"vol":…,"cp":…}`
  — at most one full-book snapshot per second.
* `{"k":"p","t":…,"p":price,"q":qty,"s":-1|0|1,"c":0|1,"u":0|1}`
  — `c` = coalesced, `u` = unattributed remainder (not a separate print).

Replay rebuilds the exact in-memory aggregates from these records
(`SessionAggregator.from_records`). Starting the recorder again rebuilds today's
file **before** subscribing, so an API restart or a page refresh does not start
from an empty chart. The first tick after a restart is a new volume baseline;
the gap is deliberately not attributed to a side. There is no broker history to
backfill — a day is only viewable if the recorder was running.

## API

| Method | Path | Purpose |
|---|---|---|
| `GET` | `/api/orderflow/status` | recorder state, capabilities, recorded sessions |
| `POST` | `/api/orderflow/start` | `{underlying, feed, contract?}` |
| `POST` | `/api/orderflow/stop` | stop the active feed |
| `GET` | `/api/orderflow/session` | live buffer, newest file, or `?date=&symbol=` |
| `GET` | `/api/orderflow/contracts` | near-month contract per underlying |

`/session` returns `session: null` with a `reason` when there is nothing to
show — never an empty success.

## Visual rules

* OHLC candles are drawn **inside** the footprint plot at each one-minute
  column (wick + small body), so the chart is one surface, not a separate pane.
* Order-flow inks separate every role, so two things that mean different
  things never share a colour: **candles** are green/red (Candle up/down),
  **footprint volume** is emerald/rose, **liquidity walls** are cyan/violet,
  **large prints** are lime/orange (the legend splits them into **Buy print**
  and **Sell print**, since each diamond is coloured by side), and
  **POC/unusual** is amber. The page header carries the legend.
* Colour is **percentile-banded, not linear**: ordinary cells stay quiet, the
  top decile brightens, and cells at/above p99 get a yellow outline. Book walls
  at/above p95 are washed yellow instead of a linear opacity ramp.
* The heatmap is drawn first (book walls), then the numbered footprint cells.
  `Bid × Ask` puts sell on the left half and buy on the right; `Delta` fills
  the cell by buy−sell; `Volume` keeps a neutral cell with a volume rail. The
  grey rail is the unattributed share in every mode.
* Cells are annotated with the standard footprint reading: one side ≥2.5× the
  diagonal level one row away (4% noise floor) gets an amber side rail, 3 or
  more consecutive imbalances get a thicker rail. POC and the 70% value area
  are computed per bar.
* A `BAR STATS` table under the chart lists each bar's BAR, VOL, Δ and POC
  rows; it scrolls horizontally and is DOM, not a second canvas.
* Big Orders: walls ≥ p95 are drawn as bands ending in a circle with
  `ASK/BID qty · age` labels; prints > p95 are diamonds (white ring for the
  largest). The right rail lists the same walls/prints. No order ids exist in
  the feed, so this is aggregate size only.
* Hovering a column shows the nearest recorded book in the tooltip
  (`BOOK @ HH:MM:SS`, best bid/ask), matching the source's "Book at …" panel.
* The price axis is robust: the 1–99% volume band excludes a single far block
  print from stretching the chart into one pixel. The outlier still counts in
  the session high/low.
* The ladder is drawn on the same price axis as the footprint, not in a
  floating mid-centred list.
* Numbered cells need room: the renderer drops the numbers and keeps the colour
  split unless the cell width is at least 56 px, the row height at least 9 px
  and the total width at least 600 px (full-session view).
* The chart uses the `VIZ_*` palette; no hex is inlined.

## Tests

* `tests/api/test_orderflow.py` — side classification, volume-delta
  attribution, unknown remainder, sticky 5-level book, replay round-trip,
  near-month contract roll, recorder lifecycle, API auth/empty/error shapes.
* `src/pages/orderflow/footprintModel.test.ts` — row bucketing, heatmap model,
  robust price range, hit-testing.
* `src/pages/orderflow/OrderFlowPage.test.tsx` — idle/start, data render,
  stop, error and closed-market states.
* `tests/test_broker_adapter_fyers.py` — index quote-only, futures depth+quote.
