import { createSignal, type JSX } from "solid-js";
import { Box, UIProvider } from "@/ui";

/**
 * Dark specimen bound for a dashboard pillar. The pillar root is `flex-1
 * min-h-0`, so the bound carries the height the page body would give it;
 * charts keep their 200px minimum rows inside it.
 */
export function PillarSpecimen(props: {
  width: number;
  height: number;
  children: JSX.Element;
}): JSX.Element {
  return (
    <UIProvider forceColorScheme="dark">
      <Box
        data-testid={`story-dashboard-canvas-${props.width}`}
        style={{
          width: `${props.width}px`,
          "max-width": "100%",
          "min-width": 0,
          height: `${props.height}px`,
          display: "flex",
          "flex-direction": "column",
        }}
      >
        {props.children}
      </Box>
    </UIProvider>
  );
}

/** Local expiry selection: chips move the signal, the pillar re-reads its block. */
export function useStoryExpiry(initial: string | null) {
  const [expiry, setExpiry] = createSignal<string | null>(initial);
  return { expiry, onExpiry: setExpiry };
}

export const PILLAR_WIDTH = 1180;
export const PILLAR_HEIGHT = 720;
export const FIRST_EXPIRY = "2026-11-26";
