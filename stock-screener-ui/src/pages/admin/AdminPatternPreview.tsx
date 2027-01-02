import { Show, createEffect, createSignal, onCleanup, type JSX } from "solid-js";
import { API_BASE } from "@/api/config";
import { apiErrorFromResponse } from "../../api/apiError";
import { useAuth } from "../../components/auth/AuthProvider";
import { Alert, Box, Button, Text, ToolbarRow } from "@/ui";
import { TanStackTable, type TableColumnDef } from "../../components/common/TanStackTable";

export interface AdminPatternPreviewHit {
  kind?: string | null;
  grade?: string | null;
  symbol?: string | null;
  tf?: string | null;
  t_breakout?: string | null;
  neckline?: number | null;
  depth?: number | null;
  depth_atr?: number | null;
  note?: string | null;
  [key: string]: unknown;
}

export interface AdminPatternPreviewResponse {
  count: number;
  hits: AdminPatternPreviewHit[];
  params_used: Record<string, unknown>;
  source: string;
}

export interface AdminPatternPreviewProps {
  symbol: string;
  timeframe: string;
  patternKey: string;
  overrides?: Record<string, unknown>;
}

const MONO = "font-mono tabular-nums";
const PREVIEW_PATH = "/api/admin/pattern-params/preview";

/** UTC/ISO -> IST, explicit zone, always suffixed with " IST". */
const IST = new Intl.DateTimeFormat("en-IN", {
  timeZone: "Asia/Kolkata",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
  second: "2-digit",
  hour12: false,
});

function formatIst(ts: string | null | undefined): string {
  if (!ts) return "—";
  const d = new Date(ts);
  if (Number.isNaN(d.getTime())) return "—";
  return `${IST.format(d)} IST`;
}

function fmtNum(v: unknown): string {
  const n = typeof v === "number" ? v : Number(v);
  return Number.isFinite(n) ? n.toFixed(2) : "—";
}

function cell(align: "left" | "right" | "center", children: JSX.Element) {
  const justify =
    align === "right" ? "justify-end" : align === "center" ? "justify-center" : "justify-start";
  return <Box className={`flex items-center gap-1 ${justify}`}>{children}</Box>;
}

const COLUMNS: TableColumnDef<AdminPatternPreviewHit>[] = [
  {
    id: "kind",
    header: () => cell("left", "Kind"),
    accessorKey: "kind",
    meta: { align: "left" },
    cell: ({ row }) => cell("left", <Text size="xs">{String(row.original.kind ?? "—")}</Text>),
  },
  {
    id: "grade",
    header: () => cell("center", "Grade"),
    accessorKey: "grade",
    meta: { align: "center" },
    cell: ({ row }) => cell("center", <Text size="xs">{String(row.original.grade ?? "—")}</Text>),
  },
  {
    id: "symbol",
    header: () => cell("left", "Symbol"),
    accessorKey: "symbol",
    meta: { align: "left" },
    cell: ({ row }) => cell("left", <Text size="xs">{String(row.original.symbol ?? "—")}</Text>),
  },
  {
    id: "tf",
    header: () => cell("center", "TF"),
    accessorKey: "tf",
    meta: { align: "center" },
    cell: ({ row }) => cell("center", <Text size="xs">{String(row.original.tf ?? "—")}</Text>),
  },
  {
    id: "t_breakout",
    header: () => cell("right", "Breakout (IST)"),
    accessorFn: (h) => formatIst(h.t_breakout),
    meta: { align: "right" },
    cell: ({ row }) => (
      cell("right", (
        <Box className={MONO}>
          <Text size="xs">{formatIst(row.original.t_breakout)}</Text>
        </Box>
      ))
    ),
  },
  {
    id: "neckline",
    header: () => cell("right", "Neckline"),
    accessorKey: "neckline",
    meta: { align: "right" },
    cell: ({ row }) => (
      cell("right", (
        <Box className={MONO}>
          <Text size="xs">{fmtNum(row.original.neckline)}</Text>
        </Box>
      ))
    ),
  },
  {
    id: "depth",
    header: () => cell("right", "Depth"),
    accessorKey: "depth",
    meta: { align: "right" },
    cell: ({ row }) => (
      cell("right", (
        <Box className={MONO}>
          <Text size="xs">{fmtNum(row.original.depth)}</Text>
        </Box>
      ))
    ),
  },
  {
    id: "depth_atr",
    header: () => cell("right", "Depth ATR"),
    accessorKey: "depth_atr",
    meta: { align: "right" },
    cell: ({ row }) => (
      cell("right", (
        <Box className={MONO}>
          <Text size="xs">{fmtNum(row.original.depth_atr)}</Text>
        </Box>
      ))
    ),
  },
  {
    id: "note",
    header: () => cell("left", "Note"),
    accessorKey: "note",
    meta: { align: "left" },
    cell: ({ row }) => cell("left", <Text size="xs">{String(row.original.note ?? "—")}</Text>),
  },
];

export function AdminPatternPreview(props: AdminPatternPreviewProps) {
  const { fetchWithAuth } = useAuth();
  const [loading, setLoading] = createSignal(false);
  const [error, setError] = createSignal<string | null>(null);
  const [count, setCount] = createSignal(0);
  const [source, setSource] = createSignal("—");
  const [paramsUsed, setParamsUsed] = createSignal<Record<string, unknown>>({});
  const [hits, setHits] = createSignal<AdminPatternPreviewHit[]>([]);
  const [abortCtrl, setAbortCtrl] = createSignal<AbortController | null>(null);
  let mounted = true;
  let requestGeneration = 0;

  onCleanup(() => {
    mounted = false;
    requestGeneration += 1;
    abortCtrl()?.abort();
  });

  const previewInputKey = () => JSON.stringify([
    props.symbol,
    props.timeframe,
    props.patternKey,
    props.overrides,
  ]);
  let previousInputKey = previewInputKey();
  createEffect(() => {
    const key = previewInputKey();
    if (key === previousInputKey) return;
    previousInputKey = key;
    requestGeneration += 1;
    abortCtrl()?.abort();
    setAbortCtrl(null);
    setLoading(false);
    setError(null);
    setCount(0);
    setSource("—");
    setParamsUsed({});
    setHits([]);
  });

  const canRun = () => props.symbol && props.timeframe && props.patternKey;

  const runPreview = async () => {
    if (!canRun()) return;
    const generation = ++requestGeneration;
    abortCtrl()?.abort();
    const ctrl = new AbortController();
    setAbortCtrl(ctrl);
    const isCurrent = () => mounted && generation === requestGeneration;
    setError(null);
    setLoading(true);
    try {
      const response = await fetchWithAuth(`${API_BASE}${PREVIEW_PATH}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          symbol: props.symbol,
          timeframe: props.timeframe,
          pattern_key: props.patternKey,
          overrides: props.overrides ?? {},
        }),
        signal: ctrl.signal,
      });
      if (!isCurrent()) return;
      if (!response.ok) {
        const apiErr = await apiErrorFromResponse(response, `HTTP ${response.status}`);
        if (isCurrent()) setError(apiErr.message || `HTTP ${response.status}`);
        return;
      }
      const body = (await response.json()) as AdminPatternPreviewResponse;
      if (!isCurrent()) return;
      setCount(typeof body.count === "number" ? body.count : 0);
      setSource(typeof body.source === "string" && body.source ? body.source : "—");
      setParamsUsed(
        typeof body.params_used === "object" && body.params_used !== null ? body.params_used : {},
      );
      setHits(Array.isArray(body.hits) ? body.hits : []);
    } catch (err) {
      if (!isCurrent()) return;
      if (err instanceof DOMException && err.name === "AbortError") return;
      setError(err instanceof Error ? err.message : "Preview failed");
    } finally {
      if (isCurrent()) {
        setLoading(false);
        if (abortCtrl() === ctrl) setAbortCtrl(null);
      }
    }
  };

  return (
    <Box data-testid="admin-pattern-preview-panel" className="flex w-full flex-col gap-1 p-1">
      <ToolbarRow gap={4} wrap className="shrink-0 px-1 py-[2px]">
        <Button
          size="sm"
          variant="filled"
          disabled={!canRun() || loading()}
          loading={loading()}
          onClick={() => void runPreview()}
          data-testid="admin-pattern-preview-run"
        >
          Run causal preview
        </Button>
        <Show when={loading()}>
          <Text size="xs" c="dimmed" data-testid="admin-pattern-preview-status">
            Running preview…
          </Text>
        </Show>
        <Show when={!loading() && count() > 0}>
          <Text size="xs" c="dimmed" data-testid="admin-pattern-preview-status">
            {`${count()} hits`}
          </Text>
        </Show>
      </ToolbarRow>

      <Show when={error()}>
        <Alert color="error" variant="light" data-testid="admin-pattern-preview-error">
          {error()}
        </Alert>
      </Show>

      <Box className="shrink-0 px-1 py-[2px]">
        <Text size="xs" fw={700} data-testid="admin-pattern-preview-summary">
          {`count: ${count()} · source: ${source()}`}
        </Text>
        <Box className={MONO}>
          <Text size="xs" c="dimmed" data-testid="admin-pattern-preview-params">
            {`params_used: ${JSON.stringify(paramsUsed())}`}
          </Text>
        </Box>
      </Box>

      <Box className="flex-1 min-h-0">
        <TanStackTable<AdminPatternPreviewHit>
          data={hits()}
          columns={COLUMNS}
          dataTestId="admin-pattern-preview-hits"
          enableSorting={false}
          dense
          fillContainer
          minTableWidth={520}
          loading={loading()}
          loadingMessage="Running preview…"
          emptyMessage="No hits"
          getRowTestId={(row, index) => `admin-pattern-preview-row-${row.symbol ?? row.tf ?? index}`}
        />
      </Box>
    </Box>
  );
}

export default AdminPatternPreview;
