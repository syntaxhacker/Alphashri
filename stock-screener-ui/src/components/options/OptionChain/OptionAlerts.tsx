import { Text, Badge } from "@/ui";
import { Box } from "@/ui";
import { IconBellRinging, IconBolt, IconWall, IconActivity, IconHelpCircle } from "@/ui/icons";
import { createMemo, Show, For } from "solid-js";
import * as palette from "@/ui/palette";
import { CompactPanel } from "../../common/compact";

interface OptionAlertsProps {
  strikeMatrix: Array<{ strike: number; ce: any; pe: any }>;
  spotPrice: number | null;
}

const finiteOrNull = (value: unknown): number | null =>
  typeof value === "number" && Number.isFinite(value) ? value : null;

const ALERT_TONE: Record<string, string> = {
  error: palette.NEGATIVE,
  success: palette.POSITIVE,
  info: palette.INFO,
  secondary: palette.TEXT_MUTED,
};

// Backend oi_change is preferred when present (null = unknown, never a
// fabricated delta); oi-prevOi arithmetic is the legacy-payload fallback.
function resolveOiChange(contract: any): { change: number | null; changePct: number | null } {
  const md = contract?.market_data;
  const rawChange = contract?.oi_change !== undefined ? contract.oi_change : md?.oi_change;
  const rawPct = contract?.oi_change_pct !== undefined ? contract.oi_change_pct : md?.oi_change_pct;
  if (rawChange !== undefined || rawPct !== undefined) {
    return { change: finiteOrNull(rawChange), changePct: finiteOrNull(rawPct) };
  }
  const oi = md?.oi ?? 0;
  const prevOi = md?.prev_oi ?? 0;
  const change = oi - prevOi;
  return { change, changePct: prevOi > 0 ? (change / prevOi) * 100 : null };
}

export function OptionAlerts(props: OptionAlertsProps) {
  // Thresholds stay frontend presentation for now: no server-side alert
  // objects exist for the option chain (B14 did not cover them), and the
  // backend fields consumed here are the contract — do not invent one.
  const alerts = createMemo(() => {
    const list: any[] = [];
    const spotPrice = props.spotPrice;
    if (!spotPrice) return list;

    props.strikeMatrix.forEach(({ strike, ce, pe }) => {
      [ce, pe].forEach((opt, idx) => {
        if (!opt) return;
        const type = idx === 0 ? "CE" : "PE";
        const m = opt.market_data;

        const { change, changePct } = resolveOiChange(opt);
        const volume = m?.volume ?? 0;
        const ltp = m?.ltp ?? 0;

        // 1. Detection: Huge OI Addition (The Wall)
        if (changePct != null && change != null && changePct > 40 && change > 50000) {
          list.push({
            type: "WALL",
            title: `New ${type} Wall at ${strike}`,
            description: `Aggressive building! Added ${Math.round(changePct)}% (${(change / 1000).toFixed(1)}k) new contracts. Professional sellers are defending this strike.`,
            intensity: "High",
            icon: <IconWall size={16} />,
            color: type === "CE" ? "error" : "success",
          });
        }

        // 2. Detection: Potential Short Squeeze (Panicking Sellers).
        // Price-up is measured against the previous close only: ltp>bid is
        // just the bid-ask spread (almost always true), never a rise.
        const closePrice = finiteOrNull(m?.close_price);
        const priceUp = closePrice != null && closePrice > 0 ? ltp > closePrice : false;
        if (priceUp && change != null && changePct != null && change < -20000 && type === "CE" && strike > spotPrice) {
          list.push({
            type: "SQUEEZE",
            title: `Call Squeeze Alert: ${strike}`,
            description: `Exited ${Math.abs(Math.round(changePct))}% (${(Math.abs(change) / 1000).toFixed(1)}k) contracts while price is rising. Sellers are running for cover!`,
            intensity: "Critical",
            icon: <IconBolt size={16} />,
            color: "info",
          });
        }

        // 3. Detection: Aggressive Buying (Volume/OI Spike)
        if (volume > 100000 && changePct != null && changePct > 20) {
          list.push({
            type: "VOL_SPIKE",
            title: `Aggressive ${type} Entry`,
            description: `High Volume (${(volume / 1000).toFixed(1)}k) with ${Math.round(changePct)}% OI addition. Fresh directional bets are being placed.`,
            intensity: "Medium",
            icon: <IconActivity size={16} />,
            color: "secondary",
          });
        }
      });
    });

    return list.sort((a) => (a.type === "SQUEEZE" ? -1 : 1)).slice(0, 5);
  });

  return (
    <CompactPanel id="option-alerts" className="option-alerts-panel" data-testid="options-alerts-panel">
      <Box className="flex items-center justify-center gap-[8px] p-[8px] w-full alerts-header" data-testid="options-alerts-header">
        <Box className="flex items-center gap-[8px]">
          <Box
            className="inline-flex size-8 items-center justify-center rounded-md"
            style={{ "background-color": palette.alpha(palette.WARNING, 0.1), color: palette.WARNING }}
            aria-hidden="true"
          >
            <IconBellRinging size={18} />
          </Box>
          <Text fw={800} size="sm" style={{ "letter-spacing": "0.5px" }}>
            LIVE SMART MONEY ALERTS
          </Text>
        </Box>
        <Badge variant="dot" color="success" size="sm" className="alerts-status-badge">
          Scanning Live
        </Badge>
      </Box>

      <Show
        when={alerts().length > 0}
        fallback={
          <Box className="py-[16px] flex items-center justify-center alerts-empty-state" data-testid="options-alerts-empty">
            <Text size="sm" className="text-fin-text-muted">
              Waiting for unusual activity patterns...
            </Text>
          </Box>
        }
      >
        <Box className="alerts-timeline" data-testid="options-alerts-timeline" style={{ display: "flex", "flex-direction": "column", gap: "8px" }}>
          <For each={alerts()}>
            {(alert, i) => (
              <Box
                className="alert-item flex gap-3 relative min-h-[56px]"
                data-testid={`options-alert-item-${i()}`}
              >
                <Box className="flex flex-col items-center">
                  <Box
                    className="inline-flex size-7 items-center justify-center rounded-full border-2"
                    style={{
                      "border-color": ALERT_TONE[alert.color] ?? palette.TEXT_MUTED,
                      color: ALERT_TONE[alert.color] ?? palette.TEXT_MUTED,
                      "background-color": palette.alpha(ALERT_TONE[alert.color] ?? palette.TEXT_MUTED, 0.1),
                    }}
                    aria-hidden="true"
                  >
                    {alert.icon}
                  </Box>
                </Box>
                <Box className="flex-1 flex flex-col">
                  <Box className="flex items-center justify-between w-full">
                    <Text size="sm" fw={700}>{alert.title}</Text>
                    <Badge size="sm" color={alert.intensity === "Critical" ? "error" : "primary"}>{alert.intensity}</Badge>
                  </Box>
                  <Text size="sm" className="text-fin-text-muted" style={{ "margin-top": "8px" }}>
                    {alert.description}
                  </Text>
                </Box>
              </Box>
            )}
          </For>
        </Box>
      </Show>

      <Box
        className="alerts-meaning-tip"
        data-testid="options-alerts-meaning-tip"
        style={{ "margin-top": "8px", "padding-top": "8px", "border-top": `1px solid ${palette.BORDER}` }}
      >
        <Text size="sm" fw={600} className="text-fin-primary">
          <IconHelpCircle size={14} aria-hidden="true" /> ALERT MEANING: A "Squeeze" marks concentrated positioning near the spot price; a "Wall" marks a large open-interest build at a strike that may act as a price barrier.
        </Text>
      </Box>
    </CompactPanel>
  );
}
