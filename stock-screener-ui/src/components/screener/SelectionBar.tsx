import { Show } from "solid-js";
import { alpha } from "@/ui/alpha";
import { Group, Button, Badge } from "@/ui";
import { BLACK } from "@/ui/palette";
import { IconChartDots, IconX } from "./icons";
import { selectedSymbols, clearSelectedSymbols, subscribeToSelection } from "../../state";
import { useStoreSnapshot } from "../../hooks/useStoreSubscription";

interface SelectionBarProps {
  onCompare: () => void;
}

export function SelectionBar(props: SelectionBarProps) {
  const selection = useStoreSnapshot(subscribeToSelection, () => selectedSymbols);
  const count = () => selection().length;

  return (
    <Show when={count() > 0}>
      <Group
        p="xs"
        gap="sm"
        justify="center"
        align="center"
        className="flex flex-shrink-0 items-center justify-center"
        style={{ background: alpha(BLACK, 0.9) }}
        data-testid="selection-bar"
      >
        <Badge size="sm" variant="filled" color="primary">
          {count()} selected
        </Badge>
        <Button
          size="sm"
          variant="subtle"
          color="secondary"
          leftSection={<IconX size={14} />}
          onClick={clearSelectedSymbols}
          data-testid="clear-selection-btn"
        >
          Clear
        </Button>
        <Button
          size="sm"
          leftSection={<IconChartDots size={16} />}
          onClick={props.onCompare}
          disabled={count() < 2}
          data-testid="compare-btn"
        >
          Compare
        </Button>
      </Group>
    </Show>
  );
}
