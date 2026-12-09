import type { JSX } from "solid-js";
import { For, Show } from "solid-js";
import { Box, Text, typeSize } from "@/ui";
import * as palette from "@/ui/palette";

/**
 * Shared expanded-trade context grid: titled sections of label/value rows.
 * Row building (values, formatters, colours) stays with each domain; this
 * component only renders rows. The two surfaces' markups differ in metrics
 * (label width, gaps, section chrome), so each element's exact classes/styles
 * are selected by `variant` — rendered output is unchanged per site.
 */
export interface TradeDetailRow {
  label: string;
  value: string;
  color?: string;
}

export interface TradeDetailSection {
  title: string;
  rows: TradeDetailRow[];
  /** Caller-rendered trailing row (e.g. exit-reason badge), after the rows. */
  footer?: JSX.Element;
}

/** Optional id builders, so a caller can keep its historical DOM ids. */
export interface TradeDetailGridIds {
  container?: string;
  section?: (title: string) => string;
  title?: (title: string) => string;
  row?: (label: string) => string;
}

function PaperSection(props: { section: TradeDetailSection; ids?: TradeDetailGridIds }) {
  const lower = () => props.section.title.toLowerCase();
  return (
    <div
      class={`paper-trade-stats-${lower()} p-1 border-0 rounded-none bg-transparent min-w-0 w-full`}
      id={props.ids?.section?.(props.section.title)}
    >
      <Text
        className={`paper-trade-stats-${lower()}-title uppercase pb-1 mb-0.5 border-b border-fin-border`}
        id={props.ids?.title?.(props.section.title)}
        size="xs"
        fw={700}
        c="dimmed"
        style={{ "letter-spacing": "0.6px" }}
      >
        {props.section.title}
      </Text>
      <For each={props.section.rows}>
        {(item) => (
          <div
            class="paper-trade-stats-row flex items-center border-b border-fin-border py-[2.8px] gap-[2.8px]"
            id={props.ids?.row?.(item.label)}
          >
            <Text className="paper-trade-stats-label min-w-[62px] shrink-0 leading-[1.1]" size="xs" c="dimmed">
              {item.label}
            </Text>
            <Text className="paper-trade-stats-value font-mono tabular-nums leading-[1.2]" size="xs" fw={600} c={item.color}>
              {item.value}
            </Text>
          </div>
        )}
      </For>
      {props.section.footer}
    </div>
  );
}

function ReplaySection(props: { section: TradeDetailSection }) {
  return (
    <Box
      className="border border-fin-border-subtle rounded-fin"
      style={{ padding: "8px", "background-color": palette.SURFACE, "min-width": 0 }}
    >
      <Text
        size="xs"
        fw={700}
        className="border-b border-fin-border-subtle"
        style={{
          color: palette.TEXT_MUTED,
          "font-size": `${typeSize("micro")}px`,
          "letter-spacing": "0.6px",
          display: "block",
          "margin-bottom": "8px",
        }}
      >
        {props.section.title}
      </Text>
      <For each={props.section.rows}>
        {(item) => (
          <Box
            className="border-b border-fin-border-subtle"
            style={{ display: "flex", "align-items": "center", gap: "3px", padding: "1px 0" }}
          >
            <Text
              size="xs"
              style={{
                "line-height": 1.1,
                "min-width": "72px",
                "flex-shrink": 0,
                "font-size": `${typeSize("micro")}px`,
                color: palette.TEXT_MUTED,
              }}
            >
              {item.label}
            </Text>
            <Text
              size="xs"
              fw={600}
              style={{
                "line-height": 1.2,
                "font-family": "monospace",
                "font-size": `${typeSize("micro")}px`,
                color: item.color ?? palette.TEXT,
              }}
            >
              {item.value}
            </Text>
          </Box>
        )}
      </For>
      {props.section.footer}
    </Box>
  );
}

export function TradeDetailGrid(props: {
  variant: "paper" | "replay";
  sections: TradeDetailSection[];
  ids?: TradeDetailGridIds;
}) {
  return (
    <Show
      when={props.variant === "paper"}
      fallback={
        <Box
          style={{
            display: "grid",
            "grid-template-columns": "1fr",
            gap: "8px",
            width: "100%",
            "justify-content": "center",
            "max-width": "540px",
            "margin-left": "auto",
            "margin-right": "auto",
            padding: "4px 0",
          }}
        >
          <For each={props.sections}>{(section) => <ReplaySection section={section} />}</For>
        </Box>
      }
    >
      <div class="paper-trade-stats grid grid-cols-1 md:grid-cols-2 gap-1 w-full" id={props.ids?.container}>
        <For each={props.sections}>{(section) => <PaperSection section={section} ids={props.ids} />}</For>
      </div>
    </Show>
  );
}
