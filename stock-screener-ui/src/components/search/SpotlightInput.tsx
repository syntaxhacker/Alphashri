import { Show } from "solid-js";
import { IconSearch, IconX } from "@/ui/icons";

export interface SpotlightInputProps {
  value: string;
  onInput: (v: string) => void;
  inputRef?: (el: HTMLInputElement) => void;
  placeholder?: string;
  /** Id of the active listbox option, forwarded to `aria-activedescendant`. */
  activeId?: string | null;
  /**
   * Whether the palette listbox is open. Owned by the palette wrapper;
   * defaults to `true` because the palette only mounts this field while open.
   */
  expanded?: boolean;
  /** Id of the element describing the field (e.g. palette live region); omitted when absent. */
  describedById?: string;
  /**
   * Id of the listbox this field controls, defaulting to "spotlight-listbox".
   * Pass `null` when no listbox is mounted so `aria-controls` is omitted
   * rather than pointing at a missing element.
   */
  controlsId?: string | null;
}

export function SpotlightInput(props: SpotlightInputProps) {
  let inputEl: HTMLInputElement | undefined;

  const setInputRef = (el: HTMLInputElement) => {
    inputEl = el;
    props.inputRef?.(el);
  };

  const hasValue = () => props.value.length > 0;

  // No outline-suppression utility on the input: utilities would override
  // the global :focus-visible STATE_FOCUS ring in tailwind.css (@layer base).
  const clear = () => {
    props.onInput("");
    // The clear button unmounts as the value empties; move focus back to the
    // field instead of dropping it to <body>.
    inputEl?.focus();
  };

  return (
    <div className="flex w-full min-w-0 items-center gap-2">
      <span aria-hidden="true" className="flex shrink-0 items-center text-fin-text-muted">
        <IconSearch size={18} />
      </span>
      <input
        ref={setInputRef}
        data-testid="spotlight-input"
        type="text"
        role="combobox"
        aria-expanded={props.expanded ?? true}
        aria-haspopup="listbox"
        aria-controls={props.controlsId === null ? undefined : (props.controlsId ?? "spotlight-listbox")}
        aria-autocomplete="list"
        aria-activedescendant={props.activeId ?? undefined}
        aria-describedby={props.describedById}
        aria-label="Search stocks, sectors, themes, indices"
        autoComplete="off"
        value={props.value}
        placeholder={props.placeholder ?? "Search stocks, sectors, themes, indices…"}
        onInput={(e) => props.onInput(e.currentTarget.value)}
        className="min-w-0 flex-1 bg-transparent text-ui-title text-fin-text placeholder:text-fin-text-muted"
      />
      <Show
        when={hasValue()}
        fallback={
          <kbd
            data-testid="spotlight-kbd-hint"
            className="shrink-0 rounded border border-fin-border-control px-1.5 py-0.5 text-ui-micro text-fin-text-muted"
          >
            ⌘K
          </kbd>
        }
      >
        <button
          type="button"
          data-testid="spotlight-clear"
          aria-label="Clear search"
          onClick={clear}
          className="flex h-6 w-6 shrink-0 cursor-pointer items-center justify-center rounded bg-transparent text-fin-text-muted hover:text-fin-text"
        >
          <IconX size={14} />
        </button>
      </Show>
    </div>
  );
}

export default SpotlightInput;
