import { createMemo, For, Show } from "solid-js";
import { Box, Text, typeSize } from "@/ui";
import type { PatternHitDTO, PatternKeyPoint } from "@/types/chartPatterns";

function meaningOf(patternId: string, label: string): string {
  if (label === "LS") return "Left shoulder";
  if (label === "RS") return "Right shoulder";
  if (label === "H") return patternId === "cup_handle" ? "Handle" : "Head";
  if (label === "C") return "Cup low";
  if (label === "R1" || label === "R2") return "Rim";
  if (/^N\d+$/.test(label)) return "Neckline";
  if (/^B\d+$/.test(label)) return "Bottom";
  if (/^T\d+$/.test(label)) return "Top";
  if (/^H\d+$/.test(label)) return "Swing high";
  if (/^L\d+$/.test(label)) return "Swing low";
  return "Key point";
}

function keyPointMeanings(
  patternId: string,
  points: PatternKeyPoint[],
): Array<{ label: string; meaning: string }> {
  const labels = Array.from(new Set(points.map((p) => p.label).filter(Boolean)));
  return labels.map((label) => ({ label, meaning: meaningOf(patternId, label) }));
}

export function KeyPointLegend(props: { hit: PatternHitDTO }) {
  const meanings = createMemo(() =>
    keyPointMeanings(props.hit.pattern_id, props.hit.key_points ?? []),
  );
  return (
    <Show when={meanings().length > 0}>
      <Box
        data-testid="patterns-key-point-legend"
        className="flex flex-col gap-2 border-t border-fin-border px-4 py-3"
      >
        <Text
          size="xs"
          c="dimmed"
          fw={700}
          style={{ "font-size": `${typeSize("micro")}px`, "text-transform": "uppercase", "letter-spacing": "0.4px" }}
        >
          Key points
        </Text>
        <Box
          className="grid grid-cols-[minmax(0,1fr)_minmax(0,1fr)] gap-x-4 gap-y-2"
          data-testid="patterns-key-point-grid"
        >
          <For each={meanings()}>
            {(item, i) => (
              <Box className="flex min-w-0 items-baseline gap-2" data-testid="patterns-key-point-item">
                <Text
                  size="xs"
                  c="dimmed"
                  fw={600}
                  className="w-8 shrink-0 text-ui-micro"
                  data-testid={`patterns-key-point-key-${i()}`}
                >
                  {item.label}
                </Text>
                <Text size="xs" c="dimmed" className="min-w-0 text-ui-micro">
                  {" "}
                  {item.meaning}
                </Text>
              </Box>
            )}
          </For>
        </Box>
      </Box>
    </Show>
  );
}
