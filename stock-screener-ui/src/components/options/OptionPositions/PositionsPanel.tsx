import { Switch, Match, Show } from "solid-js";
import { Text, Badge, Alert, ToolbarRow } from "@/ui";
import { Box } from "@/ui";
import type { TableColumnDef } from "../../common/TanStackTable";
import { IconAlertCircle } from "@/ui/icons";
import { TanStackTable } from "../../common/TanStackTable";
import { getPnLTextColor, formatSignedPnl } from "../../../utils/ui-helpers";

interface Position {
  instrument_key: string;
  trading_symbol: string;
  option_type: string;
  strike_price: number;
  quantity: number;
  average_price: number;
  current_price?: number;
  pnl?: number;
}

interface PositionsPanelProps {
  positions: Position[];
  loading?: boolean;
  error?: string | null;
}

export function PositionsPanel(props: PositionsPanelProps) {
  const positions = () => props.positions ?? [];

  const columns: TableColumnDef<Position>[] = [
    {
      id: "symbol",
      header: "Symbol",
      accessorKey: "trading_symbol",
      meta: { align: "left" },
      cell: (ctx) => (
        <Text fw={500} size="sm">
          {ctx.row.original.trading_symbol}
        </Text>
      ),
    },
    {
      id: "type",
      header: "Type",
      accessorKey: "option_type",
      meta: { align: "center" },
      cell: (ctx) => (
        <Badge
          size="sm"
          color={ctx.row.original.option_type === "CE" ? "success" : "error"}
          variant="light"
        >
          {ctx.row.original.option_type}
        </Badge>
      ),
    },
    {
      id: "strike",
      header: "Strike",
      accessorKey: "strike_price",
      meta: { align: "right" },
      cell: (ctx) => <Text size="sm">{ctx.row.original.strike_price}</Text>,
    },
    {
      id: "qty",
      header: "Qty",
      accessorKey: "quantity",
      meta: { align: "right" },
      cell: (ctx) => <Text size="sm">{ctx.row.original.quantity}</Text>,
    },
    {
      id: "avg_price",
      header: "Avg Price",
      accessorKey: "average_price",
      meta: { align: "right" },
      cell: (ctx) => <Text size="sm">₹{ctx.row.original.average_price.toFixed(2)}</Text>,
    },
    {
      id: "ltp",
      header: "LTP",
      accessorKey: "current_price",
      meta: { align: "right" },
      cell: (ctx) => {
        const val = ctx.row.original.current_price;
        return <Text size="sm">₹{val?.toFixed(2) ?? "-"}</Text>;
      },
    },
    {
      id: "pnl",
      header: "P&L",
      accessorKey: "pnl",
      meta: { align: "right" },
      cell: (ctx) => {
        const val = ctx.row.original.pnl;
        return val !== undefined ? (
          <Text fw={600} c={getPnLTextColor(val)}>
            {formatSignedPnl(val)}
          </Text>
        ) : (
          <Text size="sm">-</Text>
        );
      },
    },
  ];

  return (
    <Box
      id="positions-panel"
      className="positions-panel flex w-full flex-col gap-2"
      data-testid="options-positions-panel"
    >
      <ToolbarRow gap={8}>
        <Text size="md" fw={600} className="positions-title">
          Option Positions
        </Text>
        <Show when={!props.loading && !props.error}>
          <Badge size="xs" variant="filled" color="info" data-testid="options-positions-count">
            {positions().length}
          </Badge>
        </Show>
      </ToolbarRow>
      <Switch>
        <Match when={props.loading}>
          <Box className="flex w-full items-center justify-center py-8">
            <Text size="sm" className="positions-loading text-fin-text-muted" data-testid="options-positions-loading">
              Loading positions...
            </Text>
          </Box>
        </Match>
        <Match when={props.error}>
          <Alert icon={<IconAlertCircle size={16} />} color="error" variant="light" className="positions-error" data-testid="options-positions-error">
            {props.error}
          </Alert>
        </Match>
        <Match when={true}>
          <Box className="positions-table-container w-full overflow-x-auto" data-testid="options-positions-table-container">
            <TanStackTable<Position>
              data={positions()}
              columns={columns}
              dataTestId="options-positions-table"
              enableSorting={false}
              dense
              stickyHeader
              fillContainer
              emptyMessage="No open positions"
              getRowTestId={(_row, index) => `options-position-row-${index}`}
            />
          </Box>
        </Match>
      </Switch>
    </Box>
  );
}
