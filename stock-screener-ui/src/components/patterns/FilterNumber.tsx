import { NumberInput } from "@/ui";

export interface FilterNumberProps {
  value?: number | null;
  onChange: (value: number | null) => void;
  min?: number;
  max?: number;
  step?: number;
  placeholder?: string;
  testId: string;
  disabled?: boolean;
  /** Accessible name for the spinbutton (callers render the visible section title separately). */
  "aria-label"?: string;
}

export function FilterNumber(props: FilterNumberProps) {
  // One control height per rail: every other control is xs (24px), so a 30px
  // sm number input would break the row alignment.
  return (
    <NumberInput
      value={props.value ?? ""}
      onChange={(next: number | string) => {
        if (next === "" || next == null) {
          props.onChange(null);
          return;
        }
        const numeric = Number(next);
        // Ignore in-progress partials ("-", "1.") — never store NaN.
        if (!Number.isNaN(numeric)) props.onChange(numeric);
      }}
      min={props.min}
      max={props.max}
      step={props.step}
      size="xs"
      placeholder={props.placeholder ?? "Any"}
      data-testid={props.testId}
      disabled={props.disabled}
      aria-label={props["aria-label"]}
    />
  );
}
