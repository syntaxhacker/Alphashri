import { For, Show, createEffect, createMemo, createSignal, createUniqueId, on, onCleanup, untrack } from "solid-js";
import { Badge, Box, Text, Tooltip, typeSize } from "@/ui";
import { DIALOG_SHADOW } from "@/ui/palette";
import { IconChevronDown } from "@/components/common/Icons";
import {
  STRATEGY_PRESETS,
  strategiesFor,
  type Outlook,
  type StrategyPreset,
} from "@/utils/optionsStrategies";
import { optionsDockState, presetContext, setStrategy } from "@/state/optionsDock";
import { DockSection } from "./DockSection";

const OUTLOOKS: { id: Outlook; label: string }[] = [
  { id: "bullish", label: "Bullish" },
  { id: "bearish", label: "Bearish" },
  { id: "neutral", label: "Neutral" },
];

/** Shown on a preset the live chain cannot hold, and in the inline note. */
const NARROW_CHAIN = "chain too narrow for this spread";
const NO_CHAIN = "waiting for the option chain";

function presetOf(id: string | null): StrategyPreset | null {
  if (!id) return null;
  return STRATEGY_PRESETS.find((preset) => preset.id === id) ?? null;
}

/**
 * Badge's `color` prop resolves to a literal dark-theme hex, which fails
 * contrast on the light header band. Override text and border with the token.
 */
function riskInk(risk: string): string {
  return risk === "defined" ? "var(--color-fin-positive)" : "var(--color-fin-warning)";
}

interface PanelPosition {
  top: number;
  left: number;
  maxHeight: number;
}

interface OptionEntry {
  id: string | null;
  label: string;
  disabled: boolean;
}

/**
 * Strategy picker above the leg strip.
 *
 * The list is a popover rather than a native `<select>` because "disabled with a
 * reason" is the point of the unavailable state, and a `<select>` cannot carry a
 * per-option tooltip. It is also a popover rather than the shared `Menu` because
 * the dock clips its content (`overflow: hidden`) and sits against the viewport's
 * bottom edge — `position: fixed` placed from the trigger is the only placement
 * that survives both.
 */
export function StrategyControl() {
  const [open, setOpen] = createSignal(false);
  const [position, setPosition] = createSignal<PanelPosition>({ top: 0, left: 0, maxHeight: 360 });
  const [activeIndex, setActiveIndex] = createSignal(0);
  const listboxId = `options-strategy-listbox-${createUniqueId()}`;

  let triggerEl: HTMLElement | undefined;
  let panelEl: HTMLElement | undefined;
  let optionEls: (HTMLElement | undefined)[] = [];

  const PANEL_GAP = 4;
  const PANEL_MIN_WIDTH = 200;
  const VIEWPORT_MARGIN = 8;

  /** Place the panel above the trigger when the space below cannot hold it. */
  const measure = () => {
    if (!triggerEl) return;
    const rect = triggerEl.getBoundingClientRect();
    const below = window.innerHeight - rect.bottom - PANEL_GAP - VIEWPORT_MARGIN;
    const above = rect.top - PANEL_GAP - VIEWPORT_MARGIN;
    const useAbove = below < 240 && above > below;
    const maxHeight = Math.max(120, Math.min(420, useAbove ? above : below));
    setPosition({
      top: useAbove ? Math.max(VIEWPORT_MARGIN, rect.top - PANEL_GAP - maxHeight) : rect.bottom + PANEL_GAP,
      left: Math.min(rect.left, Math.max(VIEWPORT_MARGIN, window.innerWidth - PANEL_MIN_WIDTH - VIEWPORT_MARGIN)),
      maxHeight,
    });
  };

  const context = createMemo(() => presetContext());
  /** preset id → why it cannot be built (null when it builds fine). */
  const availability = createMemo(() => {
    const ctx = context();
    const map = new Map<string, string | null>();
    for (const outlook of OUTLOOKS) {
      for (const preset of strategiesFor(outlook.id)) {
        map.set(preset.id, ctx == null ? NO_CHAIN : preset.legs(ctx) ? null : NARROW_CHAIN);
      }
    }
    return map;
  });

  const active = createMemo(() => presetOf(optionsDockState.activePreset));
  const unavailable = () =>
    optionsDockState.presetUnavailable || (active() != null && optionsDockState.legs.length === 0);

  /** Flat option order matching the rendered list: "No strategy", then each outlook's presets. */
  const entries = createMemo<OptionEntry[]>(() => {
    const avail = availability();
    const list: OptionEntry[] = [{ id: null, label: "No strategy", disabled: false }];
    for (const outlook of OUTLOOKS) {
      for (const preset of strategiesFor(outlook.id)) {
        list.push({ id: preset.id, label: preset.name, disabled: avail.get(preset.id) != null });
      }
    }
    return list;
  });

  /** Flat index of each outlook's first preset ("No strategy" is index 0). */
  const outlookOffset = (outlookId: Outlook) => {
    let offset = 1;
    for (const outlook of OUTLOOKS) {
      if (outlook.id === outlookId) return offset;
      offset += strategiesFor(outlook.id).length;
    }
    return offset;
  };

  const enabledIndices = () => entries().flatMap((entry, i) => (entry.disabled ? [] : [i]));
  const firstEnabled = () => enabledIndices()[0] ?? 0;
  const lastEnabled = () => {
    const enabled = enabledIndices();
    return enabled[enabled.length - 1] ?? 0;
  };
  const selectedIndex = () => {
    const list = entries();
    const index = list.findIndex((entry) => entry.id === optionsDockState.activePreset);
    return index >= 0 && !list[index].disabled ? index : firstEnabled();
  };
  const stepIndex = (from: number, dir: 1 | -1) => {
    const enabled = enabledIndices();
    if (enabled.length === 0) return from;
    const pos = enabled.indexOf(from);
    if (pos < 0) return dir > 0 ? enabled[0] : enabled[enabled.length - 1];
    return enabled[(pos + dir + enabled.length) % enabled.length];
  };
  const typeaheadIndex = (from: number, key: string) => {
    const list = entries();
    const needle = key.toLowerCase();
    for (let step = 1; step <= list.length; step++) {
      const i = (from + step) % list.length;
      if (!list[i].disabled && list[i].label.toLowerCase().startsWith(needle)) return i;
    }
    return from;
  };

  const focusTrigger = () => triggerEl?.focus({ preventScroll: true });
  const focusOption = (index: number) => {
    setActiveIndex(index);
    optionEls[index]?.focus({ preventScroll: true });
  };
  const currentIndex = () => {
    if (typeof document === "undefined") return activeIndex();
    const index = optionEls.indexOf(document.activeElement as HTMLElement);
    return index >= 0 ? index : activeIndex();
  };

  const close = (refocus = false) => {
    setOpen(false);
    if (refocus) focusTrigger();
  };
  const openPanel = (index: number = selectedIndex()) => {
    setActiveIndex(index);
    measure();
    setOpen(true);
  };
  const toggle = () => {
    if (open()) {
      close(true);
      return;
    }
    openPanel();
  };

  const choose = (id: string | null) => {
    setStrategy(id);
    close(true);
  };

  // The listbox owns Escape while it is open: a capture listener stops the
  // dock's bubble-phase handler from treating it as "close the whole dock".
  createEffect(
    on(open, (isOpen) => {
      if (!isOpen) return;
      const onEscape = (event: KeyboardEvent) => {
        if (event.key !== "Escape") return;
        event.preventDefault();
        event.stopImmediatePropagation();
        close(true);
      };
      window.addEventListener("keydown", onEscape, true);
      queueMicrotask(() => {
        if (open()) focusOption(untrack(() => activeIndex()));
      });
      onCleanup(() => window.removeEventListener("keydown", onEscape, true));
    }),
  );

  if (typeof document !== "undefined") {
    const onPointerDown = (event: MouseEvent) => {
      if (!open()) return;
      const target = event.target as Node | null;
      if (!target) return;
      if (triggerEl?.contains(target) || panelEl?.contains(target)) return;
      close();
    };
    // Pointerdown, not click: the press must not both close the panel and land
    // on whatever happens to sit underneath it.
    document.addEventListener("mousedown", onPointerDown);
    onCleanup(() => document.removeEventListener("mousedown", onPointerDown));
  }

  const onTriggerKeyDown = (event: KeyboardEvent) => {
    if (open()) return;
    if (event.key === "ArrowDown") {
      event.preventDefault();
      openPanel(selectedIndex());
    } else if (event.key === "ArrowUp") {
      event.preventDefault();
      openPanel(lastEnabled());
    }
  };

  const onPanelKeyDown = (event: KeyboardEvent) => {
    const from = currentIndex();
    switch (event.key) {
      case "ArrowDown":
        event.preventDefault();
        focusOption(stepIndex(from, 1));
        return;
      case "ArrowUp":
        event.preventDefault();
        focusOption(stepIndex(from, -1));
        return;
      case "Home":
        event.preventDefault();
        focusOption(firstEnabled());
        return;
      case "End":
        event.preventDefault();
        focusOption(lastEnabled());
        return;
      case "Enter":
      case " ": {
        event.preventDefault();
        const entry = entries()[from];
        if (entry && !entry.disabled) choose(entry.id);
        return;
      }
      case "Tab":
        // Tabbing away is not a selection: close without committing or refocusing.
        close();
        return;
      default:
        break;
    }
    if (event.key.length === 1 && !event.ctrlKey && !event.metaKey && !event.altKey) {
      focusOption(typeaheadIndex(from, event.key));
    }
  };

  return (
    <DockSection
      title="STRATEGY"
      titleCaption="preset"
      compact
      className="border-l-2 border-l-fin-primary bg-fin-surface-alt"
      testId="options-strategy-row"
      headerTestId="dock-section-strategy"
      meta={
        <Show when={active()}>
          {(preset) => (
            <Tooltip
              label={
                preset().risk === "defined"
                  ? "Max loss is capped by the structure"
                  : "A short leg has no strike beyond it — loss is not capped"
              }
            >
              <Badge
                size="xs"
                variant="outline"
                color={preset().risk === "defined" ? "success" : "warning"}
                style={{ color: riskInk(preset().risk), "border-color": riskInk(preset().risk) }}
                data-testid="options-strategy-risk"
              >
                {preset().risk} risk
              </Badge>
            </Tooltip>
          )}
        </Show>
      }
    >
      <Box className="flex items-center gap-2">
        <Box
          component="button"
          type="button"
          ref={(el: HTMLElement) => (triggerEl = el)}
          aria-haspopup="listbox"
          aria-expanded={open()}
          aria-controls={listboxId}
          aria-label={`${active()?.name ?? "No strategy"}, option strategy`}
          data-testid="options-strategy"
          onClick={toggle}
          onKeyDown={onTriggerKeyDown}
          className="inline-flex h-6 min-w-0 flex-1 cursor-pointer items-center gap-1 rounded-sm border border-fin-border bg-fin-surface px-1 font-mono text-ui-micro text-fin-text hover:border-fin-primary focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-fin-text"
        >
          <span className="min-w-0 truncate" title={active()?.name ?? undefined}>
            {active()?.name ?? "No strategy"}
          </span>
          <IconChevronDown
            size={12}
            aria-hidden="true"
            className={`shrink-0 text-fin-text-muted transition-transform ${open() ? "rotate-180" : ""}`}
          />
        </Box>

        <Show when={active()}>
          {(preset) => (
            <Text
              size="xs"
              c="dimmed"
              className="min-w-0 flex-1 truncate"
              style={{ "font-size": `${typeSize("micro")}px` }}
              title={preset().description}
              data-testid="options-strategy-description"
            >
              {preset().description}
            </Text>
          )}
        </Show>
      </Box>

      <Show when={open()}>
        <Box
          ref={(el: HTMLElement) => (panelEl = el)}
          id={listboxId}
          role="listbox"
          aria-label="Option strategies"
          onKeyDown={onPanelKeyDown}
          data-testid="options-strategy-menu"
          className="fixed z-[1300] flex flex-col overflow-y-auto rounded-fin border border-fin-border bg-fin-surface py-1 text-fin-text"
          style={{
            top: `${position().top}px`,
            left: `${position().left}px`,
            "min-width": `${PANEL_MIN_WIDTH}px`,
            "max-height": `${position().maxHeight}px`,
            "box-shadow": DIALOG_SHADOW,
          }}
        >
          <Box
            component="button"
            type="button"
            ref={(el: HTMLElement) => (optionEls[0] = el)}
            role="option"
            tabIndex={activeIndex() === 0 ? 0 : -1}
            aria-selected={optionsDockState.activePreset == null}
            data-testid="options-strategy-none"
            onClick={() => choose(null)}
            className="w-full cursor-pointer border-0 bg-transparent px-2 py-1 text-left text-ui-micro text-fin-text hover:bg-fin-surface-alt focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-fin-text focus-visible:ring-inset"
          >
            No strategy
          </Box>

          <For each={OUTLOOKS}>
            {(outlook) => (
              <>
                <Box
                  component="div"
                  role="presentation"
                  className="px-2 py-1 text-ui-micro font-semibold tracking-[0.08em] text-fin-text-muted uppercase"
                  data-testid={`options-strategy-group-${outlook.id}`}
                >
                  {outlook.label}
                </Box>
                <For each={strategiesFor(outlook.id)}>
                  {(preset, index) => {
                    const reason = () => availability().get(preset.id) ?? null;
                    const flatIndex = () => outlookOffset(outlook.id) + index();
                    return (
                      <Box
                        component="button"
                        type="button"
                        ref={(el: HTMLElement) => (optionEls[flatIndex()] = el)}
                        role="option"
                        tabIndex={activeIndex() === flatIndex() ? 0 : -1}
                        aria-selected={optionsDockState.activePreset === preset.id}
                        aria-disabled={reason() != null || undefined}
                        disabled={reason() != null}
                        title={reason() ?? preset.description}
                        data-testid={`options-strategy-${preset.id}`}
                        onClick={() => choose(preset.id)}
                        className={
                          reason() != null
                            ? "w-full cursor-default whitespace-nowrap border-0 bg-transparent px-2 py-1 text-left text-ui-micro text-fin-text-muted"
                            : "w-full cursor-pointer border-0 bg-transparent px-2 py-1 text-left text-ui-micro text-fin-text hover:bg-fin-surface-alt focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-fin-text focus-visible:ring-inset"
                        }
                      >
                        {preset.name}
                        <Show when={reason() != null}>
                          <span className="text-fin-text-muted"> — {reason()}</span>
                        </Show>
                      </Box>
                    );
                  }}
                </For>
              </>
            )}
          </For>
        </Box>
      </Show>

      <Show when={active() && unavailable()}>
        <Text
          size="xs"
          c="warning"
          style={{ "font-size": `${typeSize("micro")}px` }}
          data-testid="options-strategy-unavailable"
        >
          {active()!.name} needs a wider chain on this expiry — no legs built.
        </Text>
      </Show>
    </DockSection>
  );
}
