import { SegmentedControl } from "@/ui";

export interface CompactToggleProps {
  value: string;
  options: readonly { value: string; label: string }[];
  onChange: (value: string) => void;
  testId: string;
  label?: string;
}

/**
 * Dense sector-band toggle. This used to be a hand-rolled button pair; it now
 * delegates to the shared SegmentedControl so selection paint, focus ring,
 * roving tab stop and keyboard handling stay on the design-system vocabulary.
 */
export function CompactToggle(props: CompactToggleProps) {
  return (
    <SegmentedControl
      size="sm"
      data={props.options.map((option) => ({ value: option.value, label: option.label }))}
      value={props.value}
      onChange={(value) => props.onChange(value)}
      data-testid={props.testId}
      aria-label={props.label}
    />
  );
}
