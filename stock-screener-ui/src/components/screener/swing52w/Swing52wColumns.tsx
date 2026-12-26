import { Badge, Text } from "@/ui";
import { NumCell } from "@/components/common/tableCells";
import { swingGateBadge, formatSwingIndicator } from "../../../state/screener";
import type { Swing52wRow } from "../../../api/screener";
import { symbolCol } from "../columns/base";
import type { ColumnDef } from "../columns";
import { ADX_INFO_COLUMN_LABEL } from "./config";

function num(
  key: keyof Swing52wRow & string,
  label: string,
  digits: number,
  suffix = "",
  hint?: string,
): ColumnDef {
  return {
    key,
    label,
    type: "number",
    sortable: true,
    format: (value: number | null | undefined) => (
      <NumCell
        value={value}
        dash="—"
        title={hint ?? (value == null ? `${label}: unavailable` : undefined)}
        format={(v) => formatSwingIndicator(v, digits, suffix)}
      />
    ),
  };
}

const gateCol: ColumnDef = {
  key: "swing_gate",
  label: "Gate",
  type: "badge",
  align: "center",
  sortable: false,
  format: (_value: unknown, row: Swing52wRow) => {
    const badge = swingGateBadge(row.swing_gate);
    const reasons = row.swing_gate?.reasons?.length ? ` — ${row.swing_gate.reasons.join("; ")}` : "";
    const title = row.swing_gate?.rule
      ? `${row.swing_gate.rule}${reasons}`
      : `Cash-long swing gate${reasons}`;
    return (
      <Badge color={badge.tone} size="xs" title={title} data-testid={`swing52w-gate-${row.symbol}`}>
        {badge.label}
      </Badge>
    );
  },
};

const expressionCol = (label: string): ColumnDef => ({
  key: "trade_expression",
  label,
  type: "string",
  sortable: false,
  format: (value: string | null | undefined, row: Swing52wRow) => (
    <Text size="xs" span title={value ?? row.trade_expression ?? "Unavailable"}>
      {value || "—"}
    </Text>
  ),
});

/** Cash-long swing surface: gate badge + gating indicators + informational ADX14. */
export function getSwing52wHighColumns(): ColumnDef[] {
  return [
    symbolCol,
    gateCol,
    num("dist_low_pct", "From 52W Low %", 1),
    num("vol_ratio20", "Vol Ratio 20", 2, "x"),
    num("gap_pct", "Gap %", 2, "%"),
    num("rsi14", "RSI14", 1),
    // ADX14 is display-only: the gated rule excludes it because gating on ADX harmed expectancy.
    num("adx14", ADX_INFO_COLUMN_LABEL, 1, "", "ADX14 — informational only, never a pass/fail gate"),
    num("ema20", "EMA20", 2),
    num("ema50", "EMA50", 2),
    num("ema200", "EMA200", 2),
    num("atr14_pct", "ATR14 %", 2, "%"),
    num("bars_since_touch", "Bars Since Touch", 0),
    num("turnover20", "Turnover20 (Cr)", 2),
    expressionCol("Trade Expression"),
  ];
}

/** Options-only reversal surface: no cash-long gate, no gate badge, no option P&L column. */
export function getSwing52wLowColumns(): ColumnDef[] {
  return [
    symbolCol,
    num("rsi14", "RSI14", 1),
    num("vol_ratio20", "Vol Ratio 20", 2, "x"),
    num("mom5", "Mom5 %", 2, "%"),
    num("adx14", ADX_INFO_COLUMN_LABEL, 1, "", "ADX14 — informational only, never a pass/fail gate"),
    num("dist_low_pct", "From 52W Low %", 1),
    num("gap_pct", "Gap %", 2, "%"),
    num("mom20", "Mom20 %", 2, "%"),
    num("bars_since_touch", "Bars Since Touch", 0),
    expressionCol("Proxy Expression"),
  ];
}
