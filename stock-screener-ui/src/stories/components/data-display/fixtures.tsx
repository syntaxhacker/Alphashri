import type { JSX } from "solid-js";
import { Box, Divider, Group, Paper, Stack, Text } from "@/ui";

/**
 * Gallery frame shared by the data-display catalog: a centred 960px column
 * at the xl token gap, with labelled Paper sections at lg padding — the
 * standard the inputs catalog sets. Theme variables only.
 */
export function Page(props: { children: JSX.Element }) {
  return (
    <Stack gap="xl" style={{ width: "100%", "max-width": "960px", margin: "0 auto", "box-sizing": "border-box" }}>
      {props.children}
    </Stack>
  );
}

export function Specimen(props: {
  title: string;
  code?: string;
  note?: string;
  children: JSX.Element;
}) {
  return (
    <Paper
      component="section"
      p="lg"
      radius="md"
      style={{
        border: "1px solid var(--color-fin-border)",
        background: "var(--color-fin-surface)",
        width: "100%",
        "min-width": 0,
        "box-sizing": "border-box",
      }}
    >
      <Stack gap="lg">
        <Stack gap="xs">
          <Text size="xs" fw={700} tt="uppercase" c="dimmed">{props.title}</Text>
          {props.code ? (
            <Text size="xs" c="dimmed" className="font-mono">{props.code}</Text>
          ) : null}
          {props.note ? (
            <Text size="xs" c="dimmed" style={{ "line-height": 1.5 }}>{props.note}</Text>
          ) : null}
          <Divider />
        </Stack>
        <Box style={{ "min-width": 0, width: "100%" }}>{props.children}</Box>
      </Stack>
    </Paper>
  );
}

/** Single column in a narrow preview, multiple columns on a wide canvas. */
export function SpecimenGrid(props: { children: JSX.Element; min?: number }) {
  return (
    <Box
      style={{
        display: "grid",
        gap: "16px",
        "grid-template-columns": `repeat(auto-fit, minmax(${props.min ?? 320}px, 1fr))`,
        "align-items": "start",
        width: "100%",
      }}
    >
      {props.children}
    </Box>
  );
}

export function Readout(props: { children: JSX.Element }) {
  return (
    <Box
      style={{
        padding: "8px 12px",
        border: "1px solid var(--color-fin-border)",
        "border-radius": "6px",
        background: "var(--color-fin-surface-alt)",
        "min-width": 0,
      }}
    >
      <Text size="xs" c="dimmed" className="font-mono" style={{ "line-height": 1.5 }}>
        {props.children}
      </Text>
    </Box>
  );
}

export function SampleRow(props: { label: string; value: string; tone?: string }) {
  return (
    <Group
      gap="sm"
      align="center"
      justify="space-between"
      style={{
        padding: "8px 12px",
        border: "1px solid var(--color-fin-border)",
        "border-radius": "6px",
        background: "var(--color-fin-surface-alt)",
        "min-width": 0,
      }}
    >
      <Text size="xs" fw={600} style={{ color: "var(--color-fin-text)" }}>{props.label}</Text>
      <Text size="xs" className="font-mono" style={{ color: props.tone ?? "var(--color-fin-text-muted)" }}>
        {props.value}
      </Text>
    </Group>
  );
}
