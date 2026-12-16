import type { JSX } from "solid-js";
import { Box, Divider, Paper, Stack, Text } from "@/ui";

/** Static catalogue metadata: no wall clock, no network, no generated values. */
export const FIXTURE_LABEL = "static feedback specimens · no live data";

/**
 * Gallery frame shared by the feedback catalog: a centred 960px column at
 * the xl token gap, with labelled Paper sections at lg padding so variants
 * read as grouped specimens instead of a cramped wall of cells.
 */
export function Catalog(props: { title: string; note: string; children: JSX.Element }) {
  return (
    <Stack gap="xl" style={{ width: "100%", "max-width": "960px", margin: "0 auto" }}>
      <Stack gap="xs">
        <Text size="lg" fw={700}>{props.title}</Text>
        <Text size="xs" c="dimmed">{props.note}</Text>
        <Text size="xs" c="dimmed" style={{ "font-family": "var(--font-mono)" }}>{FIXTURE_LABEL}</Text>
      </Stack>
      {props.children}
    </Stack>
  );
}

export function Section(props: { title: string; note?: string; children: JSX.Element }) {
  return (
    <Paper component="section" p="lg" radius="md" style={{ border: "1px solid var(--color-fin-border)", width: "100%" }}>
      <Stack gap="lg">
        <Stack gap="xs">
          <Text size="xs" fw={700} tt="uppercase" c="dimmed" style={{ "letter-spacing": "0.08em" }}>
            {props.title}
          </Text>
          {props.note ? <Text size="xs" c="dimmed">{props.note}</Text> : null}
          <Divider />
        </Stack>
        <Box style={{ width: "100%" }}>{props.children}</Box>
      </Stack>
    </Paper>
  );
}

/** Auto-fit cells at the md token gap; the 240px floor keeps tones readable. */
export function SpecimenGrid(props: { children: JSX.Element; min?: number }) {
  return (
    <Box
      style={{
        display: "grid",
        "grid-template-columns": `repeat(auto-fill, minmax(${props.min ?? 240}px, 1fr))`,
        gap: "16px",
        width: "100%",
      }}
    >
      {props.children}
    </Box>
  );
}

export function Specimen(props: { label: string; children: JSX.Element; fill?: boolean }) {
  return (
    <Paper p="md" radius="md" bg="var(--color-fin-surface)" style={{ "min-height": "96px", border: "1px solid var(--color-fin-border)" }}>
      <Stack gap="sm" align={props.fill ? undefined : "center"} justify="center" style={{ "min-height": "64px" }}>
        <Box
          style={{
            display: "flex",
            "align-items": "center",
            "justify-content": props.fill ? "flex-start" : "center",
            "min-height": "40px",
            // Bottom-anchored indicator pills hang below the target; reserve
            // their full height so the caption never sits under them.
            "padding-bottom": "24px",
            width: props.fill ? "100%" : undefined,
          }}
        >
          <Box style={props.fill ? { flex: 1, "min-width": 0 } : undefined}>{props.children}</Box>
        </Box>
        <Text size="xs" c="dimmed" ta={props.fill ? "left" : "center"}>{props.label}</Text>
      </Stack>
    </Paper>
  );
}
