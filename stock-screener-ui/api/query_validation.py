"""Shared validators for FastAPI query parameters.

``?min_rsi=nan`` parses as a float, and every comparison against NaN is
false, so an unbounded float filter silently returns an empty result set
instead of a 422. Non-finite values can also reach the JSON encoder. Use
:data:`FiniteFloat` anywhere a plain ``float = Query(...)`` would accept
NaN/Infinity.
"""

from __future__ import annotations

import math
from typing import Annotated, Optional

from fastapi import Query
from pydantic import AfterValidator


def _finite_float(value: Optional[float]) -> Optional[float]:
    if value is not None and not math.isfinite(value):
        raise ValueError("must be a finite number")
    return value


#: ``float | None`` query annotation that rejects NaN and ±Infinity.
#: ``Query()`` lives inside the alias (with ``= None`` in the signature) because
#: FastAPI drops Annotated metadata when a ``Query(...)`` default is also given.
FiniteFloat = Annotated[Optional[float], Query(), AfterValidator(_finite_float)]
