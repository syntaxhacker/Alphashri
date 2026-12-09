import { Show, splitProps, type JSX } from "solid-js";
import { cn } from "../cn";
import { ToolbarRow } from "./ToolbarRow";

export interface PageHeaderProps {
  title: JSX.Element;
  subtitle?: JSX.Element;
  actions?: JSX.Element;
  testId?: string;
  "data-testid"?: string;
  className?: string;
  /** Bottom hairline separating the page header from the content below it. */
  bordered?: boolean;
}

/**
 * Page-level header row: title left, actions right in a `ToolbarRow`
 * (center-aligned, sm 8px gap). The title uses the `lg` alias tier of the
 * shared type scale — `text-ui-heading` (20px) semibold, per the SIZE_ROLE
 * maps in Text/Title; the subtitle slot inherits the muted body tier.
 */
export function PageHeader(props: PageHeaderProps) {
  const [known] = splitProps(props, [
    "title", "subtitle", "actions", "testId", "data-testid", "className", "bordered",
  ] as const);

  const testId = known["data-testid"] ?? known.testId;

  return (
    <header
      data-testid={testId}
      className={cn(
        "flex min-w-0 items-center justify-between gap-2",
        known.bordered ? "border-b border-fin-border pb-2" : undefined,
        known.className,
      )}
    >
      <div className="flex min-w-0 flex-col gap-1">
        <h1 className="min-w-0 truncate text-ui-heading font-semibold text-fin-text">
          {known.title}
        </h1>
        <Show when={known.subtitle != null}>
          <div className="min-w-0 text-ui-body text-fin-text-muted">{known.subtitle}</div>
        </Show>
      </div>
      <Show when={known.actions != null}>
        <ToolbarRow justify="flex-end" gap={8} className="ml-auto shrink-0">
          {known.actions}
        </ToolbarRow>
      </Show>
    </header>
  );
}
