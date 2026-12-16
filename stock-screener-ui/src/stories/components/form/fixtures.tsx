import type { JSX } from "solid-js";
import { Divider, Paper, Stack, Text } from "@/ui";

/**
 * Gallery frame shared by the form catalog: a centred 960px column at the
 * xl token gap, with labelled Paper sections at lg padding — the standard
 * the inputs catalog sets. Theme variables only.
 */
export function Page(props: { children: JSX.Element }) {
  return (
    <Stack gap="xl" style={{ width: "100%", "max-width": "960px", margin: "0 auto" }}>
      {props.children}
    </Stack>
  );
}

export function Section(props: { title: string; note?: string; children: JSX.Element }) {
  return (
    <Paper
      component="section"
      p="lg"
      radius="md"
      style={{ border: "1px solid var(--color-fin-border)", width: "100%", "box-sizing": "border-box" }}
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
