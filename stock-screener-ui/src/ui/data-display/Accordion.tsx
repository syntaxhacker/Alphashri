import { createContext, createEffect, createMemo, createSignal, createUniqueId, Show, splitProps, useContext } from "solid-js";
import { cn } from "../cn";
import { IconChevronDown } from "../icons";
import { FOCUS_RING_INSET } from "../selection";
import type { UIAccordionProps, UIAccordionItemProps, UIAccordionControlProps, UIAccordionPanelProps } from "../types";

type AccordionContextValue = {
  multiple: () => boolean | undefined;
  value: () => string | string[] | undefined | null;
  onChange: (v: string | string[]) => void;
  variant: () => string | undefined;
  chevronPosition: () => string | undefined;
  disableChevronRotation: () => boolean | undefined;
};

type AccordionItemContextValue = {
  value: string;
  expanded: () => boolean;
  toggle: () => void;
  /** Resolved ids: a custom id on either half is honoured by both ARIA links. */
  controlId: () => string;
  panelId: () => string;
  registerControlId: (id: string | undefined) => void;
  registerPanelId: (id: string | undefined) => void;
};

const AccordionContext = createContext<AccordionContextValue | null>(null);
const AccordionItemContext = createContext<AccordionItemContextValue | null>(null);

function useAccordionContext() {
  const ctx = useContext(AccordionContext);
  if (!ctx) throw new Error("Accordion compound components must be used within Accordion");
  return ctx;
}
function useAccordionItemContext() {
  const ctx = useContext(AccordionItemContext);
  if (!ctx) throw new Error("AccordionControl/Panel must be used within AccordionItem");
  return ctx;
}

function isExpanded(accordionValue: string | string[] | null | undefined, itemValue: string): boolean {
  if (accordionValue == null) return false;
  if (Array.isArray(accordionValue)) return accordionValue.includes(itemValue);
  return accordionValue === itemValue;
}

function Chevron(props: { expanded: () => boolean; disableRotation?: () => boolean | undefined }) {
  return (
    <IconChevronDown
      size={16}
      aria-hidden="true"
      className="shrink-0 text-fin-text-muted transition-transform duration-200"
      style={{
        transform: props.expanded() && !props.disableRotation?.() ? "rotate(180deg)" : undefined,
      }}
    />
  );
}

export function Accordion(props: UIAccordionProps) {
  const [known, rest] = splitProps(props, [
    "multiple",
    "defaultValue",
    "value",
    "onChange",
    "variant",
    "chevronPosition",
    "disableChevronRotation",
    "children",
    "className",
    "style",
    "id",
    "data-testid",
  ]);

  const isControlled = createMemo(() => known.value !== undefined);
  const internal = createSignal<string | string[] | null | undefined>(
    known.defaultValue ?? (known.multiple ? [] : null),
  );
  const [internalValue, setInternalValue] = internal;
  const current = createMemo(() => (isControlled() ? known.value : internalValue()));

  const handleChange = (next: string | string[]) => {
    if (!isControlled()) setInternalValue(next as any);
    known.onChange?.(next as any);
  };

  const ctx: AccordionContextValue = {
    multiple: () => known.multiple,
    value: current,
    onChange: handleChange,
    variant: () => known.variant,
    chevronPosition: () => known.chevronPosition,
    disableChevronRotation: () => known.disableChevronRotation,
  };

  const cls = cn(
    "ui-accordion",
    known.variant === "separated" ? "flex flex-col gap-2" : "",
    known.variant === "contained" ? "rounded-fin border border-fin-border" : "",
    known.className,
  );

  return (
    <AccordionContext.Provider value={ctx}>
      <div
        id={known.id}
        className={cls}
        style={known.style as Record<string, string | undefined>}
        data-testid={known["data-testid"]}
        {...(rest as Record<string, unknown>)}
      >
        {known.children}
      </div>
    </AccordionContext.Provider>
  );
}

export function AccordionItem(props: UIAccordionItemProps) {
  const [known, rest] = splitProps(props, ["value", "children", "className", "style", "id", "data-testid"]);
  const { value, multiple, onChange, variant } = useAccordionContext();
  const itemValue = known.value;
  const expanded = createMemo(() => isExpanded(value(), itemValue));
  const uid = createUniqueId();
  const controlId = `${uid}-control`;
  const panelId = `${uid}-panel`;
  // Custom ids are declared on each half independently, so the resolved ids
  // live here: a custom control id must still be the panel's aria-labelledby
  // (and vice versa), never a dangling IDREF to the generated one.
  const [controlIdOverride, setControlIdOverride] = createSignal<string | undefined>();
  const [panelIdOverride, setPanelIdOverride] = createSignal<string | undefined>();
  const resolvedControlId = () => controlIdOverride() ?? controlId;
  const resolvedPanelId = () => panelIdOverride() ?? panelId;

  const toggle = () => {
    if (multiple()) {
      const v = value();
      const arr: string[] = Array.isArray(v) ? [...v] : v != null ? [v] : [];
      const next = expanded() ? arr.filter((v) => v !== itemValue) : [...arr, itemValue];
      onChange(next);
    } else {
      onChange(expanded() ? "" : itemValue);
    }
  };

  const itemCls = cn(
    "ui-accordion-item",
    variant() === "filled" ? "bg-fin-surface-alt" : "",
    // One border per section: `contained` owns the outer frame and only its
    // items are separated by hairlines; `separated` gives each item its own
    // card edge; the default is a flat list divided by a hairline.
    variant() === "separated"
      ? "rounded-fin border border-fin-border overflow-hidden"
      : "border-b border-fin-border-subtle last:border-b-0",
    known.className,
  );

  return (
    <AccordionItemContext.Provider
      value={{
        value: itemValue,
        expanded,
        toggle,
        controlId: resolvedControlId,
        panelId: resolvedPanelId,
        registerControlId: setControlIdOverride,
        registerPanelId: setPanelIdOverride,
      }}
    >
      <div
        id={known.id}
        className={itemCls}
        style={known.style as Record<string, string | undefined>}
        data-testid={known["data-testid"]}
        {...(rest as Record<string, unknown>)}
      >
        {known.children}
      </div>
    </AccordionItemContext.Provider>
  );
}

export function AccordionControl(props: UIAccordionControlProps) {
  const [known, rest] = splitProps(props, ["children", "className", "style", "id", "data-testid"]);
  const { expanded, toggle, controlId, panelId, registerControlId } = useAccordionItemContext();
  createEffect(() => registerControlId(known.id));
  const { chevronPosition, disableChevronRotation } = useAccordionContext();
  const isLeft = createMemo(() => chevronPosition() === "left");

  const cls = cn(
    "ui-accordion-control",
    "flex w-full items-center gap-2 px-3 py-1.5 text-left text-ui-label font-medium text-fin-text bg-transparent border-none outline-none cursor-pointer",
    "hover:bg-fin-surface-alt",
    FOCUS_RING_INSET,
    "disabled:cursor-not-allowed disabled:opacity-50 disabled:hover:bg-transparent",
    known.className,
  );

  return (
    <button
      type="button"
      id={controlId()}
      aria-expanded={expanded()}
      aria-controls={panelId()}
      className={cls}
      style={known.style as Record<string, string | undefined>}
      data-testid={known["data-testid"]}
      onClick={toggle}
      {...(rest as Record<string, unknown>)}
    >
      <Show when={isLeft()}>
        <Chevron expanded={expanded} disableRotation={disableChevronRotation} />
      </Show>
      <span className="flex-1 min-w-0">{known.children}</span>
      <Show when={!isLeft()}>
        <Chevron expanded={expanded} disableRotation={disableChevronRotation} />
      </Show>
    </button>
  );
}

export function AccordionPanel(props: UIAccordionPanelProps) {
  const [known, rest] = splitProps(props, ["children", "className", "style", "id", "data-testid"]);
  const { expanded, controlId, panelId, registerPanelId } = useAccordionItemContext();
  createEffect(() => registerPanelId(known.id));
  const cls = cn("ui-accordion-panel", "px-3 pt-1 pb-2 text-ui-body text-fin-text-muted", known.className);
  return (
    <div
      id={panelId()}
      role="region"
      aria-labelledby={controlId()}
      hidden={!expanded()}
      className={cls}
      style={known.style as Record<string, string | undefined>}
      data-testid={known["data-testid"]}
      {...(rest as Record<string, unknown>)}
    >
      {known.children}
    </div>
  );
}

Accordion.Item = AccordionItem;
Accordion.Control = AccordionControl;
Accordion.Panel = AccordionPanel;
