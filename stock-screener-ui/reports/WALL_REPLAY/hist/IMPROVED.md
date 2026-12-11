# Wall fade — in-sample / out-of-sample

- train: 5 trades, net +8,243, PF 8.27, DD -1,134
- test: 16 trades, net +21,994, PF 5.72, DD -1,821
- live Oct 2026: 1 trade, net +1,676
- all historical: 21 trades, net +30,237, PF 6.22, DD -1,821

## Ladder

- break+fade: train PF 1.00 (n=112), test PF 0.64 (n=185)
- fade only: train PF 1.31 (n=17), test PF 1.49 (n=39)
- + OI rising: train PF 1.43 (n=10), test PF 2.77 (n=19)
- final: train PF 8.27 (n=5), test PF 5.72 (n=16)

## Trades

| entry | signal | option | entry | exit | reason | net |
|---|---|---|---|---|---|---|
| 2025-07-21T09:36 | fade put | CE 24900 | 121.0 | 227.8 | STOP | +6,765 |
| 2025-08-26T10:23 | fade put | CE 24800 | 74.5 | 62.5 | STOP | -861 |
| 2025-08-26T11:48 | fade put | CE 24800 | 69.8 | 66.8 | TIME | -273 |
| 2025-08-29T09:52 | fade put | CE 24500 | 117.3 | 142.0 | STOP | +1,510 |
| 2025-10-31T11:11 | fade put | CE 25800 | 117.2 | 135.5 | STOP | +1,102 |
| 2025-11-03T09:35 | fade put | CE 25700 | 99.7 | 122.9 | STOP | +1,419 |
| 2025-12-17T12:31 | fade put | CE 25800 | 135.2 | 132.3 | TIME | -277 |
| 2026-01-09T12:54 | fade put | CE 25700 | 101.4 | 101.0 | TIME | -116 |
| 2026-01-12T11:54 | fade put | CE 25500 | 78.6 | 253.2 | STOP | +11,584 |
| 2026-01-14T10:42 | fade put | CE 25700 | 144.4 | 136.8 | OPPOSITE | -592 |
| 2026-01-23T09:57 | fade put | CE 25300 | 123.1 | 116.8 | OPPOSITE | -502 |
| 2026-01-23T12:12 | fade put | CE 25200 | 119.8 | 116.6 | TIME | -294 |
| 2026-01-27T11:03 | fade put | CE 25000 | 76.8 | 171.2 | STOP | +6,045 |
| 2026-02-06T10:40 | fade put | CE 25500 | 124.3 | 120.0 | OPPOSITE | -369 |
| 2026-02-06T10:58 | fade put | CE 25500 | 123.8 | 192.8 | STOP | +4,312 |
| 2026-02-27T10:56 | fade put | CE 25300 | 119.7 | 118.8 | TIME | -151 |
| 2026-02-27T11:59 | fade put | CE 25300 | 117.7 | 113.2 | OPPOSITE | -381 |
| 2026-03-04T10:46 | fade put | CE 24400 | 335.2 | 334.6 | TIME | -158 |
| 2026-03-04T12:56 | fade put | CE 24400 | 320.6 | 419.1 | STOP | +3,294 |
| 2026-03-06T11:35 | fade put | CE 24600 | 220.8 | 211.9 | TIME | -676 |
| 2026-03-23T12:35 | fade put | CE 22500 | 237.2 | 221.2 | TIME | -1,146 |
