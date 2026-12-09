import { splitProps, Show } from "solid-js";
import { pickTextColor } from "@/utils/contrast";
import { cn } from "../cn";
import * as palette from "../palette";
import { typeSize, typeStyle } from "../typography";
import type { UIIndicatorProps } from "../types";

const COLOR_MAIN: Record<string, string> = {
  primary: palette.PRIMARY,
  success: palette.POSITIVE_COLOR,
  error: palette.NEGATIVE_COLOR,
  danger: palette.NEGATIVE_COLOR,
  warning: palette.WARNING,
  info: palette.INFO,
  secondary: palette.TEXT_MUTED,
  default: palette.TEXT_MUTED,
};

function resolveColor(color: UIIndicatorProps["color"]): string {
  if (!color) return palette.PRIMARY;
  if (color.startsWith("#") || color.startsWith("rgb") || color.startsWith("hsl")) return color;
  return COLOR_MAIN[color] ?? palette.PRIMARY;
}

// Keys are the public `position` vocabulary; camelCase keys left the dot
// unanchored, so it fell to its static position below the wrapped control.
// Values stay px strings — Solid's setProperty drops unitless non-zero numbers.
const ANCHOR: Record<string, { top?: string; right?: string; bottom?: string; left?: string }> = {
  "top-start": { top: "0px", left: "0px" },
  "bottom-start": { bottom: "0px", left: "0px" },
  "bottom-end": { bottom: "0px", right: "0px" },
  "top-end": { top: "0px", right: "0px" },
};

const LABEL_PAD_X = 6;

export function Indicator(props: UIIndicatorProps) {
  const [known, _rest] = splitProps(props, [
    "label",
    "color",
    "size",
    "offset",
    "disabled",
    "processing",
    "position",
    "children",
    "className",
    "style",
    "data-testid",
    "id",
  ]);

  return (
    <Show
      when={!known.disabled}
      fallback={
        // No dot when disabled, but the wrapper stays: dropping the testid too
        // made the component impossible to assert on in either state.
        <span
          data-testid={known["data-testid"]}
          id={known.id}
          className={cn("relative inline-block shrink-0", known.className)}
          style={known.style}
        >
          {known.children}
        </span>
      }
    >
      {(() => {
        const col = resolveColor(known.color);
        const dotSize = known.size ?? 8;
        const hasLabel = known.label != null;
        const anchor = ANCHOR[known.position ?? "top-end"] ?? ANCHOR["top-end"];
        const transform =
          known.offset != null ? `translate(${known.offset}px, ${-known.offset}px)` : undefined;
        const labelBox = typeStyle("micro");

        return (
          <span
            data-testid={known["data-testid"]}
            id={known.id}
            data-position={known.position ?? "top-end"}
            className={cn("relative inline-block shrink-0", known.className)}
            style={known.style}
          >
            {known.children}
            <span
              className="pointer-events-none absolute shrink-0"
              style={{ ...anchor, transform }}
            >
              <span
                aria-hidden="true"
                className="relative inline-flex rounded-full shrink-0"
                style={{
                  width: `${dotSize}px`,
                  height: `${dotSize}px`,
                  "background-color": col,
                }}
              >
                {known.processing && (
                  <span
                    className="animate-ping motion-reduce:animate-none border shrink-0 absolute inset-0 rounded-full"
                    style={{ "border-color": col, opacity: 0.5, "animation-duration": "1.2s" }}
                  />
                )}
              </span>
              {hasLabel && (
                <span
                  data-indicator-label
                  className="absolute rounded shrink-0"
                  style={{
                    ...labelBox,
                    "background-color": col,
                    color: pickTextColor(col),
                    padding: `0 ${LABEL_PAD_X}px`,
                    // Reserve a full em per glyph at the floor; the browser
                    // widens the pill if the actual face needs more room.
                    "min-width": `${known.label!.length * typeSize("micro")}px`,
                    height: labelBox["line-height"],
                    "white-space": "nowrap",
                    // Keep the dot on its corner but lift the pill clear of
                    // the wrapped content, which is often a text control.
                    ...(anchor.top ? { bottom: "calc(100% + 4px)" } : { top: "calc(100% + 4px)" }),
                    ...(anchor.right ? { right: "0px" } : { left: "0px" }),
                  }}
                >
                  {known.label}
                </span>
              )}
            </span>
          </span>
        );
      })()}
    </Show>
  );
}
