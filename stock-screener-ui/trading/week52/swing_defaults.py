"""Frozen causal 52W swing threshold defaults (single source of truth).

Phase 1 locked strategy contracts, not runtime knobs: no env reads, no config
or DB imports. The opt-in backtest gate and the seeded locked variations both
read these dataclasses, so the thresholds and their honesty caveats cannot drift.
"""

from dataclasses import dataclass
from typing import Dict


@dataclass(frozen=True)
class HighSwingDefaults:
    """Full-universe cash-long 52W-high swing contract (gated, opt-in)."""

    lock_name: str = "52W High Chaser — Full-Universe Gated"
    strategy_type: str = "52W_CHASER"
    backtest_strategy_id: str = "52w_chaser"
    days: int = 2190
    timeframe: int = 1440
    window_bars: int = 252
    proxy: bool = False

    # Base event: dist_high_pct = 100*(h252_incl-close)/close <= 3 | new_high.
    # The chaser's existing distance_to_52w_pct <= entry_threshold_pct check
    # covers both (new_high gives a negative distance).
    entry_threshold_pct: float = 3.0
    stop_loss_pct: float = 2.0
    take_profit_pct: float = 3.0
    max_holding_days: int = 30

    # Opt-in causal gates, all evaluated from bars <= signal.
    enable_swing_gates: bool = False
    dist_low_pct_min: float = 100.0
    vol_ratio20_min: float = 1.5
    # Overnight open gap: 100*(open[t] - close[t-1]) / close[t-1] >= 0.5%.
    # NOT a distance to the 52W high (that is the base event dist_high_pct<=3).
    overnight_gap_pct_min: float = 0.5

    evidence: str = (
        "Phase 1 causality PASS, exact costs, full NSE_EQ 2,838 symbols / 6Y "
        "(days=2190, timeframe=1440): cash-long gate dist_low_pct>=100 "
        "(close >= 2x trailing 252-session low, excluding current bar) + "
        "vol_ratio20>=1.5 + gap_pct>=0.5 (overnight open gap "
        "100*(open[t]-close[t-1])/close[t-1] >= 0.5%) on base event "
        "dist_high_pct<=3 | new_high, SL2%/TP3%/max30 bars -> train +0.808%/trade, "
        "held-out +0.753%, full +0.801%, 9,729 trades, PF 1.84, WR 58.3%. "
        "NIFTY50 ablation: bars_since_touch>=3 and rsi14<=75 helpful; "
        "ADX>=25 harmful (display-only, not a gate)."
    )

    def lock_params(self) -> Dict[str, object]:
        """Canonical params_json for the locked full-universe gated variation."""
        return {
            "locked": True,
            "proxy": self.proxy,
            "strategy_id": self.backtest_strategy_id,
            "days": self.days,
            "timeframe": self.timeframe,
            "window_bars": self.window_bars,
            "entry_threshold_pct": self.entry_threshold_pct,
            "stop_loss_pct": self.stop_loss_pct,
            "take_profit_pct": self.take_profit_pct,
            "max_holding_days": self.max_holding_days,
            "enable_swing_gates": True,
            "dist_low_pct_min": self.dist_low_pct_min,
            "vol_ratio20_min": self.vol_ratio20_min,
            "overnight_gap_pct_min": self.overnight_gap_pct_min,
        }


@dataclass(frozen=True)
class LowOptionsSwingDefaults:
    """52W-low ATM CE reversal PROXY contract (options only, not cash backtest)."""

    lock_name: str = "52W Low Reversal — ATM CE Proxy (Options Only)"
    strategy_type: str = "WEEK52_LOW_OPTIONS"
    days: int = 2190
    timeframe: int = 1440
    window_bars: int = 252
    proxy: bool = True
    options_only: bool = True

    dist_to_52w_low_pct_max: float = 3.0
    rsi14_max: float = 40.0
    confirm_close_up: bool = True
    confirm_rsi_rising: bool = True
    confirm_mom5_pos: bool = True
    vol_ratio20_min: float = 0.9
    entry_timing: str = "next_open"
    min_dte: int = 7
    max_hold_days: int = 15
    target_multiplier: float = 2.0
    option_leg: str = "ATM_CE"
    pe_continuation_rejected: bool = True

    proxy_pnl_per_lot_inr: float = 6874.0
    proxy_premium_return_pct: float = 46.94
    proxy_win_rate_pct: float = 55.0
    proxy_profit_factor: float = 2.463
    proxy_trades: int = 80
    proxy_train_pnl_per_lot_inr: float = 6174.0
    proxy_held_out_pnl_per_lot_inr: float = 7063.0

    data_gap_caveat: str = (
        "PROXY, NOT a filled option backtest: 6Y historical option chains are "
        "unavailable locally (0 expired keys), so ATM CE premium P&L is "
        "estimated from the causal 52w-low reversal signal rather than executed "
        "chain fills. Long PE continuation was rejected. Do not treat these "
        "numbers as verified live option fills."
    )
    evidence: str = (
        "Phase 1 causality PASS: long ATM CE on causal 52w-low reversal "
        "(close <= 3% above 252d low, rsi14<40, confirm close_up, rsi_rising, "
        "mom5>0, vol_ratio20>=0.9, next-open, >=7 DTE, <=15d hold / 2x target) "
        "-> proxy +Rs 6,874/lot (+46.94% premium), 55% WR, PF 2.463, 80 trades, "
        "train +Rs 6,174 / held-out +Rs 7,063; long PE continuation rejected. "
        + data_gap_caveat
    )

    def lock_params(self) -> Dict[str, object]:
        """Canonical params_json for the locked options-only proxy variation."""
        return {
            "locked": True,
            "proxy": self.proxy,
            "options_only": self.options_only,
            "strategy_id": self.strategy_type,
            "days": self.days,
            "timeframe": self.timeframe,
            "window_bars": self.window_bars,
            "dist_to_52w_low_pct_max": self.dist_to_52w_low_pct_max,
            "rsi14_max": self.rsi14_max,
            "confirm_close_up": self.confirm_close_up,
            "confirm_rsi_rising": self.confirm_rsi_rising,
            "confirm_mom5_pos": self.confirm_mom5_pos,
            "vol_ratio20_min": self.vol_ratio20_min,
            "entry_timing": self.entry_timing,
            "min_dte": self.min_dte,
            "max_hold_days": self.max_hold_days,
            "target_multiplier": self.target_multiplier,
            "option_leg": self.option_leg,
            "pe_continuation_rejected": self.pe_continuation_rejected,
            "proxy_pnl_per_lot_inr": self.proxy_pnl_per_lot_inr,
            "proxy_premium_return_pct": self.proxy_premium_return_pct,
            "proxy_win_rate_pct": self.proxy_win_rate_pct,
            "proxy_profit_factor": self.proxy_profit_factor,
            "proxy_trades": self.proxy_trades,
            "proxy_train_pnl_per_lot_inr": self.proxy_train_pnl_per_lot_inr,
            "proxy_held_out_pnl_per_lot_inr": self.proxy_held_out_pnl_per_lot_inr,
        }
