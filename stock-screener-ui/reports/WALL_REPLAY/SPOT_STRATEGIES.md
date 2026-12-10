# Spot-signal strategies on NIFTY options — test results

Engine: `scripts/wall_replay/hist_spot.py`. Signals on the NIFTY spot,
execution on the ATM option, costs included, signal at bar t / fill at t+1.
Data: 162 complete-chain sessions, Apr 2025 → Mar 2026.
Train = Apr–Oct 2025, test = Nov 2025–Mar 2026.

## What was tested

| strategy | signal | exit |
|---|---|---|
| ORB | 09:15–09:29 range breakout | trail / target |
| VWAP trend | price crosses VWAP with EMA9 > EMA21 | trail |
| VWAP fade | price > 1.5×ATR from VWAP + rejection | target |
| PDH/PDL | prior-day high/low breakout | trail |
| max pain | spot ≥80 pts from max pain | hold to EOD |
| gap fade | open gaps >0.4% from prior close | target |
| momentum | 5-bar move > 1.5–2σ | trail |

## Results (aggressive = wide stop, trail, no fixed target)

| strategy | train n | train PF | test n | test PF | test net | test DD |
|---|---|---|---|---|---|---|
| ORB long | 156 | 1.10 | 134 | **0.81** | −24,975 | −36,565 |
| ORB short | 177 | 1.20 | 139 | **0.83** | −18,575 | −25,566 |
| VWAP long | 349 | 0.74 | 249 | 0.88 | −22,255 | −43,859 |
| VWAP short | 346 | 0.93 | 248 | 0.77 | −42,004 | −48,842 |
| PDHL long | 45 | 1.95 | 50 | 1.13 | +5,328 | −14,036 |
| PDHL short | 77 | 1.31 | 74 | 1.01 | +598 | −10,526 |
| momentum long | 737 | 0.82 | 471 | 0.87 | −41,122 | −55,385 |
| momentum short | 738 | 0.95 | 495 | 0.94 | −19,610 | −53,685 |
| max pain long | 163 | 0.84 | 123 | 1.07 | +8,853 | −29,690 |
| max pain short | 131 | 1.16 | 27 | 0.84 | −2,982 | −7,489 |

**One trade/day, wide stop, hold to EOD** made it worse, not better:
PDHL train PF 2.30 / +₹66,624 → test PF 0.91 / −₹6,997.

## The only variant positive in both halves

**PDHL + gap alignment + prior-day range ≥ 0.8%**:

- train: 16 trades, +₹5,098, PF 1.40
- test: 17 trades, +₹4,759, PF **1.18**, DD −₹9,462
- average spot capture +3.5 pts

That is a real but weak edge — not the "aggressive, high-PF, low-DD" target.

## Why the aggressive versions fail

The train half (Apr–Oct 2025) had trending sessions; the test half
(Nov 2025–Mar 2026) was choppier. Every directional breakout strategy
captured the trends in train and gave them back in test. The average spot
capture is ≈0 because the winners are few and the losers many.

## Conclusion

- **Do not trade the aggressive spot strategies.** They are regime bets.
- The **wall fade** (19 trades, PF 4.72, DD −₹2,332, 7/8 positive months)
  remains the only setup that survives train **and** test.
- If aggressive longs/shorts are wanted, the honest next step is a **regime
  switch** (ADX / realized-vol / gap regime) that turns the trend strategy on
  only in trending months — a separate research thread.
