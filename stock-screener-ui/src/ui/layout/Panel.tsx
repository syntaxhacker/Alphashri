import { Show, splitProps, type JSX } from "solid-js";
import { cn } from "../cn";
import { ToolbarRow } from "./ToolbarRow";

export interface PanelProps {
  title?: JSX.Element;
  actions?: JSX.Element;
  children?: JSX.Element;
  testId?: string;
  "data-testid"?: string;
  className?: string;
  /** Pad the body by the inner 8px step (default true); false = edge-to-edge body for charts/tables. */
  pad?: boolean;
}

/**
 * One bordered section surface for page skeletons: a single hairline border,
 * an optional header row separated by that same hairline (never a nested
 * card), and a body that fills and shrinks with its flex parent.
 *
 * The header is 34px tall — the md control height (Button/ActionIcon `md`) —
 * so header actions render at control size without growing the header.
 * The title is the panel kicker used across the app (`Text size="xs" fw={700}
 * c="dimmed"` uppercase labels): the 12px `text-ui-micro` floor tier, bold,
 * tracked, muted.
 *
 * `className` passes through last so consumers can size the panel in a flex
 * parent (`flex-1 min-h-0`); the body already carries `flex-1 min-h-0`.
 */
export function Panel(props: PanelProps) {
  const [known] = splitProps(props, [
    "title", "actions", "children", "testId", "data-testid", "className", "pad",
  ] as const);

  const testId = known["data-testid"] ?? known.testId;
  const hasHeader = () => known.title != null || known.actions != null;

  return (
    <section
      data-testid={testId}
      className={cn(
        "flex min-w-0 flex-col border border-fin-border bg-fin-surface rounded-fin",
        known.className,
      )}
    >
      <Show when={hasHeader()}>
        <div
          data-panel-header=""
          className="flex min-h-[34px] shrink-0 items-center justify-between gap-2 border-b border-fin-border px-2"
        >
          <Show when={known.title != null}>
            <span className="min-w-0 truncate text-ui-micro font-bold uppercase tracking-[0.06em] text-fin-text-muted">
              {known.title}
            </span>
          </Show>
          <Show when={known.actions != null}>
            <ToolbarRow justify="flex-end" gap={8} className="ml-auto shrink-0">
              {known.actions}
            </ToolbarRow>
          </Show>
        </div>
      </Show>
      <div className={cn("min-w-0 flex-1 min-h-0", known.pad === false ? undefined : "p-2")}>
        {known.children}
      </div>
    </section>
  );
}
