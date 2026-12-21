"""
Trading Module - Paper trading and live trading infrastructure.

Components:
- paper_trader: Simulated trading with virtual money
- orb_signals: Live ORB signal generation
- risk_manager: Position sizing and risk controls
"""

__all__ = [
    'PaperTrader',
    'ORBSignalGenerator',
    'RiskManager',
]


def __getattr__(name: str):
    if name == "PaperTrader":
        from .paper_trader import PaperTrader as _PaperTrader

        globals()["PaperTrader"] = _PaperTrader
        return _PaperTrader
    if name == "ORBSignalGenerator":
        from .orb_signals import ORBSignalGenerator as _ORBSignalGenerator

        globals()["ORBSignalGenerator"] = _ORBSignalGenerator
        return _ORBSignalGenerator
    if name == "RiskManager":
        from .risk_manager import RiskManager as _RiskManager

        globals()["RiskManager"] = _RiskManager
        return _RiskManager
    raise AttributeError(f"module {__name__!r} has no attribute {name!r}")
