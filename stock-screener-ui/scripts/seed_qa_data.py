#!/usr/bin/env python3

import os
import sys
import json
import random
from pathlib import Path
from datetime import datetime, timedelta
from typing import Dict, List
import bcrypt

sys.path.insert(0, str(Path(__file__).parent.parent))

from backtest.costs import calculate_trading_costs
from trading.week52.swing_defaults import HighSwingDefaults, LowOptionsSwingDefaults
from db.database import SessionLocal
from db.models import User, StrategyConfig, BotConfig, bot_strategies, BacktestResult

from rich.console import Console
from rich.panel import Panel

console = Console()


QA_USER_EMAIL = os.getenv("QA_USER_EMAIL", "qa@test.com")
# Dev default keeps the documented qa@test.com/qa123 login working locally;
# deployed environments must supply their own password.
QA_USER_PASSWORD = os.getenv("QA_USER_PASSWORD", "qa123")
QA_USER_NAME = "QA Test User"

_DEV_ENVIRONMENTS = {"local", "dev", "development", "test", "testing", "ci"}


def qa_admin_seeding_enabled() -> bool:
    """Whether this seed run may create/promote an admin.

    Admin is a global privilege, so the seed script only grants it in an
    explicit dev/test environment (or with QA_SEED_ADMIN=1).
    """
    if os.getenv("QA_SEED_ADMIN", "").strip().lower() in ("1", "true", "yes", "on"):
        return True
    if os.getenv("CI_MODE", "").strip().lower() in ("1", "true", "yes", "on"):
        return True
    return (os.getenv("ENVIRONMENT") or "local").strip().lower() in _DEV_ENVIRONMENTS


INITIAL_CAPITAL = 1_000_000

TEMPLATES = [
    {
        'name': 'ORB Template',
        'strategy_type': 'ORB',
        'description': 'Opening Range Breakout template',
        'or_minutes': 45,
        'sl_pct': 0.5,
        'tp_pct': 1.5,
    },
    {
        'name': 'S/R Template',
        'strategy_type': 'SR_BREAKOUT',
        'description': 'Support/Resistance Breakout template',
        'pivot_type': 'classic',
        'breakout_buffer_pct': 0.1,
        'sl_pct': 1.5,
        'tp_pct': 2.5,
    },
    {
        'name': '52W Chaser Template',
        'strategy_type': '52W_CHASER',
        'description': '52-Week High Breakout template',
        'entry_threshold_pct': 2.0,
        'min_breakout_pct': 0.5,
        'sl_pct': 2.0,
        'tp_pct': 3.0,
    },
    {
        'name': '52W Target Template',
        'strategy_type': '52W_TARGET',
        'description': 'Hold until 52W high reached with trailing stop',
        'entry_threshold_pct': 2.0,
        'trailing_stop_pct': 2.0,
        'sl_pct': 2.0,
        'tp_pct': 0.0,
    },
    {
        'name': 'EMA Cross Template',
        'strategy_type': 'EMA_CROSS',
        'description': 'EMA Crossover strategy template',
        'ema_fast_period': 9,
        'ema_slow_period': 21,
        'sl_pct': 1.0,
        'tp_pct': 1.5,
    },
    {
        'name': 'EMA 9/21 Cross Template',
        'strategy_type': 'EMA_CROSS',
        'description': 'EMA 9/21 crossover template, long and short',
        'ema_fast_period': 9,
        'ema_slow_period': 21,
        'enable_shorts': True,
        'sl_pct': 1.0,
        'tp_pct': 1.5,
    },
    {
        'name': 'EMA 8/20 Cross Template',
        'strategy_type': 'EMA_CROSS',
        'description': 'EMA 8/20 crossover template, long and short',
        'ema_fast_period': 8,
        'ema_slow_period': 20,
        'enable_shorts': True,
        'sl_pct': 1.0,
        'tp_pct': 1.5,
    },
    {
        'name': 'Blind 52W Template',
        'strategy_type': 'BLIND_52W',
        'description': 'Blind buy near 52W high with target exit at 52W high',
        'near_high_threshold_pct': 3.0,
        'min_bars_since_52w_high': 20,
        'max_holding_days': 30,
    },
    {
        'name': 'DD Dip Band Template',
        'strategy_type': 'DD_DIP_BAND',
        'description': 'Portfolio-level equal-weight drawdown dip overlay template',
    },
    {
        'name': '12M Momentum Rotation Template',
        'strategy_type': 'MOMENTUM12_ROTATION',
        'description': 'Portfolio-level 12-month momentum rotation template',
    },
]

STRATEGIES = [
    {
        'name': 'ORB Conservative',
        'strategy_type': 'ORB',
        'template_name': 'ORB Template',
        'description': 'Conservative ORB with tight SL',
        'or_minutes': 45,
        'sl_pct': 0.4,
        'tp_pct': 1.2,
        'max_positions': 3,
    },
    {
        'name': 'ORB Aggressive',
        'strategy_type': 'ORB',
        'template_name': 'ORB Template',
        'description': 'Aggressive ORB with wider targets',
        'or_minutes': 30,
        'sl_pct': 1.5,
        'tp_pct': 2.5,
        'max_positions': 3,
    },
    {
        'name': 'ORB Best',
        'strategy_type': 'ORB',
        'template_name': 'ORB Template',
        'description': 'ORB optimized via autoresearch: PF=1.61 on 90-day backtest. 75-min cooldown, 15:00 EOD exit, no shorts.',
        'or_minutes': 45,
        'sl_pct': 1.0,
        'tp_pct': 1.5,
        'breakout_buffer_pct': 0.3,
        'cooldown_minutes': 75,
        'enable_shorts': False,
        'eod_exit_hour': 15,
        'eod_exit_minute': 0,
        'max_positions': 5,
    },
    {
        'name': 'ORB High Beta',
        'strategy_type': 'ORB',
        'template_name': 'ORB Template',
        'description': 'ORB optimized via autoresearch for high beta F&O stocks: PF=1.90. Wider buffer, longer cooldown, no shorts.',
        'or_minutes': 45,
        'sl_pct': 1.2,
        'tp_pct': 2.0,
        'breakout_buffer_pct': 0.62,
        'cooldown_minutes': 250,
        'enable_shorts': False,
        'eod_exit_hour': 15,
        'eod_exit_minute': 0,
        'max_positions': 5,
        'screener_profiles': '["volatility_trend"]',
        'custom_watchlist': '["ADANIENT","ASTRAL","BANDHANBNK","BPCL","CANBK","CHAMBLFERT","COROMANDEL","DALBHARAT","DIXON","HINDALCO","IEX","IFCI","INDUSINDBK","IRFC","JSWENERGY","KEI","SCHAEFFLER","SRF","SUZLON","TORNTPOWER","TRENT","UPL","VEDL"]',
    },
    {
        'name': 'Classic S/R Breakout',
        'strategy_type': 'SR_BREAKOUT',
        'template_name': 'S/R Template',
        'description': 'Classic Pivot Point breakout',
        'pivot_type': 'classic',
        'breakout_buffer_pct': 0.1,
        'sl_pct': 1.5,
        'tp_pct': 2.5,
        'max_positions': 3,
    },
    {
        'name': '52W Chaser Swing',
        'strategy_type': '52W_CHASER',
        'template_name': '52W Chaser Template',
        'description': 'Ride the 52W high breakouts',
        'entry_threshold_pct': 2.0,
        'min_breakout_pct': 0.5,
        'sl_pct': 2.0,
        'tp_pct': 3.0,
        'max_positions': 2,
        'enable_trailing_stop': True,
        'trailing_stop_pct': 2.0,
        'trailing_activation_pct': 3.0,
        'max_holding_days': 45,
        'cooldown_days': 30,
        'enable_filters': False,
    },
    {
        'name': '52W Target Swing',
        'strategy_type': '52W_TARGET',
        'template_name': '52W Target Template',
        'description': 'Hold until 52W high reached',
        'entry_threshold_pct': 2.0,
        'trailing_stop_pct': 2.0,
        'sl_pct': 2.0,
        'tp_pct': 0.0,
        'max_holding_days': 15,
        'cooldown_days': 7,
    },
    {
        'name': 'EMA Cross Default',
        'strategy_type': 'EMA_CROSS',
        'template_name': 'EMA Cross Template',
        'description': 'EMA 9/21 crossover with standard SL/TP',
        'ema_fast_period': 9,
        'ema_slow_period': 21,
        'sl_pct': 1.0,
        'tp_pct': 1.5,
        'max_positions': 5,
    },
    {
        'name': 'EMA 9/21 Cross',
        'strategy_type': 'EMA_CROSS',
        'template_name': 'EMA 9/21 Cross Template',
        'description': 'EMA 9/21 crossover, long and short',
        'ema_fast_period': 9,
        'ema_slow_period': 21,
        'enable_shorts': True,
        'sl_pct': 1.0,
        'tp_pct': 1.5,
        'max_positions': 5,
    },
    {
        'name': 'EMA 8/20 Cross',
        'strategy_type': 'EMA_CROSS',
        'template_name': 'EMA 8/20 Cross Template',
        'description': 'EMA 8/20 crossover, long and short',
        'ema_fast_period': 8,
        'ema_slow_period': 20,
        'enable_shorts': True,
        'sl_pct': 1.0,
        'tp_pct': 1.5,
        'max_positions': 5,
    },
    {
        'name': 'Blind 52W Swing',
        'strategy_type': 'BLIND_52W',
        'template_name': 'Blind 52W Template',
        'description': 'Buy near 52W high, exit at 52W high or EOD/max days',
        'near_high_threshold_pct': 3.0,
        'min_bars_since_52w_high': 20,
        'max_holding_days': 30,
        'max_positions': 3,
    },
    {
        'name': 'DD Dip Band Overlay (NIFTY50)',
        'strategy_type': 'DD_DIP_BAND',
        'template_name': 'DD Dip Band Template',
        'description': (
            'Locked portfolio alpha: 100% exposure except 0% cash when the equal-weight NIFTY50 '
            'basket drawdown from its trailing 120-session peak is in [2%,6%), month-start rebalance. '
            '6Y (2190d): +₹19,238,955 vs buy & hold +₹15,096,347 (Δ +₹4,142,608), Sharpe 2.09, '
            'MDD −11.18%. BSE = 35.4% of net P&L, but relative alpha survives ex-BSE/ex-top-5 '
            '(+₹1.19L/+₹9.29L, positive in train+test). Portfolio-level basket overlay only; do not tweak params.'
        ),
        'params_json': '{"locked":true,"timeframe":1440,"days":2190,"lookback_peak":120,"dd_low_pct":2.0,"dd_high_pct":6.0,"rebalance":"month_start"}',
    },
    {
        'name': '12M Momentum Rotation K10',
        'strategy_type': 'MOMENTUM12_ROTATION',
        'template_name': '12M Momentum Rotation Template',
        'description': (
            'Locked portfolio alpha: 12-month momentum, skip last 5 sessions, 5-day rebalance, '
            'top K=10 full-capital. 6Y (2190d): +₹17,911,134 vs buy & hold +₹15,096,347 '
            '(Δ +₹2,814,787), Sharpe 1.47, MDD −20.15%. Train/test validated, but outlier-dependent: '
            'BSE = 29.8% of net P&L; alpha turns −₹523,384 when the top 5 winners are excluded. '
            'Portfolio-level only, not a small-book prescription; do not tweak params.'
        ),
        'params_json': '{"locked":true,"timeframe":1440,"days":2190,"lookback":252,"skip_recent":5,"rebalance_every":5,"top_k":10}',
    },
    {
        'name': '52W High Chaser — Full-Universe Gated',
        'strategy_type': '52W_CHASER',
        'template_name': '52W Chaser Template',
        'description': (
            'RESEARCH-ONLY, NOT DEPLOYABLE — no proven live edge. Locked full-universe cash-long '
            'causal gate (prior-252d-high base dist_high_pct<=3; dist_low_pct>=100 prior-252d low; '
            'vol_ratio20>=1.5 = volume[t]/mean(volume[t-20:t-1]); gap_pct>=0.5 overnight open gap '
            '100*(open[t]-close[t-1])/close[t-1]; turnover20>=10000000; SL2%/TP3%/max30 bars): '
            'CONSERVATIVE SL-first tie-break -0.145%/trade (8,234 trades, 2,838 NSE_EQ / 6Y); '
            'optimistic TP-first +0.790%/trade is research-only tie-break artifact. Prior '
            'lagged-vol research (9,729 trades) gave -0.112% SL-first vs +0.801% TP-first with '
            '1,731/9,729 (17.8%) same-bar SL+TP ties. backtest/costs.py uses intraday STT 0.025% '
            'sell-only + stamp 0.003%, while delivery swing trades pay STT 0.1% buy+sell and higher '
            'stamp (~0.20pp drag/trade, not modelled). +2.484% trailing is NOT implemented here '
            'and is ~97% an exact-limit-stop artifact (0 trailing exits, 632/717 intrabar SL, '
            '85/717 gap-open; bar low averages 1.72% below stop); with prior-20 vol baseline 649 '
            'trades +2.1196% falls to +0.6298% moderate / -0.6668% conservative haircuts. '
            'Selected on the same 2021-26 sample on a survivorship-biased static Dec-2026 universe. '
            'NIFTY50 ablation: bars_since_touch>=3 and rsi14<=75 helpful; ADX>=25 harmful '
            '(display-only). Do not tweak params; not deployable.'
        ),
        'params_json': '{"locked":true,"proxy":false,"strategy_id":"52w_chaser","days":2190,"timeframe":1440,"window_bars":252,"entry_threshold_pct":3.0,"stop_loss_pct":2.0,"take_profit_pct":3.0,"max_holding_days":30,"enable_swing_gates":true,"dist_low_pct_min":100.0,"vol_ratio20_min":1.5,"overnight_gap_pct_min":0.5,"turnover20_min_inr":10000000.0}',
    },
    {
        'name': '52W Low Reversal — ATM CE Proxy (Options Only)',
        'strategy_type': 'WEEK52_LOW_OPTIONS',
        'template_name': '52W Chaser Template',
        'description': (
            'Locked options-only PROXY, NOT a filled option backtest: long ATM CE on causal '
            '52w-low reversal (close <=3% above 252d low, rsi14<40, confirm close_up, rsi_rising, '
            'mom5>0, vol_ratio20>=0.9, next-open, >=7 DTE, <=15d hold / 2x target) -> proxy '
            '+Rs 6,874/lot (+46.94% premium), 55% WR, PF 2.463, 80 trades; train +Rs 6,174 / '
            'held-out +Rs 7,063. Long PE continuation rejected. Data gap: 6Y option chains '
            'unavailable locally (0 expired keys), so premium P&L is a proxy estimate, not '
            'verified fills. Options only; never wire into a cash bot.'
        ),
        'params_json': '{"locked":true,"proxy":true,"options_only":true,"strategy_id":"WEEK52_LOW_OPTIONS","days":2190,"timeframe":1440,"window_bars":252,"dist_to_52w_low_pct_max":3.0,"rsi14_max":40.0,"confirm_close_up":true,"confirm_rsi_rising":true,"confirm_mom5_pos":true,"vol_ratio20_min":0.9,"entry_timing":"next_open","min_dte":7,"max_hold_days":15,"target_multiplier":2.0,"option_leg":"ATM_CE","pe_continuation_rejected":true,"proxy_pnl_per_lot_inr":6874,"proxy_premium_return_pct":46.94,"proxy_win_rate_pct":55.0,"proxy_profit_factor":2.463,"proxy_trades":80,"proxy_train_pnl_per_lot_inr":6174,"proxy_held_out_pnl_per_lot_inr":7063}',
    },
]


def _assert_swing_lock_contract():
    """Locked variation params_json must come from the swing defaults single source."""
    by_name = {entry['name']: entry for entry in STRATEGIES}
    assert json.loads(by_name[HighSwingDefaults.lock_name]['params_json']) == HighSwingDefaults().lock_params()
    assert json.loads(by_name[LowOptionsSwingDefaults.lock_name]['params_json']) == LowOptionsSwingDefaults().lock_params()


_assert_swing_lock_contract()

REMOVED_LOCKED_VARIATION_NAMES = (
    'EMA 9/21 C04 (1:2)',
    'EMA 9/21 C04+ (1:2)',
    'EMA 9/21 LongHold 1D (1:2)',
)


def delete_retired_locked_variations(db) -> int:
    """Idempotently delete retired locked variations left by earlier seeds."""
    retired_ids = [
        row[0]
        for row in db.query(StrategyConfig.id)
        .filter(StrategyConfig.name.in_(REMOVED_LOCKED_VARIATION_NAMES))
        .all()
    ]
    if not retired_ids:
        return 0
    db.execute(
        bot_strategies.delete().where(bot_strategies.c.strategy_id.in_(retired_ids))
    )
    deleted = db.query(StrategyConfig).filter(
        StrategyConfig.name.in_(REMOVED_LOCKED_VARIATION_NAMES)
    ).delete(synchronize_session=False)
    console.print(f"[yellow]Removed {deleted} retired locked variation(s)[/yellow]")
    return deleted


SAMPLE_STOCKS = [
    {'symbol': 'RELIANCE', 'base_price': 2500},
    {'symbol': 'TCS', 'base_price': 3500},
    {'symbol': 'INFY', 'base_price': 1500},
    {'symbol': 'HDFC', 'base_price': 1600},
    {'symbol': 'ICICIBANK', 'base_price': 950},
    {'symbol': 'SBIN', 'base_price': 550},
    {'symbol': 'TATASteel', 'base_price': 120},
    {'symbol': 'BAJFINANCE', 'base_price': 6500},
    {'symbol': 'MARUTI', 'base_price': 10500},
    {'symbol': 'WIPRO', 'base_price': 450},
]


def hash_password(password: str) -> str:
    """Hash password using bcrypt."""
    return bcrypt.hashpw(password.encode('utf-8'), bcrypt.gensalt()).decode('utf-8')


def create_qa_user(db) -> User:
    user = db.query(User).filter(User.email == QA_USER_EMAIL).first()
    admin_allowed = qa_admin_seeding_enabled()

    if user:
        if admin_allowed and not user.is_admin:
            user.is_admin = True
            console.print(f"[green]✓ QA user promoted to admin (ID: {user.id})[/green]")
        elif user.is_admin:
            console.print(f"[yellow]QA user already exists (ID: {user.id}, admin)[/yellow]")
        else:
            console.print(
                f"[yellow]QA user already exists (ID: {user.id}); admin promotion "
                "disabled outside dev/test[/yellow]"
            )
        # A changed QA_USER_PASSWORD must actually apply on the next run,
        # otherwise the documented QA login silently stops working.
        try:
            matches = bcrypt.checkpw(
                QA_USER_PASSWORD.encode("utf-8"),
                (user.hashed_password or "").encode("utf-8"),
            )
        except ValueError:
            matches = False
        if not matches:
            user.hashed_password = hash_password(QA_USER_PASSWORD)
            console.print("[yellow]QA user password updated from QA_USER_PASSWORD[/yellow]")
        db.flush()
        return user

    user = User(
        email=QA_USER_EMAIL,
        hashed_password=hash_password(QA_USER_PASSWORD),
        display_name=QA_USER_NAME,
        initial_capital=INITIAL_CAPITAL,
        is_active=True,
        is_admin=admin_allowed,
    )
    db.add(user)
    db.flush()
    db.refresh(user)
    console.print(f"[green]✓ Created QA user (ID: {user.id})[/green]")
    return user


def create_strategies(db) -> Dict[str, StrategyConfig]:
    results = {}

    console.print("  [bold]Creating Templates...[/bold]")
    for t_config in TEMPLATES:
        existing = db.query(StrategyConfig).filter(
            StrategyConfig.name == t_config['name'],
            StrategyConfig.is_template == True
        ).first()

        if existing:
            console.print(f"    [dim]Template '{t_config['name']}' already exists[/dim]")
            results[t_config['name']] = existing
            continue

        template = StrategyConfig(
            name=t_config['name'],
            strategy_type=t_config['strategy_type'],
            description=t_config.get('description', ''),
            is_template=True,
            is_active=True,
        )
        for key, value in t_config.items():
            if key not in ['name', 'strategy_type', 'description']:
                setattr(template, key, value)

        db.add(template)
        db.flush()
        db.refresh(template)
        results[template.name] = template
        console.print(f"    [green]✓ Created template '{template.name}'[/green]")

    console.print("  [bold]Creating Variations...[/bold]")
    for s_config in STRATEGIES:
        existing = db.query(StrategyConfig).filter(
            StrategyConfig.name == s_config['name'],
            StrategyConfig.is_template == False
        ).first()

        if existing:
            updated_fields = []
            if s_config.get('params_json') and existing.params_json != s_config['params_json']:
                existing.params_json = s_config['params_json']
                updated_fields.append('locked params_json')
            # Locked variations are canonical, user-non-editable presets: sync
            # strategy_type too so a renamed strategy id takes effect on re-seed.
            if s_config.get('params_json') and existing.strategy_type != s_config['strategy_type']:
                existing.strategy_type = s_config['strategy_type']
                updated_fields.append('strategy_type')
            if s_config.get('params_json') and existing.description != s_config.get('description', ''):
                existing.description = s_config.get('description', '')
                updated_fields.append('description')
            # Locked variations keep canonical SL/TP columns in sync so the
            # 1:2 contract still holds even when params_json is absent.
            if s_config.get('params_json'):
                for column in ('sl_pct', 'tp_pct'):
                    if column in s_config and getattr(existing, column) != s_config[column]:
                        setattr(existing, column, s_config[column])
                        updated_fields.append(column)
            if updated_fields:
                console.print(
                    f"    [dim]Updated {', '.join(updated_fields)} on '{s_config['name']}'[/dim]"
                )
            console.print(f"    [dim]Variation '{s_config['name']}' already exists[/dim]")
            results[s_config['name']] = existing
            continue

        template = results.get(s_config['template_name'])
        variation = StrategyConfig(
            name=s_config['name'],
            strategy_type=s_config['strategy_type'],
            description=s_config.get('description', ''),
            parent_id=template.id if template else None,
            is_template=False,
            is_active=True,
        )
        for key, value in s_config.items():
            if key not in ['name', 'strategy_type', 'description', 'template_name']:
                setattr(variation, key, value)

        db.add(variation)
        db.flush()
        db.refresh(variation)
        results[variation.name] = variation
        console.print(f"    [green]✓ Created variation '{variation.name}'[/green]")

    return results


def create_bot(db, strategies: Dict[int, StrategyConfig], user_id: int, bot_name: str = "Multi-Strategy QA Bot") -> BotConfig:

    bot = db.query(BotConfig).filter(
        BotConfig.name == bot_name,
        BotConfig.user_id == user_id
    ).first()

    if bot:
        console.print(f"[yellow]Bot '{bot_name}' already exists (ID: {bot.id})[/yellow]")
        return bot

    bot = BotConfig(
        name=bot_name,
        user_id=user_id,
        is_active=True,
        max_total_positions=20,
        max_total_capital_pct=0.90,
    )
    db.add(bot)
    db.flush()
    db.refresh(bot)
    console.print(f"[green]✓ Created bot '{bot.name}' (ID: {bot.id}) for User {user_id}[/green]")

    allocations = [0.25, 0.20, 0.15, 0.15, 0.15, 0.10]
    for idx, (strategy_id, strategy) in enumerate(strategies.items()):
        allocation_pct = allocations[idx] if idx < len(allocations) else 0.15
        max_positions = getattr(strategy, 'max_positions', 3)

        db.execute(
            bot_strategies.insert().values(
                bot_id=bot.id,
                strategy_id=strategy.id,
                max_positions=max_positions,
                capital_allocation_pct=allocation_pct,
            )
        )
    db.flush()
    console.print(f"  [green]✓ Added {len(strategies)} strategies to bot[/green]")

    return bot


def create_single_strategy_bot(db, strategy: StrategyConfig, user_id: int, bot_name: str) -> BotConfig:

    bot = db.query(BotConfig).filter(
        BotConfig.name == bot_name,
        BotConfig.user_id == user_id
    ).first()

    if bot:
        console.print(f"[yellow]Bot '{bot_name}' already exists (ID: {bot.id})[/yellow]")
        return bot

    bot = BotConfig(
        name=bot_name,
        user_id=user_id,
        is_active=True,
        max_total_positions=strategy.max_positions,
        max_total_capital_pct=0.90,
    )
    db.add(bot)
    db.flush()
    db.refresh(bot)
    console.print(f"[green]✓ Created bot '{bot.name}' (ID: {bot.id}) for User {user_id}[/green]")

    db.execute(
        bot_strategies.insert().values(
            bot_id=bot.id,
            strategy_id=strategy.id,
            max_positions=strategy.max_positions,
            capital_allocation_pct=1.0,
        )
    )
    db.flush()
    console.print(f"  [green]✓ Added {strategy.name} strategy (100% allocation)[/green]")

    return bot


def generate_trades(user_id: int, bot: BotConfig, strategies: Dict[int, StrategyConfig]) -> List[dict]:
    trades = []
    trade_id = 0

    for day in range(5):
        base_date = datetime.now() - timedelta(days=day + 1)

        for _ in range(2):
            for strategy_id, strategy in strategies.items():
                strategy_name = strategy.name

                stock = random.choice(SAMPLE_STOCKS)
                symbol = stock['symbol']
                base_price = stock['base_price']

                sl_pct = strategy.sl_pct or 0.5
                tp_pct = strategy.tp_pct or 1.5

                side = random.choice(['BUY', 'SELL'])
                entry_time = base_date.replace(hour=9, minute=30, second=0) + timedelta(minutes=random.randint(0, 60))

                price_var = random.uniform(-0.02, 0.02)
                entry_price = base_price * (1 + price_var)

                is_winner = random.random() < 0.6
                if is_winner:
                    exit_price = entry_price * (1 + tp_pct / 100 * random.uniform(0.5, 1.0))
                    exit_reason = 'TP'
                else:
                    exit_price = entry_price * (1 - sl_pct / 100 * random.uniform(0.8, 1.2))
                    exit_reason = 'SL'

                trade_value = 50000
                quantity = int(trade_value / entry_price)

                if side == 'BUY':
                    pnl = (exit_price - entry_price) * quantity
                    pnl_pct = (exit_price - entry_price) / entry_price * 100
                else:
                    pnl = (entry_price - exit_price) * quantity
                    pnl_pct = (entry_price - exit_price) / entry_price * 100

                pnl += random.uniform(-200, 200)

                costs = calculate_trading_costs(
                    entry_price, exit_price, quantity,
                    side="SHORT" if side == "SELL" else "LONG",
                )["total_costs"]
                net_pnl = pnl - costs

                exit_time = entry_time + timedelta(hours=random.randint(1, 3))

                trade = {
                    'trade_id': f"QA-{trade_id:04d}",
                    'symbol': symbol,
                    'side': side,
                    'quantity': quantity,
                    'entry_price': round(entry_price, 2),
                    'exit_price': round(exit_price, 2),
                    'entry_time': entry_time.isoformat(),
                    'exit_time': exit_time.isoformat(),
                    'pnl': round(pnl, 2),
                    'pnl_pct': round(pnl_pct, 2),
                    'exit_reason': exit_reason,
                    'costs': round(costs, 2),
                    'net_pnl': round(net_pnl, 2),
                    'strategy_id': strategy_id,
                    'strategy_name': strategy_name,
                    'source': 'seed_test',
                    'is_test': True,
                }

                journal.log_trade(trade)
                trades.append(trade)
                trade_id += 1

    journal.save_journal()
    console.print(f"[green]✓ Generated {len(trades)} trades and saved to journal[/green]")

    return trades


def print_summary(user: User, bot: BotConfig, strategies: Dict, trades: List[dict]):
    console.print("\n" + "=" * 60)
    console.print(Panel.fit(
        "[bold green]Multi-Strategy QA Data Seeding Complete![/bold green]",
    ))
    console.print(f"\nLogin Credentials:")
    console.print(f"  Email: [cyan]{QA_USER_EMAIL}[/cyan]")
    if qa_admin_seeding_enabled():
        console.print(f"  Password: [cyan]{QA_USER_PASSWORD}[/cyan]")
    else:
        console.print("  Password: [cyan]set via QA_USER_PASSWORD[/cyan]")
    console.print(f"\nBot ID: [cyan]{bot.id}[/cyan]")
    console.print(f"User ID: [cyan]{user.id}[/cyan]")

    total_trades = len(trades)
    winners = sum(1 for t in trades if t['net_pnl'] > 0)
    losers = sum(1 for t in trades if t['net_pnl'] <= 0)
    total_pnl = sum(t['pnl'] for t in trades)
    total_net_pnl = sum(t['net_pnl'] for t in trades)
    win_rate = (winners / total_trades * 100) if total_trades > 0 else 0
    profit_factor = winners / losers if losers > 0 else float('inf')

    console.print(f"\n[bold]Performance Summary:[/bold]")
    console.print(f"  Total Trades: {total_trades}")
    console.print(f"  Winners: {winners} ({win_rate:.1f}%)")
    console.print(f"  Total P&L: ₹{total_pnl:,.2f}")
    console.print(f"  Net P&L: ₹{total_net_pnl:,.2f}")
    console.print(f"  Profit Factor: {profit_factor:.2f}")

    console.print(f"\n[bold]Performance by Strategy:[/bold]")
    for strategy_id, strategy in strategies.items():
        strategy_trades = [t for t in trades if t['strategy_id'] == strategy_id]
        strategy_pnl = sum(t['net_pnl'] for t in strategy_trades)
        strategy_winners = sum(1 for t in strategy_trades if t['net_pnl'] > 0)
        strategy_win_rate = (strategy_winners / len(strategy_trades) * 100) if strategy_trades else 0

        console.print(f"  {strategy.name}:")
        console.print(f"    Trades: {len(strategy_trades)}")
        console.print(f"    Win Rate: {strategy_win_rate:.1f}%")
        console.print(f"    Net P&L: ₹{strategy_pnl:,.2f}")

    console.print("\n" + "=" * 60)


QA_BOT_NAMES = [
    "Multi-Strategy QA Bot",
    "Multi-ORB QA Bot",
    "Alpha Admin Bot",
    "ORB High Beta Bot",
]


def _qa_strategy_names() -> set[str]:
    return {t['name'] for t in TEMPLATES} | {s['name'] for s in STRATEGIES}


def clean_qa_data():
    """Remove only the rows this seed creates - never other users' data.

    The old version deleted every StrategyConfig and BacktestResult for every
    user while advertising a QA cleanup. Deletes are ordered children-first so
    they also hold with SQLite foreign-key enforcement on.
    """
    from db.models import BacktestResult
    db = SessionLocal()
    try:
        user = db.query(User).filter(User.email == QA_USER_EMAIL).first()

        for bot_name in QA_BOT_NAMES:
            bot = db.query(BotConfig).filter(BotConfig.name == bot_name).first()
            if bot:
                db.execute(bot_strategies.delete().where(bot_strategies.c.bot_id == bot.id))
                db.delete(bot)
                console.print(f"[yellow]Deleted existing bot '{bot_name}'[/yellow]")

        if user:
            db.query(BacktestResult).filter(
                BacktestResult.user_id == user.id
            ).delete(synchronize_session=False)
            console.print("[yellow]Deleted QA user's backtest results[/yellow]")

        qa_names = _qa_strategy_names()
        qa_strategy_ids = [
            row[0]
            for row in db.query(StrategyConfig.id)
            .filter(StrategyConfig.name.in_(qa_names))
            .all()
        ]
        if qa_strategy_ids:
            db.execute(
                bot_strategies.delete().where(
                    bot_strategies.c.strategy_id.in_(qa_strategy_ids)
                )
            )
            # Variations reference their template through parent_id; delete
            # them first so the template delete cannot trip the FK.
            db.query(StrategyConfig).filter(
                StrategyConfig.id.in_(qa_strategy_ids),
                StrategyConfig.parent_id.isnot(None),
            ).delete(synchronize_session=False)
            db.query(StrategyConfig).filter(
                StrategyConfig.id.in_(qa_strategy_ids)
            ).delete(synchronize_session=False)
            console.print(f"[yellow]Deleted {len(qa_strategy_ids)} QA strategy rows[/yellow]")

        if user:
            db.delete(user)
            console.print("[yellow]Deleted QA user[/yellow]")

        db.commit()
        console.print("[green]✓ QA data cleaned[/green]")
    except Exception:
        db.rollback()
        raise
    finally:
        db.close()


def seed_qa_data(seed_journals: bool = False):
    db = SessionLocal()
    try:
        console.print("\n[bold]Seeding Multi-Strategy QA Data...[/bold]\n")

        console.print("[bold]Step 1: Creating QA User[/bold]")
        user = create_qa_user(db)

        console.print("\n[bold]Step 2: Creating Strategies[/bold]")
        all_strategies = create_strategies(db)
        delete_retired_locked_variations(db)

        variation_names = [s['name'] for s in STRATEGIES]
        # Portfolio-level locked alphas run only through the portfolio backtest
        # endpoint, not the bot's single-stock strategy runner.
        skip_bot = {
            '52W Chaser Swing',
            '52W Target Swing',
            'DD Dip Band Overlay (NIFTY50)',
            '12M Momentum Rotation K10',
            HighSwingDefaults.lock_name,
            LowOptionsSwingDefaults.lock_name,
        }
        variations = {name: config for name, config in all_strategies.items()
                      if name in variation_names and name not in skip_bot}

        console.print("\n[bold]Step 3: Creating Multi-Strategy Bot for QA[/bold]")
        bot = create_bot(db, variations, user.id)

        console.print("\n[bold]Step 4: Creating Multi-Strategy Bot for Admin[/bold]")
        admin_bot = create_bot(db, variations, user.id, "Alpha Admin Bot")

        console.print("\n[bold]Step 4b: Creating ORB High Beta Bot[/bold]")
        orb_hb = all_strategies.get('ORB High Beta')
        if orb_hb:
            create_single_strategy_bot(db, orb_hb, user.id, "ORB High Beta Bot")
        else:
            console.print("[yellow]ORB High Beta strategy not found — skipping bot[/yellow]")

        trades = []
        if seed_journals:
            console.print("\n[bold]Step 5: Generating Trades for QA[/bold]")
            trades = generate_trades(user.id, bot, variations)
        else:
            console.print("\n[bold]Step 5: Skipping journal seeding (use --seed-journals to enable)[/bold]")

        # One commit for the whole seed: a failure leaves no partial rows.
        db.commit()
        print_summary(user, bot, variations, trades)

    except Exception:
        db.rollback()
        raise
    finally:
        db.close()


def main():
    import argparse
    parser = argparse.ArgumentParser(description='Seed QA data for multi-strategy system')
    parser.add_argument('--clean', action='store_true', help='Clean existing QA data before seeding')
    parser.add_argument('--seed-journals', action='store_true', help='Generate sample trades in journal (default: skip)')
    args = parser.parse_args()

    if args.clean:
        print("Cleaning existing QA data...")
        clean_qa_data()
        print("Done.\n")
        print("Now seeding fresh data...")
        seed_qa_data(seed_journals=args.seed_journals)
    else:
        seed_qa_data(seed_journals=args.seed_journals)


if __name__ == "__main__":
    main()
