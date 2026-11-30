import { Show } from "solid-js";
import { Badge, Group, Text } from "@/ui";

interface SectionHeaderProps {
  title: string;
  badge?: string | number;
  /** Semantic badge tone; no rail or decorative accent is painted here. */
  color?: string;
  "data-testid"?: string;
  // Historical spelling used by some callers — kept as an alias.
  dataTestid?: string;
}

export function SectionHeader(props: SectionHeaderProps) {
  const testId = () => props["data-testid"] ?? props.dataTestid;

  return (
    <Group gap="xs" data-testid={testId()}>
      <Text fw={600} size="sm">
        {props.title}
      </Text>
      <Show when={props.badge != null}>
        <Badge size="sm" variant="light" color={props.color}>
          {props.badge}
        </Badge>
      </Show>
    </Group>
  );
}
