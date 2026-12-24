"""Shared validators for FastAPI query parameters.

``?min_rsi=nan`` parses as a float, and every comparison against NaN is
false, so an unbounded float filter silently returns an empty result set
instead of a 422. Non-finite values can also reach the JSON encoder. Use
:data:`FiniteFloat` anywhere a plain ``float = Query(...)`` would accept
NaN/Infinity.
"""

from __future__ import annotations

import math
from typing import Annotated

from fastapi import Query
from pydantic import AfterValidator


def _finite_float(value: float) -> float:
    if value is not None and not math.isfinite(value):
        raise ValueError("must be a finite number")
    return value


#: ``float`` query annotation that rejects NaN and ±Infinity. The signature
#: default stays ``None`` (like the plain ``float = Query(None)`` it replaces),
#: so the OpenAPI schema is unchanged; only supplied values are validated.
#: ``Query()`` lives inside the alias because FastAPI drops Annotated metadata
#: when a ``Query(...)`` default is also given.
FiniteFloat = Annotated[float, Query(), AfterValidator(_finite_float)]
