# Implied Move Evidence Screenshots

## Capture Details
- **Symbol**: RELIANCE (F&O stock)
- **Market state**: Live (NSE open)
- **IM readout**: `IM ±5.0% · ±₹67.3 · 29 DEC`
- **OI readout**: `OI · S 1350 · R 1400 · MP 1350`

## Files
| File | Dimensions | SHA256 |
|------|------------|--------|
| reliance-1600.png | 1600 × 1000 | `d192c584d25f6e4f3855c61fe0c139438e5c089133a40feb7e15d9d1289d5e56` |
| reliance-390.png | 390 × 844 | `215e805c08cb37c9b7452114337b410f8af1c6d3fddca41500c4d5ae452372bf` |

## Verification Checklist
- [x] IM readout visible in the side panel
- [x] OI readout visible below IM
- [x] Implied move band: dashed upper/lower lines at spot ± straddle
- [x] Implied move cone: two projected dashed curves from last candle to expiry
- [x] OI price lines: OI SUP, OI RES, MAX PAIN, GEX FLIP
- [x] At 390 the IM/OI right-axis labels are suppressed (readouts carry the values)
- [x] No duplicate OI labels where levels coincide (MAX PAIN/OI SUP merged)

## Notes
- The chart dock/chart body shares this overlay; the dock's `Refresh chart data` re-reads the option chain when the market is open.
- PDH/PDL are default-on rows in Indicators → Levels, not legend entries.
- OI levels fall back to max PE OI at/below spot, max CE OI at/above spot, and the max-pain calculator when the chain's levels block is null.
