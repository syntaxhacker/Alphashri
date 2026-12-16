import { Show, For } from "solid-js";
import { Box, Collapse, Text, UnstyledButton, useDisclosure } from "@/ui";
import { IconChevronDown } from "@/ui/icons";
import type { PatternHitDTO } from "@/types/chartPatterns";
import type { ChartMarket } from "@/utils/chart/time";
import { formatNumberIN } from "@/utils/ui-helpers";
import { formatChartTimestamp } from "./datetime";
import { formatChartPrice } from "./chartFormat";

/**
 * Collapsible audit list of the swing pivots that define the pattern, so a
 * trader can manually verify each turn against the chart. Renders nothing when
 * the hit carries no pivots (older persisted rows).
 */
export function PivotList(props: { pivots?: PatternHitDTO["pivots"]; market?: ChartMarket }) {
  const [opened, { toggle }] = useDisclosure(false);
  return (
    <Show when={props.pivots?.length}>
      <Box
        data-testid="patterns-detail-pivots"
        className="border-t border-fin-border px-4 py-3"
      >
        <UnstyledButton
          onClick={toggle}
          aria-expanded={opened()}
          data-testid="patterns-detail-pivots-toggle"
          className="flex w-full items-center gap-2 text-fin-text-muted"
        >
          <IconChevronDown
            size={14}
            style={{ transform: opened() ? "rotate(180deg)" : "none", transition: "transform 0.15s" }}
          />
          <Text size="xs" fw={700} className="text-ui-micro" style={{ "text-transform": "uppercase", "letter-spacing": "0.4px" }}>
            Pivots
          </Text>
          <Text
            size="xs"
            c="dimmed"
            className="ml-auto shrink-0 font-mono tabular-nums text-ui-micro"
            data-testid="patterns-detail-pivots-count"
          >
            ({formatNumberIN(props.pivots!.length)})
          </Text>
        </UnstyledButton>
        <Collapse in={opened()}>
          <Box className="flex flex-col gap-1 pt-2">
            <For each={props.pivots}>
              {(pivot, i) => (
                <Text
                  size="xs"
                  c="text.secondary"
                  data-testid={`patterns-detail-pivot-${i()}`}
                >
                  {formatChartTimestamp(pivot.t)} · {formatChartPrice(pivot.price, props.market)} · {pivot.kind === "low" ? "Low" : "High"}
                </Text>
              )}
            </For>
          </Box>
        </Collapse>
      </Box>
    </Show>
  );
}
