import type { JSX } from "solid-js";
import { Text, Badge, type UISize, type UIFontWeight } from "@/ui";
import { getPnLTextColor } from "../../utils/ui-helpers";

interface PnlTextProps {
  value: number;
  children?: JSX.Element;
  size?: UISize;
  fw?: UIFontWeight;
  span?: boolean;
  ml?: number | string;
  fs?: string;
  mono?: boolean;
  className?: string;
  "data-testid"?: string;
}

export function PnlText(props: PnlTextProps) {
  const className = () =>
    [props.mono === false ? "" : "font-mono tabular-nums", props.className ?? ""].filter(Boolean).join(" ");
  const tone = () => getPnLTextColor(props.value, { neutralZero: true });
  return (
    <Text
      c={tone() === "neutral" ? "default" : tone()}
      fw={props.fw ?? 600}
      size={props.size}
      span={props.span}
      ml={props.ml}
      fs={props.fs}
      className={className()}
      style={{ "font-variant-numeric": "tabular-nums" }}
      data-testid={props["data-testid"]}
      data-pnl-tone={tone()}
    >
      {props.children ?? (props.value >= 0 ? `+${props.value}` : `${props.value}`)}
    </Text>
  );
}

interface PnlBadgeProps {
  value: number;
  children?: string;
  size?: UISize;
  "data-testid"?: string;
}

export function PnlBadge(props: PnlBadgeProps) {
  return (
    <Badge
      color={getPnLTextColor(props.value, { neutralZero: true })}
      variant="filled"
      size={props.size}
      data-testid={props["data-testid"]}
    >
      {props.children ?? (props.value >= 0 ? `+${props.value}` : `${props.value}`)}
    </Badge>
  );
}
