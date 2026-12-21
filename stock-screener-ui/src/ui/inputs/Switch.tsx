import { createMemo, createSignal, createUniqueId, splitProps } from "solid-js";
import { cn } from "../cn";
import { FOCUS_RING } from "../selection";
import type { UISwitchProps } from "../types";

type SwitchProps = UISwitchProps;

type TrackBox = { w: number; h: number };

/**
 * A switch is a *track with a knob*: the geometry is fixed per size and the
 * knob travel is derived from it, so it can never render as a checked square.
 */
const TRACK_BOX: Record<string, TrackBox> = {
  xs: { w: 26, h: 14 },
  sm: { w: 30, h: 16 },
  md: { w: 36, h: 20 },
  lg: { w: 36, h: 20 },
  xl: { w: 36, h: 20 },
};

const KNOB_INSET = 1;
const TRACK_BORDER = 1;

function trackBox(size?: UISwitchProps["size"]): TrackBox {
  return TRACK_BOX[String(size)] ?? { w: 36, h: 20 };
}

/** 36×20 track → 16px knob; both derived so no size can drift out of round. */
function knobSide(box: TrackBox): number {
  return box.h - TRACK_BORDER * 2 - KNOB_INSET * 2;
}

function knobTravel(box: TrackBox): number {
  return box.w - TRACK_BORDER * 2 - KNOB_INSET * 2 - knobSide(box);
}

/**
 * Theme tokens, not palette hexes: an inline style outranks the light-theme
 * override in tailwind.css, so a hex here leaves the track dark on a white page.
 */
function toneColor(color?: UISwitchProps["color"]): string {
  switch (color) {
    case "error":
    case "danger":
      return "var(--color-fin-negative)";
    case "warning":
      return "var(--color-fin-warning)";
    case "info":
      return "var(--color-fin-info)";
    case "secondary":
      return "var(--color-fin-text-muted)";
    case "success":
      return "var(--color-fin-positive)";
    default:
      return "var(--color-fin-primary)";
  }
}

export function Switch(props: SwitchProps) {
  const [known, _rest] = splitProps(props, [
    "label",
    "name",
    "checked",
    "defaultChecked",
    "onChange",
    "disabled",
    "size",
    "color",
    "error",
    "onLabel",
    "offLabel",
    "description",
    "className",
    "style",
    "id",
    "data-testid",
    "children",
    "onClick",
    "onMouseEnter",
    "onMouseLeave",
  ]);

  const uid = createUniqueId();
  const messageId = `${uid}-message`;
  const message = () =>
    typeof known.error === "string" && known.error.trim() ? known.error : known.description;
  const describedBy = () => (message() ? messageId : undefined);
  const hasErrorMessage = () => typeof known.error === "string" && known.error.trim().length > 0;

  const isControlled = createMemo(() => known.checked !== undefined);
  const [internal, setInternal] = createSignal(known.defaultChecked ?? false);
  const [hovered, setHovered] = createSignal(false);
  const [pressed, setPressed] = createSignal(false);
  const isOn = createMemo(() => (isControlled() ? known.checked === true : internal()));
  const isError = createMemo(() => Boolean(known.error));

  const handleChange = (e: Event & { currentTarget: HTMLInputElement }) => {
    const next = e.currentTarget.checked;
    if (!isControlled()) setInternal(next);
    known.onChange?.(next);
  };

  const trackStyle = createMemo<Record<string, string>>(() => {
    const box = trackBox(known.size);
    const tone = toneColor(known.color);
    const fill = known.disabled
      ? "var(--color-fin-surface-alt)"
      : isOn()
        ? tone
        : "var(--color-fin-surface-alt)";
    // The frame follows the fill's tone so a green switch is not an amber frame
    // around a green pill; hover only strengthens the neutral hairline.
    const border = isError()
      ? "var(--color-fin-negative)"
      : isOn() && !known.disabled
        ? tone
        : hovered() && !known.disabled
          ? "var(--color-fin-border-strong)"
          : "var(--color-fin-border-control)";
    return {
      width: `${box.w}px`,
      height: `${box.h}px`,
      display: "inline-block",
      position: "relative",
      "flex-shrink": "0",
      "border-radius": "9999px",
      "border-width": "1px",
      "border-style": "solid",
      "border-color": border,
      "background-color": fill,
      transition: "background-color 120ms linear, border-color 120ms linear",
      cursor: known.disabled ? "not-allowed" : "pointer",
      ...(pressed() && !known.disabled ? { filter: "brightness(0.9)" } : {}),
    };
  });

  const knobStyle = createMemo<Record<string, string>>(() => {
    const box = trackBox(known.size);
    return {
      width: `${knobSide(box)}px`,
      height: `${knobSide(box)}px`,
      "border-radius": "9999px",
      "background-color": isOn()
        ? known.disabled
          ? "var(--color-fin-text-muted)"
          : "var(--color-fin-bg)"
        : "var(--color-fin-text-muted)",
      position: "absolute",
      top: "50%",
      left: `${KNOB_INSET}px`,
      // The knob's position — not its colour — carries the state when disabled.
      transform: `translateY(-50%) translateX(${isOn() ? knobTravel(box) : 0}px)`,
      transition: "transform 120ms linear, background-color 120ms linear",
      "pointer-events": "none",
    };
  });

  const rootClass = createMemo(() =>
    cn(
      "inline-flex items-center gap-2 leading-none",
      known.disabled ? "opacity-[0.45] cursor-not-allowed" : undefined,
      known.className,
    ),
  );

  const control = (
    <span
      role="presentation"
      data-part="switch-track"
      className="relative inline-block shrink-0"
      style={trackStyle()}
    >
      <input
        type="checkbox"
        role="switch"
        {..._rest}
        checked={isOn()}
        disabled={known.disabled}
        name={known.name}
        id={known.id ?? `${uid}-control`}
        aria-invalid={isError() ? "true" : undefined}
        aria-errormessage={hasErrorMessage() ? messageId : undefined}
        aria-describedby={describedBy()}
        data-testid={known["data-testid"]}
        // The input overlays the track, so the shared STATE_FOCUS ring is
        // painted on it directly; the track has no focus treatment of its own.
        className={cn(
          "absolute inset-0 z-10 m-0 h-full w-full cursor-pointer appearance-none bg-transparent disabled:cursor-not-allowed",
          FOCUS_RING,
        )}
        onChange={handleChange}
        onClick={known.onClick}
        onPointerDown={() => setPressed(true)}
        onPointerUp={() => setPressed(false)}
        onPointerLeave={() => setPressed(false)}
        onMouseEnter={(event: MouseEvent) => {
          setHovered(true);
          known.onMouseEnter?.(event);
        }}
        onMouseLeave={(event: MouseEvent) => {
          setHovered(false);
          known.onMouseLeave?.(event);
        }}
      />
      <span aria-hidden="true" data-part="switch-knob" style={knobStyle()} />
    </span>
  );

  if (!known.label && !known.description) {
    return (
      <span
        className={cn("inline-flex items-center", known.disabled && "opacity-[0.45] cursor-not-allowed", known.className)}
        data-testid={known["data-testid"] ? `${known["data-testid"]}-wrapper` : undefined}
        style={known.style}
      >
        {control}
      </span>
    );
  }

  return (
    <label
      className={rootClass()}
      style={known.style}
      data-testid={known["data-testid"] ? `${known["data-testid"]}-group` : undefined}
    >
      {control}
      <span className="flex flex-col gap-0.5">
        {known.label ? (
          <span className="text-ui-micro font-mono uppercase tracking-[0.06em] text-fin-text-muted leading-none">
            {known.label}
          </span>
        ) : null}
        {message() ? (
          <span
            id={messageId}
            aria-live="polite"
            className={
              known.error
                ? "text-ui-micro text-fin-negative leading-none"
                : "text-ui-micro text-fin-text-muted leading-none"
            }
          >
            {message()}
          </span>
        ) : null}
      </span>
    </label>
  );
}
