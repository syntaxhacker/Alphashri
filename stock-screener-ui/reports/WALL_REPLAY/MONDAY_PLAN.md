# Monday live paper — v3.11 wall desk

Paper only. 1 lot. Max 3. No averaging. Flat by 15:00.

## 08:45–09:15 — pre-open

1. `./start.sh` — API (uvicorn :8765) + UI (vite). Check `./start.sh status`.
2. **Token:** Settings → Connect Upstox. The API reads it DB-first
   (`broker_connections`); `.upstox_token.json` is only a fallback.
   **The current token expires Sat 31 Oct 03:30 IST — it will be dead on
   Monday. Reconnect before 09:15 or there is no tape/chain.**
3. **Tape:** `experiments/data/nifty_tape/<today>.jsonl` must be written every
   60 s after 09:15. `experiments/data/nifty_chain10s/<today>.jsonl` every 10 s.
4. **API health:** `curl -s localhost:8765/api/health`.
5. **Card:** `.venv/bin/python scripts/wall_replay/live_card.py` (after the
   first tape row). It prints the walls, OI/volume, max pain, GEX and the
   signal.

## 09:15–09:30 — blackout

No entries. The 10-29 early break was low-volume; the 9:30 rule stays.

## 09:30–15:00 — the session

- Run the card every 1–2 minutes (or after each new tape row).
- **BREAK UP / BREAK DOWN / FADE PUT / FADE CALL** → take it with the card's
  manual line:

  ```
  .venv/bin/python -m options_paper.manual enter \
    --opt CE --strike 23100 --direction LONG --premium 118.00 \
    --stop 100.30 --target 144.55 --lots 1 \
    --trail-pct 0.10 --trail-arm 0.15 --hold-min 20 \
    --tag v311 --reason "break up 23,100 · OI -300k · vol 1.2M"
  ```

- **Risk rule:** if the card prints `MAX PAIN ON THE WRONG SIDE`:
  **skip at 1 lot** (the 10-27 shape); at 2+ lots, half size.
- **Manage** with the foreground 5 s loop (no background):

  ```bash
  .venv/bin/python - <<'PY'
  import time
  from options_paper import manual
  for _ in range(6):
      tk = manual._last_tick()
      manual.auto_manage(tk)
      print(manual.describe(tk), flush=True)
      time.sleep(5)
  PY
  ```

  The card prints the **ITM entry strike** (wall −50 for a CE, +50 for a PE) —
  use its number, not the wall strike.

  The manual now honours **hold_min 20** (no trail/breakeven before 20 min),
  **trail_arm 15%**, **trail_pct 10%**. Stop and target are live from bar one.
- **Exits:** stop / target / opposite break / 15:00. The card's target is 1.5R;
  the trail is the real exit.
- **No re-entry** on the same strike within 15 min of a stop.
- **Day stop:** −2R (two full stops) → flat for the day.

## Deviations from the backtest (know them)

| backtest | live 1 lot |
|---|---|
| **ITM strike (wall ±50)** | the card prints it; the manual line uses it |
| partial half at the target | **not replicated** — the manual is all-or-nothing; the trail/target handles it |
| max-pain-wrong-side break = half size | **skip at 1 lot** (can't halve one lot); half at 2+ |
| 20-min hold + 10% trail | **now in the manual** (`--hold-min 20 --trail-arm 0.15 --trail-pct 0.10`) |
| 9:30 start / 15:00 exit | same |

## Journal

- `options_paper/journal/<today>.jsonl` (the manual writes it).
- The entry reason: the card's `why`; the exit reason: stop/target/opposite/EOD.
- Daily P&L: `python -m options_paper.manual status`; the report at the end.

## The gate

**30 forward trades at 1 lot, PF ≥ 1.3** → then 2 → 3 → 5 lots.
Do not scale on the in-sample PF 5.00.

## What to watch for on day one

- Is the tape fresh (≤ 90 s)? If not, the card is stale — do not trade.
- Does the chain volume exist at the wall? If `n/a`, **no break** (the volume
  filter is the edge).
- Is the max pain on the wrong side? Skip at 1 lot.
- Did the wall hold 3+ cards? A single-card wall is noise.
