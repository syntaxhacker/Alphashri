// ReplayControls — presentational playback control strip (play/pause, speed, scrub slider,
// clock/trade summary + loading/error chips). Strategy-specific parameter controls are
// injected via `children` so this core component stays strategy-agnostic.
import { For, type JSX } from "solid-js";
import { Badge, Button, Select, Slider, Text, Stack, Box } from "@/ui";
import { IconPlayerPause, IconPlayerPlay } from "@/components/common/Icons";
import { fmtClock } from "../format";
export const SPEEDS = [1, 5, 15, 60, 300];

export interface ReplayControlsProps {
  playing: boolean;
  loading: boolean;
  disabled: boolean;
  speed: number;
  t0: number;
  tEnd: number;
  clock: number;
  closedCount: number;
  revealedCount: number;
  net: number;
  error?: string;
  onPlayToggle: () => void;
  onSpeedChange: (speed: number) => void;
  onJump: (t: number) => void;
  /** strategy-specific parameter controls rendered after Speed */
  children?: JSX.Element;
}

export default function ReplayControls(props: ReplayControlsProps) {
  return (
    <Stack data-testid="replay-controls-strip" direction="row" gap="sm" mb="sm" align="center" wrap="wrap">
      <Button
        size="sm"
        variant="filled"
        onClick={props.onPlayToggle}
        disabled={props.disabled}
        data-testid="replay-strip-play-toggle"
        leftSection={props.playing ? <IconPlayerPause size={14} /> : <IconPlayerPlay size={14} />}
      >
        {props.playing ? "Pause" : "Play"}
      </Button>
      <Select
        size="sm"
        w={110}
        value={String(props.speed)}
        onChange={(v) => props.onSpeedChange(Number(v ?? ""))}
        label="Speed"
        data-testid="replay-speed-select"
      >
        <For each={SPEEDS}>{(s) => (
          <option value={s}>
            {s}x
          </option>
        )}</For>
      </Select>
      {props.children}
      <Box flex="1" miw={200} px="sm">
        <Slider
          value={Math.round(props.clock)}
          onChange={props.onJump}
          min={props.t0}
          max={props.tEnd}
          step={1}
          hideHeader
          label="Replay position"
          testId="replay-strip-scrub"
        />
      </Box>
      <Text data-testid="replay-strip-clock" size="xs" c="dimmed" className="font-mono tabular-nums">
        {props.clock > 0 ? fmtClock(props.clock) : "--:--:--"} · {props.closedCount}/{props.revealedCount} closed · net {props.net > 0 ? "+" : ""}{props.net.toFixed(1)}
      </Text>
      {props.loading && <Badge data-testid="replay-strip-loading" size="sm" variant="light" color="info">Loading…</Badge>}
      {props.error && <Badge data-testid="replay-strip-error" size="sm" variant="light" color="error">{props.error}</Badge>}
    </Stack>
  );
}
