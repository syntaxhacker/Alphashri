import { formatAgeLong, formatNumberIN, parseUtcTimestampMs } from "@/utils/ui-helpers";
import { createEffect, createMemo, createSignal, createUniqueId, For, onCleanup, onMount, Show } from "solid-js";
import type { JSX } from "solid-js";
import { Box, Divider, Text, Textarea, Tooltip, useDebouncedValue } from "@/ui";
import { cn } from "@/ui/cn";
import {
  IconAlertTriangle,
  IconBellRinging,
  IconChevronRight,
  IconClipboardText,
  IconPencil,
  IconPlayerPlay,
  IconX,
} from "@/ui/icons";
import type { JobDTO, Universe } from "@/types/chartPatterns";
import {
  LIVE_UNIVERSE,
  isLiveBellEnabled,
  setLiveBellEnabled,
  type LiveLoopStatus,
} from "@/state/chartPatterns";
import { JobStatus } from "./JobStatus";
import { parseSymbolList } from "./parseSymbolList";
import { useLiveStatus } from "./useLiveStatus";

export interface UniverseBarProps {
  universes: Universe[];
  universe: string;
  setUniverse: (value: string) => void;
  customUniverse?: string;
  customSymbolCount?: number;
  /** Pseudo-universe id for live-loop hits; scanning is disabled for it. Defaults to `LIVE_UNIVERSE`. */
  liveUniverse?: string;
  scan: () => void;
  scanning: boolean;
  /** Externally disabled (e.g. the USA guard): renders the scan action disabled. */
  scanDisabled?: boolean;
  job: JobDTO | null;
  queuePosition: number | null;
  error: string | null;
  actions?: JSX.Element;
  /** Scan-status controls rendered next to the scan button (cache, force re-run…). */
  scanActions?: JSX.Element;
  onPasteSymbols?: (symbols: string[]) => void;
}

/** True when the last live poll is over 120s old (loop presumed stopped). */
export function isLiveLoopStale(status: LiveLoopStatus | null, nowMs: number = Date.now()): boolean {
  if (!status?.last_poll_at) return false;
  const lastPoll = parseUtcTimestampMs(status.last_poll_at);
  return !Number.isNaN(lastPoll) && nowMs - lastPoll > 120_000;
}

/** Compact live-loop health line; "" hides the badge (no status yet). */
export function formatLiveStatusText(
  status: LiveLoopStatus | null,
  nowMs: number = Date.now(),
): string {
  if (!status) return "";
  const lastPoll = status.last_poll_at ? parseUtcTimestampMs(status.last_poll_at) : NaN;
  if (Number.isNaN(lastPoll)) return "Live loop starting…";
  const agoSec = Math.max(0, Math.floor((nowMs - lastPoll) / 1000));
  const ago = agoSec < 60 ? `${agoSec}s ago` : formatAgeLong(agoSec * 1000);
  const seeding =
    status.seeded_symbols != null &&
    status.total_symbols != null &&
    status.seeded_symbols < status.total_symbols
      ? `seeding ${formatNumberIN(status.seeded_symbols)}/${formatNumberIN(status.total_symbols)}`
      : null;
  if (agoSec > 120) {
    return `Live loop stopped · last poll ${ago}` + (seeding ? ` · ${seeding}` : "");
  }
  const parts = [`poll ${ago}`];
  if (status.seeded_symbols != null) {
    parts.push(
      status.total_symbols != null
        ? `seeded ${formatNumberIN(status.seeded_symbols)}/${formatNumberIN(status.total_symbols)}`
        : `seeded ${formatNumberIN(status.seeded_symbols)}`,
    );
  }
  if (seeding) parts.push(seeding);
  if (status.detections_per_min != null) {
    parts.push(`${formatNumberIN(Math.round(status.detections_per_min))} det/min`);
  }
  return `Live loop: ${parts.join(" · ")}`;
}

/** Trailing integer of a registry label ("NIFTY 50" → 50), commas stripped. */
function trailingLabelNumber(label: string): number | null {
  const match = label.trim().match(/(\d[\d,]*)$/);
  if (!match) return null;
  const parsed = Number(match[1].replace(/,/g, ""));
  return Number.isFinite(parsed) ? parsed : null;
}

function Spinner() {
  return (
    <span
      className="inline-block size-3 animate-spin rounded-full border-2 border-fin-text border-t-transparent"
      aria-hidden="true"
    />
  );
}

// Same tab-sequence rules as the shared Modal: hidden, disabled, programmatic
// and inert controls keep their own path, not a Tab stop.
const FOCUSABLE_SELECTOR = [
  "a[href]",
  "area[href]",
  "button:not([disabled])",
  "input:not([disabled]):not([type='hidden'])",
  "select:not([disabled])",
  "textarea:not([disabled])",
  "iframe",
  "object",
  "embed",
  "audio[controls]",
  "video[controls]",
  "summary",
  "[contenteditable]:not([contenteditable='false'])",
  "[tabindex]:not([tabindex='-1'])",
].join(",");

function focusablesIn(root: HTMLElement | undefined): HTMLElement[] {
  if (!root) return [];
  return Array.from(root.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR)).filter((el) => {
    if (el.getAttribute("tabindex") === "-1" || el.hasAttribute("disabled")) return false;
    if (el.hasAttribute("hidden") || el.getAttribute("aria-hidden") === "true") return false;
    if (el.closest("[inert]")) return false;
    const computed = window.getComputedStyle(el);
    return computed.display !== "none" && computed.visibility !== "hidden";
  });
}

/** Settle before re-parsing the paste box just for its preview count. */
export const PASTE_PARSE_DEBOUNCE_MS = 150;

/**
 * Scan-scope toolbar.
 *
 * One bordered context band: scope + action on a single row, with the
 * right-hand status / scan cluster pushed by `ml-auto` so it never becomes an
 * orphan row. The caller's tools are rendered directly below (no extra bordered
 * column or divider — the parent already owns that row), and the error line
 * only appears when a scan fails. The whole block is sticky (`top: 0`).
 */
export function UniverseBar(props: UniverseBarProps) {
  const [pasteOpen, setPasteOpen] = createSignal(false);
  const [pasteText, setPasteText] = createSignal("");
  const pasteTitleId = `patterns-paste-title-${createUniqueId()}`;
  // The preview count re-parses the whole textarea on every keystroke; the
  // apply path parses the live text itself, so a lagging preview can never
  // apply a stale list.
  const [debouncedPasteText] = useDebouncedValue(pasteText, PASTE_PARSE_DEBOUNCE_MS);
  const parsed = createMemo(() => parseSymbolList(debouncedPasteText()));
  // The Apply gate is a cheap live parse (the textarea is small): the
  // debounced preview must never leave Apply enabled for text that yields no
  // symbols (only separators/whitespace), where the click would be a no-op.
  const parsedNow = () => parseSymbolList(pasteText());
  const customUniverse = () => props.customUniverse ?? "custom";
  const customSymbolCount = () => props.customSymbolCount ?? 0;
  let pasteTriggerEl: HTMLButtonElement | undefined;
  let pasteDialogEl: HTMLDivElement | undefined;
  let pasteOpenerEl: HTMLElement | null = null;

  const closePaste = () => {
    setPasteOpen(false);
    // The opener is restored after the dialog subtree is gone, so focus does
    // not fall back to <body>.
    const opener = pasteOpenerEl;
    pasteOpenerEl = null;
    queueMicrotask(() => opener?.focus());
  };

  const openPaste = () => {
    pasteOpenerEl = pasteTriggerEl ?? (document.activeElement as HTMLElement | null);
    setPasteOpen(true);
  };

  // `UITextareaProps` has no `autoFocus` (and `Textarea` drops unknown props),
  // so focus the paste box imperatively once the dialog mounts. This effect also
  // owns the dialog keyboard contract: Escape closes, Tab cycles the panel, and
  // the background cannot scroll while it is open.
  createEffect(() => {
    if (!pasteOpen()) return;
    const el = document.querySelector<HTMLTextAreaElement>(
      '[data-testid="patterns-paste-symbols-input"]',
    );
    el?.focus();

    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        closePaste();
        return;
      }
      if (event.key !== "Tab" || event.altKey || event.ctrlKey || event.metaKey) return;
      const focusables = focusablesIn(pasteDialogEl);
      if (focusables.length === 0) {
        event.preventDefault();
        pasteDialogEl?.focus();
        return;
      }
      const first = focusables[0];
      const last = focusables[focusables.length - 1];
      const active = document.activeElement as HTMLElement | null;
      if (active === last && !event.shiftKey) {
        event.preventDefault();
        first.focus();
      } else if (active === first && event.shiftKey) {
        event.preventDefault();
        last.focus();
      } else if (active == null || !focusables.includes(active)) {
        event.preventDefault();
        (event.shiftKey ? last : first).focus();
      }
    };
    document.addEventListener("keydown", onKeyDown, true);
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    onCleanup(() => {
      document.removeEventListener("keydown", onKeyDown, true);
      document.body.style.overflow = previousOverflow;
    });
  });

  const applyPaste = () => {
    const symbols = parsedNow();
    if (!symbols.length) return;
    props.onPasteSymbols?.(symbols);
    closePaste();
    setPasteText("");
  };

  // Idle and completed scans are already summarised by the stat strip above
  // ("LAST SCAN …", "LAST CANDLE …"); the inline status is only worth its
  // ~200px while a scan is queued/running or has failed. It stays mounted
  // (display:none) so the `patterns-job-status` contract is preserved.
  // An error line is an assertive alert: while it is shown it owns the
  // announcement, so the job status yields instead of stacking a second
  // live region in the same toolbar.
  const liveStatuses = new Set(["queued", "running", "failed", "cancelled"]);
  const showStatus = () =>
    !props.error &&
    (props.scanning || (props.job != null && liveStatuses.has(props.job.status)));
  const customActive = () => props.universe === customUniverse();
  const liveUniverse = () => props.liveUniverse ?? LIVE_UNIVERSE;
  const liveActive = () => props.universe === liveUniverse();
  const scanDisabled = () =>
    props.scanDisabled ||
    props.scanning ||
    liveActive() ||
    (customActive() && customSymbolCount() === 0);
  const scanLabel = () =>
    customActive() && customSymbolCount() > 0
      ? `Scan ${customSymbolCount()} symbol${customSymbolCount() === 1 ? "" : "s"}`
      : "Scan again";

  // Live-loop health: poll only while the live scope is active; any failure
  // (or a null/non-ok response) clears the signal so the badge hides.
  const liveStatus = useLiveStatus(liveActive);
  const liveStatusText = createMemo(() => formatLiveStatusText(liveStatus()));
  const liveStatusStale = createMemo(() => isLiveLoopStale(liveStatus()));

  // The pill group scrolls horizontally (no wrap): when the active universe
  // changes (mount/URL hydration included), bring its pill into view so the
  // selected scope is never one hidden scroll away.
  let scopeEl: HTMLDivElement | undefined;
  const [scopeOverflow, setScopeOverflow] = createSignal(false);
  const [scopeAtEnd, setScopeAtEnd] = createSignal(false);

  // Same overflow read as FilterStatusRow: 1px tolerances keep sub-pixel
  // rounding at the seam from flickering the affordance on and off.
  const measureScope = () => {
    const el = scopeEl;
    if (!el) return;
    const overflows = el.scrollWidth > el.clientWidth + 1;
    setScopeOverflow(overflows);
    setScopeAtEnd(overflows && el.scrollLeft + el.clientWidth >= el.scrollWidth - 1);
  };

  const scrollScope = () => {
    const el = scopeEl;
    if (!el) return;
    const step = Math.max(120, Math.round(el.clientWidth * 0.6));
    el.scrollLeft += scopeAtEnd() ? -step : step;
    measureScope();
  };

  // The catalog arriving and the active scope changing can each fire several
  // times inside one render frame, and every measurement reads layout, which
  // forces the whole results table to re-layout. Coalesce to one read per
  // frame; the frame reads the live element, so the last trigger still wins.
  let measureFrame = 0;
  let pendingScrollTo: string | null = null;
  const runScheduledMeasure = () => {
    measureFrame = 0;
    const scrollTo = pendingScrollTo;
    pendingScrollTo = null;
    if (scrollTo !== null) {
      try {
        scopeEl
          ?.querySelector<HTMLElement>(`[data-testid="patterns-universe-${scrollTo}"]`)
          ?.scrollIntoView?.({ block: "nearest", inline: "nearest" });
      } catch {
        // Best-effort: environments without layout may not implement it.
      }
    }
    measureScope();
  };
  const scheduleMeasure = (scrollTo: string | null = null) => {
    if (scrollTo !== null) pendingScrollTo = scrollTo;
    if (measureFrame !== 0) return;
    if (typeof requestAnimationFrame !== "function") {
      runScheduledMeasure();
      return;
    }
    measureFrame = requestAnimationFrame(runScheduledMeasure);
  };
  onCleanup(() => {
    if (measureFrame !== 0) cancelAnimationFrame(measureFrame);
    measureFrame = 0;
  });

  onMount(() => {
    const el = scopeEl;
    if (!el) return;
    measureScope();
    // The catalog arrives async and the group is capped at its wrapper width,
    // so its box can stay put while its content grows: observe both.
    const resizeObserver =
      typeof ResizeObserver !== "undefined" ? new ResizeObserver(measureScope) : undefined;
    resizeObserver?.observe(el);
    el.addEventListener("scroll", measureScope, { passive: true });
    window.addEventListener("resize", measureScope);
    onCleanup(() => {
      resizeObserver?.disconnect();
      el.removeEventListener("scroll", measureScope);
      window.removeEventListener("resize", measureScope);
    });
  });

  createEffect(() => {
    void props.universes.length;
    void props.customSymbolCount;
    scheduleMeasure();
  });

  createEffect(() => {
    const id = props.universe;
    scheduleMeasure(id);
  });

  const [bellOn, setBellOn] = createSignal(isLiveBellEnabled());

  return (
    <Box className="sticky top-0 z-[5] min-w-0 shrink-0 bg-fin-surface pb-1">
      <Box
        data-testid="patterns-universe-bar"
        className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1.5 border-b border-fin-border bg-fin-surface"
      >
        <Text
          size="xs"
          c="dimmed"
          className="shrink-0 text-ui-micro font-semibold uppercase leading-none tracking-[0.08em] whitespace-nowrap"
        >
          Scope
        </Text>

        <Box className="flex min-w-0 flex-1 items-center gap-1">
          {/* Native div (like FilterStatusRow's lane) so the scroll ref is a
              real DOM node in both the app and the mocked-@/ui tests. */}
          <div
            ref={(el) => (scopeEl = el)}
            role="group"
            aria-label="Scan scope"
            className="inline-flex max-w-full min-w-0 flex-nowrap items-stretch gap-0.5 overflow-x-auto rounded-xl border border-fin-border bg-fin-surface-alt p-0.5 [&::-webkit-scrollbar]:hidden"
            style={{ "scrollbar-width": "none" }}
          >
          <For each={props.universes}>
            {(u) => {
              const active = () => props.universe === u.id;
              return (
                <button
                  type="button"
                  onClick={() => props.setUniverse(u.id)}
                  aria-pressed={active()}
                  title={u.count > 0 ? `${u.label} · ${formatNumberIN(u.count)} symbols` : u.label}
                  data-testid={`patterns-universe-${u.id}`}
                  className={cn(
                    // The bare chip is ~19px tall (py-[3px] + micro type); phones get the 24px touch floor, desktop keeps the dense pill.
                    "inline-flex shrink-0 cursor-pointer appearance-none items-baseline gap-1 whitespace-nowrap rounded-fin border-0 px-1 py-[3px] font-[inherit] text-ui-micro leading-[1.25] transition-colors max-[899px]:min-h-6 max-[899px]:items-center",
                    "focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-fin-text",
                    active()
                      ? "bg-fin-primary/12 font-semibold text-fin-primary shadow-[inset_0_0_0_1px_var(--color-fin-primary)]"
                      : "font-medium text-fin-text-muted hover:bg-fin-surface hover:text-fin-text",
                  )}
                >
                  {u.label}
                  {/* Registry labels like "NIFTY 50" already carry the count;
                      repeating it as a badge reads as "NIFTY 50 50". */}
                  <Show when={u.count > 0 && trailingLabelNumber(u.label) !== u.count}>
                    <span
                      className={cn(
                        "text-ui-micro font-medium tabular-nums",
                        active() ? "text-fin-primary" : "text-fin-text-muted",
                      )}
                    >
                      {formatNumberIN(u.count)}
                    </span>
                  </Show>
                </button>
              );
            }}
          </For>

          <Divider orientation="vertical" className="my-0.5 shrink-0" />

          <button
            type="button"
            onClick={() => props.setUniverse(customUniverse())}
            aria-pressed={customActive()}
            data-testid="patterns-universe-custom"
            className={cn(
              "inline-flex shrink-0 cursor-pointer appearance-none items-center gap-1 whitespace-nowrap rounded-fin border-0 px-1 py-[3px] font-[inherit] text-ui-micro leading-[1.25] transition-colors max-[899px]:min-h-6",
              "focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-fin-text",
              customActive()
                ? "bg-fin-primary/12 font-semibold text-fin-primary shadow-[inset_0_0_0_1px_var(--color-fin-primary)]"
                : "font-medium text-fin-text-muted hover:bg-fin-surface hover:text-fin-text",
            )}
          >
            <IconPencil size={12} />
            Custom
            <Show when={customSymbolCount() > 0}>
              <span
                className={cn(
                  "text-ui-micro font-medium tabular-nums",
                  customActive() ? "text-fin-primary" : "text-fin-text-muted",
                )}
              >
                {formatNumberIN(customSymbolCount())}
              </span>
            </Show>
          </button>
          </div>
          {/* The hidden scrollbar leaves clipped pills with no affordance:
              one chevron scrolls the strip (and flips back at the end). */}
          <Show when={scopeOverflow()}>
            <button
              type="button"
              aria-label={scopeAtEnd() ? "Scroll universes left" : "Scroll universes right"}
              data-testid="patterns-universe-scroll"
              onClick={scrollScope}
              className="inline-flex size-5 shrink-0 items-center justify-center rounded-sm text-fin-text-muted transition-colors hover:bg-fin-surface-alt hover:text-fin-text"
            >
              <IconChevronRight
                size={14}
                className={scopeAtEnd() ? "rotate-180" : undefined}
              />
            </button>
          </Show>
        </Box>

        <Show when={liveActive()}>
          <Text
            size="xs"
            c="dimmed"
            id="patterns-live-note-text"
            data-testid="patterns-live-note"
            className="shrink-0 whitespace-nowrap"
          >
            Live — updates automatically during market hours
          </Text>
          <Show when={liveStatusText()}>
            <span
              data-testid="patterns-live-status"
              className={cn(
                "shrink-0 whitespace-nowrap text-ui-micro tabular-nums",
                liveStatusStale() ? "text-fin-warning" : "text-fin-text-muted",
              )}
            >
              {liveStatusText()}
            </span>
          </Show>
          <button
            type="button"
            data-testid="patterns-live-bell"
            aria-pressed={bellOn()}
            aria-label="Notify on confirmed live hits"
            title="Notify on confirmed live hits"
            onClick={() => {
              const next = !bellOn();
              setBellOn(next);
              setLiveBellEnabled(next);
            }}
            className={cn(
              "inline-flex size-6 shrink-0 items-center justify-center rounded border transition-colors",
              bellOn()
                ? "border-fin-border bg-fin-primary/12 text-fin-primary"
                : "border-fin-border bg-transparent text-fin-text-muted hover:text-fin-text",
            )}
          >
            <IconBellRinging size={12} />
          </button>
        </Show>

        <Show when={props.onPasteSymbols}>
          <Tooltip label="Paste a comma or newline separated symbol list">
            <button
              type="button"
              aria-label="Paste symbols"
              ref={(el) => (pasteTriggerEl = el)}
              onClick={openPaste}
              data-testid="patterns-paste-symbols"
              className="inline-flex size-6 shrink-0 items-center justify-center rounded border border-fin-border bg-transparent text-fin-text-muted transition-colors hover:bg-fin-surface-alt hover:text-fin-text"
            >
              <IconClipboardText size={14} />
            </button>
          </Tooltip>
        </Show>

        <Box className="ml-auto flex min-w-0 shrink-0 flex-nowrap items-center justify-end gap-1.5">
          <Box
            data-testid="patterns-job-status-wrap"
            data-visible={showStatus() ? "true" : "false"}
            className={cn("min-w-0", showStatus() ? "flex" : "hidden")}
          >
            <JobStatus
              job={props.job}
              queuePosition={props.queuePosition}
              scanning={props.scanning}
            />
          </Box>
          {/* Scan actions (cache chip / force re-run) trigger scans, so they
              must not render for the read-only live scope. */}
          <Show when={!liveActive()}>{props.scanActions}</Show>
          <button
            type="button"
            onClick={() => props.scan()}
            disabled={scanDisabled()}
            aria-describedby={liveActive() ? "patterns-live-note-text" : undefined}
            aria-disabled={scanDisabled() || undefined}
            data-testid="patterns-scan-again"
            className={cn(
              "inline-flex h-6 min-w-[96px] items-center justify-center gap-1 whitespace-nowrap rounded-fin px-2 text-xs font-semibold transition-colors disabled:cursor-not-allowed",
              // Live scope is persistently disabled: muted surface tokens so it
              // reads inactive instead of an orange fill at reduced opacity.
              liveActive()
                ? "border border-fin-border bg-fin-surface-alt text-fin-text-muted"
                : "border-0 bg-fin-primary text-fin-bg hover:opacity-90 disabled:opacity-50",
            )}
          >
            <Show when={props.scanning} fallback={<IconPlayerPlay size={14} />}>
              <Spinner />
            </Show>
            {scanLabel()}
          </button>
        </Box>
      </Box>

      {props.actions}

      <Show when={props.error}>
        <Box
          role="alert"
          className="mt-1.5 flex items-center gap-1 rounded-fin border-l-[3px] border-fin-negative bg-fin-surface-alt px-1.5 py-[3px] text-fin-negative"
        >
          <IconAlertTriangle size={14} />
          <Text size="xs" c="error" data-testid="patterns-status-line">
            {props.error}
          </Text>
        </Box>
      </Show>

      <Show when={pasteOpen()}>
        <div
          ref={(el) => (pasteDialogEl = el)}
          data-testid="patterns-paste-modal"
          role="dialog"
          aria-modal="true"
          aria-labelledby={pasteTitleId}
          tabIndex={-1}
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4"
          onClick={(e) => {
            if (e.target === e.currentTarget) closePaste();
          }}
        >
          <div className="flex w-full max-w-md flex-col gap-2 rounded-fin border border-fin-border bg-fin-surface p-3 shadow-2xl">
            <div className="flex items-center justify-between">
              <Text size="sm" fw={600} id={pasteTitleId}>
                Paste symbols
              </Text>
              <button
                type="button"
                aria-label="Close"
                onClick={closePaste}
                className="inline-flex size-6 items-center justify-center rounded text-fin-text-muted hover:bg-fin-surface-alt"
              >
                <IconX size={14} />
              </button>
            </div>
            <Text size="xs" c="dimmed">
              Comma, space or newline separated. Duplicates are removed.
            </Text>
            <Textarea
              value={pasteText()}
              onChange={setPasteText}
              aria-label="Paste symbols"
              placeholder="ASIANPAINT, CIPLA, LT, NTPC…"
              minRows={5}
              autosize
              data-testid="patterns-paste-symbols-input"
            />
            <Box className="flex justify-end gap-2">
              <button
                type="button"
                onClick={closePaste}
                className="inline-flex h-6 items-center rounded-fin px-2 text-xs text-fin-text transition-colors hover:bg-fin-surface-alt"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={applyPaste}
                disabled={parsedNow().length === 0}
                data-testid="patterns-paste-symbols-apply"
                className="inline-flex h-6 items-center rounded-fin bg-fin-primary px-2 text-xs font-semibold text-fin-bg transition-opacity hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-50"
              >
                Use {parsed().length || ""} symbol{parsed().length === 1 ? "" : "s"}
              </button>
            </Box>
          </div>
        </div>
      </Show>
    </Box>
  );
}
