"""
Pydantic request/response models for Paper Trading API.
"""

from pydantic import BaseModel, Field, field_validator
from typing import Optional


#: Upper bound on symbols in one price update. The paper portfolio is capped
#: at a handful of positions per strategy; 1,000 leaves headroom while keeping
#: the request body and the per-symbol lock-held loop bounded.
MAX_UPDATE_PRICE_SYMBOLS = 1000


class OrderRequest(BaseModel):
    symbol: str = Field(min_length=1, max_length=20)
    side: str
    quantity: int = Field(gt=0)
    price: float = Field(gt=0)
    stop_loss: float = Field(gt=0)
    take_profit: float = Field(gt=0)


class ClosePositionRequest(BaseModel):
    symbol: str
    exit_price: float = Field(gt=0)
    reason: str = "MANUAL"


class ResetRequest(BaseModel):
    capital: float = Field(1000000, gt=0, le=1_000_000_000_000)


class UpdatePricesRequest(BaseModel):
    prices: dict[str, float]

    @field_validator("prices")
    @classmethod
    def _cap_symbols(cls, prices: dict) -> dict:
        if len(prices) > MAX_UPDATE_PRICE_SYMBOLS:
            raise ValueError(
                f"prices supports at most {MAX_UPDATE_PRICE_SYMBOLS} symbols"
            )
        return prices


class StrategyConfigUpdate(BaseModel):
    or_minutes: Optional[int] = None
    sl_pct: Optional[float] = None
    tp_pct: Optional[float] = None
    min_or_range_pct: Optional[float] = None
    max_or_range_pct: Optional[float] = None
    max_positions: Optional[int] = None
    max_capital_per_trade_pct: Optional[float] = None
    max_daily_loss_pct: Optional[float] = None
    max_total_exposure_pct: Optional[float] = None
    risk_per_trade_pct: Optional[float] = None
    min_trade_value: Optional[float] = None
    max_trade_value: Optional[float] = None
    cooldown_minutes: Optional[int] = None
    max_distance_from_or_pct: Optional[float] = None
    scan_interval_secs: Optional[int] = None
    brokerage_pct: Optional[float] = None
    min_brokerage: Optional[float] = None
    stt_pct: Optional[float] = None
    exchange_pct: Optional[float] = None
    sebi_pct: Optional[float] = None
    stamp_pct: Optional[float] = None
    gst_pct: Optional[float] = None
