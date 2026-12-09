import { createEffect, splitProps, type JSX } from "solid-js";
import { cn } from "../cn";
import type { UICollapseProps } from "../types";

export function Collapse(props: UICollapseProps & Record<string, unknown>) {
  // `timeout` is accepted for API compatibility but the height transition is
  // driven by `transitionDuration`; Mantine-era props never reach the DOM.
  const [known, domRest] = splitProps(props, [
    "timeout", "unmountOnExit", "in", "transitionDuration", "transitionTimingFunction",
    "children", "className", "style", "id", "data-testid",
  ]);
  if (!props.in && known.unmountOnExit) return null;
  const duration = () => props.transitionDuration ?? 225;
  const timing = () => props.transitionTimingFunction ?? "ease";
  // An accessor, not a value: a frozen object left every consumer at its
  // mount-time state, so nothing ever expanded.
  const collapseStyle = (): JSX.CSSProperties => ({
    ...props.style,
    overflow: "hidden",
    height: props.in ? "auto" : "0px",
    transition: duration() > 0 ? `height ${duration()}ms ${timing()}` : undefined,
  });

  let el: HTMLDivElement | undefined;
  // `aria-hidden` alone leaves links and buttons inside a collapsed panel in
  // the tab order; `inert` removes the subtree from focus and the a11y tree.
  createEffect(() => {
    el?.toggleAttribute("inert", !props.in);
  });

  return (
    <div
      ref={(node) => (el = node)}
      id={props.id}
      className={cn(props.className)}
      style={collapseStyle()}
      data-state={props.in ? "open" : "closed"}
      data-testid={props["data-testid"]}
      aria-hidden={!props.in}
      {...domRest}
    >
      {props.children}
    </div>
  );
}
