# Continuous US-index causal autoresearch

Started 30 Dec 2026, 01:56 PM IST. Strictly causal next-bar-open, stop-first, costs deducted, NQ $4 / MNQ $2 / MES $4 round-turn, cash-index $0.5/pt friction proxy. Stop file: `/workspaces/test-rag/.agent-artifacts/w-m-research/stop-continuous-us`.

Only rules passing TRAIN>0, TEST>0, TEST WR>=55%, ex-top-3>0 and >=70% positive years are logged here; every wave is in `continuous-us.jsonl`.

| Wave (IST) | Symbol/TF | Rule | TRAIN net | TEST net | TEST WR | PF | DD | Ex-top-3 | Pos years |
|---|---|---|---:|---:|---:|---:|---:|---:|---|
| 30 Dec 2026, 01:58 PM IST | MNQ=F 1h | PLATINUM 1.5xATR 1:1 | +3194.47 | +2692.31 | 63.9% | 1.47 | -12519.01 | +3878.82 | 3/3 |
| 30 Dec 2026, 02:02 PM IST | MNQ=F 1h | PLATINUM 1.5xATR 1:1 | +3194.47 | +2692.31 | 63.9% | 1.47 | -12519.01 | +3878.82 | 3/3 |
| 30 Dec 2026, 02:07 PM IST | MNQ=F 1h | PLATINUM 1.5xATR 1:1 | +3194.47 | +2692.31 | 63.9% | 1.47 | -12519.01 | +3878.82 | 3/3 |
| 30 Dec 2026, 02:11 PM IST | MNQ=F 1h | PLATINUM 1.5xATR 1:1 | +3194.47 | +2692.31 | 63.9% | 1.47 | -12519.01 | +3878.82 | 3/3 |
| 30 Dec 2026, 02:15 PM IST | MNQ=F 1h | PLATINUM 1.5xATR 1:1 | +3194.47 | +2692.31 | 63.9% | 1.47 | -12519.01 | +3878.82 | 3/3 |
| 30 Dec 2026, 02:16 PM IST | MNQ=F 1h | PLATINUM 1.5xATR 1:1 | +3194.47 | +2692.31 | 63.9% | 1.47 | -12519.01 | +3878.82 | 3/3 |
| 30 Dec 2026, 02:19 PM IST | MNQ=F 1d | NO_STANDARD + EMA200 + 1xATR | +3930.25 | +2143.87 | 57.9% | 1.57 | -10594.77 | +2970.09 | 6/8 |
| 30 Dec 2026, 02:21 PM IST | MNQ=F 1h | PLATINUM 1.5xATR 1:1 | +3194.47 | +2692.31 | 63.9% | 1.47 | -12519.01 | +3878.82 | 3/3 |
| 30 Dec 2026, 02:23 PM IST | MNQ=F 1h | PLATINUM 1.5xATR 1:1 | +3194.47 | +2692.31 | 63.9% | 1.47 | -12519.01 | +3878.82 | 3/3 |
| 30 Dec 2026, 02:25 PM IST | MNQ=F 1d | NO_STANDARD + EMA200 + 1xATR | +3930.25 | +2143.87 | 57.9% | 1.57 | -10594.77 | +2970.09 | 6/8 |
| 30 Dec 2026, 02:27 PM IST | MNQ=F 1d | NO_STANDARD + EMA200 + 1xATR | +3930.25 | +2143.87 | 57.9% | 1.57 | -10594.77 | +2970.09 | 6/8 |
| 30 Dec 2026, 02:29 PM IST | MNQ=F 1h | PLATINUM 1.5xATR 1:1 | +3194.47 | +2692.31 | 63.9% | 1.47 | -12519.01 | +3878.82 | 3/3 |
| 30 Dec 2026, 02:32 PM IST | MNQ=F 1d | NO_STANDARD + EMA200 + 1xATR | +3930.25 | +2143.87 | 57.9% | 1.57 | -10594.77 | +2970.09 | 6/8 |
| 30 Dec 2026, 02:34 PM IST | MNQ=F 1h | PLATINUM 1.5xATR 1:1 | +3194.47 | +2692.31 | 63.9% | 1.47 | -12519.01 | +3878.82 | 3/3 |
| 30 Dec 2026, 02:38 PM IST | MNQ=F 1d | NO_STANDARD + EMA200 + 1xATR | +3930.25 | +2143.87 | 57.9% | 1.57 | -10594.77 | +2970.09 | 6/8 |
| 30 Dec 2026, 02:40 PM IST | MNQ=F 1h | PLATINUM 1.5xATR 1:1 | +3194.47 | +2692.31 | 63.9% | 1.47 | -12519.01 | +3878.82 | 3/3 |
| 30 Dec 2026, 02:44 PM IST | MNQ=F 1d | NO_STANDARD + EMA200 + 1xATR | +3930.25 | +2143.87 | 57.9% | 1.57 | -10594.77 | +2970.09 | 6/8 |
| 30 Dec 2026, 02:46 PM IST | MNQ=F 1h | PLATINUM 1.5xATR 1:1 | +3194.47 | +2692.31 | 63.9% | 1.47 | -12519.01 | +3878.82 | 3/3 |
| 30 Dec 2026, 02:50 PM IST | MNQ=F 1d | NO_STANDARD + EMA200 + 1xATR | +3930.25 | +2143.87 | 57.9% | 1.57 | -10594.77 | +2970.09 | 6/8 |
| 30 Dec 2026, 02:52 PM IST | MNQ=F 1h | PLATINUM 1.5xATR 1:1 | +3194.47 | +2692.31 | 63.9% | 1.47 | -12519.01 | +3878.82 | 3/3 |
| 30 Dec 2026, 02:55 PM IST | MNQ=F 1d | NO_STANDARD + EMA200 + 1xATR | +3930.25 | +2143.87 | 57.9% | 1.57 | -10594.77 | +2970.09 | 6/8 |
| 30 Dec 2026, 02:57 PM IST | MNQ=F 1h | PLATINUM 1.5xATR 1:1 | +3194.47 | +2692.31 | 63.9% | 1.47 | -12519.01 | +3878.82 | 3/3 |
| 30 Dec 2026, 03:01 PM IST | MNQ=F 1d | NO_STANDARD + EMA200 + 1xATR | +3930.25 | +2143.87 | 57.9% | 1.57 | -10594.77 | +2970.09 | 6/8 |
| 30 Dec 2026, 03:03 PM IST | MNQ=F 1h | PLATINUM 1.5xATR 1:1 | +3194.47 | +2692.31 | 63.9% | 1.47 | -12519.01 | +3878.82 | 3/3 |
| 30 Dec 2026, 03:07 PM IST | MNQ=F 1d | NO_STANDARD + EMA200 + 1xATR | +3930.25 | +2143.87 | 57.9% | 1.57 | -10594.77 | +2970.09 | 6/8 |
| 30 Dec 2026, 03:09 PM IST | MNQ=F 1h | PLATINUM 1.5xATR 1:1 | +3194.47 | +2692.31 | 63.9% | 1.47 | -12519.01 | +3878.82 | 3/3 |
| 30 Dec 2026, 03:12 PM IST | MNQ=F 1d | NO_STANDARD + EMA200 + 1xATR | +3930.25 | +2143.87 | 57.9% | 1.57 | -10594.77 | +2970.09 | 6/8 |
| 30 Dec 2026, 03:14 PM IST | MNQ=F 1h | PLATINUM 1.5xATR 1:1 | +3194.47 | +2692.31 | 63.9% | 1.47 | -12519.01 | +3878.82 | 3/3 |
| 30 Dec 2026, 03:18 PM IST | MNQ=F 1d | NO_STANDARD + EMA200 + 1xATR | +3930.25 | +2143.87 | 57.9% | 1.57 | -10594.77 | +2970.09 | 6/8 |
| 30 Dec 2026, 03:20 PM IST | MNQ=F 1h | PLATINUM 1.5xATR 1:1 | +3194.47 | +2692.31 | 63.9% | 1.47 | -12519.01 | +3878.82 | 3/3 |
| 30 Dec 2026, 03:24 PM IST | MNQ=F 1d | NO_STANDARD + EMA200 + 1xATR | +3930.25 | +2143.87 | 57.9% | 1.57 | -10594.77 | +2970.09 | 6/8 |
| 30 Dec 2026, 03:25 PM IST | MNQ=F 1h | PLATINUM 1.5xATR 1:1 | +3194.47 | +2692.31 | 63.9% | 1.47 | -12519.01 | +3878.82 | 3/3 |
| 30 Dec 2026, 03:29 PM IST | MNQ=F 1d | NO_STANDARD + EMA200 + 1xATR | +3930.25 | +2143.87 | 57.9% | 1.57 | -10594.77 | +2970.09 | 6/8 |
| 30 Dec 2026, 03:31 PM IST | MNQ=F 1h | PLATINUM 1.5xATR 1:1 | +3194.47 | +2692.31 | 63.9% | 1.47 | -12519.01 | +3878.82 | 3/3 |
| 30 Dec 2026, 03:35 PM IST | MNQ=F 1d | NO_STANDARD + EMA200 + 1xATR | +3930.25 | +2143.87 | 57.9% | 1.57 | -10594.77 | +2970.09 | 6/8 |
| 30 Dec 2026, 03:37 PM IST | MNQ=F 1h | PLATINUM 1.5xATR 1:1 | +3194.47 | +2692.31 | 63.9% | 1.47 | -12519.01 | +3878.82 | 3/3 |
| 30 Dec 2026, 03:40 PM IST | MNQ=F 1d | NO_STANDARD + EMA200 + 1xATR | +3930.25 | +2143.87 | 57.9% | 1.57 | -10594.77 | +2970.09 | 6/8 |
| 30 Dec 2026, 03:42 PM IST | MNQ=F 1h | PLATINUM 1.5xATR 1:1 | +3194.47 | +2692.31 | 63.9% | 1.47 | -12519.01 | +3878.82 | 3/3 |
| 30 Dec 2026, 03:46 PM IST | MNQ=F 1d | NO_STANDARD + EMA200 + 1xATR | +3930.25 | +2143.87 | 57.9% | 1.57 | -10594.77 | +2970.09 | 6/8 |
| 30 Dec 2026, 03:48 PM IST | MNQ=F 1h | PLATINUM 1.5xATR 1:1 | +3194.47 | +2692.31 | 63.9% | 1.47 | -12519.01 | +3878.82 | 3/3 |
| 30 Dec 2026, 03:51 PM IST | MNQ=F 1d | NO_STANDARD + EMA200 + 1xATR | +3930.25 | +2143.87 | 57.9% | 1.57 | -10594.77 | +2970.09 | 6/8 |
| 30 Dec 2026, 03:53 PM IST | MNQ=F 1h | PLATINUM 1.5xATR 1:1 | +3194.47 | +2692.31 | 63.9% | 1.47 | -12519.01 | +3878.82 | 3/3 |
| 30 Dec 2026, 03:57 PM IST | MNQ=F 1d | NO_STANDARD + EMA200 + 1xATR | +3930.25 | +2143.87 | 57.9% | 1.57 | -10594.77 | +2970.09 | 6/8 |
| 30 Dec 2026, 03:59 PM IST | MNQ=F 1h | PLATINUM 1.5xATR 1:1 | +3194.47 | +2692.31 | 63.9% | 1.47 | -12519.01 | +3878.82 | 3/3 |
