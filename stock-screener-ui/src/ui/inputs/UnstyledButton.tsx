import { cn } from "../cn";
import type { UIUnstyledButtonProps } from "../types";

/**
 * The escape hatch for bespoke controls: no box, no colour, no size. It keeps
 * the two behaviours every button must have for free (a non-submitting type and
 * the global keyboard focus ring) and forwards the documented handlers.
 */
export function UnstyledButton(props: UIUnstyledButtonProps) {
  return (
    <button
      type="button"
      id={props.id}
      className={cn(props.className)}
      style={props.style}
      onClick={(e) => props.onClick?.(e)}
      onMouseEnter={(e) => props.onMouseEnter?.(e)}
      onMouseLeave={(e) => props.onMouseLeave?.(e)}
      data-testid={props["data-testid"]}
    >
      {props.children}
    </button>
  );
}
