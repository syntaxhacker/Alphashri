import { createMemo, createSignal, splitProps } from "solid-js";
import { cn } from "../cn";
import { typeSize, type TypeRole } from "../typography";
import { stripLegacyInputProps } from "./legacyProps";
import { createFieldA11y } from "./fieldError";
import type { UITextInputProps } from "../types";

type FieldBox = { h: number; fontRole: TypeRole; padY: number; padX: number };

/** Space reserved inside the field for a leading/trailing section. */
const SECTION_GUTTER = 32;

/**
 * Text-family geometry. Text/password/number deliberately share one look — they
 * are the same control; the distinguishing affordances live inside the field
 * (reveal eye, steppers) or in the element itself (textarea height/resize).
 * `md` is the default step: a text field and a Select have to be the same
 * height when they sit in one row.
 */
const FIELD_BOX: Record<string, FieldBox> = {
  xs: { h: 24, fontRole: "micro", padY: 4, padX: 8 },
  sm: { h: 30, fontRole: "body", padY: 7, padX: 10 },
  md: { h: 34, fontRole: "body", padY: 9, padX: 10 },
  lg: { h: 38, fontRole: "label", padY: 11, padX: 12 },
  xl: { h: 42, fontRole: "title", padY: 13, padX: 12 },
};

function boxOf(size?: UITextInputProps["size"]): FieldBox {
  return FIELD_BOX[String(size)] ?? FIELD_BOX.md;
}

export function TextInput(props: UITextInputProps) {
  // Every prop the component renders itself is claimed here; whatever is left
  // (`aria-label`, `aria-describedby`, `role`, `autocomplete`, …) is a native
  // input attribute the caller meant for the field, so it must reach the DOM.
  const [, _rest] = splitProps(props, [
    "value",
    "defaultValue",
    "onChange",
    "onKeyDown",
    "onFocus",
    "onBlur",
    "leftSection",
    "rightSection",
    "type",
    "label",
    "description",
    "error",
    "required",
    "disabled",
    "readOnly",
    "size",
    "placeholder",
    "name",
    "w",
    "h",
    "className",
    "style",
    "id",
    "data-testid",
  ] as Array<keyof UITextInputProps>);
  const forwarded = stripLegacyInputProps(_rest);
  const field = createFieldA11y({
    id: props.id,
    error: () => props.error,
    description: () => props.description,
    externalDescribedBy: () => (_rest as Record<string, unknown>)["aria-describedby"] as string | undefined,
  });
  const resolvedId = field.controlId;
  const [focused, setFocused] = createSignal(false);
  const explicitWidth = createMemo(() =>
    props.w != null ? (typeof props.w === "number" ? `${props.w}px` : props.w) : undefined,
  );
  const explicitHeight = createMemo(() =>
    props.h != null ? (typeof props.h === "number" ? `${props.h}px` : props.h) : undefined,
  );
  const isError = field.isError;
  const helperText = field.message;

  const wrapperStyle = createMemo(() =>
    explicitWidth() ? { width: explicitWidth()!, ...props.style } : (props.style ?? {}),
  );

  const inputStyle = createMemo<Record<string, string>>(() => {
    const box = boxOf(props.size);
    const border = isError()
      ? "var(--color-fin-negative)"
      : focused()
        ? "var(--color-fin-primary)"
        : "var(--color-fin-border)";
    // Sections sit inside the border, so the value needs a matching inset on
    // the side where one is present. Without a section keep the plain 2-value
    // padding the rest of the text family shares.
    const padding =
      props.leftSection || props.rightSection
        ? `${box.padY}px ${box.padX + (props.rightSection ? SECTION_GUTTER : 0)}px ${box.padY}px ${box.padX + (props.leftSection ? SECTION_GUTTER : 0)}px`
        : `${box.padY}px ${box.padX}px`;
    return {
      height: explicitHeight() ?? `${box.h}px`,
      "border-radius": "6px",
      // Longhands, not the `border` shorthand: a `var()` inside the shorthand is
      // not parsed by every DOM implementation, which silently drops the width.
      "border-width": "1px",
      "border-style": "solid",
      "border-color": border,
      "box-shadow": focused() ? `0 0 0 1px ${border}` : "none",
      "background-color": props.disabled ? "var(--color-fin-surface-alt)" : "var(--color-fin-surface)",
      color: "var(--color-fin-text)",
      "font-size": `${typeSize(box.fontRole)}px`,
      "line-height": "1",
      padding,
      ...(props.disabled ? { opacity: "0.45", cursor: "not-allowed" } : {}),
    };
  });

  const sectionStyle = (at: "left" | "right"): Record<string, string> => {
    const box = boxOf(props.size);
    return {
      top: "1px",
      bottom: "1px",
      [at]: `${box.padX}px`,
      "max-width": `${SECTION_GUTTER - 2}px`,
      "font-size": `${typeSize(box.fontRole)}px`,
      "line-height": "1",
    };
  };

  const wrapperTestId = props["data-testid"] ? `${props["data-testid"]}-field` : undefined;
  const inputTestId = props["data-testid"];

  const isControlled = createMemo(
    () => props.value !== undefined || (props.onChange !== undefined && props.defaultValue === undefined),
  );

  return (
    <div
      data-testid={wrapperTestId}
      className={cn("flex flex-col min-w-0 gap-1.5", explicitWidth() == null ? "w-full" : undefined, props.className)}
      style={wrapperStyle()}
    >
      {props.label && (
        <label htmlFor={resolvedId} className={cn("text-xs font-medium", isError() ? "text-fin-negative" : "text-fin-text")}>
          {props.label}
          {props.required && <span className="ml-1 text-fin-negative">*</span>}
        </label>
      )}
      <div className="relative w-full min-w-0">
        <input
          {...(forwarded as Record<string, unknown>)}
          id={resolvedId}
          aria-invalid={isError()}
          aria-describedby={field.describedBy()}
          type={props.type ?? "text"}
          value={(isControlled() ? props.value : props.defaultValue) ?? ""}
          onInput={(e) => props.onChange?.(e.currentTarget.value)}
          onKeyDown={(e) => props.onKeyDown?.(e)}
          onFocus={(e) => {
            setFocused(true);
            props.onFocus?.(e);
          }}
          onBlur={(e) => {
            setFocused(false);
            props.onBlur?.(e);
          }}
          placeholder={props.placeholder}
          name={props.name}
          required={props.required}
          disabled={props.disabled}
          readOnly={props.readOnly}
          className={cn(
            "block w-full min-w-0 bg-transparent placeholder:text-fin-text-muted",
            props.disabled ? "cursor-not-allowed" : undefined,
          )}
          style={inputStyle()}
          data-testid={inputTestId}
        />
        {props.leftSection && (
          <span className="absolute flex items-center text-fin-text-muted" style={sectionStyle("left")}>
            {props.leftSection}
          </span>
        )}
        {props.rightSection && (
          <span className="absolute flex items-center justify-end text-fin-text-muted" style={sectionStyle("right")}>
            {props.rightSection}
          </span>
        )}
      </div>
      {helperText() && (
        <span id={field.messageId} className={cn("text-xs", isError() ? "text-fin-negative" : "text-fin-text-muted")}>
          {helperText()}
        </span>
      )}
    </div>
  );
}
