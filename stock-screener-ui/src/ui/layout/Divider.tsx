import { cn } from "../cn";
import type { UIDividerProps } from "../types";

/**
 * `props` also carries the Mantine-shaped keys (`orientation`, `label`,
 * `labelPosition`, `size`, `color`, `flexItem`). Spreading it painted them onto
 * the element as invalid DOM attributes and, on the vertical branch, re-inserted
 * `children` next to the label that is already rendered.
 */
function ariaAttributes(props: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const key of Object.keys(props)) {
    if (key.startsWith("aria-")) out[key] = props[key];
  }
  return out;
}

export function Divider(props: UIDividerProps & Record<string, unknown>) {
  void props.color; void props.size; void props.flexItem;
  const vertical = props.orientation === "vertical";
  const forwarded = ariaAttributes(props as Record<string, unknown>);
  const content = props.label ?? props.children;

  // A <hr> is void, so a divider carrying a label (or a vertical rule) needs a
  // container. Keep the separator role on that container.
  if (vertical) {
    return (
      <div
        role="separator"
        aria-orientation="vertical"
        id={props.id}
        className={cn(
          "h-full border-r border-fin-border flex flex-col items-center justify-center gap-2",
          props.className,
        )}
        style={props.style}
        data-testid={props["data-testid"]}
        {...forwarded}
      >
        {content}
      </div>
    );
  }

  if (content != null) {
    const labelPosition = props.labelPosition ?? "center";
    return (
      <div
        role="separator"
        id={props.id}
        className={cn("flex w-full items-center gap-2", props.className)}
        style={props.style}
        data-testid={props["data-testid"]}
        {...forwarded}
      >
        {labelPosition !== "left" && <span className="h-px flex-1 bg-fin-border" aria-hidden="true" />}
        <span className="shrink-0 text-ui-micro uppercase tracking-[0.04em] text-fin-text-muted">{content}</span>
        {labelPosition !== "right" && <span className="h-px flex-1 bg-fin-border" aria-hidden="true" />}
      </div>
    );
  }

  return (
    <hr
      id={props.id}
      className={cn("border-fin-border", props.className)}
      style={props.style}
      data-testid={props["data-testid"]}
      {...forwarded}
    />
  );
}
