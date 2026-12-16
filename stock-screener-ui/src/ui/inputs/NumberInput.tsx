import { createMemo, createSignal, splitProps } from "solid-js";
import { cn } from "../cn";
import { typeSize } from "../typography";
import { stripLegacyInputProps } from "./legacyProps";
import { IconMinus, IconPlus } from "../icons";
import { createFieldA11y } from "./fieldError";
import { fieldBox } from "./fieldScale";
import type { UINumberInputProps } from "../types";

/**
 * Coerce raw input text to the `onChange` payload. In-progress keystrokes
 * ("-", "1.", "1e-") are not complete numbers: `Number("1.")` truncates to 1
 * and `Number("-")` is NaN — so they pass through as raw text and numeric
 * callers never see a truncated number or NaN.
 */
export function coerceNumberInput(raw: string): number | string {
  if (raw === "") return "";
  if (/[.]$|[eE][+-]?$/.test(raw)) return raw;
  const num = Number(raw);
  return Number.isNaN(num) ? raw : num;
}

/** Same in-border section gutter as TextInput; steppers get their own rail. */
const SECTION_GUTTER = 32;
/**
 * Stepper rail (R46): the two steppers sit side-by-side, each a 24px-wide
 * target stretched to the field height, so both stay ≥24px (WCAG 2.5.8
 * minimum target size) at sm30 and every other field height. Stacked as
 * halves of the field they measured ~20×14px. STEPPER_RAIL_W is the rail
 * content width; STEPPER_RESERVE is what input right-padding must clear.
 */
const STEPPER_BUTTON_W = 24;
const STEPPER_RAIL_W = STEPPER_BUTTON_W * 2 + 2; // buttons + gap-0.5
const STEPPER_RESERVE = STEPPER_RAIL_W + 2; // rail + right inset

/** Repeating decimals (0.1 + 0.2) must not reach a money field as 0.30000000000000004. */
function roundTo(value: number, scale?: number): number {
  if (typeof scale !== "number" || !Number.isFinite(scale) || scale < 0) return value;
  const factor = 10 ** Math.floor(scale);
  return Math.round(value * factor) / factor;
}

function clampToRange(value: number, min?: number, max?: number): number {
  let next = value;
  if (typeof min === "number" && next < min) next = min;
  if (typeof max === "number" && next > max) next = max;
  return next;
}

/**
 * `allowNegative`/`allowDecimal` are promises about what the field accepts, so
 * a keystroke has to lose the characters they forbid before it is emitted.
 * Dropping the dot instead of truncating at it is what ignoring the "." key
 * would have produced anyway.
 */
function normalizeNumberText(raw: string, allowDecimal: boolean, allowNegative: boolean): string {
  let text = allowNegative ? raw : raw.replace(/^-/, "");
  if (!allowDecimal) text = text.replace(/\./g, "");
  return text;
}

export function NumberInput(props: UINumberInputProps) {
  const [known, _rest] = splitProps(props as UINumberInputProps & Record<string, unknown>, [
    "value",
    "defaultValue",
    "onChange",
    "min",
    "max",
    "step",
    "decimalScale",
    "clampBehavior",
    "allowDecimal",
    "allowNegative",
    "hideControls",
    "suffix",
    "prefix",
    "leftSection",
    "rightSection",
    "label",
    "description",
    "error",
    "errorProps",
    "required",
    "disabled",
    "size",
    "placeholder",
    "className",
    "style",
    "data-testid",
    "w",
    "h",
    "id",
    "name",
    "onBlur",
    "onFocus",
    "onKeyDown",
    "onMouseEnter",
    "onMouseLeave",
  ]);

  const field = createFieldA11y({
    id: known.id,
    error: () => known.error,
    description: () => known.description,
    externalDescribedBy: () => (_rest as Record<string, unknown>)["aria-describedby"] as string | undefined,
  });
  const resolvedId = field.controlId;
  const [focused, setFocused] = createSignal(false);
  const [hovered, setHovered] = createSignal(false);
  const explicitWidth = createMemo(() =>
    known.w != null ? (typeof known.w === "number" ? `${known.w}px` : known.w) : undefined,
  );
  const explicitHeight = createMemo(() =>
    known.h != null ? (typeof known.h === "number" ? `${known.h}px` : known.h) : undefined,
  );
  const isError = field.isError;
  const helperText = field.message;

  const isControlledInput = createMemo(
    () => known.value !== undefined || (known.onChange !== undefined && known.defaultValue === undefined),
  );

  // Legacy Mantine props are accepted for backward compatibility but never
  // forwarded to the DOM (native elements reject unknown attributes).
  const forwarded = stripLegacyInputProps(_rest);

  const wrapperStyle = createMemo(() =>
    explicitWidth() ? { width: explicitWidth()!, ...known.style } : (known.style ?? {}),
  );

  /** A number field with no numeric cue is a text field. The steppers are it. */
  const showSteppers = createMemo(() => !known.hideControls);

  const allowDecimal = () => known.allowDecimal !== false;
  const allowNegative = () => known.allowNegative !== false;

  /**
   * Commit-time normalisation for blur: strip the forbidden characters, round
   * to `decimalScale`, then clamp unless `clampBehavior` is "none". The cleaned
   * value is written back to the element so an uncontrolled field never shows a
   * number the state did not receive. Returns undefined when nothing moved.
   */
  const commitField = (el: HTMLInputElement): number | string | undefined => {
    const raw = el.value;
    const text = normalizeNumberText(raw, allowDecimal(), allowNegative());
    let value: number | string = coerceNumberInput(text);
    if (typeof value === "number") {
      value = roundTo(value, known.decimalScale);
      if (known.clampBehavior !== "none") value = clampToRange(value, known.min, known.max);
    }
    const shown = typeof value === "number" ? String(value) : text;
    if (shown !== raw) el.value = shown;
    return shown === raw ? undefined : value;
  };

  const hasLeading = () => Boolean(known.leftSection || known.prefix);
  const hasTrailing = () => Boolean(known.rightSection || known.suffix);

  /** Adornments live inside the border, so the value needs a matching inset. */
  const sectionStyle = (at: "left" | "right"): Record<string, string> => {
    const box = fieldBox(known.size);
    return {
      top: "1px",
      bottom: "1px",
      ...(at === "left"
        ? { left: `${box.padX}px` }
        : { right: `${showSteppers() ? STEPPER_RESERVE + 4 : box.padX}px` }),
      "max-width": `${SECTION_GUTTER - 2}px`,
      "font-size": `${typeSize(box.fontRole)}px`,
      "line-height": "1",
    };
  };

  const inputStyle = createMemo<Record<string, string>>(() => {
    const box = fieldBox(known.size);
    const border = isError()
      ? "var(--color-fin-negative)"
      : focused()
        ? "var(--color-fin-primary)"
        : hovered() && !known.disabled
          ? "var(--color-fin-border-strong)"
          : "var(--color-fin-border-control)";
    const padLeft = box.padX + (hasLeading() ? SECTION_GUTTER : 0);
    const padRight =
      box.padX + (showSteppers() ? STEPPER_RESERVE : 0) + (hasTrailing() ? SECTION_GUTTER : 0);
    return {
      height: explicitHeight() ?? `${box.h}px`,
      "border-radius": "6px",
      // Longhands, not the `border` shorthand: a `var()` inside the shorthand is
      // not parsed by every DOM implementation, which silently drops the width.
      "border-width": "1px",
      "border-style": "solid",
      "border-color": border,
      "box-shadow": focused() ? `0 0 0 1px ${border}` : "none",
      "background-color": known.disabled ? "var(--color-fin-surface-alt)" : "var(--color-fin-surface)",
      color: "var(--color-fin-text)",
      "font-size": `${typeSize(box.fontRole)}px`,
      "line-height": "1",
      padding: `${box.padY}px ${padRight}px ${box.padY}px ${padLeft}px`,
      ...(known.disabled ? { opacity: "0.45", cursor: "not-allowed" } : {}),
    };
  });

  const stepBy = (direction: 1 | -1) => {
    if (known.disabled) return;
    const raw = Number(known.value ?? known.defaultValue ?? 0);
    const base = Number.isFinite(raw) ? raw : 0;
    const increment = typeof known.step === "number" && known.step !== 0 ? known.step : 1;
    // Steppers obey min/max even when typing does not: a click is a deliberate
    // single step, not an in-progress keystroke.
    const next = clampToRange(
      roundTo(base + increment * direction, known.decimalScale),
      known.min,
      known.max,
    );
    known.onChange?.(next);
  };

  /** Each button takes half the field height, so the glyph has a real hit area. */
  const stepperStyle = createMemo<Record<string, string>>(() => ({
    "border-radius": "3px",
    "border-width": "1px",
    "border-style": "solid",
    "border-color": known.disabled ? "var(--color-fin-surface-alt)" : "var(--color-fin-border-control)",
    "background-color": known.disabled ? "var(--color-fin-surface-alt)" : "var(--color-fin-bg)",
    color: "var(--color-fin-text)",
    "font-size": `${typeSize("micro")}px`,
    "line-height": "1",
    padding: "0px",
    ...(known.disabled ? { opacity: "0.45", cursor: "not-allowed" } : { cursor: "pointer" }),
  }));

  const wrapperTestId = known["data-testid"];
  const inputTestId = known["data-testid"] ? `${known["data-testid"]}-input` : undefined;
  const stepperTestId = known["data-testid"] ? `${known["data-testid"]}-steppers` : undefined;

  return (
    <div
      data-testid={wrapperTestId}
      className={cn("flex flex-col min-w-0 gap-1.5", explicitWidth() == null ? "w-full" : undefined, known.className)}
      style={wrapperStyle()}
    >
      {known.label && (
        <label htmlFor={resolvedId} className={cn("text-xs font-medium", isError() ? "text-fin-negative" : "text-fin-text")}>
          {known.label}
          {known.required && <span className="ml-1 text-fin-negative">*</span>}
        </label>
      )}
      <div className="relative w-full min-w-0">
        {known.leftSection && (
          <span className="absolute flex items-center text-fin-text-muted" style={sectionStyle("left")}>
            {known.leftSection}
          </span>
        )}
        {known.prefix && (
          <span className="absolute flex items-center text-fin-text-muted" style={sectionStyle("left")}>
            {known.prefix}
          </span>
        )}
          <input
            id={resolvedId}
            type="number"
            value={(isControlledInput() ? known.value : known.defaultValue) ?? ""}
            onInput={(e) => {
              const el = e.currentTarget;
              const text = normalizeNumberText(el.value, allowDecimal(), allowNegative());
              if (text !== el.value) el.value = text;
              const coerced = coerceNumberInput(text);
              // "strict" clamps mid-keystroke; "blur" waits for the commit, so
              // typing "5" on the way to "50" is not yanked up to a 10 floor.
              known.onChange?.(
                typeof coerced === "number" && known.clampBehavior === "strict"
                  ? clampToRange(coerced, known.min, known.max)
                  : coerced,
              );
            }}
            onFocus={(e) => {
              setFocused(true);
              known.onFocus?.(e);
            }}
            onBlur={(e) => {
              const el = e.currentTarget;
              setFocused(false);
              const committed = commitField(el);
              if (committed !== undefined) known.onChange?.(committed);
              known.onBlur?.(e);
            }}
            onMouseEnter={(e) => {
              setHovered(true);
              known.onMouseEnter?.(e);
            }}
            onMouseLeave={(e) => {
              setHovered(false);
              known.onMouseLeave?.(e);
            }}
            onKeyDown={(e) => known.onKeyDown?.(e)}
            placeholder={known.placeholder}
            name={known.name}
            min={known.min}
            max={known.max}
            step={known.step}
            required={known.required}
            disabled={known.disabled}
            className={cn(
              // The custom steppers are the affordance; Chrome's native spin
              // buttons would be a second, differently-shaped one.
              "block w-full min-w-0 bg-transparent placeholder:text-fin-text-muted",
              "[-moz-appearance:textfield] [&::-webkit-inner-spin-button]:appearance-none [&::-webkit-outer-spin-button]:appearance-none",
              known.disabled ? "cursor-not-allowed" : undefined,
            )}
            style={inputStyle()}
            data-testid={inputTestId}
            {...(forwarded as Record<string, unknown>)}
            aria-invalid={isError()}
            aria-errormessage={isError() && field.hasMessage() ? field.messageId : undefined}
            aria-describedby={field.describedBy()}
          />
          {showSteppers() && (
            <div
              className="absolute flex flex-row gap-0.5"
              data-testid={stepperTestId}
              data-part="number-steppers"
              style={{ "right": "2px", "top": "1px", "bottom": "1px", "width": `${STEPPER_RAIL_W}px` }}
            >
              {/* Icon-only steppers (LegBuilder pattern): symbol-only text leaves axe
                  label-content-name-mismatch permanently "unable to determine". */}
              <button
                type="button"
                tabindex={-1}
                aria-label="Decrement value"
                data-part="number-stepper-down"
                disabled={known.disabled}
                onClick={() => stepBy(-1)}
                className="flex w-6 shrink-0 self-stretch items-center justify-center enabled:hover:bg-fin-surface-alt enabled:active:bg-fin-surface"
                style={stepperStyle()}
              >
                <IconMinus size={12} />
              </button>
              <button
                type="button"
                tabindex={-1}
                aria-label="Increment value"
                data-part="number-stepper-up"
                disabled={known.disabled}
                onClick={() => stepBy(1)}
                className="flex w-6 shrink-0 self-stretch items-center justify-center enabled:hover:bg-fin-surface-alt enabled:active:bg-fin-surface"
                style={stepperStyle()}
              >
                <IconPlus size={12} />
              </button>
            </div>
          )}
          {known.rightSection && (
            <span className="absolute flex items-center justify-end text-fin-text-muted" style={sectionStyle("right")}>
              {known.rightSection}
            </span>
          )}
          {known.suffix && (
            <span className="absolute flex items-center justify-end text-fin-text-muted" style={sectionStyle("right")}>
              {known.suffix}
            </span>
          )}
      </div>
      {helperText() && (
        <span
          className={cn("text-xs", isError() ? "text-fin-negative" : "text-fin-text-muted")}
          {...(isError() ? (known.errorProps as Record<string, unknown> | undefined) : undefined)}
          id={field.messageId}
          aria-live="polite"
        >
          {helperText()}
        </span>
      )}
    </div>
  );
}
