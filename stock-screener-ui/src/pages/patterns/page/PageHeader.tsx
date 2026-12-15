import { Box, Tabs, Text } from "@/ui";
import type { JobDTO, PatternSummary } from "@/types/chartPatterns";
import { ScanStats } from "@/components/patterns/ScanStats";

export interface PageHeaderProps {
  displaySummary: () => PatternSummary | null;
  job: JobDTO | null;
  onSelectStat: (kind: "confirmed" | "bullish" | "bearish") => void;
  /** Forwarded to ScanStats so the live scope can show Seeded coverage. */
  universe?: string | (() => string | null | undefined) | null;
}

export function PageHeader(props: PageHeaderProps) {
  return (
    <Box data-testid="patterns-page-header" className="flex w-full min-w-0 shrink-0 items-stretch gap-2 border-b border-fin-border">
      <Tabs.List
        data-testid="patterns-tab-list"
        // The wrapper owns the single bottom rule; the list's own is
        // zeroed inline because `border-b-0` is not order-safe via cn().
        style={{ "border-bottom-width": "0px" }}
      >
        <Tabs.Tab value="scan" data-testid="patterns-tab-scan">
          Scan
        </Tabs.Tab>
        <Tabs.Tab value="watch" data-testid="patterns-tab-watch">
          Watch
        </Tabs.Tab>
      </Tabs.List>
      <Text
        size="xs"
        c="dimmed"
        truncate
        data-testid="patterns-page-purpose"
        title="Pattern hits across the universe · click a pattern to open its chart"
        className="min-w-0 flex-1 self-center"
      >
        Pattern hits across the universe · click a pattern to open its chart
      </Text>
      <Box className="ml-auto flex shrink-0 items-center">
        <ScanStats
          summary={props.displaySummary()}
          job={props.job}
          onSelect={props.onSelectStat}
          universe={props.universe}
        />
      </Box>
    </Box>
  );
}
