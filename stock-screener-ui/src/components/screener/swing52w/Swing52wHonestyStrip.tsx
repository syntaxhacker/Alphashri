import { For, Show } from "solid-js";
import { Badge, Box, Text } from "@/ui";
import { swingHonestyItems } from "../../../state/screener";
import type { Swing52wHonesty } from "../../../api/screener";

export function Swing52wHonestyStrip(props: { honesty: Swing52wHonesty }) {
  const items = () => swingHonestyItems(props.honesty);
  return (
    <Box
      data-testid="swing52w-honesty-strip"
      className="flex flex-wrap items-center gap-x-4 gap-y-1 border-b border-fin-border px-4 py-2"
    >
      <For each={items()}>
        {(item) => (
          <Text size="xs" c="dimmed" data-testid={`swing52w-honesty-${item.label.toLowerCase().replace(/\s+/g, "-")}`}>
            {item.label}:{" "}
            <Text span size="xs" c="default">
              {item.value}
            </Text>
          </Text>
        )}
      </For>
      <Show when={props.honesty.stale}>
        <Badge color="warning" size="xs" data-testid="swing52w-stale-badge">
          Stale data
        </Badge>
      </Show>
      <Show when={props.honesty.warning || props.honesty.stale_reason}>
        <Text size="xs" c="warning" data-testid="swing52w-honesty-warning">
          {props.honesty.warning || props.honesty.stale_reason}
        </Text>
      </Show>
    </Box>
  );
}
