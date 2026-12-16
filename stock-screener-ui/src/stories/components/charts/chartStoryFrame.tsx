import type { JSX } from "solid-js";
import { Box, Text, UIProvider } from "@/ui";

/** Full Market-tab width the Vis renderers fill in the app. */
export const CHART_FRAME_WIDTH = 1200;

/** Bounded stage height for flex-1 Vis canvases (see ChartStage). */
export const CHART_STAGE_HEIGHT = 600;

export const jsonResponse = (body: unknown, status = 200): Response =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

/**
 * Dark specimen frame sized to real usage: full-width (1200px) for the
 * Market Vis panels and tables, narrower only where the app itself mounts
 * the component narrow (filter rail, dialogs). The caption line is story
 * chrome — the components under review carry their own internal titles.
 */
export function ChartStoryFrame(props: {
  width?: number;
  title?: string;
  detail?: string;
  children: JSX.Element;
}): JSX.Element {
  return (
    <UIProvider forceColorScheme="dark">
      <Box
        style={{
          width: `${props.width ?? CHART_FRAME_WIDTH}px`,
          "max-width": "100%",
          "min-width": 0,
          margin: "0 auto",
        }}
      >
        {props.title ? (
          <Box style={{ display: "flex", "align-items": "baseline", gap: "8px", "margin-bottom": "8px" }}>
            <Text size="xs" fw={700} c="secondary">
              {props.title}
            </Text>
            {props.detail ? (
              <Text size="xs" c="dimmed">
                {props.detail}
              </Text>
            ) : null}
          </Box>
        ) : null}
        {props.children}
      </Box>
    </UIProvider>
  );
}

/**
 * Scope a fetch stub to one URL fragment; every other request delegates to
 * the real fetch. Returns a restore function for Solid's onCleanup. The
 * respond callback returns undefined to delegate a matched URL as well.
 */
export function stubFetchPath(
  fragment: string,
  respond: (url: string, init?: RequestInit) => Response | Promise<Response> | undefined,
): () => void {
  const original = window.fetch;
  const stub: typeof fetch = (input, init) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    if (!url.includes(fragment)) return original(input, init);
    const result = respond(url, init);
    return result === undefined ? original(input, init) : Promise.resolve(result);
  };
  window.fetch = stub;
  return () => {
    window.fetch = original;
  };
}
