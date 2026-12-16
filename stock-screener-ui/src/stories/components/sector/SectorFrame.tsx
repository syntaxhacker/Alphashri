import type { JSX } from "solid-js";
import { Box, Stack, Text, UIProvider } from "@/ui";
import { SectionHeader } from "@/components/common/SectionHeader";

/** Real sector-page widths: tables/boards run full width at desktop. */
export const SECTOR_FULL_WIDTH = 1600;
export const SECTOR_PANEL_WIDTH = 1180;
export const SECTOR_SPECIMEN_WIDTH = 880;
export const SECTOR_NARROW_WIDTH = 390;

/**
 * Bounded sector frame for stories. `width` is a deliberate specimen size —
 * 1600 for page surfaces, the panel's real rail width for side panels, less
 * only for a primitive whose home is narrow — capped at the canvas.
 */
export function SectorFrame(props: {
  width?: number;
  testId?: string;
  children: JSX.Element;
}): JSX.Element {
  return (
    <UIProvider>
      <Box
        data-testid={props.testId}
        style={{
          width: `min(${props.width ?? SECTOR_FULL_WIDTH}px, 100%)`,
          "max-width": "100%",
          "min-width": 0,
          margin: "0 auto",
          "overflow-x": "auto",
        }}
      >
        <Stack gap="md">{props.children}</Stack>
      </Box>
    </UIProvider>
  );
}

/** Visible grouping head: the real SectionHeader plus the frozen-snapshot detail. */
export function SectorSection(props: {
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

/** Deliberate narrow viewport specimen (390px) inside the full-width frame. */
export function NarrowSpecimen(props: { testId?: string; children: JSX.Element }): JSX.Element {
  return (
    <Box
      data-testid={props.testId}
      style={{
        width: `${SECTOR_NARROW_WIDTH}px`,
        "max-width": "100%",
        "min-width": 0,
        "overflow-x": "auto",
      }}
    >
      {props.children}
    </Box>
  );
}
