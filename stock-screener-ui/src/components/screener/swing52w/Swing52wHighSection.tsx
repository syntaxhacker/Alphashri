import { Show } from "solid-js";
import { Box, Text } from "@/ui";
import { CompactPanel } from "../../common/compact";
import { ScreenerStockView } from "../ScreenerStockView";
import { swingEvidenceSummary } from "../../../state/screener";
import type { Swing52wSectionData } from "../../../api/screener";
import { getSwing52wHighColumns } from "./Swing52wColumns";
import {
  HIGH_DEFAULT_EXPRESSION,
  HIGH_DEFAULT_GATE_RULE,
  HIGH_EXPECTANCY_LABEL,
  HIGH_SECTION_LABEL,
} from "./config";

export interface Swing52wHighSectionProps {
  section: Swing52wSectionData;
  onSymbolClick?: (symbol: string) => void;
  onSymbolHover?: (symbol: string | null) => void;
}

const NO_SYMBOLS = new Set<string>();
const HIGH_COLUMNS = getSwing52wHighColumns();

export function Swing52wHighSection(props: Swing52wHighSectionProps) {
  const rows = () => props.section.rows;
  const evidence = () => swingEvidenceSummary(props.section.expectancy_evidence);
  return (
    <CompactPanel
      data-testid="swing52w-high-section"
      title={
        <Text fw={700} size="sm" data-testid="swing52w-high-title">
          {HIGH_SECTION_LABEL} ({rows().length})
        </Text>
      }
      padded={false}
      scrollable
      style={{ flex: "1 1 0%" }}
    >
      <Box className="flex shrink-0 flex-col gap-1 border-b border-fin-border px-4 py-2">
        <Text size="xs" data-testid="swing52w-high-expression">
          Trade expression: {props.section.trade_expression || HIGH_DEFAULT_EXPRESSION}
        </Text>
        <Text size="xs" c="dimmed" data-testid="swing52w-high-gate-rule">
          Gate: {props.section.swing_gate?.rule || HIGH_DEFAULT_GATE_RULE} · ADX14 informational only (not a gate)
        </Text>
        <Show when={props.section.expectancy_evidence?.label}>
          <Text size="xs" c="dimmed" data-testid="swing52w-high-evidence-label">
            {props.section.expectancy_evidence?.label}
          </Text>
        </Show>
        <Text size="xs" c="dimmed" data-testid="swing52w-high-evidence">
          {HIGH_EXPECTANCY_LABEL}: {evidence() || "—"}
        </Text>
        <Show when={props.section.expectancy_evidence?.note}>
          <Text size="xs" c="dimmed" data-testid="swing52w-high-evidence-note">
            {props.section.expectancy_evidence?.note}
          </Text>
        </Show>
      </Box>
      <Show
        when={rows().length > 0}
        fallback={
          <Box className="px-4 py-2" data-testid="swing52w-high-empty">
            <Text size="xs" c="dimmed">No qualifying cash-long swing entries.</Text>
          </Box>
        }
      >
        <ScreenerStockView
          stocks={rows()}
          columns={HIGH_COLUMNS}
          touchedSymbols={NO_SYMBOLS}
          onSymbolClick={props.onSymbolClick ?? (() => {})}
          onSymbolHover={props.onSymbolHover ?? (() => {})}
          section="swing52w-high"
          tableId="screener.swing52w.high"
        />
      </Show>
    </CompactPanel>
  );
}
