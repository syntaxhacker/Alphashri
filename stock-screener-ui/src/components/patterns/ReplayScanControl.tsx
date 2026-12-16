import { Show, createSignal } from "solid-js";
import { Alert, Box, Button, Switch, Text, TextInput, ToolbarRow } from "@/ui";
import { usePatternsNarrow } from "./narrowLayout";

export interface ReplayScanArgs {
  asOf: string | null;
  from: string | null;
}

export interface ReplayScanControlProps {
  onReplayScan?: (args: ReplayScanArgs) => void;
  disabled?: boolean;
  /** Testid prefix namespace; defaults to the `patterns-replay-*` contract ids. */
  testIdPrefix?: string;
}

export function ReplayScanControl(props: ReplayScanControlProps) {
  const narrow = usePatternsNarrow();
  const [enabled, setEnabled] = createSignal(false);
  const [asOf, setAsOf] = createSignal("");
  const [from, setFrom] = createSignal("");
  const testIdPrefix = () => props.testIdPrefix ?? "patterns-replay";
  const disabled = () => props.disabled ?? false;

  const timestamp = (value: string): number | null => {
    if (value === "") return null;
    const ms = Date.parse(value);
    return Number.isNaN(ms) ? null : ms;
  };
  const windowError = (): string | null => {
    if (asOf() === "") return null;
    const asOfMs = timestamp(asOf());
    if (asOfMs == null) return "Choose a valid as-of date";
    if (asOfMs > Date.now()) return "As-of must not be in the future";
    const fromRaw = from();
    if (fromRaw === "") return null;
    const fromMs = timestamp(fromRaw);
    if (fromMs == null || fromMs > asOfMs) return "From must be on or before as-of";
    return null;
  };
  const canRun = () => asOf() !== "" && windowError() == null && !disabled();

  const run = (): void => {
    if (!canRun()) return;
    props.onReplayScan?.({
      asOf: asOf(),
      from: from() !== "" ? from() : null,
    });
  };

  return (
    <Box
      data-testid={`${testIdPrefix()}-control`}
      className="flex min-w-0 flex-col gap-2"
    >
      <ToolbarRow justify="space-between" gap={8} wrap={narrow()}>
        <Switch
          label="Replay scan"
          size="sm"
          checked={enabled()}
          onChange={(checked) => setEnabled(checked)}
          disabled={disabled()}
          data-testid={`${testIdPrefix()}-toggle`}
        />
        <Show when={enabled() && props.onReplayScan}>
          <Button
            size="xs"
            variant="outline"
            onClick={run}
            disabled={!canRun()}
            data-testid={`${testIdPrefix()}-run`}
          >
            Run replay
          </Button>
        </Show>
      </ToolbarRow>
      <Show when={enabled()}>
        <Box className="flex flex-col gap-2">
          <Alert color="warning" data-testid={`${testIdPrefix()}-warning`}>
            Replay scans are slower — they recompute history up to the as-of date.
          </Alert>
          <ToolbarRow gap={8} style={{ "flex-wrap": "wrap" }}>
            <Box className="flex min-w-0 flex-col gap-1">
              <Text size="xs" c="dimmed">
                As of
              </Text>
              <TextInput
                type="datetime-local"
                value={asOf()}
                onChange={(v) => setAsOf(String(v ?? ""))}
                size="sm"
                w={narrow() ? "100%" : 190}
                disabled={disabled()}
                aria-label="As of"
                data-testid={`${testIdPrefix()}-asof`}
              />
              <Show when={asOf() === ""}>
                <Text size="xs" c="dimmed" data-testid={`${testIdPrefix()}-asof-hint`}>
                  Choose an as-of date
                </Text>
              </Show>
            </Box>
            <Box className="flex min-w-0 flex-col gap-1">
              <Text size="xs" c="dimmed">
                From
              </Text>
              <TextInput
                type="datetime-local"
                value={from()}
                onChange={(v) => setFrom(String(v ?? ""))}
                size="sm"
                w={narrow() ? "100%" : 190}
                disabled={disabled()}
                aria-label="From"
                data-testid={`${testIdPrefix()}-from`}
              />
            </Box>
            <Show when={windowError()}>
              {(error) => (
                <Text
                  size="xs"
                  c="dimmed"
                  data-testid={`${testIdPrefix()}-window-hint`}
                  className="text-ui-micro"
                >
                  {error()}
                </Text>
              )}
            </Show>
          </ToolbarRow>
        </Box>
      </Show>
    </Box>
  );
}
