# Worklog — fade hold study

### Run 1: baseline (51 trades) — test_net=+19744 (keep)
- train: n=14 net=+3857 PF=1.64 DD=-2686
- test:  n=37 net=+19744 PF=2.28 DD=-6004
- live:  n=5 net=+4255
- config: {}

### Run 2: hold 60 — test_net=+25293 (keep)
- train: n=14 net=+3863 PF=1.65 DD=-2670
- test:  n=37 net=+25293 PF=2.42 DD=-6004
- live:  n=5 net=+2354
- config: {'hold': 60}

### Run 3: hold 120 — test_net=+14150 (discard)
- train: n=14 net=+5650 PF=1.77 DD=-3730
- test:  n=36 net=+14150 PF=1.71 DD=-12046
- live:  n=5 net=+524
- config: {'hold': 120}

### Run 4: hold to EOD — test_net=+20225 (discard)
- train: n=14 net=+4366 PF=1.51 DD=-4376
- test:  n=36 net=+20225 PF=1.97 DD=-7246
- live:  n=5 net=-1117
- config: {'hold': 999}

### Run 5: no partial — test_net=+21968 (discard)
- train: n=14 net=+4110 PF=1.69 DD=-2686
- test:  n=37 net=+21968 PF=2.42 DD=-6004
- live:  n=5 net=+4255
- config: {'partial': False}

### Run 6: no partial + hold EOD — test_net=+20225 (discard)
- train: n=14 net=+4366 PF=1.51 DD=-4376
- test:  n=36 net=+20225 PF=1.97 DD=-7246
- live:  n=5 net=-1117
- config: {'partial': False, 'hold': 999}

### Run 7: no trail + no partial + hold EOD — test_net=+20225 (discard)
- train: n=14 net=+4366 PF=1.51 DD=-4376
- test:  n=36 net=+20225 PF=1.97 DD=-7246
- live:  n=5 net=-1117
- config: {'partial': False, 'hold': 999, 'arm': 99}

### Run 8: stop 25% — test_net=+19125 (discard)
- train: n=14 net=+3098 PF=1.43 DD=-3829
- test:  n=37 net=+19125 PF=2.13 DD=-6932
- live:  n=5 net=+6159
- config: {'stop': 0.25}

### Run 9: stop 35% — test_net=+17821 (discard)
- train: n=14 net=+2796 PF=1.37 DD=-4267
- test:  n=37 net=+17821 PF=1.98 DD=-6932
- live:  n=5 net=+6159
- config: {'stop': 0.35}

### Run 10: stop 50% — test_net=+19310 (discard)
- train: n=14 net=+3481 PF=1.50 DD=-3583
- test:  n=37 net=+19310 PF=2.15 DD=-7668
- live:  n=5 net=+6159
- config: {'stop': 0.5}

### Run 11: wall stop 15 pts — test_net=+14900 (discard)
- train: n=14 net=+4480 PF=1.84 DD=-2155
- test:  n=42 net=+14900 PF=1.79 DD=-8153
- live:  n=5 net=+3697
- config: {'wall_stop_pts': 15}

### Run 12: wall stop 25 pts — test_net=+16365 (discard)
- train: n=14 net=+3857 PF=1.64 DD=-2686
- test:  n=40 net=+16365 PF=1.87 DD=-9115
- live:  n=5 net=+5202
- config: {'wall_stop_pts': 25}

### Run 13: wall stop 35 pts — test_net=+16376 (discard)
- train: n=14 net=+3857 PF=1.64 DD=-2686
- test:  n=39 net=+16376 PF=1.87 DD=-8093
- live:  n=5 net=+5448
- config: {'wall_stop_pts': 35}

### Run 14: 1 trade/day — test_net=+13708 (discard)
- train: n=13 net=+4672 PF=1.90 DD=-2418
- test:  n=32 net=+13708 PF=1.92 DD=-8879
- live:  n=3 net=+5082
- config: {'max_per_day': 1}

### Run 15: no partial + stop 35% — test_net=+20045 (discard)
- train: n=14 net=+3049 PF=1.40 DD=-4267
- test:  n=37 net=+20045 PF=2.10 DD=-6932
- live:  n=5 net=+6159
- config: {'partial': False, 'stop': 0.35}

### Run 16: no partial + wall stop 20 — test_net=+17896 (discard)
- train: n=14 net=+4496 PF=1.80 DD=-2300
- test:  n=42 net=+17896 PF=1.92 DD=-9402
- live:  n=5 net=+5711
- config: {'partial': False, 'wall_stop_pts': 20}

### Run 17: no trail + no partial + stop 35% + 1/day — test_net=+10573 (discard)
- train: n=13 net=+11269 PF=1.96 DD=-5436
- test:  n=32 net=+10573 PF=1.43 DD=-15500
- live:  n=3 net=-2213
- config: {'partial': False, 'hold': 999, 'arm': 99, 'stop': 0.35, 'max_per_day': 1}

### Run 18: no trail + no partial + wall stop 25 + 1/day — test_net=+14115 (discard)
- train: n=13 net=+5181 PF=1.67 DD=-3730
- test:  n=32 net=+14115 PF=1.68 DD=-13392
- live:  n=3 net=-189
- config: {'partial': False, 'hold': 999, 'arm': 99, 'wall_stop_pts': 25, 'max_per_day': 1}

### Run 19: no trail + no partial + hold EOD + hour 14 — test_net=+17338 (discard)
- train: n=20 net=-359 PF=0.97 DD=-6404
- test:  n=46 net=+17338 PF=1.71 DD=-7822
- live:  n=6 net=+1712
- config: {'partial': False, 'hold': 999, 'arm': 99, 'hour_max': 14}

### Run 20: no trail + no partial + wall stop 25 + hour 14 — test_net=+13853 (discard)
- train: n=20 net=-149 PF=0.99 DD=-6193
- test:  n=50 net=+13853 PF=1.50 DD=-10338
- live:  n=6 net=+2660
- config: {'partial': False, 'hold': 999, 'arm': 99, 'wall_stop_pts': 25, 'hour_max': 14}

### W2W 1: w2w base (cor80, wallstop25, full) — test_net=+11469 (discard)
- train: n=13 net=+269 PF=1.03 DD=-5252
- test:  n=38 net=+11469 PF=1.41 DD=-13714 avg=+302
- live:  n=5 net=-170
- config: {}

### W2W 2: corridor 50 — test_net=+11469 (discard)
- train: n=14 net=+2368 PF=1.25 DD=-4433
- test:  n=38 net=+11469 PF=1.41 DD=-13714 avg=+302
- live:  n=5 net=-170
- config: {'min_corridor': 50}

### W2W 3: corridor 100 — test_net=+11469 (discard)
- train: n=13 net=+269 PF=1.03 DD=-5252
- test:  n=38 net=+11469 PF=1.41 DD=-13714 avg=+302
- live:  n=5 net=-170
- config: {'min_corridor': 100}

### W2W 4: corridor 120 — test_net=+5287 (discard)
- train: n=5 net=+2071 PF=1.55 DD=-2340
- test:  n=23 net=+5287 PF=1.29 DD=-13184 avg=+230
- live:  n=4 net=-1521
- config: {'min_corridor': 120}

### W2W 5: corridor 150 — test_net=+5287 (discard)
- train: n=5 net=+2071 PF=1.55 DD=-2340
- test:  n=23 net=+5287 PF=1.29 DD=-13184 avg=+230
- live:  n=4 net=-1521
- config: {'min_corridor': 150}

### W2W 6: wall stop 15 — test_net=+10017 (discard)
- train: n=13 net=+1158 PF=1.13 DD=-4600
- test:  n=40 net=+10017 PF=1.38 DD=-12202 avg=+250
- live:  n=5 net=-1137
- config: {'wall_stop_pts': 15}

### W2W 7: wall stop 35 — test_net=+11195 (discard)
- train: n=13 net=-966 PF=0.91 DD=-6384
- test:  n=37 net=+11195 PF=1.39 DD=-13126 avg=+303
- live:  n=5 net=-167
- config: {'wall_stop_pts': 35}

### W2W 8: trail on (arm15, give20) — test_net=+16048 (discard)
- train: n=13 net=+1535 PF=1.27 DD=-2446
- test:  n=40 net=+16048 PF=1.72 DD=-10309 avg=+401
- live:  n=5 net=+3301
- config: {'arm': 0.15, 'give': 0.2, 'hold': 60}

### W2W 9: cor100 + wallstop35 — test_net=+11195 (discard)
- train: n=13 net=-966 PF=0.91 DD=-6384
- test:  n=37 net=+11195 PF=1.39 DD=-13126 avg=+303
- live:  n=5 net=-167
- config: {'min_corridor': 100, 'wall_stop_pts': 35}

### W2W 10: cor120 + wallstop35 — test_net=+4364 (discard)
- train: n=5 net=+1806 PF=1.45 DD=-2853
- test:  n=22 net=+4364 PF=1.23 DD=-13021 avg=+198
- live:  n=4 net=-1518
- config: {'min_corridor': 120, 'wall_stop_pts': 35}

### W2W 11: 1 trade/day — test_net=+10504 (discard)
- train: n=12 net=+1172 PF=1.14 DD=-4349
- test:  n=32 net=+10504 PF=1.42 DD=-15244 avg=+328
- live:  n=3 net=-189
- config: {'max_per_day': 1}

### W2W 12: cor100 + 1/day — test_net=+10504 (discard)
- train: n=12 net=+1172 PF=1.14 DD=-4349
- test:  n=32 net=+10504 PF=1.42 DD=-15244 avg=+328
- live:  n=3 net=-189
- config: {'min_corridor': 100, 'max_per_day': 1}

### W2W 13: cor120 + 1/day — test_net=+8149 (discard)
- train: n=4 net=+2974 PF=2.04 DD=-1438
- test:  n=19 net=+8149 PF=1.53 DD=-10914 avg=+429
- live:  n=3 net=-189
- config: {'min_corridor': 120, 'max_per_day': 1}

### W2W 14: hour 14 — test_net=+8091 (discard)
- train: n=18 net=-3800 PF=0.72 DD=-6215
- test:  n=49 net=+8091 PF=1.25 DD=-14574 avg=+165
- live:  n=6 net=+2660
- config: {'hour_max': 14}

### W2W 15: cor100 + hour14 — test_net=+8091 (discard)
- train: n=18 net=-3800 PF=0.72 DD=-6215
- test:  n=49 net=+8091 PF=1.25 DD=-14574 avg=+165
- live:  n=6 net=+2660
- config: {'min_corridor': 100, 'hour_max': 14}

### W2W 16: cor100 + stop35% + wallstop25 — test_net=+11078 (discard)
- train: n=13 net=+269 PF=1.03 DD=-5252
- test:  n=39 net=+11078 PF=1.39 DD=-13714 avg=+284
- live:  n=5 net=-170
- config: {'min_corridor': 100, 'stop': 0.35}

### W2W 17: cor100 + wallstop15 — test_net=+10017 (discard)
- train: n=13 net=+1158 PF=1.13 DD=-4600
- test:  n=40 net=+10017 PF=1.38 DD=-12202 avg=+250
- live:  n=5 net=-1137
- config: {'min_corridor': 100, 'wall_stop_pts': 15}

### W2W 18: cor100 + trail arm15 give50 — test_net=+20506 (keep)
- train: n=13 net=+2774 PF=1.48 DD=-2379
- test:  n=40 net=+20506 PF=1.92 DD=-10309 avg=+513
- live:  n=5 net=+2146
- config: {'min_corridor': 100, 'arm': 0.15, 'give': 0.5, 'hold': 60}

### W2W 19: cor100 + partial + hold60 — test_net=+21654 (keep)
- train: n=13 net=+4088 PF=1.71 DD=-2446
- test:  n=40 net=+21654 PF=1.97 DD=-10309 avg=+541
- live:  n=5 net=+3301
- config: {'min_corridor': 100, 'target_mode': 'partial', 'partial': True, 'hold': 60, 'arm': 0.15}

### W2W 20: cor100 + 1/day + wallstop35 — test_net=+9970 (discard)
- train: n=12 net=+189 PF=1.02 DD=-5229
- test:  n=32 net=+9970 PF=1.39 DD=-14916 avg=+312
- live:  n=3 net=-432
- config: {'min_corridor': 100, 'max_per_day': 1, 'wall_stop_pts': 35}

### Entry 1: base hold60 — test_net=+25293 (keep)
- train: n=14 net=+3863 PF=1.65 DD=-2670
- test:  n=37 net=+25293 PF=2.42 DD=-6004
- live:  n=5 net=+2354
- config: {}

### Entry 2: hour 9-11 — test_net=+27904 (keep)
- train: n=13 net=+4250 PF=1.76 DD=-2418
- test:  n=30 net=+27904 PF=3.01 DD=-5255
- live:  n=3 net=-1251
- config: {'hour_max': 11}

### Entry 3: hour 10-12 — test_net=+19887 (discard)
- train: n=7 net=-3438 PF=0.13 DD=-3930
- test:  n=28 net=+19887 PF=2.53 DD=-4098
- live:  n=3 net=+1326
- config: {'hour_min': 10, 'hour_max': 12}

### Entry 4: hour 9-13 — test_net=+23045 (discard)
- train: n=16 net=+2752 PF=1.39 DD=-3781
- test:  n=42 net=+23045 PF=2.15 DD=-6123
- live:  n=7 net=+9619
- config: {'hour_max': 13}

### Entry 5: skip Monday — test_net=+16550 (discard)
- train: n=11 net=-1179 PF=0.74 DD=-2139
- test:  n=28 net=+16550 PF=2.38 DD=-3808
- live:  n=5 net=+2354
- config: {'dow_skip': ['Mon']}

### Entry 6: skip Friday — test_net=+24959 (discard)
- train: n=10 net=+3927 PF=1.94 DD=-2259
- test:  n=27 net=+24959 PF=2.87 DD=-7357
- live:  n=1 net=+2153
- config: {'dow_skip': ['Fri']}

### Entry 7: dte 0-2 — test_net=+19205 (discard)
- train: n=6 net=-3868 PF=0.00 DD=-3868
- test:  n=15 net=+19205 PF=3.33 DD=-5093
- live:  n=0 net=+0
- config: {'dte_min': 0, 'dte_max': 2}

### Entry 8: dte 1-4 — test_net=+10013 (discard)
- train: n=10 net=+2840 PF=1.52 DD=-3693
- test:  n=18 net=+10013 PF=2.07 DD=-4114
- live:  n=4 net=+201
- config: {'dte_min': 1, 'dte_max': 4}

### Entry 9: dte >=1 (no expiry day) — test_net=+15767 (discard)
- train: n=12 net=+4327 PF=1.78 DD=-2341
- test:  n=30 net=+15767 PF=2.09 DD=-6145
- live:  n=5 net=+2354
- config: {'dte_min': 1}

### Entry 10: wall OI >= 5M — test_net=+26118 (discard)
- train: n=14 net=+3863 PF=1.65 DD=-2670
- test:  n=37 net=+26118 PF=2.53 DD=-5179
- live:  n=5 net=+2354
- config: {'wall_oi_min': 5000000}

### Entry 11: wall OI >= 10M — test_net=+27516 (discard)
- train: n=12 net=-2445 PF=0.58 DD=-2936
- test:  n=29 net=+27516 PF=3.01 DD=-4084
- live:  n=5 net=+2354
- config: {'wall_oi_min': 10000000}

### Entry 12: OI rise >= 100k — test_net=+25542 (discard)
- train: n=14 net=+3863 PF=1.65 DD=-2670
- test:  n=34 net=+25542 PF=2.52 DD=-5284
- live:  n=5 net=+2354
- config: {'wall_oi_rise_min': 100000}

### Entry 13: prox 1.0 ATR — test_net=+24021 (discard)
- train: n=14 net=+3866 PF=1.65 DD=-2667
- test:  n=34 net=+24021 PF=2.50 DD=-5825
- live:  n=5 net=+2354
- config: {'prox_atr': 1.0}

### Entry 14: prox 1.5 ATR — test_net=+21686 (discard)
- train: n=17 net=+2277 PF=1.27 DD=-3275
- test:  n=39 net=+21686 PF=2.01 DD=-6937
- live:  n=5 net=+2363
- config: {'prox_atr': 1.5}

### Entry 15: reject 2-bar — test_net=+15355 (discard)
- train: n=10 net=+6275 PF=2.67 DD=-2083
- test:  n=19 net=+15355 PF=2.58 DD=-4394
- live:  n=1 net=+1676
- config: {'reject_bars': 2}

### Entry 16: strike 50 ITM — test_net=+30562 (discard)
- train: n=14 net=+3436 PF=1.44 DD=-3874
- test:  n=37 net=+30562 PF=2.51 DD=-6996
- live:  n=5 net=+2971
- config: {'strike': 'itm'}

### Entry 17: stop 20% — test_net=+25345 (discard)
- train: n=14 net=+2731 PF=1.38 DD=-3802
- test:  n=37 net=+25345 PF=2.36 DD=-6231
- live:  n=5 net=+2020
- config: {'stop': 0.2}

### Entry 18: stop 25% — test_net=+23898 (discard)
- train: n=14 net=+3104 PF=1.43 DD=-3685
- test:  n=37 net=+23898 PF=2.19 DD=-6932
- live:  n=5 net=+4258
- config: {'stop': 0.25}

### Entry 19: give 15% — test_net=+26063 (discard)
- train: n=14 net=+5115 PF=1.85 DD=-2418
- test:  n=37 net=+26063 PF=2.46 DD=-6004
- live:  n=5 net=+2513
- config: {'give': 0.15}

### Entry 20: give 30% — test_net=+21895 (discard)
- train: n=14 net=+5761 PF=1.96 DD=-2418
- test:  n=37 net=+21895 PF=2.23 DD=-6004
- live:  n=5 net=+2146
- config: {'give': 0.3}

### Entry 21: hold 45 — test_net=+19551 (discard)
- train: n=14 net=+4109 PF=1.69 DD=-2686
- test:  n=37 net=+19551 PF=2.10 DD=-6004
- live:  n=5 net=+3502
- config: {'hold': 45}

### Entry 22: hold 75 — test_net=+13504 (discard)
- train: n=14 net=+5148 PF=1.71 DD=-3730
- test:  n=36 net=+13504 PF=1.71 DD=-9717
- live:  n=5 net=-1532
- config: {'hold': 75}

### Entry 23: hold 90 — test_net=+20009 (discard)
- train: n=14 net=+6028 PF=1.83 DD=-3730
- test:  n=36 net=+20009 PF=2.05 DD=-11482
- live:  n=5 net=-1260
- config: {'hold': 90}

### Entry 24: no partial — test_net=+24151 (discard)
- train: n=14 net=+3707 PF=1.62 DD=-2670
- test:  n=37 net=+24151 PF=2.35 DD=-6004
- live:  n=5 net=+2354
- config: {'partial': False}

### Entry 25: EOD 14:30 — test_net=+23992 (discard)
- train: n=14 net=+3863 PF=1.65 DD=-2670
- test:  n=37 net=+23992 PF=2.33 DD=-6004
- live:  n=5 net=+2354
- config: {'eod_hour': 14, 'eod_min': 30}

### Entry 26: trend with — test_net=+8508 (discard)
- train: n=6 net=-4092 PF=0.00 DD=-4092
- test:  n=10 net=+8508 PF=3.76 DD=-2488
- live:  n=1 net=-593
- config: {'trend': 'with'}

### Entry 27: trend against — test_net=+15765 (discard)
- train: n=10 net=+5851 PF=2.46 DD=-1265
- test:  n=31 net=+15765 PF=1.95 DD=-7714
- live:  n=4 net=+2947
- config: {'trend': 'against'}

### Entry 28: ATR >= 8 — test_net=+12897 (discard)
- train: n=1 net=+1251 PF=0.00 DD=+0
- test:  n=13 net=+12897 PF=2.73 DD=-4263
- live:  n=3 net=-1251
- config: {'min_atr': 8}

### Entry 29: ATR <= 20 — test_net=+25293 (discard)
- train: n=14 net=+3863 PF=1.65 DD=-2670
- test:  n=37 net=+25293 PF=2.42 DD=-6004
- live:  n=5 net=+2354
- config: {'max_atr': 20}

### Entry 30: skip Mon + hour 9-11 — test_net=+19161 (discard)
- train: n=10 net=-793 PF=0.81 DD=-2139
- test:  n=21 net=+19161 PF=3.38 DD=-3059
- live:  n=3 net=-1251
- config: {'dow_skip': ['Mon'], 'hour_max': 11}

### Entry 31: skip Mon + give 15 — test_net=+16818 (discard)
- train: n=11 net=-103 PF=0.98 DD=-2139
- test:  n=28 net=+16818 PF=2.40 DD=-3808
- live:  n=5 net=+2513
- config: {'dow_skip': ['Mon'], 'give': 0.15}

### Entry 32: hour 9-11 + give 15 — test_net=+28674 (keep)
- train: n=13 net=+5501 PF=1.98 DD=-2418
- test:  n=30 net=+28674 PF=3.07 DD=-5255
- live:  n=3 net=-1251
- config: {'hour_max': 11, 'give': 0.15}

