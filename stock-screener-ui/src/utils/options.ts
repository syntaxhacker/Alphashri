/**
 * Options-specific utility functions
 */

/**
 * Determine moneyness of an option strike relative to spot price
 */
export function getMoneyness(
  strike: number,
  spot: number,
  type: "CE" | "PE",
): "ITM" | "OTM" | "ATM" {
  const threshold = 0.1; // 0.1% tolerance for ATM
  const diffPct = ((strike - spot) / spot) * 100;

  if (Math.abs(diffPct) <= threshold) {
    return "ATM";
  }

  if (type === "CE") {
    return strike < spot ? "ITM" : "OTM";
  } else {
    return strike > spot ? "ITM" : "OTM";
  }
}
