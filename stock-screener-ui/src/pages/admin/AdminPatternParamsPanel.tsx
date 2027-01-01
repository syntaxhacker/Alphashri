import { Show, createMemo, createSignal, onCleanup, onMount } from "solid-js";
import { API_BASE } from "@/api/config";
import {
  ActionIcon,
  Alert,
  Badge,
  Box,
  Button,
  CopyButton,
  Loader,
  NumberInput,
  Select,
  Stack,
  Text,
  ToolbarRow,
} from "@/ui";
import { Icon } from "../../components/common/Icons";
import { useAuth } from "../../components/auth/AuthProvider";

const MONO = "font-mono tabular-nums text-ui-micro";

/* ------------------------------------------------------------------ */
/* Types (mirror the backend contract in api/admin_pattern_params.py) */
/* ------------------------------------------------------------------ */

interface PatternParam {
  label: string;
  current: number | string | boolean;
  type: "number" | "integer" | "float" | "bool";
  min?: number;
  max?: number;
  step?: number;
  source_file: string;
}

interface PatternCatalogEntry {
  label: string;
  params: Record<string, PatternParam>;
}

interface PatternParamsResponse {
  catalog: Record<string, PatternCatalogEntry>;
  overrides: Record<string, Record<string, number | string | boolean>>;
}

interface PreviewHit {
  symbol: string;
  time: string;
  price?: number | null;
  [key: string]: unknown;
}

interface PreviewResponse {
  count: number;
  hits: PreviewHit[];
  params_used: Record<string, number | string>;
  source: string;
}

/* ------------------------------------------------------------------ */
/* Constants                                                          */
/* ------------------------------------------------------------------ */

type Timeframe = (typeof TIMEFRAMES)[number];

const TIMEFRAMES = ["1m", "5m", "15m", "30m", "1h", "4h", "1D"] as const;

const SYMBOLS = [
  "NIFTY",
  "SENSEX",
  "MNQ=F",
  "MGC=F",
  "CL=F",
  "MES=F",
  "RELIANCE",
  "TCS",
  "HDFCBANK",
  "INFY",
  "ICICIBANK",
  "HINDUNILVR",
  "ITC",
  "SBIN",
  "BHARTIARTL",
  "BAJFINANCE",
  "KOTAKBANK",
  "LT",
  "AXISBANK",
  "HCLTECH",
  "SUNPHARMA",
  "TATAMOTORS",
  "TATASTEEL",
  "ULTRACEMCO",
  "NTPC",
  "ONGC",
  "POWERGRID",
] as const;

const FAMILIES = [
  { key: "all", label: "All families" },
  { key: "wm", label: "W/M structure" },
  { key: "pre", label: "PRE" },
  { key: "reversal", label: "Reversal" },
  { key: "continuation", label: "Continuation" },
  { key: "consolidation", label: "Consolidation" },
  { key: "cup-handle", label: "Cup & Handle" },
  { key: "candlestick", label: "Candlestick" },
  { key: "gaps", label: "Gaps" },
  { key: "harmonics", label: "Harmonics" },
  { key: "quality", label: "Quality tiers" },
] as const;

function patternFamily(patternKey: string, label: string): string {
  const key = (patternKey + " " + label).toLowerCase();
  if (/double.?(top|bottom)|w.?m|wm.?structure/.test(key)) return "wm";
  if (/pre.?market|pre.?open|premarket/.test(key)) return "pre";
  if (/head.?shoulder|triple.?(top|bottom)|reversal/.test(key)) return "reversal";
  if (/flag|pennant|wedge|triangle|continuation/.test(key)) return "continuation";
  if (/rectangle|range|channel|consolidation/.test(key)) return "consolidation";
  if (/cup.?handle/.test(key)) return "cup-handle";
  if (/doji|hammer|engulfing|harami|candlestick/.test(key)) return "candlestick";
  if (/gap/.test(key)) return "gaps";
  if (/bat|gartley|butterfly|crab|harmonic/.test(key)) return "harmonics";
  if (/quality|tier/.test(key)) return "quality";
  return "other";
}

/* ------------------------------------------------------------------ */
/* Helpers                                                            */
/* ------------------------------------------------------------------ */

function istTime(iso: string): string {
  try {
    return new Date(iso).toLocaleString(undefined, {
      timeZone: "Asia/Kolkata",
      day: "2-digit",
      month: "short",
      hour: "2-digit",
      minute: "2-digit",
    });
  } catch {
    return iso;
  }
}

function formatValue(value: number | string | boolean | undefined): string {
  if (value === undefined || value === null) return "—";
  if (typeof value === "boolean") return value ? "On" : "Off";
  if (typeof value === "number") {
    if (!Number.isFinite(value)) return "—";
    return Number.isInteger(value) ? String(value) : value.toFixed(2);
  }
  return String(value);
}

/* ------------------------------------------------------------------ */
/* Panel                                                              */
/* ------------------------------------------------------------------ */

export function AdminPatternParamsPanel() {
  const { fetchWithAuth } = useAuth();

  const [catalog, setCatalog] = createSignal<Record<string, PatternCatalogEntry>>({});
  const [serverOverrides, setServerOverrides] = createSignal<
    Record<string, Record<string, number | string | boolean>>
  >({});
  // Local edits keyed by pattern_key -> param_key -> value. Starts empty;
  // effective value = local edit ?? server override ?? catalog default.
  const [edits, setEdits] = createSignal<Record<string, Record<string, number | string | boolean>>>({});

  const [symbol, setSymbol] = createSignal("NIFTY");
  const [timeframe, setTimeframe] = createSignal<Timeframe>("15m");
  const [family, setFamily] = createSignal("all");

  const [loading, setLoading] = createSignal(true);
  const [loadError, setLoadError] = createSignal<string | null>(null);
  const [actionError, setActionError] = createSignal<string | null>(null);

  const [previewing, setPreviewing] = createSignal(false);
  const [previewResult, setPreviewResult] = createSignal<PreviewResponse | null>(null);
  const [previewError, setPreviewError] = createSignal<string | null>(null);

  const [saving, setSaving] = createSignal(false);
  const [resetting, setResetting] = createSignal(false);

  /* ------------------------------------------------------------------ */
  /* Data loading                                                       */
  /* ------------------------------------------------------------------ */

  onMount(() => {
    let active = true;
    setLoading(true);
    setLoadError(null);
    fetchWithAuth(`${API_BASE}/api/admin/pattern-params`, {
      headers: { "Content-Type": "application/json" },
    })
      .then(async (res) => {
        if (!active) return;
        if (!res.ok) {
          const body = await res.json().catch(() => ({}));
          throw new Error(typeof body === "object" && body && "detail" in body ? String((body as { detail?: unknown }).detail) : `HTTP ${res.status}`);
        }
        return res.json();
      })
      .then((data: unknown) => {
        if (!active) return;
        const body = data as PatternParamsResponse;
        setCatalog(body.catalog ?? {});
        setServerOverrides(body.overrides ?? {});
      })
      .catch((err: unknown) => {
        if (active) setLoadError(err instanceof Error ? err.message : "Failed to load pattern parameters");
      })
      .finally(() => {
        if (active) setLoading(false);
      });

    onCleanup(() => {
      active = false;
    });
  });

  /* ------------------------------------------------------------------ */
  /* Derived views                                                      */
  /* ------------------------------------------------------------------ */

  const familiesOptions = createMemo(() =>
    FAMILIES.map((f) => ({ value: f.key, label: f.label })),
  );

  const timeframeOptions = createMemo(() => TIMEFRAMES.map((tf) => ({ value: tf, label: tf })));

  const symbolOptions = createMemo(() => SYMBOLS.map((s) => ({ value: s, label: s })));

  /** Pattern keys in the selected family, sorted by label. */
  const familyPatternKeys = createMemo(() => {
    const cat = catalog();
    const f = family();
    return Object.entries(cat)
      .filter(([_key, entry]) => f === "all" || patternFamily(_key, entry.label) === f)
      .sort((a, b) => a[1].label.localeCompare(b[1].label))
      .map(([key]) => key);
  });

  /** Edits merged with server overrides for a given pattern/param. */
  const effectiveOverrides = createMemo(() => {
    const s = serverOverrides();
    const e = edits();
    const out: Record<string, Record<string, number | string | boolean>> = {};
    for (const [pk, params] of Object.entries(s)) {
      out[pk] = { ...params };
    }
    for (const [pk, params] of Object.entries(e)) {
      if (!out[pk]) out[pk] = {};
      for (const [paramKey, val] of Object.entries(params)) {
        out[pk][paramKey] = val;
      }
    }
    return out;
  });

  /** Effective value for a param: local edit > server override > catalog default. */
  const effectiveValue = (
    patternKey: string,
    paramKey: string,
  ): number | string | boolean => {
    const e = edits()[patternKey]?.[paramKey];
    if (e !== undefined) return e;
    const s = serverOverrides()[patternKey]?.[paramKey];
    if (s !== undefined) return s;
    return catalog()[patternKey]?.params[paramKey]?.current ?? "—";
  };

  /** Is this param overridden (locally or on server)? */
  const isOverridden = (patternKey: string, paramKey: string): boolean => {
    const e = edits()[patternKey]?.[paramKey];
    if (e !== undefined) return true;
    return serverOverrides()[patternKey]?.[paramKey] !== undefined;
  };

  /** Catalog default value for a param. */
  const defaultValue = (
    patternKey: string,
    paramKey: string,
  ): number | string | boolean => {
    return catalog()[patternKey]?.params[paramKey]?.current ?? "—";
  };

  const hasEdits = createMemo(() => Object.values(edits()).some((p) => Object.keys(p).length > 0));
  const editCount = createMemo(() => Object.values(edits()).reduce((n, p) => n + Object.keys(p).length, 0));

  const patternParams = createMemo(() => {
    const cat = catalog();
    const keys = familyPatternKeys();
    return keys.map((pk) => ({ key: pk, entry: cat[pk]! }));
  });

  /* ------------------------------------------------------------------ */
  /* Handlers                                                           */
  /* ------------------------------------------------------------------ */

  const handleParamChange = (patternKey: string, paramKey: string, value: number | string | boolean) => {
    setActionError(null);
    setEdits((prev) => {
      const next = { ...prev };
      if (!next[patternKey]) next[patternKey] = {};
      next[patternKey][paramKey] = value;
      return next;
    });
  };

  const handleParamReset = (patternKey: string, paramKey: string) => {
    setActionError(null);
    setEdits((prev) => {
      const next = { ...prev };
      if (next[patternKey]) {
        delete next[patternKey][paramKey];
        if (Object.keys(next[patternKey]).length === 0) delete next[patternKey];
      }
      return next;
    });
  };

  const handleLoad = async () => {
    let active = true;
    setLoading(true);
    setLoadError(null);
    try {
      const res = await fetchWithAuth(`${API_BASE}/api/admin/pattern-params`, {
        headers: { "Content-Type": "application/json" },
      });
      if (!active) return;
      if (!res.ok) {
        const body = await res.json().catch(() => ({}));
        throw new Error(typeof body === "object" && body && "detail" in body ? String((body as { detail?: unknown }).detail) : `HTTP ${res.status}`);
      }
      const data = (await res.json()) as PatternParamsResponse;
      if (active) {
        setCatalog(data.catalog ?? {});
        setServerOverrides(data.overrides ?? {});
        setEdits({});
      }
    } catch (err) {
      if (active) setLoadError(err instanceof Error ? err.message : "Failed to load pattern parameters");
    } finally {
      if (active) setLoading(false);
    }
  };

  const handlePreview = async (patternKey: string) => {
    setPreviewing(true);
    setPreviewError(null);
    setPreviewResult(null);
    setActionError(null);
    try {
      const body = {
        symbol: symbol(),
        timeframe: timeframe(),
        pattern_key: patternKey,
        overrides: effectiveOverrides()[patternKey] ?? {},
      };
      const res = await fetchWithAuth(`${API_BASE}/api/admin/pattern-params/preview`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      if (!res.ok) {
        const errBody = await res.json().catch(() => ({}));
        throw new Error(typeof errBody === "object" && errBody && "detail" in errBody ? String((errBody as { detail?: unknown }).detail) : `HTTP ${res.status}`);
      }
      const result = (await res.json()) as PreviewResponse;
      setPreviewResult(result);
    } catch (err) {
      setPreviewError(err instanceof Error ? err.message : "Preview failed");
    } finally {
      setPreviewing(false);
    }
  };

  const handleSave = async () => {
    if (!hasEdits()) return;
    setSaving(true);
    setActionError(null);
    try {
      const res = await fetchWithAuth(`${API_BASE}/api/admin/pattern-params`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ overrides: edits() }),
      });
      if (!res.ok) {
        const body = await res.json().catch(() => ({}));
        throw new Error(typeof body === "object" && body && "detail" in body ? String((body as { detail?: unknown }).detail) : `HTTP ${res.status}`);
      }
      const result = (await res.json()) as { ok?: boolean; overrides?: Record<string, Record<string, number | string>> };
      if (result.ok && result.overrides) {
        setServerOverrides(result.overrides);
        setEdits({});
      }
    } catch (err) {
      setActionError(err instanceof Error ? err.message : "Failed to save overrides");
    } finally {
      setSaving(false);
    }
  };

  const handleReset = async () => {
    setResetting(true);
    setActionError(null);
    try {
      const res = await fetchWithAuth(`${API_BASE}/api/admin/pattern-params`, {
        method: "DELETE",
      });
      if (!res.ok) {
        const body = await res.json().catch(() => ({}));
        throw new Error(typeof body === "object" && body && "detail" in body ? String((body as { detail?: unknown }).detail) : `HTTP ${res.status}`);
      }
      setServerOverrides({});
      setEdits({});
      // Confirm with the server what the defaults are (re-fetch catalog)
      await handleLoad();
    } catch (err) {
      setActionError(err instanceof Error ? err.message : "Failed to reset overrides");
    } finally {
      setResetting(false);
    }
  };

  /* ------------------------------------------------------------------ */
  /* Render                                                             */
  /* ------------------------------------------------------------------ */

  return (
    <Stack gap={4} className="h-full min-h-0 overflow-auto" data-testid="admin-pattern-params-panel">
      {/* Top control row */}
      <ToolbarRow gap={4} wrap className="shrink-0 px-1 py-[2px]" data-testid="admin-params-controls">
        <Box className="flex min-w-0 flex-col gap-1">
          <Text size="xs" c="dimmed" fw={600}>Symbol</Text>
          <div className="relative w-full min-w-0">
            <input
              list="admin-params-symbol-list"
              value={symbol()}
              onInput={(e) => setSymbol((e.currentTarget as HTMLInputElement).value)}
              className="flex w-full min-w-0 border bg-fin-surface rounded-[6px] border-fin-border-control text-fin-text placeholder:text-fin-text-muted h-[30px] px-2 text-xs leading-none"
              data-testid="admin-params-symbol"
            />
            <datalist id="admin-params-symbol-list">
              {symbolOptions().map((opt) => (
                <option value={opt.value} />
              ))}
            </datalist>
          </div>
          <Text size="xs" c="dimmed" className="text-ui-micro">
            Free text or pick from {SYMBOLS.length} symbols
          </Text>
        </Box>

        <Box className="flex min-w-0 flex-col gap-1">
          <Text size="xs" c="dimmed" fw={600}>Timeframe</Text>
          <Select
            size="sm"
            data={timeframeOptions()}
            value={timeframe()}
            onChange={(value) => setTimeframe((value ?? "15m") as Timeframe)}
            data-testid="admin-params-timeframe"
            w={96}
          />
        </Box>

        <Box className="flex min-w-0 flex-col gap-1">
          <Text size="xs" c="dimmed" fw={600}>Pattern family</Text>
          <Select
            size="sm"
            data={familiesOptions()}
            value={family()}
            onChange={(value) => setFamily(value ?? "all")}
            data-testid="admin-params-family"
            w={140}
          />
        </Box>

        <Text size="xs" c="dimmed" className="shrink-0">
          {patternParams().length} pattern(s) · {editCount()} edit(s) pending
        </Text>
      </ToolbarRow>

      {/* Load error */}
      <Show when={loadError()}>
        <Alert color="error" data-testid="admin-params-load-error">
          {loadError()}
        </Alert>
      </Show>

      {/* Pattern parameters */}
      <Box className="flex-1 min-h-0 overflow-auto">
        <Show when={loading() && Object.keys(catalog()).length === 0}>
          <Box className="flex items-center gap-1 p-2">
            <Loader size="xs" />
            <Text size="xs" c="dimmed">Loading pattern parameters…</Text>
          </Box>
        </Show>
        <Show when={!loading()}>
          <Show when={patternParams().length === 0}>
            <Box className="p-2">
              <Text size="xs" c="dimmed" data-testid="admin-params-empty">
                No patterns found for the selected family.
              </Text>
            </Box>
          </Show>
          <Show when={patternParams().length > 0}>
            <Stack gap={2} className="px-1">
              {patternParams().map(({ key: patternKey, entry }) => {
                const params = Object.entries(entry.params);
                return (
                  <Box
                    key={patternKey}
                    className="border border-fin-border/50 rounded-[6px] bg-fin-surface/50 overflow-hidden"
                    data-testid={`admin-params-pattern-${patternKey}`}
                  >
                    <Box className="flex items-center justify-between gap-2 px-2 py-[2px] bg-fin-surface-alt/50 border-b border-fin-border/40 shrink-0">
                      <Text size="xs" fw={700} data-testid={`admin-params-pattern-label-${patternKey}`}>
                        {entry.label}
                      </Text>
                      <Text size="xs" c="dimmed" class={MONO} data-testid={`admin-params-pattern-key-${patternKey}`}>
                        {patternKey}
                      </Text>
                    </Box>
                    <Box className="divide-y divide-fin-border/40">
                      {params.map(([paramKey, param]) => {
                        const eff = effectiveValue(patternKey, paramKey);
                        const overridden = isOverridden(patternKey, paramKey);
                        const def = defaultValue(patternKey, paramKey);
                        const isNum = param.type !== "bool" && typeof param.current === "number";
                        const minVal = isNum ? (param.min ?? 0) : undefined;
                        const maxVal = isNum ? (param.max ?? 100) : undefined;
                        const stepVal = isNum ? (param.step ?? 1) : undefined;
                        const curNum = typeof eff === "number" ? eff : undefined;
                        return (
                          <Box
                            key={paramKey}
                            className="flex items-center justify-between gap-2 px-2 py-[2px] shrink-0"
                            data-testid={`admin-params-param-${patternKey}-${paramKey}`}
                          >
                            <Box className="min-w-0 flex-1">
                              <Text size="xs" fw={600} title={param.label}>
                                {param.label}
                              </Text>
                              <Text size="xs" c="dimmed" className="text-ui-micro truncate" title={param.source_file}>
                                {param.source_file}
                              </Text>
                            </Box>
                            <Box className="flex items-center gap-2 min-w-0">
                              {param.type === "bool" ? (
                                <Box className="shrink-0">
                                  <label className="inline-flex items-center gap-1 cursor-pointer" title={param.label}>
                                    <input
                                      type="checkbox"
                                      checked={eff === true || eff === 1 || eff === "true" || eff === "1"}
                                      onChange={(e) => handleParamChange(patternKey, paramKey, e.currentTarget.checked)}
                                      className="rounded border-fin-border-control bg-fin-surface text-fin-primary focus:ring-fin-primary h-4 w-4 shrink-0"
                                    />
                                    <span className="text-ui-micro">{eff ? "On" : "Off"}</span>
                                  </label>
                                </Box>
                              ) : (
                                <>
                                  <NumberInput
                                    size="sm"
                                    min={minVal ?? 0}
                                    max={maxVal ?? 1e6}
                                    step={stepVal ?? 1}
                                    value={curNum ?? ""}
                                    onChange={(value) => {
                                      if (typeof value === "number") handleParamChange(patternKey, paramKey, value);
                                    }}
                                    placeholder="—"
                                    data-testid={`admin-params-param-input-${patternKey}-${paramKey}`}
                                    w={80}
                                  />
                                  <Box className="flex-1 min-w-0">
                                    <input
                                      type="range"
                                      min={String(minVal ?? 0)}
                                      max={String(maxVal ?? 100)}
                                      step={String(stepVal ?? 1)}
                                      value={curNum != null ? String(curNum) : String(minVal ?? 0)}
                                      onInput={(e) => {
                                        const v = Number(e.currentTarget.value);
                                        if (Number.isFinite(v)) handleParamChange(patternKey, paramKey, v);
                                      }}
                                      className="w-full h-1.5 bg-fin-border/60 rounded-lg appearance-none cursor-pointer"
                                      style={{ "accent-color": "var(--color-fin-primary)" }}
                                      data-testid={`admin-params-param-slider-${patternKey}-${paramKey}`}
                                    />
                                  </Box>
                                  <Box className="shrink-0 flex flex-col items-end gap-0.5">
                                    <Text size="xs" c="dimmed" class={MONO} data-testid={`admin-params-param-value-${patternKey}-${paramKey}`}>
                                      {formatValue(eff)}
                                    </Text>
                                    <Badge
                                      size="xs"
                                      color={overridden ? "warning" : "secondary"}
                                      variant="light"
                                      data-testid={`admin-params-param-status-${patternKey}-${paramKey}`}
                                    >
                                      {overridden ? "Override" : "Default"}
                                    </Badge>
                                    <Text size="xs" c="dimmed" class={MONO}>
                                      default {formatValue(def)}
                                    </Text>
                                    {overridden && (
                                      <ActionIcon
                                        size="xs"
                                        variant="subtle"
                                        color="error"
                                        aria-label={`Reset ${param.label} to default`}
                                        onClick={() => void handleParamReset(patternKey, paramKey)}
                                        data-testid={`admin-params-param-reset-${patternKey}-${paramKey}`}
                                      >
                                        <Icon name="alert-circle" size={10} />
                                      </ActionIcon>
                                    )}
                                  </Box>
                                </>
                              )}
                            </Box>
                          </Box>
                        );
                      })}
                    </Box>
                  </Box>
                );
              })}
            </Stack>
          </Show>
        </Show>
      </Box>

      {/* Action buttons */}
      <ToolbarRow gap={4} wrap className="shrink-0 px-1 py-[2px]" data-testid="admin-params-actions">
        <Button
          size="sm"
          variant="filled"
          leftSection={<Icon name="player-play" size={12} />}
          onClick={() => {
            const keys = familyPatternKeys();
            if (keys.length > 0) void handlePreview(keys[0]);
          }}
          loading={previewing()}
          disabled={previewing() || patternParams().length === 0}
          data-testid="admin-params-preview"
        >
          Preview / Test
        </Button>
        <Button
          size="sm"
          variant="filled"
          color="positive"
          leftSection={<Icon name="check" size={12} />}
          onClick={handleSave}
          loading={saving()}
          disabled={!hasEdits() || saving()}
          data-testid="admin-params-save"
        >
          Save overrides
        </Button>
        <Button
          size="sm"
          variant="light"
          leftSection={<Icon name="refresh" size={12} />}
          onClick={handleReset}
          loading={resetting()}
          disabled={!hasEdits() || resetting()}
          data-testid="admin-params-reset"
        >
          Reset to defaults
        </Button>
        <CopyButton
          value={JSON.stringify(edits(), null, 2)}
          data-testid="admin-params-copy"
        >
          {({ copied: isCopied, copy }) => (
            <Button
              size="sm"
              variant="light"
              leftSection={<Icon name="copy" size={12} />}
              onClick={copy}
              disabled={saving()}
              data-testid="admin-params-copy-json"
            >
              {isCopied ? "Copied!" : "Copy tuned JSON"}
            </Button>
          )}
        </CopyButton>
      </ToolbarRow>

      {/* Action error */}
      <Show when={actionError()}>
        <Alert color="error" data-testid="admin-params-action-error">
          {actionError()}
        </Alert>
      </Show>

      {/* Preview error */}
      <Show when={previewError()}>
        <Alert color="error" data-testid="admin-params-preview-error">
          {previewError()}
        </Alert>
      </Show>

      {/* Preview results */}
      <Show when={previewResult() && !previewing()}>
        <Box className="border border-fin-border/50 rounded-[6px] bg-fin-surface/50 overflow-hidden">
          <Box className="flex items-center justify-between gap-2 px-2 py-[2px] bg-fin-surface-alt/50 border-b border-fin-border/40 shrink-0">
            <Text size="xs" fw={700}>Preview results</Text>
            <Text size="xs" c="dimmed" class={MONO}>
              Source: {previewResult()!.source}
            </Text>
          </Box>
          <Box className="p-2">
            <ToolbarRow gap={8} justify="space-between" wrap={false} className="px-1 py-[2px]">
              <Text size="xs" fw={700} data-testid="admin-params-preview-count">
                Hits: {previewResult()!.count}
              </Text>
              <Box className="flex items-center gap-2">
                <Text size="xs" c="dimmed" class={MONO}>
                  Params used: {Object.keys(previewResult()!.params_used).length}
                </Text>
              </Box>
            </ToolbarRow>
            <Show when={previewResult()!.hits.length > 0}>
              <Box className="max-h-48 overflow-y-auto border border-fin-border/40 rounded-[4px] bg-fin-surface-alt/40 p-1 mt-1">
                <Text size="xs" c="dimmed" fw={600} className="mb-1">
                  Hit list (IST)
                </Text>
                <Stack gap={0.5} className="px-1">
                  {previewResult()!.hits.slice(0, 20).map((hit, i) => (
                    <Box key={i} className="flex items-center justify-between gap-2 px-1 py-[1px]">
                      <Text size="xs" class={MONO} data-testid={`admin-params-hit-symbol-${i}`}>
                        {hit.symbol}
                      </Text>
                      <Text size="xs" c="dimmed" class={MONO} data-testid={`admin-params-hit-time-${i}`}>
                        {hit.time ? istTime(String(hit.time)) : "—"}
                      </Text>
                      <Show when={hit.price != null}>
                        <Text size="xs" c="dimmed" class={MONO} data-testid={`admin-params-hit-price-${i}`}>
                          {typeof hit.price === "number" ? hit.price.toFixed(2) : hit.price}
                        </Text>
                      </Show>
                    </Box>
                  ))}
                  {previewResult()!.hits.length > 20 && (
                    <Text size="xs" c="dimmed" className="px-1 text-center">
                      … and {previewResult()!.hits.length - 20} more
                    </Text>
                  )}
                </Stack>
              </Box>
            </Show>
            <Show when={previewResult()!.hits.length === 0}>
              <Text size="xs" c="dimmed" className="px-1 py-1 text-center">
                No hits found for the current parameters.
              </Text>
            </Show>
          </Box>
        </Box>
      </Show>

      {/* Advisory / disclaimer */}
      <Alert color="info" variant="light" data-testid="admin-params-advisory">
        <Text size="xs" fw={600}>
          Advisory — no orders are placed
        </Text>
        <Text size="xs" c="dimmed" className="mt-[2px]">
          Preview / Test only evaluates pattern parameters against historical data. It does not
          place, modify, or cancel any orders. Parameter overrides are saved to the server and
          affect future scans; tune carefully and validate before relying on them.
        </Text>
        <Text size="xs" c="dimmed" className="mt-[2px]">
          Data may be stale or delayed. Hit counts are backtest-style results — not a forecast,
          not investment advice, and not a guarantee of future performance. Always verify the
          data source and timestamp shown above.
        </Text>
      </Alert>
    </Stack>
  );
}
