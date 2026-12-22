import {
  createContext,
  createEffect,
  createMemo,
  createSignal,
  createUniqueId,
  onCleanup,
  Show,
  splitProps,
  useContext,
} from "solid-js";
import { cn } from "../cn";
import { FOCUS_RING, selectedEdge, selectedPaint } from "../selection";
import type { UITabsProps, UITabProps, UITabsPanelProps } from "../types";

type TabsContextValue = {
  value: () => string | null | undefined;
  onChange: (v: string | null) => void;
  orientation: () => "horizontal" | "vertical" | undefined;
  tabIdFor: (value: string) => string;
  panelIdFor: (value: string) => string;
  /** Custom ids from either half feed the shared registry, so ARIA never dangles. */
  registerTabId: (value: string, id: string | undefined) => void;
  registerPanelId: (value: string, id: string | undefined) => void;
  isPanelMounted: (value: string) => boolean;
  registerPanel: (value: string) => () => void;
  /** Roving tab stop: the active tab, or the first enabled one when none is. */
  tabStopValue: () => string | undefined;
  registerTab: (entry: { value: string; disabled: () => boolean }) => () => void;
};

const TabsContext = createContext<TabsContextValue | null>(null);

function useTabsContext() {
  const ctx = useContext(TabsContext);
  if (!ctx) throw new Error("Tabs compound components must be used within Tabs");
  return ctx;
}

// Props advertised by the UI types but without a local implementation are not
// DOM attributes; only event handlers and aria/data attributes may reach a node.
const DOM_EVENT_PROPS = new Set(["onClick", "onMouseEnter", "onMouseLeave"]);
function domSafeProps(rest: Record<string, unknown>): Record<string, unknown> {
  const safe: Record<string, unknown> = {};
  for (const key of Object.keys(rest)) {
    if (!DOM_EVENT_PROPS.has(key) && !key.startsWith("aria-") && !key.startsWith("data-")) continue;
    Object.defineProperty(safe, key, { enumerable: true, get: () => rest[key] });
  }
  return safe;
}

export function Tabs(props: UITabsProps) {
  const [known, rest] = splitProps(props, [
    "value",
    "defaultValue",
    "onChange",
    "orientation",
    "children",
    "className",
    "style",
    "id",
    "data-testid",
  ]);

  const isControlled = createMemo(() => known.value !== undefined);
  const internal = createSignal<string | null | undefined>(known.defaultValue ?? null);
  const [internalValue, setInternalValue] = internal;
  const activeValue = createMemo(() => (isControlled() ? known.value : internalValue()));

  const handleChange = (v: string | null) => {
    if (!isControlled()) setInternalValue(v);
    known.onChange?.(v);
  };

  const uid = createUniqueId();
  // Injective escaping: distinct values must never sanitize to the same id
  // ("a b" and "a/b" both did under a plain [^A-Za-z0-9_-] -> "_" replace),
  // otherwise two tabs/panels share an id and every ARIA link is ambiguous.
  const idPart = (value: string) =>
    Array.from(String(value))
      .map((ch) =>
        /[A-Za-z0-9-]/.test(ch) ? ch : `_${ch.codePointAt(0)!.toString(16)}_`,
      )
      .join("");
  // Custom ids are declared independently on Tab and Panel; resolving them in
  // one registry per value keeps aria-controls/aria-labelledby pointing at the
  // ids that actually rendered (same pattern as Accordion's item context).
  const [tabIdOverrides, setTabIdOverrides] = createSignal<ReadonlyMap<string, string>>(new Map());
  const [panelIdOverrides, setPanelIdOverrides] = createSignal<ReadonlyMap<string, string>>(new Map());
  const registerOverride = (
    setter: typeof setTabIdOverrides,
    value: string,
    id: string | undefined,
  ) => setter((prev) => {
    if (id === undefined) {
      if (!prev.has(value)) return prev;
      const next = new Map(prev);
      next.delete(value);
      return next;
    }
    if (prev.get(value) === id) return prev;
    const next = new Map(prev);
    next.set(value, id);
    return next;
  });
  const tabIdFor = (value: string) => tabIdOverrides().get(value) ?? `${uid}-tab-${idPart(value)}`;
  const panelIdFor = (value: string) => panelIdOverrides().get(value) ?? `${uid}-panel-${idPart(value)}`;
  // A tab strip can drive content rendered outside <Tabs>, so a panel id may
  // never exist in the DOM. aria-controls is optional on role=tab; emit it only
  // while the matching panel is actually mounted, never as a dangling IDREF.
  const [mountedPanels, setMountedPanels] = createSignal<ReadonlySet<string>>(new Set());
  const registerPanel = (value: string) => {
    setMountedPanels((prev) => new Set(prev).add(value));
    return () => setMountedPanels((prev) => {
      const next = new Set(prev);
      next.delete(value);
      return next;
    });
  };
  // Roving tab stop needs list-level knowledge: with no value (or a disabled
  // active tab) every tab would be tabIndex -1 and the strip unreachable.
  const [registeredTabs, setRegisteredTabs] = createSignal<
    Array<{ value: string; disabled: () => boolean }>
  >([]);
  const registerTab = (entry: { value: string; disabled: () => boolean }) => {
    setRegisteredTabs((prev) => [...prev, entry]);
    return () => setRegisteredTabs((prev) => prev.filter((item) => item !== entry));
  };
  const tabStopValue = createMemo(() => {
    const tabs = registeredTabs();
    const active = tabs.find((tab) => tab.value === activeValue());
    if (active && !active.disabled()) return active.value;
    return tabs.find((tab) => !tab.disabled())?.value;
  });
  const ctxValue: TabsContextValue = {
    value: activeValue,
    onChange: handleChange,
    orientation: () => known.orientation,
    tabIdFor,
    panelIdFor,
    registerTabId: (value, id) => registerOverride(setTabIdOverrides, value, id),
    registerPanelId: (value, id) => registerOverride(setPanelIdOverrides, value, id),
    isPanelMounted: (value) => mountedPanels().has(value),
    registerPanel,
    tabStopValue,
    registerTab,
  };

  const cls = cn(
    "ui-tabs-wrapper",
    "min-w-0",
    known.orientation === "vertical" ? "flex flex-row" : "flex flex-col",
    known.className,
  );

  return (
    <TabsContext.Provider value={ctxValue}>
      <div
        id={known.id}
        className={cls}
        style={known.style as Record<string, string | undefined>}
        data-testid={known["data-testid"]}
        {...domSafeProps(rest as Record<string, unknown>)}
      >
        {known.children}
      </div>
    </TabsContext.Provider>
  );
}

export function TabsList(props: UITabsProps) {
  const [known, rest] = splitProps(props, ["orientation", "children", "className", "style", "id", "data-testid"]);
  const { onChange, orientation } = useTabsContext();
  // The list follows the Tabs orientation from context unless it sets its own;
  // reading only its own prop gave a vertical layout with horizontal keys.
  const vertical = () => (known.orientation ?? orientation()) === "vertical";

  const handleKeyDown = (e: KeyboardEvent) => {
    const verticalNow = vertical();
    const previousKey = verticalNow ? "ArrowUp" : "ArrowLeft";
    const nextKey = verticalNow ? "ArrowDown" : "ArrowRight";
    if (e.key !== previousKey && e.key !== nextKey && e.key !== "Home" && e.key !== "End") return;
    e.preventDefault();
    const list = e.currentTarget as HTMLElement;
    const tabs = Array.from(list.querySelectorAll<HTMLElement>('[role="tab"]:not([disabled])'));
    const target = e.target as HTMLElement;
    const idx = tabs.indexOf(target);
    if (idx === -1 || tabs.length === 0) return;
    let next: HTMLElement;
    if (e.key === previousKey) next = tabs[(idx - 1 + tabs.length) % tabs.length];
    else if (e.key === nextKey) next = tabs[(idx + 1) % tabs.length];
    else if (e.key === "Home") next = tabs[0];
    else next = tabs[tabs.length - 1];
    next.focus();
    // Automatic activation (WAI-ARIA tabs pattern): moving focus must also
    // select the tab. `data-value` keeps the value reachable from the DOM node
    // without a separate element→value registry.
    const value = next.getAttribute("data-value");
    if (value !== null) onChange(value);
  };

  const cls = cn(
    "ui-tabs-list",
    vertical() ? "flex flex-col" : "flex flex-row items-stretch",
    // Flat navigation strip: one rule under the whole row, active tab marked by
    // an accent underline landing on it. Pass `className="border-b-0"` (plus an
    // inline border-bottom-width:0) when a surrounding bar owns the rule.
    vertical()
      ? "gap-0 min-h-0 border-r border-fin-border"
      : "gap-0 min-h-[30px] border-b border-fin-border",
    known.className,
  );

  return (
    <div
      id={known.id}
      role="tablist"
      // WAI-ARIA: horizontal is the default, so only the vertical case needs the
      // attribute. Emitting "horizontal" is redundant noise on every tab strip.
      aria-orientation={vertical() ? "vertical" : undefined}
      className={cls}
      style={known.style as Record<string, string | undefined>}
      data-testid={known["data-testid"]}
      onKeyDown={handleKeyDown}
      {...domSafeProps(rest as Record<string, unknown>)}
    >
      {known.children}
    </div>
  );
}

export function Tab(props: UITabProps) {
  const [known, rest] = splitProps(props, [
    "value",
    "icon",
    "leftSection",
    "rightSection",
    "disabled",
    "children",
    "className",
    "style",
    "id",
    "data-testid",
  ]);
  const { value, onChange, orientation, tabIdFor, panelIdFor, isPanelMounted, registerTab, registerTabId, tabStopValue } = useTabsContext();
  const active = createMemo(() => value() === known.value);
  const vertical = createMemo(() => orientation() === "vertical");
  createEffect(() => {
    const value = known.value;
    registerTabId(value, known.id);
    // Runs before the next effect pass and on disposal, so a changed value or
    // unmount never leaves a stale custom id in the registry.
    onCleanup(() => registerTabId(value, undefined));
  });
  onCleanup(registerTab({ value: known.value, disabled: () => known.disabled === true }));

  const handleClick = () => {
    if (known.disabled) return;
    onChange?.(known.value);
  };

  const cls = createMemo(() =>
    cn(
      "ui-tab",
      "inline-flex items-center justify-center gap-1.5 px-3 min-h-[30px] text-ui-micro font-medium tracking-[0.02em] leading-none transition-colors",
      FOCUS_RING,
      // Full-height indicator instead of a border on the button itself: it reads
      // as one continuous rule with the strip, not a floating chip.
      vertical() ? "border-r-2 -mr-px" : "border-b-2 -mb-px",
      active()
        ? `${selectedPaint()} ${selectedEdge(undefined, "strong")} font-semibold`
        : "text-fin-text-muted border-transparent hover:bg-fin-surface-alt hover:text-fin-text",
      known.disabled ? "opacity-50 cursor-not-allowed" : "cursor-pointer",
      known.className,
    ),
  );

  return (
    <button
      type="button"
      id={tabIdFor(known.value)}
      role="tab"
      aria-selected={active()}
      aria-controls={isPanelMounted(known.value) ? panelIdFor(known.value) : undefined}
      data-testid={known["data-testid"]}
      data-value={known.value}
      data-active={active() ? "true" : undefined}
      disabled={known.disabled}
      tabIndex={tabStopValue() === known.value ? 0 : -1}
      className={cls()}
      style={known.style as Record<string, string | undefined>}
      onClick={handleClick}
      {...domSafeProps(rest as Record<string, unknown>)}
    >
      <span className="flex items-center gap-1">{known.leftSection ?? known.icon}{known.children}{known.rightSection}</span>
    </button>
  );
}

export function TabsPanel(props: UITabsPanelProps) {
  const [known, rest] = splitProps(props, ["value", "keepMounted", "children", "className", "style", "id", "data-testid"]);
  const { value, tabIdFor, panelIdFor, registerPanel, registerPanelId } = useTabsContext();
  const isActive = createMemo(() => value() === known.value);
  const cls = cn("ui-tabs-panel", "py-1 min-w-0 min-h-0", known.className);
  createEffect(() => {
    const value = known.value;
    registerPanelId(value, known.id);
    onCleanup(() => registerPanelId(value, undefined));
  });
  onCleanup(registerPanel(known.value));

  return (
    <Show when={isActive() || known.keepMounted}>
      <div
        id={panelIdFor(known.value)}
        role="tabpanel"
        aria-labelledby={tabIdFor(known.value)}
        hidden={!isActive()}
        className={cls}
        style={known.style as Record<string, string | undefined>}
        data-testid={known["data-testid"]}
        {...domSafeProps(rest as Record<string, unknown>)}
      >
        {known.children}
      </div>
    </Show>
  );
}

Tabs.List = TabsList;
Tabs.Tab = Tab;
Tabs.Panel = TabsPanel;
