import { typeSize } from "@/ui/typography";
import { escapeHtml } from "@/utils/html";
import type { HolidayMap } from "../chartUtils";
import { getCandleFromParams } from "../chartUtils";
import type { UnifiedTrade, UnifiedLivePosition } from "./types";
import {
  POSITIVE,
  NEGATIVE,
  MARKER_ENTRY,
  MARKER_SL,
  MARKER_TP,
  CHART_MUTED,
  TRADING_RED,
  WARNING,
} from "../../config/colors";

/** One ECharts tooltip param entry: a candle point, or a marker carrying a
 *  trade / live position. `trade` is the external ECharts payload, so it is
 *  `unknown` here and narrowed at the branch that proves which one it is. */
export interface TooltipParam {
  seriesType?: string;
  dataIndex?: number;
  data?: {
    isLive?: boolean;
    trade?: unknown;
  };
}

export function buildTooltip(
  candles: {
    open: number;
    high: number;
    low: number;
    close: number;
    volume: number;
    date?: string;
    time_str?: string;
    time: string;
  }[],
  holidays?: { date: string; type: string; description: string }[],
  extendedTimeData?: string[],
  hasGaps?: boolean,
  holidayMap?: HolidayMap,
): (params: TooltipParam[] | null | undefined) => string {
  return function (params: TooltipParam[] | null | undefined) {
    if (!params || !params.length) return "";

    for (const p of params) {
      if (p.data?.isLive && p.data.trade) {
        const pos = p.data.trade as UnifiedLivePosition;
        const pnl = pos.pnl ?? 0;
        const pnlPct = pos.pnl_pct ?? 0;
        const pnlColor = pnl >= 0 ? POSITIVE : NEGATIVE;
        const slDisplay = pos.stop_loss ? `₹${pos.stop_loss.toFixed(2)}` : "N/A";
        const tpDisplay = pos.take_profit ? `₹${pos.take_profit.toFixed(2)}` : "N/A";
        return `<div style="padding:6px 8px;font-family:monospace;font-size:${typeSize("micro")}px;line-height:1.4"><div style="color:${MARKER_ENTRY};font-weight:bold;margin-bottom:4px">LIVE POSITION | ${escapeHtml(pos.side)}</div><div style="display:flex;gap:12px;margin-bottom:2px"><span>Entry: <b>₹${pos.entry_price.toFixed(2)}</b></span><span>Current: <b>₹${(pos.current_price ?? 0).toFixed(2)}</b></span><span>Qty: ${pos.quantity ?? 1}</span></div><div style="display:flex;gap:12px"><span style="color:${MARKER_SL}">SL: ${slDisplay}</span><span style="color:${MARKER_TP}">TP: ${tpDisplay}</span></div><div style="margin-top:4px"><span style="color:${pnlColor};font-weight:bold">P&L: ₹${pnl.toFixed(0)} (${pnlPct >= 0 ? "+" : ""}${pnlPct.toFixed(2)}%)</span></div></div>`;
      }

      if (p.data?.trade) {
        const t = p.data.trade as UnifiedTrade;
        const pnlColor = (t.pnl ?? 0) >= 0 ? POSITIVE : NEGATIVE;
        const pnl = t.pnl ?? 0;
        const costs = t.costs ?? 0;
        const side = t.side ? ` | ${escapeHtml(t.side)}` : "";
        const reason = escapeHtml(t.exit_reason || "Open");
        const sl = t.stop_loss ? `SL: ₹${t.stop_loss.toFixed(2)}` : "";
        const tp = t.take_profit ? `TP: ₹${t.take_profit.toFixed(2)}` : "";
        const slTp = [sl, tp].filter(Boolean).join(" | ");
        const slTpRow = slTp ? `<div style="display:flex;gap:12px;color:${MARKER_SL}">${slTp}</div>` : "";
        return `<div style="padding:6px 8px;font-family:monospace;font-size:${typeSize("micro")}px;line-height:1.4"><div style="color:${MARKER_ENTRY};font-weight:bold;margin-bottom:4px">Trade #${t.id}${side} | ${reason}</div><div style="display:flex;gap:12px;margin-bottom:2px"><span>Entry: <b>₹${t.entry_price.toFixed(2)}</b></span><span>Exit: <b>₹${(t.exit_price ?? 0).toFixed(2)}</b></span><span>Qty: ${t.quantity}</span></div>${slTpRow}<div style="display:flex;gap:12px;margin-top:2px"><span style="color:${pnlColor};font-weight:bold">P&L: ${pnl >= 0 ? "+" : ""}₹${pnl.toFixed(0)}</span><span style="color:${CHART_MUTED}">Cost: ₹${costs.toFixed(0)}</span></div></div>`;
      }
    }

    if (hasGaps && extendedTimeData) {
      const candle = params.find((p) => p.seriesType === "candlestick");
      if (candle) {
        const idx = candle.dataIndex;
        const label = idx !== undefined ? extendedTimeData[idx] : undefined;
        if (label?.includes("[")) {
          const parts = label.match(/(\S+)\s+\[(\w+)\]/);
          const hDate = parts ? parts[1] : label;
          const hType = parts ? parts[2] : "?";
          const desc = holidayMap?.descriptions.get(hDate)?.desc ?? "";
          const typeLabel =
            hType === "H" ? "Trading Holiday" : hType === "C" ? "Clearing Holiday" : "Weekend";
          return `<div style="padding:6px 8px;font-size:${typeSize("micro")}px"><div style="font-weight:bold;color:${hType === "H" ? TRADING_RED : WARNING}">${escapeHtml(hDate)} — ${typeLabel}</div>${desc ? `<div style="color:${CHART_MUTED}">${escapeHtml(desc)}</div>` : ""}</div>`;
        }
      }
    }

    const result = getCandleFromParams(params, candles);
    if (!result) return "";
    const c = result.candle;
    const { change, changeColor } = result.change;
    const timeLabel =
      c.time_str || c.date
        ? `${c.date || ""} ${c.time_str || ""}`.trim()
        : c.time.split(/[T ]/).pop()?.substring(0, 5) || c.time;
    return `<div style="padding:6px 8px;font-family:monospace;font-size:${typeSize("micro")}px;line-height:1.4"><div style="font-weight:bold;margin-bottom:4px">${escapeHtml(timeLabel)}</div><div style="display:flex;gap:12px"><span>O: ₹${c.open.toFixed(2)}</span><span>H: ₹${c.high.toFixed(2)}</span><span>L: ₹${c.low.toFixed(2)}</span><span>C: ₹${c.close.toFixed(2)}</span></div><div style="display:flex;gap:12px;color:${CHART_MUTED}"><span style="color:${changeColor};font-weight:bold">${c.close >= c.open ? "+" : ""}${change}%</span></div></div>`;
  };
}
