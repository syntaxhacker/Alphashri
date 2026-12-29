import { Show } from "solid-js";
import { Alert, Box, Text } from "@/ui";
import { CompactPanel } from "../../common/compact";
import { ScreenerStockView } from "../ScreenerStockView";
import type { Swing52wSectionData } from "../../../api/screener";
import { getSwing52wLowColumns } from "./Swing52wColumns";
import { LOW_OPTIONS_ONLY_BANNER, LOW_PROXY_CAVEAT, LOW_SECTION_LABEL } from "./config";

export interface Swing52wLowSectionProps {
  section: Swing52wSectionData;
  onSymbolClick?: (symbol: string) => void;
  onSymbolHover?: (symbol: string | null) => void;
}

const NO_SYMBOLS = new Set<string>();
const LOW_COLUMNS = getSwing52wLowColumns();

export function Swing52wLowSection(props: Swing52wLowSectionProps) {
  const rows = () => props.section.rows;
  return (
    <CompactPanel
      data-testid="swing52w-low-section"
      title={
        <Text fw={700} size="sm" data-testid="swing52w-low-title">
          {LOW_SECTION_LABEL} ({rows().length})
        </Text>
      }
      padded={false}
      scrollable
      style={{ flex: "1 1 0%" }}
    >
      <Box className="flex shrink-0 flex-col gap-2 border-b border-fin-border px-4 py-2">
        <Alert
          color="warning"
          variant="light"
          data-testid="swing52w-low-options-banner"
          title={LOW_OPTIONS_ONLY_BANNER}
        >
          <Text size="xs">
            Reversal candidates only. Evaluate defined-risk option structures, never cash long or short stock.
          </Text>
        </Alert>
        <Text size="xs" c="dimmed" data-testid="swing52w-low-proxy-note">
          {LOW_PROXY_CAVEAT}
        </Text>
        <Show when={props.section.expectancy_evidence?.label}>
          <Text size="xs" c="dimmed" data-testid="swing52w-low-evidence-label">
            Evidence: {props.section.expectancy_evidence?.label}
          </Text>
        </Show>
        <Show when={props.section.expectancy_evidence?.data_gap}>
          <Text size="xs" c="dimmed" data-testid="swing52w-low-data-gap">
            Data gap: {props.section.expectancy_evidence?.data_gap}
          </Text>
        </Show>
        <Show when={props.section.expectancy_evidence?.note}>
          <Text size="xs" c="dimmed" data-testid="swing52w-low-evidence-note">
            Backend evidence note: {props.section.expectancy_evidence?.note}
          </Text>
        </Show>
        <Show when={props.section.trade_expression}>
          <Text size="xs" c="dimmed" data-testid="swing52w-low-expression">
            Proxy expression: {props.section.trade_expression}
          </Text>
        </Show>
      </Box>
      <Show
        when={rows().length > 0}
        fallback={
          <Box className="px-4 py-2" data-testid="swing52w-low-empty">
            <Text size="xs" c="dimmed">No options-only reversal candidates.</Text>
          </Box>
        }
      >
        <ScreenerStockView
          stocks={rows()}
          columns={LOW_COLUMNS}
          touchedSymbols={NO_SYMBOLS}
          onSymbolClick={props.onSymbolClick ?? (() => {})}
          onSymbolHover={props.onSymbolHover ?? (() => {})}
          section="swing52w-low"
          tableId="screener.swing52w.low"
        />
      </Show>
    </CompactPanel>
  );
}
