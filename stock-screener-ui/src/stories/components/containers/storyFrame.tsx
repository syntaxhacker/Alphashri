import type { JSX } from "solid-js";
import { Box, Stack, Text, UIProvider } from "@/ui";

/** Dark provider frame at a deliberate specimen width (replay-fixtures precedent). */
export function Frame(props: { width?: number; height?: number; children: JSX.Element }): JSX.Element {
  return (
    <UIProvider forceColorScheme="dark">
      <Box
        style={{
          width: `${props.width ?? 1180}px`,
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
 * Visible labelled section painted into the canvas. StoryFrame's DemoPanel /
 * Specimen no longer paint their title/label, so sections here always paint
 * their heading + note above the specimen.
 */
export function Section(props: {
  label: string;
  note?: string;
  children: JSX.Element;
}): JSX.Element {
  return (
    <Box
      style={{
        width: "100%",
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
