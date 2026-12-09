import { splitProps } from "solid-js";
import type { JSX } from "solid-js";
import { cn } from "../cn";
import type { UIPaperProps } from "../types";
import { sp, toSz } from "./spacing";

/**
 * The one container radius scale, shared by Paper and Card: xs 2 · sm 4 · md 6 · lg 10 · xl 14.
 * This is the terminal vocabulary, not the 8pt spacing ramp and not the 4 / 6 / 10
 * control aliases used by form controls. Numeric and raw CSS values pass through.
 */
export const CONTAINER_RADIUS: Record<string, string> = {
  xs: "2px", sm: "4px", md: "6px", lg: "10px", xl: "14px",
};

export const containerRadius = (v: unknown): string | undefined => {
  if (v == null) return undefined;
  if (typeof v === "number") return `${v}px`;
  return (CONTAINER_RADIUS[v as string] ?? v) as string;
};

/**
 * Named elevation steps reuse the Tailwind shadow utilities; a caller-supplied
 * CSS value is painted inline instead, so no shadow colour lives in this file.
 */
const SHADOW_CLASS: Record<string, string> = {
  xs: "shadow-xs",
  sm: "shadow-sm",
  md: "shadow-md",
  lg: "shadow-lg",
  xl: "shadow-xl",
};

/** Card and Paper share one named-shadow vocabulary. */
export function paperShadowClass(shadow: unknown): string | undefined {
  if (shadow == null) return undefined;
  return SHADOW_CLASS[String(shadow)];
}

const PAPER_KNOWN = [
  "children", "className", "style", "id", "data-testid", "testId", "onClick",
  "p", "px", "py", "pt", "pb", "pl", "pr", "m", "mx", "my", "mt", "mb", "ml", "mr",
  "bg", "c", "opacity", "pos", "top", "right", "bottom", "left",
  "w", "h", "miw", "maw", "mih", "mah", "flex",
  "shadow", "radius", "component",
] as const;

export function Paper(props: UIPaperProps & Record<string, unknown>) {
  const [known, rest] = splitProps(props, PAPER_KNOWN);

  const testId = known["data-testid"] ?? (known.testId as string | undefined);
  const shadowClass = paperShadowClass(known.shadow);

  const styleObj: Record<string, string | number | undefined> = {};
  if (known.radius != null) styleObj["border-radius"] = containerRadius(known.radius);
  if (known.p != null) styleObj.padding = sp(known.p);
  if (known.px != null) { styleObj["padding-left"] = sp(known.px); styleObj["padding-right"] = sp(known.px); }
  if (known.py != null) { styleObj["padding-top"] = sp(known.py); styleObj["padding-bottom"] = sp(known.py); }
  if (known.pt != null) styleObj["padding-top"] = sp(known.pt);
  if (known.pb != null) styleObj["padding-bottom"] = sp(known.pb);
  if (known.pl != null) styleObj["padding-left"] = sp(known.pl);
  if (known.pr != null) styleObj["padding-right"] = sp(known.pr);
  if (known.m != null) styleObj.margin = sp(known.m);
  if (known.mx != null) { styleObj["margin-left"] = sp(known.mx); styleObj["margin-right"] = sp(known.mx); }
  if (known.my != null) { styleObj["margin-top"] = sp(known.my); styleObj["margin-bottom"] = sp(known.my); }
  if (known.mt != null) styleObj["margin-top"] = sp(known.mt);
  if (known.mb != null) styleObj["margin-bottom"] = sp(known.mb);
  if (known.ml != null) styleObj["margin-left"] = sp(known.ml);
  if (known.mr != null) styleObj["margin-right"] = sp(known.mr);
  if (known.bg != null) styleObj["background-color"] = known.bg as string;
  if (known.c != null) styleObj.color = known.c as string;
  if (known.opacity != null) styleObj.opacity = known.opacity;
  if (known.pos != null) styleObj.position = known.pos;
  if (known.top != null) styleObj.top = toSz(known.top);
  if (known.right != null) styleObj.right = toSz(known.right);
  if (known.bottom != null) styleObj.bottom = toSz(known.bottom);
  if (known.left != null) styleObj.left = toSz(known.left);
  if (known.w != null) styleObj.width = toSz(known.w);
  if (known.h != null) styleObj.height = toSz(known.h);
  if (known.miw != null) styleObj["min-width"] = toSz(known.miw);
  if (known.maw != null) styleObj["max-width"] = toSz(known.maw);
  if (known.mih != null) styleObj["min-height"] = toSz(known.mih);
  if (known.mah != null) styleObj["max-height"] = toSz(known.mah);
  if (known.flex != null) styleObj.flex = known.flex as unknown as string;
  // Unnamed shadow values are raw CSS the caller owns (e.g. palette.DIALOG_SHADOW).
  if (known.shadow != null && shadowClass == null) styleObj["box-shadow"] = String(known.shadow);

// Solid compiles `<Tag>` to `createComponent(Tag, ...)`, which calls the
// value as a function. A string tag is not callable, so dynamic elements go
// through an intrinsic registry instead.
const PAPER_TAGS: Record<string, (p: any) => JSX.Element> = {
  div: (p) => <div {...p} />,
  section: (p) => <section {...p} />,
  article: (p) => <article {...p} />,
  aside: (p) => <aside {...p} />,
  header: (p) => <header {...p} />,
  footer: (p) => <footer {...p} />,
  main: (p) => <main {...p} />,
  form: (p) => <form {...p} />,
  figure: (p) => <figure {...p} />,
};

  // Dynamic element: a plain string is not callable in Solid, so resolve it
  // through the intrinsic registry (see above).
  const Tag = PAPER_TAGS[(known.component as string) ?? "section"] ?? PAPER_TAGS["section"];

  const merged = { ...styleObj, ...(known.style as Record<string, string | number | undefined> | undefined) };

  return (
    <Tag
      id={known.id}
      className={cn("bg-fin-surface", shadowClass, known.className)}
      style={merged}
      data-testid={testId}
      onClick={known.onClick}
      {...rest}
    >
      {known.children}
    </Tag>
  );
}
