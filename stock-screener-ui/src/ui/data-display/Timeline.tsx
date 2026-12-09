import { createContext, createMemo, Show, splitProps, useContext } from "solid-js";
import { cn } from "../cn";
import type { UITimelineProps, UITimelineItemProps } from "../types";

type TimelineContextValue = {
  bulletSize: () => number | string | undefined;
  color: () => string | undefined;
  lineWidth: () => number | undefined;
  align: () => string | undefined;
  itemCount: () => number;
};

const timelineDefaults: TimelineContextValue = {
  bulletSize: () => undefined,
  color: () => undefined,
  lineWidth: () => undefined,
  align: () => undefined,
  itemCount: () => 0,
};
const TimelineContext = createContext<TimelineContextValue>(timelineDefaults);

function useTimelineContext() {
  return useContext(TimelineContext);
}

/**
 * Tailwind only emits classes it can find as complete strings in source. The
 * old `bg-${tone()}` interpolation produced a class that never existed in the
 * stylesheet, so every bullet silently fell back to no fill. Map the tone to
 * literal class names instead.
 */
const TONE_BG: Record<string, string> = {
  "fin-primary": "bg-fin-primary",
  "fin-positive": "bg-fin-positive",
  "fin-negative": "bg-fin-negative",
  "fin-warning": "bg-fin-warning",
  "fin-info": "bg-fin-info",
  "fin-text-muted": "bg-fin-text-muted",
};
const TONE_TEXT: Record<string, string> = {
  "fin-primary": "text-fin-primary",
  "fin-positive": "text-fin-positive",
  "fin-negative": "text-fin-negative",
  "fin-warning": "text-fin-warning",
  "fin-info": "text-fin-info",
  "fin-text-muted": "text-fin-text-muted",
};
const TONE_BORDER: Record<string, string> = {
  "fin-primary": "border-fin-primary",
  "fin-positive": "border-fin-positive",
  "fin-negative": "border-fin-negative",
  "fin-warning": "border-fin-warning",
  "fin-info": "border-fin-info",
  "fin-text-muted": "border-fin-text-muted",
};
const LINE_VARIANT: Record<string, string> = {
  solid: "",
  dashed: "border-l-dashed",
  dotted: "border-l-dotted",
};

function toneColor(c?: string): string {
  switch (c) {
    case "success": return "fin-positive";
    case "error":
    case "danger": return "fin-negative";
    case "warning": return "fin-warning";
    case "info": return "fin-info";
    case "secondary": return "fin-text-muted";
    default: return "fin-primary";
  }
}

export function Timeline(props: UITimelineProps) {
  const [known, rest] = splitProps(props, [
    "active",
    "bulletSize",
    "color",
    "align",
    "lineWidth",
    "reverseActive",
    "children",
    "className",
    "style",
    "id",
    "data-testid",
  ]);

  const itemCount = createMemo(() => {
    const c = known.children;
    return Array.isArray(c) ? c.length : c ? 1 : 0;
  });

  const ctx: TimelineContextValue = {
    bulletSize: () => known.bulletSize,
    color: () => known.color,
    lineWidth: () => known.lineWidth,
    align: () => known.align,
    itemCount,
  };

  const cls = cn(
    "ui-timeline",
    "relative flex flex-col",
    // The last item must not draw a rail into nothing.
    "[&>li:last-child_.ui-timeline-line]:hidden",
    known.align === "right" ? "items-end" : "items-start",
    known.className,
  );

  return (
    <TimelineContext.Provider value={ctx}>
      <ol
        id={known.id}
        className={cls}
        style={known.style as Record<string, string | undefined>}
        data-testid={known["data-testid"]}
        {...(rest as Record<string, unknown>)}
      >
        {known.children}
      </ol>
    </TimelineContext.Provider>
  );
}

export function TimelineItem(props: UITimelineItemProps) {
  const [known, rest] = splitProps(props, [
    "title",
    "bullet",
    "color",
    "lineVariant",
    "active",
    "children",
    "className",
    "style",
    "id",
    "data-testid",
  ]);
  const ctx = useTimelineContext();

  const bs = createMemo(() => ctx.bulletSize() ?? 20);
  const lineW = createMemo(() => ctx.lineWidth() ?? 2);
  const tone = createMemo(() => toneColor((known.color as string) ?? (ctx.color() as string)));
  const isRight = createMemo(() => ctx.align() === "right");
  const size = createMemo(() => (typeof bs() === "number" ? `${bs()}px` : String(bs() ?? "16px")));
  const dashed = createMemo(() => known.lineVariant === "dashed" || known.lineVariant === "dotted");

  const bulletCls = createMemo(() =>
    cn(
      "ui-timeline-bullet",
      "flex shrink-0 items-center justify-center rounded-full font-mono text-ui-micro",
      known.bullet
        ? cn("bg-fin-surface border-2", TONE_BORDER[tone()], TONE_TEXT[tone()])
        : cn(TONE_BG[tone()], "text-fin-bg"),
    ),
  );
  const lineCls = createMemo(() =>
    cn(
      "ui-timeline-line",
      "shrink-0 mt-1",
      dashed() ? cn("border-l bg-transparent", LINE_VARIANT[known.lineVariant ?? "solid"]) : "bg-fin-border",
    ),
  );
  const itemCls = createMemo(() =>
    cn(
      "ui-timeline-item",
      "flex gap-2.5 relative min-h-[40px]",
      isRight() ? "flex-row-reverse text-right" : "flex-row text-left",
      known.className,
    ),
  );

  return (
    <li
      id={known.id}
      className={itemCls()}
      data-active={known.active ? "true" : undefined}
      style={known.style as Record<string, string | undefined>}
      data-testid={known["data-testid"]}
      {...(rest as Record<string, unknown>)}
    >
      <div className="flex flex-col items-center" style={{ width: size() }}>
        <div className={bulletCls()} style={{ width: size(), height: size() }}>
          {known.bullet}
        </div>
        <div
          className={lineCls()}
          style={{
            width: dashed() ? "0px" : `${lineW()}px`,
            "border-left-width": dashed() ? `${lineW()}px` : undefined,
          }}
        />
      </div>
      <div className="flex-1 flex flex-col min-w-0">
        <Show when={known.title}>
          <h3 className="ui-timeline-title font-semibold text-ui-micro tracking-[0.02em] text-fin-text mb-0.5">
            {known.title}
          </h3>
        </Show>
        <div className="ui-timeline-body text-ui-micro leading-[1.35] text-fin-text-muted">{known.children}</div>
      </div>
    </li>
  );
}

Timeline.Item = TimelineItem;
