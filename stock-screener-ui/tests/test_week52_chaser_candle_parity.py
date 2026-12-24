"""Week52Chaser candle-adapter golden tests (post-flip converted draft).

The candle adapter is the system under test: every run pins
``BACKTEST_ENGINE=candle`` explicitly (``_chaser_engine_name`` resolves
via dynamic ``get_engine_name`` -- hermetic pre- and post-flip). The
former in-process sim legs and ``test_default_engine_is_legacy`` were
removed/deleted: after the sim->candle default flip a candle-start
process has no sim shim, so a sim leg toggled in-process can no longer
run, and the default engine is now candle (asserted in
``test_candle_engine`` / ``test_backtest_engine_switch`` drafts).
Same monkeypatched Upstox fetch (deterministic seeded daily frame) is
run through ``run_single_stock_backtest``; ``trade_list`` (projected to
tuples) and the inner ``result`` dict must match the embedded goldens
exactly.
Main-path goldens (``EXPECTED_TRADE_TUPLES``/``EXPECTED_RESULT``) are
reused verbatim from the pre-conversion file: captured from the
pre-adapter legacy code. Param-variant goldens
(``EXPECTED_VARIANT_GOLDENS``) had no embedded golden pre-conversion
(they asserted sim==candle only); they were captured from the legacy
sim leg on the current tree 2026-12-15 (sim-start subprocess, candle
leg verified equal in the same capture run) -- see VALIDATION.md.
"""

import logging
from datetime import datetime

import numpy as np
import pandas as pd
import pytest

import backtest.utils as bt_utils
from backtest.strategies.week52_chaser import run_single_stock_backtest

pytestmark = pytest.mark.unit

SYMBOL = "TEST_STOCK"
DAYS = 10000  # cutoff in the far past: keeps every trade regardless of run date

PARAMS = {
    # threshold 5 (vs default 3) lets entries occur >3% below the 52w high, so a +3%
    # TP can fire before trailing activation (close >= entry 52w high) pre-empts it.
    "entry_threshold_pct": 5.0,
    "stop_loss_pct": 2.0,
    "take_profit_pct": 3.0,
    "enable_trailing_stop": True,
    "trailing_stop_pct": 2.0,
    "trailing_activation_pct": 3.0,
    "max_holding_days": 10,
    "cooldown_days": 2,
    "trade_size": 100,
    "enable_filters": False,
    "include_costs": True,
}

# (entry_time, exit_time, entry_price, exit_price, exit_reason,
#  hold_bars_equivalent_minutes, 52w_high, trailing_active)
EXPECTED_TRADE_TUPLES = [
    ('2023-02-17T00:00', '2023-02-24T00:00', 106.98, 110.89, 'TP', 8640, 111.62, False),
    ('2023-02-28T00:00', '2023-03-02T00:00', 108.36, 105.04, 'SL', 4320, 111.77, False),
    ('2023-03-10T00:00', '2023-03-16T00:00', 107.23, 110.84, 'TP', 7200, 111.77, False),
    ('2023-03-20T00:00', '2023-04-03T00:00', 112.95, 119.36, 'TRAILING_STOP', 15840, 111.77, True),
    ('2023-04-05T00:00', '2023-04-07T00:00', 117.96, 113.67, 'SL', 4320, 122.02, False),
    ('2023-04-17T00:00', '2023-04-21T00:00', 116.91, 121.1, 'TP', 7200, 122.02, False),
    ('2023-04-25T00:00', '2023-05-09T00:00', 122.51, 128.17, 'TRAILING_STOP', 15840, 122.02, True),
    ('2023-05-11T00:00', '2023-05-24T00:00', 125.65, 125.77, 'MAX_HOLDING', 14400, 131.66, False),
    ('2023-05-26T00:00', '2023-06-12T00:00', 128.86, 136.85, 'TRAILING_STOP', 17280, 131.66, True),
    ('2023-06-30T00:00', '2023-07-07T00:00', 134.26, 139.52, 'TP', 8640, 140.41, False),
    ('2023-07-11T00:00', '2023-07-18T00:00', 142.92, 142.17, 'TRAILING_STOP', 8640, 142.69, True),
    ('2023-07-28T00:00', '2023-08-07T00:00', 139.28, 144.16, 'TP', 10080, 145.8, False),
    ('2023-08-09T00:00', '2023-08-21T00:00', 144.58, 150.44, 'TRAILING_STOP', 12960, 145.8, True),
    ('2023-09-06T00:00', '2023-09-13T00:00', 146.68, 152.58, 'TP', 8640, 153.79, False),
    ('2023-09-15T00:00', '2023-09-25T00:00', 154.62, 159.23, 'TRAILING_STOP', 10080, 153.81, True),
    ('2023-09-27T00:00', '2023-09-29T00:00', 157.25, 153.87, 'SL', 4320, 163.25, False),
    ('2023-10-03T00:00', '2023-10-10T00:00', 156.6, 162.56, 'TP', 8640, 163.25, False),
    ('2023-10-12T00:00', '2023-10-31T00:00', 166.52, 174.71, 'TRAILING_STOP', 20160, 165.14, True),
    ('2023-11-20T00:00', '2023-11-24T00:00', 172.24, 179.87, 'TP', 7200, 180.49, False),
    ('2023-11-28T00:00', '2023-12-04T00:00', 182.2, 182.16, 'TRAILING_STOP', 7200, 181.04, True),
    ('2023-12-06T00:00', '2023-12-08T00:00', 178.52, 174.04, 'SL', 4320, 185.98, False),
    ('2023-12-25T00:00', '2023-12-28T00:00', 177.23, 182.97, 'TP', 5760, 185.98, False),
    ('2024-01-01T00:00', '2024-01-09T00:00', 185.89, 187.72, 'TRAILING_STOP', 10080, 185.98, True),
    ('2024-01-18T00:00', '2024-01-26T00:00', 185.61, 191.9, 'TP', 10080, 194.39, False),
    ('2024-01-30T00:00', '2024-02-12T00:00', 193.83, 203.84, 'TRAILING_STOP', 14400, 194.39, True),
    ('2024-02-14T00:00', '2024-02-27T00:00', 202.05, 208.86, 'TP', 14400, 209.94, False),
    ('2024-02-29T00:00', '2024-03-19T00:00', 211.41, 223.29, 'TRAILING_STOP', 20160, 210.66, True),
    ('2024-04-01T00:00', '2024-04-05T00:00', 221.95, 231.15, 'TP', 7200, 232.18, False),
    ('2024-04-09T00:00', '2024-04-23T00:00', 234.22, 244.69, 'TRAILING_STOP', 15840, 232.91, True),
    ('2024-04-25T00:00', '2024-05-08T00:00', 241.4, 246.97, 'MAX_HOLDING', 14400, 251.35, False),
    ('2024-05-10T00:00', '2024-05-28T00:00', 250.95, 264.96, 'TRAILING_STOP', 18720, 251.35, True),
    ('2024-06-11T00:00', '2024-06-20T00:00', 265.36, 273.36, 'TP', 11520, 276.57, False),
    ('2024-06-24T00:00', '2024-07-01T00:00', 281.35, 287.99, 'TRAILING_STOP', 8640, 277.68, True),
]

EXPECTED_RESULT = {
    'symbol': 'TEST_STOCK', 'trades': 33, 'wins': 26, 'losses': 7, 'win_rate': 78.8,
    'gross_pnl': 16035.47, 'total_costs': 601.39, 'net_pnl': 15434.08, 'pf': 9.97,
    'tp_exits': 13, 'sl_exits': 4, 'trailing_exits': 14, 'max_hold_exits': 2,
}


# Param-variant goldens captured from the legacy sim leg (see docstring).
EXPECTED_VARIANT_GOLDENS = {'no_trailing': ([('2023-02-17T00:00',
                   '2023-02-24T00:00',
                   106.98,
                   110.89,
                   'TP',
                   8640,
                   111.62,
                   False),
                  ('2023-02-28T00:00',
                   '2023-03-02T00:00',
                   108.36,
                   105.04,
                   'SL',
                   4320,
                   111.77,
                   False),
                  ('2023-03-10T00:00',
                   '2023-03-16T00:00',
                   107.23,
                   110.84,
                   'TP',
                   7200,
                   111.77,
                   False),
                  ('2023-03-20T00:00',
                   '2023-03-23T00:00',
                   112.95,
                   117.09,
                   'TP',
                   5760,
                   111.77,
                   False),
                  ('2023-03-27T00:00',
                   '2023-04-06T00:00',
                   118.64,
                   115.61,
                   'SL',
                   12960,
                   118.43,
                   False),
                  ('2023-04-17T00:00',
                   '2023-04-21T00:00',
                   116.91,
                   121.1,
                   'TP',
                   7200,
                   122.02,
                   False),
                  ('2023-04-25T00:00',
                   '2023-05-02T00:00',
                   122.51,
                   126.66,
                   'TP',
                   8640,
                   122.02,
                   False),
                  ('2023-05-04T00:00',
                   '2023-05-10T00:00',
                   129.25,
                   126.37,
                   'SL',
                   7200,
                   127.96,
                   False),
                  ('2023-05-24T00:00',
                   '2023-05-30T00:00',
                   125.77,
                   130.6,
                   'TP',
                   7200,
                   131.66,
                   False),
                  ('2023-06-01T00:00',
                   '2023-06-06T00:00',
                   132.95,
                   136.99,
                   'TP',
                   5760,
                   132.41,
                   False),
                  ('2023-06-08T00:00',
                   '2023-06-13T00:00',
                   138.27,
                   135.42,
                   'SL',
                   5760,
                   138.04,
                   False),
                  ('2023-06-30T00:00',
                   '2023-07-07T00:00',
                   134.26,
                   139.52,
                   'TP',
                   8640,
                   140.41,
                   False),
                  ('2023-07-11T00:00',
                   '2023-07-20T00:00',
                   142.92,
                   138.06,
                   'SL',
                   11520,
                   142.69,
                   False),
                  ('2023-07-28T00:00',
                   '2023-08-07T00:00',
                   139.28,
                   144.16,
                   'TP',
                   10080,
                   145.8,
                   False),
                  ('2023-08-09T00:00',
                   '2023-08-15T00:00',
                   144.58,
                   149.48,
                   'TP',
                   7200,
                   145.8,
                   False),
                  ('2023-08-17T00:00',
                   '2023-08-22T00:00',
                   151.83,
                   147.05,
                   'SL',
                   5760,
                   152.35,
                   False),
                  ('2023-09-06T00:00',
                   '2023-09-13T00:00',
                   146.68,
                   152.58,
                   'TP',
                   8640,
                   153.79,
                   False),
                  ('2023-09-15T00:00',
                   '2023-09-20T00:00',
                   154.62,
                   160.13,
                   'TP',
                   5760,
                   153.81,
                   False),
                  ('2023-09-22T00:00',
                   '2023-09-25T00:00',
                   162.53,
                   159.23,
                   'SL',
                   2880,
                   162.62,
                   False),
                  ('2023-09-27T00:00',
                   '2023-09-29T00:00',
                   157.25,
                   153.87,
                   'SL',
                   4320,
                   163.25,
                   False),
                  ('2023-10-03T00:00',
                   '2023-10-10T00:00',
                   156.6,
                   162.56,
                   'TP',
                   8640,
                   163.25,
                   False),
                  ('2023-10-12T00:00',
                   '2023-10-16T00:00',
                   166.52,
                   172.6,
                   'TP',
                   4320,
                   165.14,
                   False),
                  ('2023-10-18T00:00',
                   '2023-10-24T00:00',
                   172.43,
                   178.67,
                   'TP',
                   7200,
                   173.74,
                   False),
                  ('2023-10-26T00:00',
                   '2023-11-01T00:00',
                   177.51,
                   172.66,
                   'SL',
                   7200,
                   179.79,
                   False),
                  ('2023-11-20T00:00',
                   '2023-11-24T00:00',
                   172.24,
                   179.87,
                   'TP',
                   7200,
                   180.49,
                   False),
                  ('2023-11-28T00:00',
                   '2023-12-06T00:00',
                   182.2,
                   178.52,
                   'SL',
                   10080,
                   181.04,
                   False),
                  ('2023-12-25T00:00',
                   '2023-12-28T00:00',
                   177.23,
                   182.97,
                   'TP',
                   5760,
                   185.98,
                   False),
                  ('2024-01-01T00:00',
                   '2024-01-04T00:00',
                   185.89,
                   192.17,
                   'TP',
                   5760,
                   185.98,
                   False),
                  ('2024-01-08T00:00',
                   '2024-01-10T00:00',
                   190.79,
                   186.7,
                   'SL',
                   4320,
                   193.27,
                   False),
                  ('2024-01-18T00:00',
                   '2024-01-26T00:00',
                   185.61,
                   191.9,
                   'TP',
                   10080,
                   194.39,
                   False),
                  ('2024-01-30T00:00',
                   '2024-02-05T00:00',
                   193.83,
                   201.39,
                   'TP',
                   7200,
                   194.39,
                   False),
                  ('2024-02-07T00:00',
                   '2024-02-14T00:00',
                   206.48,
                   202.05,
                   'SL',
                   8640,
                   204.42,
                   False),
                  ('2024-02-19T00:00',
                   '2024-02-26T00:00',
                   200.06,
                   206.52,
                   'TP',
                   8640,
                   209.94,
                   False),
                  ('2024-02-28T00:00',
                   '2024-03-05T00:00',
                   210.46,
                   218.42,
                   'TP',
                   7200,
                   210.31,
                   False),
                  ('2024-03-07T00:00',
                   '2024-03-14T00:00',
                   221.56,
                   229.3,
                   'TP',
                   8640,
                   220.53,
                   False),
                  ('2024-03-18T00:00',
                   '2024-03-19T00:00',
                   228.21,
                   223.29,
                   'SL',
                   2880,
                   232.18,
                   False),
                  ('2024-04-01T00:00',
                   '2024-04-05T00:00',
                   221.95,
                   231.15,
                   'TP',
                   7200,
                   232.18,
                   False),
                  ('2024-04-09T00:00',
                   '2024-04-17T00:00',
                   234.22,
                   241.73,
                   'TP',
                   10080,
                   232.91,
                   False),
                  ('2024-04-19T00:00',
                   '2024-04-25T00:00',
                   249.44,
                   241.4,
                   'SL',
                   7200,
                   246.44,
                   False),
                  ('2024-05-01T00:00',
                   '2024-05-09T00:00',
                   240.73,
                   248.64,
                   'TP',
                   10080,
                   251.35,
                   False),
                  ('2024-05-13T00:00',
                   '2024-05-17T00:00',
                   253.41,
                   261.28,
                   'TP',
                   7200,
                   252.22,
                   False),
                  ('2024-05-21T00:00',
                   '2024-05-29T00:00',
                   269.23,
                   259.54,
                   'SL',
                   10080,
                   266.02,
                   False),
                  ('2024-06-11T00:00',
                   '2024-06-20T00:00',
                   265.36,
                   273.36,
                   'TP',
                   11520,
                   276.57,
                   False),
                  ('2024-06-24T00:00',
                   '2024-06-27T00:00',
                   281.35,
                   290.09,
                   'TP',
                   5760,
                   277.68,
                   False),
                  ('2024-07-01T00:00',
                   '2024-07-03T00:00',
                   287.99,
                   278.33,
                   'SL',
                   4320,
                   294.3,
                   False)],
                 {'symbol': 'TEST_STOCK',
                  'trades': 45,
                  'wins': 29,
                  'losses': 16,
                  'win_rate': 64.4,
                  'gross_pnl': 10073.21,
                  'total_costs': 853.22,
                  'net_pnl': 9219.99,
                  'pf': 2.14,
                  'tp_exits': 29,
                  'sl_exits': 16,
                  'trailing_exits': 0,
                  'max_hold_exits': 0}),
 'filters_on': ([('2024-02-22T00:00',
                  '2024-02-27T00:00',
                  202.18,
                  208.86,
                  'TP',
                  5760,
                  209.94,
                  False)],
                {'symbol': 'TEST_STOCK',
                 'trades': 1,
                 'wins': 1,
                 'losses': 0,
                 'win_rate': 100.0,
                 'gross_pnl': 668.17,
                 'total_costs': 21.87,
                 'net_pnl': 646.3,
                 'pf': None,
                 'tp_exits': 1,
                 'sl_exits': 0,
                 'trailing_exits': 0,
                 'max_hold_exits': 0}),
 'maxhold3_cooldown30': ([('2023-03-10T00:00',
                           '2023-03-14T00:00',
                           107.23,
                           108.67,
                           'MAX_HOLDING',
                           4320,
                           111.77,
                           False),
                          ('2023-04-25T00:00',
                           '2023-05-09T00:00',
                           122.51,
                           128.17,
                           'TRAILING_STOP',
                           15840,
                           122.02,
                           True),
                          ('2023-06-30T00:00',
                           '2023-07-04T00:00',
                           134.26,
                           136.36,
                           'MAX_HOLDING',
                           4320,
                           140.41,
                           False),
                          ('2023-08-15T00:00',
                           '2023-08-21T00:00',
                           149.48,
                           150.44,
                           'TRAILING_STOP',
                           7200,
                           148.59,
                           True),
                          ('2023-10-03T00:00',
                           '2023-10-05T00:00',
                           156.6,
                           158.29,
                           'MAX_HOLDING',
                           4320,
                           163.25,
                           False),
                          ('2023-11-20T00:00',
                           '2023-11-22T00:00',
                           172.24,
                           174.56,
                           'MAX_HOLDING',
                           4320,
                           180.49,
                           False),
                          ('2024-01-03T00:00',
                           '2024-01-09T00:00',
                           190.4,
                           187.72,
                           'TRAILING_STOP',
                           7200,
                           189.67,
                           True),
                          ('2024-02-20T00:00',
                           '2024-02-22T00:00',
                           201.12,
                           202.18,
                           'MAX_HOLDING',
                           4320,
                           209.94,
                           False),
                          ('2024-04-04T00:00',
                           '2024-04-23T00:00',
                           226.6,
                           244.69,
                           'TRAILING_STOP',
                           20160,
                           232.18,
                           True),
                          ('2024-06-11T00:00',
                           '2024-06-13T00:00',
                           265.36,
                           266.5,
                           'MAX_HOLDING',
                           4320,
                           276.57,
                           False)],
                         {'symbol': 'TEST_STOCK',
                          'trades': 10,
                          'wins': 9,
                          'losses': 1,
                          'win_rate': 90.0,
                          'gross_pnl': 3177.7,
                          'total_costs': 185.04,
                          'net_pnl': 2992.66,
                          'pf': 11.36,
                          'tp_exits': 0,
                          'sl_exits': 0,
                          'trailing_exits': 4,
                          'max_hold_exits': 6}),
 'no_costs': ([('2023-02-17T00:00', '2023-02-24T00:00', 106.98, 110.89, 'TP', 8640, 111.62, False),
               ('2023-02-28T00:00', '2023-03-02T00:00', 108.36, 105.04, 'SL', 4320, 111.77, False),
               ('2023-03-10T00:00', '2023-03-16T00:00', 107.23, 110.84, 'TP', 7200, 111.77, False),
               ('2023-03-20T00:00',
                '2023-04-03T00:00',
                112.95,
                119.36,
                'TRAILING_STOP',
                15840,
                111.77,
                True),
               ('2023-04-05T00:00', '2023-04-07T00:00', 117.96, 113.67, 'SL', 4320, 122.02, False),
               ('2023-04-17T00:00', '2023-04-21T00:00', 116.91, 121.1, 'TP', 7200, 122.02, False),
               ('2023-04-25T00:00',
                '2023-05-09T00:00',
                122.51,
                128.17,
                'TRAILING_STOP',
                15840,
                122.02,
                True),
               ('2023-05-11T00:00',
                '2023-05-24T00:00',
                125.65,
                125.77,
                'MAX_HOLDING',
                14400,
                131.66,
                False),
               ('2023-05-26T00:00',
                '2023-06-12T00:00',
                128.86,
                136.85,
                'TRAILING_STOP',
                17280,
                131.66,
                True),
               ('2023-06-30T00:00', '2023-07-07T00:00', 134.26, 139.52, 'TP', 8640, 140.41, False),
               ('2023-07-11T00:00',
                '2023-07-18T00:00',
                142.92,
                142.17,
                'TRAILING_STOP',
                8640,
                142.69,
                True),
               ('2023-07-28T00:00', '2023-08-07T00:00', 139.28, 144.16, 'TP', 10080, 145.8, False),
               ('2023-08-09T00:00',
                '2023-08-21T00:00',
                144.58,
                150.44,
                'TRAILING_STOP',
                12960,
                145.8,
                True),
               ('2023-09-06T00:00', '2023-09-13T00:00', 146.68, 152.58, 'TP', 8640, 153.79, False),
               ('2023-09-15T00:00',
                '2023-09-25T00:00',
                154.62,
                159.23,
                'TRAILING_STOP',
                10080,
                153.81,
                True),
               ('2023-09-27T00:00', '2023-09-29T00:00', 157.25, 153.87, 'SL', 4320, 163.25, False),
               ('2023-10-03T00:00', '2023-10-10T00:00', 156.6, 162.56, 'TP', 8640, 163.25, False),
               ('2023-10-12T00:00',
                '2023-10-31T00:00',
                166.52,
                174.71,
                'TRAILING_STOP',
                20160,
                165.14,
                True),
               ('2023-11-20T00:00', '2023-11-24T00:00', 172.24, 179.87, 'TP', 7200, 180.49, False),
               ('2023-11-28T00:00',
                '2023-12-04T00:00',
                182.2,
                182.16,
                'TRAILING_STOP',
                7200,
                181.04,
                True),
               ('2023-12-06T00:00', '2023-12-08T00:00', 178.52, 174.04, 'SL', 4320, 185.98, False),
               ('2023-12-25T00:00', '2023-12-28T00:00', 177.23, 182.97, 'TP', 5760, 185.98, False),
               ('2024-01-01T00:00',
                '2024-01-09T00:00',
                185.89,
                187.72,
                'TRAILING_STOP',
                10080,
                185.98,
                True),
               ('2024-01-18T00:00', '2024-01-26T00:00', 185.61, 191.9, 'TP', 10080, 194.39, False),
               ('2024-01-30T00:00',
                '2024-02-12T00:00',
                193.83,
                203.84,
                'TRAILING_STOP',
                14400,
                194.39,
                True),
               ('2024-02-14T00:00', '2024-02-27T00:00', 202.05, 208.86, 'TP', 14400, 209.94, False),
               ('2024-02-29T00:00',
                '2024-03-19T00:00',
                211.41,
                223.29,
                'TRAILING_STOP',
                20160,
                210.66,
                True),
               ('2024-04-01T00:00', '2024-04-05T00:00', 221.95, 231.15, 'TP', 7200, 232.18, False),
               ('2024-04-09T00:00',
                '2024-04-23T00:00',
                234.22,
                244.69,
                'TRAILING_STOP',
                15840,
                232.91,
                True),
               ('2024-04-25T00:00',
                '2024-05-08T00:00',
                241.4,
                246.97,
                'MAX_HOLDING',
                14400,
                251.35,
                False),
               ('2024-05-10T00:00',
                '2024-05-28T00:00',
                250.95,
                264.96,
                'TRAILING_STOP',
                18720,
                251.35,
                True),
               ('2024-06-11T00:00', '2024-06-20T00:00', 265.36, 273.36, 'TP', 11520, 276.57, False),
               ('2024-06-24T00:00',
                '2024-07-01T00:00',
                281.35,
                287.99,
                'TRAILING_STOP',
                8640,
                277.68,
                True)],
              {'symbol': 'TEST_STOCK',
               'trades': 33,
               'wins': 27,
               'losses': 6,
               'win_rate': 81.8,
               'gross_pnl': 16035.47,
               'total_costs': 0.0,
               'net_pnl': 16035.47,
               'pf': 10.85,
               'tp_exits': 13,
               'sl_exits': 4,
               'trailing_exits': 14,
               'max_hold_exits': 2})}


def _make_frame(seed: int = 7) -> pd.DataFrame:
    rng = np.random.default_rng(seed)
    n = 400
    drifts = np.empty(n)
    for i in range(n):
        phase = i % 25
        drifts[i] = 0.008 if phase < 15 else (-0.012 if phase < 20 else 0.004)
    rets = drifts + rng.normal(0, 0.006, n)
    closes = 100.0 * np.cumprod(1.0 + rets)
    closes[0] = 100.0 * (1.0 + rets[0])
    opens = np.empty(n)
    opens[0] = 100.0
    opens[1:] = closes[:-1] * (1.0 + rng.normal(0, 0.001, n - 1))
    highs = np.maximum(opens, closes) * (1.0 + rng.uniform(0.0005, 0.008, n))
    lows = np.minimum(opens, closes) * (1.0 - rng.uniform(0.0005, 0.008, n))
    volumes = rng.integers(200_000, 800_001, n).astype(float)
    dates = pd.date_range("2023-01-02", periods=n, freq="B")
    return pd.DataFrame(
        {"open": opens, "high": highs, "low": lows, "close": closes, "volume": volumes},
        index=dates,
    )


class _FakeAPI:
    def __init__(self, df):
        self._df = df

    def fetch_historical_data_v3(self, symbol=None, unit=None, interval=None, to_date=None, from_date=None):
        return self._df.copy()


@pytest.fixture
def fake_fetch(monkeypatch):
    fake = _FakeAPI(_make_frame())
    monkeypatch.setattr(bt_utils, "get_upstox_client_from_db", lambda quiet=True: (fake, None))
    monkeypatch.setattr(bt_utils, "get_upstox_client_with_token", lambda token, quiet=True: (fake, None))
    return fake


def _run_candle(monkeypatch, params):
    monkeypatch.setenv("BACKTEST_ENGINE", "candle")
    out = run_single_stock_backtest((SYMBOL, dict(params), DAYS))
    assert out["success"] is True, f"candle run failed: {out.get('error')}\n{out.get('traceback', '')}"
    return out


def _tuples(trades):
    return [
        (
            t["entry_time"], t["exit_time"], t["entry_price"], t["exit_price"],
            t["exit_reason"], t["hold_bars_equivalent_minutes"], t["52w_high"],
            t["trailing_active"],
        )
        for t in trades
    ]


def _assert_real_hold_minutes(trades):
    """hold_duration_minutes is elapsed wall time, not bars x 24h."""
    for t in trades:
        entry = datetime.fromisoformat(t["entry_time"])
        exit_ = datetime.fromisoformat(t["exit_time"])
        assert t["hold_duration_minutes"] == int(
            (exit_ - entry).total_seconds() // 60
        ), t


def test_52w_array_matches_tracker_on_golden_frame():
    from trading.week52_utils import Week52HighTracker

    from backtest.adapters.week52_chaser import rolling_52w_high_array

    df = _make_frame()
    tracker = Week52HighTracker(period=252, min_periods=20)
    tracker_vals = [tracker.update(float(h)) for h in df["high"]]
    array_vals = rolling_52w_high_array(df["high"].to_numpy(dtype=float))
    assert len(tracker_vals) == len(array_vals) == 400
    for i, (t, a) in enumerate(zip(tracker_vals, array_vals)):
        if i == 0:
            assert t is None and a is None
        else:
            assert a is not None and t is not None and abs(t - a) < 1e-12, (i, t, a)


def test_candle_matches_embedded_golden(fake_fetch, monkeypatch):
    out = _run_candle(monkeypatch, PARAMS)
    assert out["trades"] == 33
    assert out["result"] == EXPECTED_RESULT
    assert _tuples(out["trade_list"]) == EXPECTED_TRADE_TUPLES
    _assert_real_hold_minutes(out["trade_list"])
    assert {t["exit_reason"] for t in out["trade_list"]} == {"TP", "SL", "TRAILING_STOP", "MAX_HOLDING"}
    # Dropped sub-assert (was candle["candles"] == legacy["candles"] in
    # the deleted sim-vs-candle test): candle echo data is built by
    # shared post-processing outside adapter dispatch; no golden exists.


@pytest.mark.parametrize(
    "case_id,overrides",
    [
        ("no_trailing", {"enable_trailing_stop": False}),
        ("filters_on", {"enable_filters": True}),
        ("maxhold3_cooldown30", {"max_holding_days": 3, "cooldown_days": 30}),
        ("no_costs", {"include_costs": False}),
    ],
)
def test_candle_matches_variant_goldens(fake_fetch, monkeypatch, case_id, overrides):
    params = dict(PARAMS)
    params.update(overrides)
    candle = _run_candle(monkeypatch, params)
    expected_tuples, expected_result = EXPECTED_VARIANT_GOLDENS[case_id]
    assert candle["trades"] == expected_result["trades"]
    assert candle["result"] == expected_result
    assert _tuples(candle["trade_list"]) == expected_tuples
    _assert_real_hold_minutes(candle["trade_list"])


def test_adapter_direct_matches_golden(fake_fetch, monkeypatch):
    from backtest.adapters.week52_chaser import CandleData, Week52ChaserCandleAdapter
    from backtest.utils import normalize_ohlcv_utc

    df_copy = normalize_ohlcv_utc(_make_frame())
    trades = Week52ChaserCandleAdapter().run_on_candles(
        CandleData.from_frame(df_copy), dict(PARAMS), SYMBOL
    )
    # Via the wrapper the same trades are pinned to EXPECTED_TRADE_TUPLES
    # in test_candle_matches_embedded_golden; direct==wrapper transitively.
    assert _tuples(trades) == EXPECTED_TRADE_TUPLES
    _assert_real_hold_minutes(trades)
    assert len(trades) == 33


def test_candle_filters_veto_zero_volume_baseline():
    """Volume-less data fails closed, like the live gate's non-positive veto.

    The volume filter is a lower bound (volume >= 1.8 x 20d average); with an
    all-zero baseline the comparison is vacuously true and every bar passes.
    The live signal generator vetoes a non-positive ``avg_volume_20d``
    (``trading/week52_chaser_signals.py:_check_filters``), so the backtest
    must too -- otherwise a volume-less frame trades freely.
    """
    from backtest.adapters.week52_chaser import CandleData, Week52ChaserCandleAdapter
    from backtest.utils import normalize_ohlcv_utc

    frame = _make_frame()
    params = dict(PARAMS, enable_filters=True)
    adapter = Week52ChaserCandleAdapter()

    with_volume = adapter.run_on_candles(
        CandleData.from_frame(normalize_ohlcv_utc(frame)), dict(params), SYMBOL
    )
    assert with_volume, "fixture must produce a filtered trade with real volume"

    zero_volume = frame.assign(volume=0.0)
    assert (
        adapter.run_on_candles(
            CandleData.from_frame(normalize_ohlcv_utc(zero_volume)), dict(params), SYMBOL
        )
        == []
    )


def _make_volume_nan_probe_frame() -> pd.DataFrame:
    # Logging-lane probe (seed 3): at bar 19, the first candidate-eligible bar,
    # ADX>=25 and RSI<=75 pass but the shifted 20d volume average is still NaN.
    rng = np.random.default_rng(3)
    n = 60
    rets = 0.006 + rng.normal(0, 0.010, n)
    closes = 100 * np.cumprod(1 + rets)
    opens = np.empty(n)
    opens[0] = 100
    opens[1:] = closes[:-1]
    highs = np.maximum(opens, closes) * (1 + rng.uniform(0.001, 0.004, n))
    lows = np.minimum(opens, closes) * (1 - rng.uniform(0.001, 0.004, n))
    volumes = rng.integers(200000, 800001, n).astype(float)
    index = pd.bdate_range("2023-01-02", periods=n, freq="B")
    return pd.DataFrame(
        {"open": opens, "high": highs, "low": lows, "close": closes, "volume": volumes},
        index=index,
    )


def test_candle_volume_nan_filter_veto_logs_at_debug(monkeypatch, caplog):
    fake = _FakeAPI(_make_volume_nan_probe_frame())
    monkeypatch.setattr(bt_utils, "get_upstox_client_from_db", lambda quiet=True: (fake, None))
    monkeypatch.setattr(bt_utils, "get_upstox_client_with_token", lambda token, quiet=True: (fake, None))
    logger_name = "backtest.strategies.week52_chaser"

    # cooldown=1: bars_since_exit is 1 at bar 19, so the candidate is eligible
    # exactly while the volume average is NaN (later bars have a real average).
    params = dict(PARAMS)
    params.update(enable_filters=True, cooldown_days=1)
    with caplog.at_level(logging.DEBUG, logger=logger_name):
        _run_candle(monkeypatch, params)
    debug_messages = [
        record.getMessage()
        for record in caplog.records
        if record.name == logger_name and record.levelno == logging.DEBUG
    ]
    assert "chaser backtest filter veto: volume NaN at 2023-01-27" in debug_messages

    caplog.clear()
    params_off = dict(PARAMS)
    params_off.update(enable_filters=False, cooldown_days=1)
    with caplog.at_level(logging.DEBUG, logger=logger_name):
        _run_candle(monkeypatch, params_off)
    assert not any(
        "filter veto" in record.getMessage()
        for record in caplog.records
        if record.name == logger_name
    )


def test_candle_filter_lookup_error_fails_closed_and_continues(monkeypatch, caplog):
    # Synthetic-only parity guard (probe report §A.3/A.5): no fetch-producible
    # frame reaches the legacy fail-closed lookup path; only private-state
    # corruption does (legacy L2-L5 pokes). Adapter equivalent: wrap the
    # precalc ADX array so indexing the first filter-passing candidate's row
    # raises, mirroring a corrupt lookup input.
    import backtest.adapters.week52_chaser as chaser_adapter
    from backtest.adapters.week52_chaser import CandleData, Week52ChaserCandleAdapter
    from backtest.utils import normalize_ohlcv_utc

    logger_name = "backtest.strategies.week52_chaser"
    normalized = normalize_ohlcv_utc(_make_frame(seed=2))
    candles = CandleData.from_frame(normalized)
    params = dict(PARAMS)
    params.update(enable_filters=True, cooldown_days=1)
    adapter = Week52ChaserCandleAdapter()

    baseline = adapter.run_on_candles(candles, dict(params), SYMBOL)
    assert len(baseline) >= 2

    first_entry_time = baseline[0]["entry_time"]
    first_entry_date = pd.Timestamp(first_entry_time).date()
    explode_at = [
        pos for pos, ts in enumerate(normalized.index) if ts.date() == first_entry_date
    ][-1]

    class _ExplodingArray:
        def __init__(self, values, explode_at):
            self._values = np.asarray(values, dtype=float)
            self._explode_at = explode_at

        def __len__(self):
            return len(self._values)

        def __getitem__(self, idx):
            if idx == self._explode_at:
                raise RuntimeError("synthetic lookup boom")
            return self._values[idx]

    original_precalc = chaser_adapter._precalc_filter_arrays

    def _corrupt_precalc(highs, lows, closes, volumes):
        adx_arr, rsi_arr, vol_avg_arr = original_precalc(highs, lows, closes, volumes)
        return _ExplodingArray(adx_arr, explode_at), rsi_arr, vol_avg_arr

    monkeypatch.setattr(chaser_adapter, "_precalc_filter_arrays", _corrupt_precalc)
    with caplog.at_level(logging.ERROR, logger=logger_name):
        trades = adapter.run_on_candles(candles, dict(params), SYMBOL)

    # The corrupted candidate is vetoed (fail closed) ...
    entry_times = [t["entry_time"] for t in trades]
    assert first_entry_time not in entry_times
    # ... the run completes, and subsequent valid candidates still trade.
    assert entry_times == [t["entry_time"] for t in baseline[1:]]
    error_records = [
        record
        for record in caplog.records
        if record.name == logger_name and record.levelno == logging.ERROR
    ]
    assert any(
        record.getMessage() == "chaser backtest filter veto: lookup error (fail closed)"
        and record.exc_info is not None
        and issubclass(record.exc_info[0], RuntimeError)
        for record in error_records
    )
