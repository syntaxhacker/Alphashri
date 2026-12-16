import type { JSX } from "solid-js";
import { Divider, Paper, SimpleGrid, Stack, Text } from "@/ui";

/**
 * Shared gallery frame for the inputs catalog — the layout standard every
 * design-system story in this repo follows: a centred 960px canvas, grouped
 * labelled Paper sections at token padding/spacing, and two-column specimen
 * grids so no row of controls is cramped into a sample wall.
 */
export function Specimen(props: {
  title: string;
  note?: string;
  children: JSX.Element;
  width?: number | string;
}) {
  return (
    <Paper
      component="section"
      p="lg"
      radius="md"
      maw={props.width ?? 960}
      style={{ width: "100%", border: "1px solid var(--color-fin-border)" }}
    >
      <Stack gap="lg">
        <Stack gap="xs">
          <Text size="xs" fw={700} tt="uppercase" c="dimmed">{props.title}</Text>
          {props.note ? <Text size="xs" c="dimmed">{props.note}</Text> : null}
          <Divider />
        </Stack>
        {props.children}
      </Stack>
    </Paper>
  );
}

/** Consistent outer rhythm: centred 960px column at the xl token gap. */
export function SpecimenCanvas(props: { children: JSX.Element }) {
  return (
    <Stack gap="xl" style={{ width: "100%", "max-width": "960px", margin: "0 auto" }}>
      {props.children}
    </Stack>
  );
}

/** Equal, min-width-safe cells for a row of related controls. */
export function SpecimenGrid(props: { children: JSX.Element; cols?: number }) {
  return (
    <SimpleGrid cols={props.cols ?? 2} spacing="lg" style={{ width: "100%" }}>
      {props.children}
    </SimpleGrid>
  );
}
