import type { JSX } from "solid-js";
import { Box, Stack, Text, UIProvider } from "@/ui";
import * as palette from "@/ui/palette";

/** Dark provider frame at a deliberate specimen width (replay-fixtures precedent). */
export function Frame(props: { width?: number; height?: number; children: JSX.Element }): JSX.Element {
  return (
    <UIProvider forceColorScheme="dark">
      <Box
        style={{
          width: `${props.width ?? 880}px`,
          "max-width": "100%",
          "min-width": 0,
          ...(props.height != null ? { height: `${props.height}px`, "min-height": 0 } : {}),
          "overflow-x": "auto",
        }}
      >
        {props.children}
      </Box>
    </UIProvider>
  );
}

/**
 * Visible labelled section painted into the canvas. (StoryFrame's DemoPanel /
 * Specimen no longer paint their title/label, so a story that only passes
 * those props renders unlabelled — sections here always paint.)
 */
export function Section(props: {
  label: string;
  note?: string;
  width?: number;
  children: JSX.Element;
}): JSX.Element {
  return (
    <Box
      style={{
        width: props.width != null ? `min(${props.width}px, 100%)` : "100%",
        "max-width": "100%",
        "min-width": 0,
        border: "1px solid var(--color-fin-border)",
        "border-radius": "4px",
        background: "var(--color-fin-surface)",
        padding: "12px",
        "box-sizing": "border-box",
        "overflow-x": "auto",
      }}
    >
      <Stack gap="sm">
        <Stack gap="xs">
          <Text size="xs" fw={700} tt="uppercase" c="primary">{props.label}</Text>
          {props.note ? (
            <Text size="xs" c="dimmed" style={{ "line-height": 1.5 }}>{props.note}</Text>
          ) : null}
        </Stack>
        {props.children}
      </Stack>
    </Box>
  );
}

/**
 * Local image fixture: a data URI keeps the story offline. Palette tokens are
 * encoded into the SVG so the guard never sees a literal colour outside palette.ts.
 */
export const AVATAR_IMAGE = `data:image/svg+xml,${encodeURIComponent(
  `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 40 40"><rect width="40" height="40" fill="${palette.SURFACE_ALT}"/><circle cx="20" cy="15" r="7" fill="${palette.PRIMARY}"/><path d="M6 40a14 14 0 0 1 28 0" fill="${palette.PRIMARY}"/></svg>`,
)}`;

export interface StoryUser {
  name: string;
  sub: string;
  badge: string;
  badgeColor: "success" | "warning" | "info";
  photo: boolean;
}

/** Realistic workspace member rows used in the usage sections. */
export const STORY_USERS: StoryUser[] = [
  { name: "Ada Lovelace", sub: "Paper trading · session pinned", badge: "online", badgeColor: "success", photo: true },
  { name: "Grace Hopper", sub: "Initials shown without a photo", badge: "idle", badgeColor: "warning", photo: false },
  { name: "Margaret Hamilton", sub: "Admin · last seen 09:41 IST", badge: "away", badgeColor: "info", photo: false },
];
