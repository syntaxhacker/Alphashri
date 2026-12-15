"""
CLI entry point for MultiStrategyRunner.

Provides command-line interface for running the multi-strategy trading bot.
"""

import argparse
import logging

from trading.runner_core import create_multi_strategy_runner


def main():
    """CLI entry point for multi-strategy trading runner."""
    parser = argparse.ArgumentParser(description='Multi-Strategy Trading Runner')
    parser.add_argument('--bot-id', type=int, required=True, help='Bot configuration ID')
    parser.add_argument('--user-id', type=int, help='User ID for multi-user support')
    parser.add_argument('--test', action='store_true', help='Test mode (no real trades)')
    parser.add_argument('--live', action='store_true', help='Live trading mode (places real orders via Upstox)')
    parser.add_argument('--interval', type=int, default=30, help='Scan interval in seconds')

    args = parser.parse_args()

    try:
        from api.log_redaction import install_error_redaction

        install_error_redaction()
    except Exception as e:
        logging.getLogger(__name__).exception("⚠️ Log redaction not installed")

    runner = create_multi_strategy_runner(
        bot_id=args.bot_id,
        user_id=args.user_id,
        test_mode=args.test,
        live_trading=args.live,
    )

    runner.run(interval=args.interval)


if __name__ == '__main__':
    main()
