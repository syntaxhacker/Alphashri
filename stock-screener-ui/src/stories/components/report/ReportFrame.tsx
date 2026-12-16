import type { JSX } from "solid-js";
import { Box, Stack, Text, UIProvider } from "@/ui";
import { SectionHeader } from "@/components/common/SectionHeader";

/** Real desk widths: the Index Report page runs edge-to-edge at desktop. */
export const DESK_WIDTH = 1600;
export const PANEL_WIDTH = 1180;
export const SPECIMEN_WIDTH = 880;

/**
 * Bounded desk frame for report stories. `width` is a deliberate specimen
 * size (1600 for desk surfaces, less only for a primitive whose real home is
 * narrow); the frame never exceeds the canvas.
 */
export function DeskFrame(props: {
  width?: number;
  testId?: string;
  children: JSX.Element;
}): JSX.Element {
  return (
    <UIProvider>
      <Box
        data-testid={props.testId}
        style={{
          width: `min(${props.width ?? DESK_WIDTH}px, 100%)`,
          "max-width": "100%",
          "min-width": 0,
          margin: "0 auto",
        }}
      >
        <Stack gap="md">{props.children}</Stack>
      </Box>
    </UIProvider>
  );
}

/** Visible grouping head: the real SectionHeader plus the frozen-frame detail. */
export function DeskSection(props: {
  title: string;
  detail?: string;
  badge?: string | number;
  testId?: string;
  children: JSX.Element;
}): JSX.Element {
  return (
    <Stack gap="sm">
      <Box className="flex flex-wrap items-baseline gap-x-3 gap-y-1" data-testid={props.testId}>
        <SectionHeader title={props.title} badge={props.badge} />
        {props.detail ? (
          <Text size="xs" c="dimmed">
            {props.detail}
          </Text>
        ) : null}
      </Box>
      {props.children}
    </Stack>
  );
}

/** Bounded stage for panels that fill their flex parent (charts, tables). */
export function DeskStage(props: {
  height: number;
  testId?: string;
  children: JSX.Element;
}): JSX.Element {
  return (
    <Box
      data-testid={props.testId}
      style={{
        display: "flex",
        "flex-direction": "column",
        height: `${props.height}px`,
        "min-height": 0,
        "min-width": 0,
        "max-width": "100%",
        overflow: "hidden",
      }}
    >
      {props.children}
    </Box>
  );
}
