import { Show } from "solid-js";
import { SectorIcon } from "@/components/search/SectorIcon";
import { IndexIcon } from "@/components/search/IndexIcon";
import type { SpotlightItem } from "./spotlightTypes";

export interface SectorIndexIconProps {
  kind: SpotlightItem["kind"] | "sector" | "index" | "theme";
  sector?: string | null;
  indexId?: string | null;
  title?: string | null;
  size?: number;
  class?: string;
}

// Stock/page/action rows render their own icon elsewhere, so they (and any
// unknown kind) render nothing here. Theme has no icon this wave and keeps
// the ResultRow kind-initial glyph ("T").
export function SectorIndexIcon(props: SectorIndexIconProps) {
  const themeStyle = () =>
    props.size != null ? { width: `${props.size}px`, height: `${props.size}px` } : undefined;

  return (
    <>
      <Show when={props.kind === "sector"}>
        <SectorIcon sector={props.sector} size={props.size} class={props.class} />
      </Show>
      <Show when={props.kind === "index"}>
        <IndexIcon
          indexId={props.indexId}
          title={props.title}
          size={props.size}
          class={props.class}
        />
      </Show>
      <Show when={props.kind === "theme"}>
        <span
          data-testid="sector-index-icon-theme"
          aria-hidden="true"
          style={themeStyle()}
          class={`inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-fin border border-fin-border bg-fin-surface-alt text-ui-micro font-semibold text-fin-text-muted${props.class ? ` ${props.class}` : ""}`}
        >
          T
        </span>
      </Show>
    </>
  );
}

export default SectorIndexIcon;
