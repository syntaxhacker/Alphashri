import { Text, RingProgress } from "@/ui";
import { Box } from "@/ui";
import { createMemo } from "solid-js";
import { pcrTone } from "@/config/optionsMath";
import { CompactPanel, CompactStatGrid } from "../../common/compact";

interface ChainSummaryProps {
  strikeMatrix: Array<{ strike: number; ce: any; pe: any }>;
  spotPrice: number | null;
  selectedExpiry: string;
  summary?: any;
}

export interface StrikeRow {
  strike: number;
  ce: any;
  pe: any;
}

export interface Summary {
  pcr: number;
  max_pain: number;
  expected_move: { lower: number; upper: number; range: number } | null;
  total_ce_oi: number;
  total_pe_oi: number;
  atm_iv?: number;
}

export function computeStats(strikeMatrix: StrikeRow[], summary: Summary | undefined) {
  if (summary) {
    return {
      pcr: summary.pcr,
      maxPain: summary.max_pain,
      expectedMove: summary.expected_move,
      totalCE_OI: summary.total_ce_oi,
      totalPE_OI: summary.total_pe_oi,
      atmIv: summary.atm_iv ?? 0,
      resistanceStrike:
        Math.max(...strikeMatrix.map((s) => s.ce?.market_data?.oi ?? 0)) > 0
          ? strikeMatrix.reduce((prev, curr) =>
              (curr.ce?.market_data?.oi ?? 0) > (prev.ce?.market_data?.oi ?? 0) ? curr : prev,
            ).strike
          : 0,
      supportStrike:
        Math.max(...strikeMatrix.map((s) => s.pe?.market_data?.oi ?? 0)) > 0
          ? strikeMatrix.reduce((prev, curr) =>
              (curr.pe?.market_data?.oi ?? 0) > (prev.pe?.market_data?.oi ?? 0) ? curr : prev,
            ).strike
          : 0,
    };
  }

  return {
    pcr: 0,
    maxPain: 0,
    expectedMove: null,
    totalCE_OI: 0,
    totalPE_OI: 0,
    atmIv: 0,
    resistanceStrike: 0,
    supportStrike: 0,
  };
}

export function computePcrColor(pcr: number): string {
  const tone = pcrTone(pcr);
  return tone === "bullish" ? "success" : tone === "bearish" ? "error" : "primary";
}

/** The bias label reads the same tone as the colour — one PCR, one verdict. */
export function pcrBiasLabel(pcr: number): string {
  const tone = pcrTone(pcr);
  return tone === "bullish" ? "Bullish bias" : tone === "bearish" ? "Bearish bias" : "Neutral";
}

export function ChainSummary(props: ChainSummaryProps) {
  const stats = createMemo(() => computeStats(props.strikeMatrix, props.summary));

  const pcrColor = () => computePcrColor(stats().pcr);
  const total = () => stats().totalCE_OI + stats().totalPE_OI || 1;
  const pcrTextClass = () =>
    pcrColor() === "success" ? "text-fin-positive" : pcrColor() === "error" ? "text-fin-negative" : "text-fin-primary";

  return (
    <Box className="flex justify-center w-full">
      <CompactStatGrid
        data-testid="chain-summary"
        // CompactStatGrid writes four inline columns; below the app's 900px
        // breakpoint one cell is too narrow for the ring and range text, so
        // the summary gets the whole row instead of being clipped.
        className="max-[899px]:!grid-cols-1"
      >
        <CompactPanel data-testid="chain-summary-compact-row">
          <Box className="flex items-center justify-center flex-wrap" style={{ "column-gap": "24px", "row-gap": "8px", width: "100%" }}>
            <Box className="flex items-center gap-[8px]" data-testid="options-chain-summary-pcr">
              <RingProgress
                size={44}
                thickness={5}
                roundCaps
                sections={[
                  { value: (stats().totalPE_OI / total()) * 100, color: "error" },
                  { value: (stats().totalCE_OI / total()) * 100, color: "success" },
                ]}
              />
              <Text size="sm" className="text-fin-text-muted" fw={600}>
                PCR
              </Text>
              <Text size="sm" fw={700} className={pcrTextClass()}>
                {stats().pcr.toFixed(2)}
              </Text>
              <Text size="sm" className={pcrTextClass()} fw={600}>
                {pcrBiasLabel(stats().pcr)}
              </Text>
            </Box>

            <Text size="sm" className="text-fin-text-muted" aria-hidden="true">
              |
            </Text>

            <Box className="flex items-center gap-[8px]" data-testid="options-chain-summary-range">
              <Text size="sm" className="text-fin-text-muted" fw={600}>
                Range
              </Text>
              <Text size="sm" fw={700} className={stats().expectedMove ? "text-fin-primary" : "text-fin-text-muted"}>
                {stats().expectedMove
                  ? `${stats().expectedMove?.lower} - ${stats().expectedMove?.upper}`
                  : "Data pending"}
              </Text>
              <Box className="flex items-center gap-[8px]" data-testid="options-chain-support-resistance">
                <Text size="sm" fw={700} className="text-fin-negative">
                  RES {stats().resistanceStrike}
                </Text>
                <Text size="sm" fw={700} className="text-fin-positive">
                  SUP {stats().supportStrike}
                </Text>
              </Box>
            </Box>

            <Text size="sm" className="text-fin-text-muted" aria-hidden="true">
              |
            </Text>

            <Box className="flex items-center gap-[8px]" data-testid="options-chain-summary-max-pain">
              <Text size="sm" className="text-fin-text-muted" fw={600}>
                Max Pain
              </Text>
              <Text size="sm" fw={700} className="text-fin-warning">
                {stats().maxPain}
              </Text>
            </Box>
          </Box>
        </CompactPanel>
      </CompactStatGrid>
    </Box>
  );
}
