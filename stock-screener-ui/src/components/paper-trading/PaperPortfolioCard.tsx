import { Show } from "solid-js";
import { Text } from "@/ui";
import { formatNumber, formatSignedPnl, getPnLTextColor } from "../../utils/ui-helpers";
import type { PortfolioStatus } from "../../types/paperTrading";

// Backend portfolio payload verbatim — `daily_pnl` is the canonical field
// (no `day_pnl` exists on the wire; reading it rendered a permanent ₹0).
export type Portfolio = Pick<PortfolioStatus, "total_value" | "cash" | "margin_used" | "daily_pnl"> & {
  positions_count?: number;
  available_margin?: number;
};

interface PaperPortfolioCardProps {
  portfolio: Portfolio | null;
}

export function PaperPortfolioCard(props: PaperPortfolioCardProps) {
  const pnlColor = () => props.portfolio ? getPnLTextColor(props.portfolio.daily_pnl) : "dimmed";

  return (
    <Show
      when={props.portfolio}
      fallback={
        <Text c="dimmed" size="xs" data-testid="portfolio-card">
          Loading...
        </Text>
      }
    >
      {(portfolio) => (
        <div class="flex items-center gap-2 px-2 py-1 flex-wrap" data-testid="portfolio-card" id="portfolio-card">
          <Text size="xs" c="dimmed">
            Value <span class="font-mono tabular-nums">₹{formatNumber(portfolio().total_value)}</span>
          </Text>
          <Text size="xs" c="dimmed">
            Cash <span class="font-mono tabular-nums">₹{formatNumber(portfolio().cash)}</span>
          </Text>
          <Text size="xs" c="dimmed">
            Margin <span class="font-mono tabular-nums">₹{formatNumber(portfolio().margin_used)}</span>
          </Text>
          <span class="inline-flex items-baseline gap-1">
            <Text size="xs" c="dimmed">
              Day P&L
            </Text>
            <Text size="xs" c={pnlColor()} fw={500} className="font-mono tabular-nums">
              {formatSignedPnl(portfolio().daily_pnl)}
            </Text>
          </span>
        </div>
      )}
    </Show>
  );
}
