import { For, splitProps } from "solid-js";
import { compositeOver, pickTextColor } from "@/utils/contrast";
import { cn } from "../cn";
import * as palette from "../palette";
import type { UIProgressProps } from "../types";

const SIZE_PX: Record<string, string> = { xs: "4px", sm: "8px", md: "12px", lg: "16px", xl: "20px" };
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

function resolveSize(size: UIProgressProps["size"]): string | undefined {
  if (size == null) return undefined;
  if (typeof size === "number") return `${size}px`;
  if (typeof size === "string") return SIZE_PX[size] ?? size;
  return undefined;
}

function resolveColor(color: UIProgressProps["color"]): string {
  if (!color) return palette.PRIMARY;
  if (color.startsWith("#") || color.startsWith("rgb") || color.startsWith("hsl")) return color;
  return COLOR_MAIN[color] ?? palette.PRIMARY;
}

function radiusValue(radius: UIProgressProps["radius"] | undefined): string | undefined {
  if (radius == null) return undefined;
  if (typeof radius === "number") return `${radius}px`;
  const m: Record<string, string> = { xs: "4px", sm: "6px", md: "8px", lg: "12px", xl: "16px" };
  return m[radius] ?? undefined;
}

function hexRgb(hex: string): string {
  let h = hex.replace("#", "");
  if (h.length === 3) h = h.split("").map((ch) => ch + ch).join("");
  return `${parseInt(h.slice(0, 2), 16)}, ${parseInt(h.slice(2, 4), 16)}, ${parseInt(h.slice(4, 6), 16)}`;
}

const MARKER_RGB = hexRgb(palette.MARKER_BORDER);
const STRIPE = `repeating-linear-gradient(45deg, rgba(${MARKER_RGB}, 0.15) 0 8px, transparent 8px 16px)`;

export function Progress(props: UIProgressProps) {
  const [known, _rest] = splitProps(props, [
    "value",
    "color",
    "size",
    "radius",
    "striped",
    "animated",
    "label",
    "sections",
    "transitionDuration",
    "className",
    "style",
    "data-testid",
    "id",
  ]);

  const h = resolveSize(known.size) ?? "8px";
  const br = radiusValue(known.radius);
  const col = resolveColor(known.color);
  const v = Math.max(0, Math.min(100, known.value ?? 0));
  const transition = known.transitionDuration != null ? `width ${known.transitionDuration}ms` : undefined;
  const valueText = typeof known.label === "string" ? known.label : undefined;
  // Striped + animated is the "work in progress" reading; pulse is opacity-only
  // and Tailwind's motion-reduce variant stops it for reduced-motion users.
  const pulse = () => (known.animated && known.striped ? "animate-pulse motion-reduce:animate-none" : undefined);

  const sectionsValue = known.sections;
  if (sectionsValue && sectionsValue.length > 0) {
    return (
      <div
        data-testid={known["data-testid"]}
        id={known.id}
        role="progressbar"
        aria-label={typeof known.label === "string" ? known.label : "Progress"}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={v}
        aria-valuetext={valueText}
        className={cn("flex w-full shrink-0 overflow-hidden", known.className)}
        style={{ height: h, "border-radius": br, "background-color": palette.BORDER, ...known.style }}
      >
        <For each={sectionsValue}>{(section) => {
          const scol = resolveColor(section.color);
          const width = Math.max(0, Math.min(100, section.value));
          return (
            <div
              className={cn("shrink-0 flex items-center justify-center", pulse())}
              style={{
                width: `${width}%`,
                height: "100%",
                "background-color": scol,
                "border-radius": 0,
                ...(transition ? { transition } : {}),
                ...(known.striped ? { "background-image": STRIPE } : {}),
              }}
            >
              {(known.label || section.label) && (
                <span
                  className="text-ui-micro font-semibold pointer-events-none select-none"
                  style={{ color: pickTextColor(scol) }}
                >
                  {section.label ?? known.label}
                </span>
              )}
            </div>
          );
        }}</For>
      </div>
    );
  }

  return (
    <div
      data-testid={known["data-testid"]}
      id={known.id}
      role="progressbar"
      aria-label={typeof known.label === "string" ? known.label : "Progress"}
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={v}
      aria-valuetext={valueText}
      className={cn("relative w-full shrink-0", known.className)}
      style={known.style}
    >
      <div
        className="w-full shrink-0"
        style={{ height: h, "border-radius": br, "background-color": palette.BORDER, ...(known.striped ? { "background-image": STRIPE } : {}) }}
      />
      <div
        className={cn("absolute top-0 left-0 shrink-0", pulse())}
        style={{
          width: `${v}%`,
          height: h,
          "border-radius": br,
          "background-color": col,
          ...(known.striped ? { "background-image": STRIPE } : {}),
          ...(known.animated && known.striped ? { "background-size": "16px 16px" } : {}),
          ...(transition ? { transition } : {}),
        }}
      />
      {known.label && (
        <span className="absolute inset-0 flex items-center justify-center pointer-events-none select-none">
          <span
            className="text-xs font-semibold text-fin-text"
            // The centred label can straddle the fill and the rail; a dark tint
            // keeps the off-white ink readable over either one.
            style={{
              "background-color": compositeOver(col, palette.BORDER, 0.24),
              padding: "0 8px",
              "border-radius": "4px",
            }}
          >
            {known.label}
          </span>
        </span>
      )}
    </div>
  );
}
