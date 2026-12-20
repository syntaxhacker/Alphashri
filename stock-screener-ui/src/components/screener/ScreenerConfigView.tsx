import { Show, Switch, Match, createEffect, createMemo, createSignal, For, onCleanup, type JSX } from "solid-js";
import {
  Stack,
  Text,
  Badge,
  Group,
  ToolbarRow,
  Box,
  Button,
  ScrollArea,
  TextInput,
  Checkbox,
  Select,
  NumberInput,
  Skeleton,
  Paper,
  typeSize,
} from "@/ui";
import * as palette from "@/ui/palette";
import { IconRefresh, IconX } from "@/ui/icons";
import { withAlpha } from "@/utils/color";
import { fetchWithAuth } from "@/state/auth";
import type { ScreenerOption, ProfileFilter } from "../../types";
import type { ColumnDef } from "./columns";
import { ScreenerTable } from "./ScreenerTable";
import { createScreener, updateScreener, deleteScreener } from "../../api/screeners";
import { loadScreeners } from "../../api/index";
import { approachingStocksOf, buildScreenerPreviewUrl } from "@/api/screenerQuery";
import { SCREENER_PROFILE_META } from "@/api/screenerProfileMeta.generated";
import type { Stock } from "../../types";

const ALL_COLUMNS = [
  { key: "symbol", label: "Symbol" },
  { key: "score", label: "Score" },
  { key: "tv_price", label: "Price" },
  { key: "upstox_price", label: "LTP" },
  { key: "to_52w_high", label: "52W Gap %" },
  { key: "from_52w_low_pct", label: "52W Low Gap %" },
  { key: "recent_return_5d", label: "Return 5D" },
  { key: "perf_w", label: "Perf W" },
  { key: "sector", label: "Sector" },
  { key: "day_change", label: "Day Change" },
  { key: "rsi", label: "RSI" },
  { key: "adx", label: "ADX" },
  { key: "volume_m", label: "Volume (M)" },
  { key: "volume_surge", label: "Vol Surge" },
  { key: "wick_close_pct", label: "Wick %" },
  { key: "atr_pct", label: "ATR %" },
  { key: "market_cap_b", label: "Market Cap" },
  { key: "touched_52w", label: "Touched 52W" },
];

// Indicator toggles map to real generated PROFILE_META keys (first profile
// defining the key wins below). ADX/MACD have no generated filter, so their
// toggles are gone rather than inventing keys the backend ignores.
const INDICATOR_FILTER_KEYS: Record<string, string> = {
  RSI: "min_rsi",
  Volume: "min_volume_m",
  "52W Gap %": "max_52w_gap",
  "52W Low Gap %": "max_52w_low_gap",
  Stochastic: "min_stoch_k",
  ATR: "min_atr_pct",
  Momentum: "min_move_pct",
};

interface Props {
  screenerOptions: ScreenerOption[];
  activeScreener: string;
  onScreenerChange: (id: string) => void;
  onSymbolClick?: (symbol: string) => void;
}

interface ScreenerForm {
  id?: string;
  label: string;
  description: string;
  indicators: string[];
  columns: string[];
  filters: ProfileFilter[];
  defaultSortColumn: string;
  defaultSortDirection: "asc" | "desc";
}

const EMPTY_FORM: ScreenerForm = {
  label: "",
  description: "",
  indicators: [],
  columns: [],
  filters: [],
  defaultSortColumn: "score",
  defaultSortDirection: "desc",
};

type FilterEntry = { key: string; default: unknown };

// Generated mirror of backend PROFILE_META (single source of truth in
// screener_models.py; regenerate via scripts/gen_screener_profile_meta.py).
// First profile defining a key wins for label/type/options lookups.
const GENERATED_FILTER_BY_KEY: Record<string, ProfileFilter> = {};
for (const meta of Object.values(SCREENER_PROFILE_META)) {
  for (const filter of meta.filters ?? []) {
    if (!GENERATED_FILTER_BY_KEY[filter.key]) GENERATED_FILTER_BY_KEY[filter.key] = filter;
  }
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function humanizeFilterKey(key: string): string {
  return key
    .replace(/_/g, " ")
    .replace(/\b52w\b/gi, "52W")
    .replace(/\brsi\b/gi, "RSI")
    .replace(/\broe\b/gi, "ROE")
    .replace(/\bpe\b/gi, "P/E")
    .replace(/\batr\b/gi, "ATR")
    .replace(/\bpct\b/gi, "%")
    .replace(/\bcr\b/gi, "Cr");
}

// Labels for the 52W gap filters, mirroring the generated PROFILE_META labels
// ("52W Gap ≤" / "52W Low Gap ≤"). Used only until the generated mirror carries
// the key; the generated label still wins when present.
const KNOWN_GAP_FILTER_LABELS: Record<string, string> = {
  max_52w_gap: "52W Gap ≤",
  max_52w_low_gap: "52W Low Gap ≤",
};

function labelForFilterKey(key: string, filters?: unknown): string {
  // Generated PROFILE_META label wins; saved-entry labels and humanized keys
  // remain the fallback for unknown/custom keys preserved inert on load.
  const generated = GENERATED_FILTER_BY_KEY[key];
  if (generated) return generated.label;
  if (KNOWN_GAP_FILTER_LABELS[key]) return KNOWN_GAP_FILTER_LABELS[key];
  // Range pairs are split into `<base>_min` / `<base>_max`.
  const range = /^(.*)_(min|max)$/.exec(key);
  const generatedBase = range ? GENERATED_FILTER_BY_KEY[range[1]] : undefined;
  if (generatedBase) return `${generatedBase.label} ${range![2] === "min" ? "≥" : "≤"}`;
  if (Array.isArray(filters)) {
    const hit = filters.find(
      (f) =>
        f &&
        typeof f === "object" &&
        ((f as { key?: string }).key === key ||
          (typeof (f as { key?: string }).key === "string" &&
            key.startsWith(`${(f as { key: string }).key}_`))),
    ) as { label?: string } | undefined;
    if (hit?.label) return hit.label;
  }
  return humanizeFilterKey(key);
}

/**
 * The screener payload's `filters` is not type-guaranteed at runtime: the
 * `/api/screeners` route emits a dict while `profile_meta.filters` is an array.
 * Normalise both to `{key, default}` entries; a two-value array is a range.
 */
function normalizeScreenerFilters(filters: unknown): FilterEntry[] {
  const out: FilterEntry[] = [];
  const pushPair = (key: string, pair: unknown) => {
    if (Array.isArray(pair) && pair.length === 2) {
      out.push({ key: `${key}_min`, default: pair[0] });
      out.push({ key: `${key}_max`, default: pair[1] });
    } else if (pair !== undefined && pair !== null) {
      out.push({ key, default: pair });
    }
  };

  if (Array.isArray(filters)) {
    for (const filter of filters) {
      if (!filter || typeof filter !== "object") continue;
      const key = (filter as { key?: unknown }).key;
      if (typeof key !== "string" || !key) continue;
      const range = (filter as { rangeDefault?: unknown }).rangeDefault;
      if (Array.isArray(range) && range.length === 2) {
        pushPair(key, range);
      } else if ((filter as { default?: unknown }).default !== undefined) {
        out.push({ key, default: (filter as { default: unknown }).default });
      }
    }
    return out;
  }

  if (filters !== null && typeof filters === "object") {
    for (const [key, value] of Object.entries(filters)) {
      if (!key) continue;
      // /api/screeners emits range entries as null defaults; restore the
      // generated rangeDefault so the preview sends the server-honored pair.
      const generated = GENERATED_FILTER_BY_KEY[key];
      if (
        (value === null || value === undefined) &&
        generated?.type === "range" &&
        generated.rangeDefault
      ) {
        pushPair(key, generated.rangeDefault);
      } else {
        pushPair(key, value);
      }
    }
  }
  return out;
}

export function ScreenerConfigView(props: Props) {
  const [createModalOpen, setCreateModalOpen] = createSignal(false);
  const [editModalOpen, setEditModalOpen] = createSignal(false);
  const [editingScreener, setEditingScreener] = createSignal<ScreenerOption | null>(null);
  const [deleteConfirmOpen, setDeleteConfirmOpen] = createSignal(false);
  const [deletingId, setDeletingId] = createSignal<string | null>(null);
  const [form, setForm] = createSignal<ScreenerForm>(EMPTY_FORM);
  const [saving, setSaving] = createSignal(false);
  // One inline error surface for create/update/delete; a browser alert is not
  // part of the page and cannot be read back with the form that caused it.
  const [actionError, setActionError] = createSignal<string | null>(null);

  const activeOption = createMemo(() =>
    props.screenerOptions.find((o) => o.id === props.activeScreener) ?? null,
  );
  const deletingLabel = createMemo(
    () => props.screenerOptions.find((o) => o.id === deletingId())?.label ?? deletingId() ?? "",
  );
  const columns = createMemo(() =>
    activeOption()?.columns || [
      "symbol",
      "score",
      "rsi",
      "day_change",
      "volume_m",
      "perf_w",
      "sector",
    ],
  );

  // `activeOption().filters` is whatever `GET /api/screeners` returned: a plain
  // `{key: default}` dict (built with `{f['key']: f.get('default') for f in
  // filter_list}` in `get_screeners`). Older saved configs and `profile_meta`
  // carry an ARRAY of `ProfileFilter` (`{key,label,type,default,rangeDefault?}`)
  // instead, so both shapes are accepted here. A range pair (array value, or
  // `rangeDefault` on an array entry) is sent as `<key>_min`/`<key>_max`,
  // which /api/screener maps onto the scalar keys `_passes_profile_filters`
  // reads; empty values are dropped so no `key=`
  // with a blank default is sent. Anything else yields no filters.
  const filterArr = createMemo(() => normalizeScreenerFilters(activeOption()?.filters));

  // Config preview: load once per screener selection (debounced, NOT on
  // every filter keystroke — too many loaders). Manual reload via the refresh button.
  const [previewStocks, setPreviewStocks] = createSignal<Stock[]>([]);
  const [previewLoading, setPreviewLoading] = createSignal(true);
  let previewAbort: AbortController | null = null;

  const loadPreview = () => {
    const url = buildScreenerPreviewUrl({
      screener: props.activeScreener,
      columns: columns(),
      filters: filterArr(),
    });
    previewAbort?.abort();
    const controller = new AbortController();
    previewAbort = controller;
    setPreviewLoading(true);
    fetchWithAuth(url, {
      headers: { "Content-Type": "application/json" },
      signal: controller.signal,
    })
      .then(async (res) => {
        if (!res.ok) throw new Error(`HTTP ${res.status}: ${res.statusText}`);
        return res.json();
      })
      .then((json) => {
        if (controller.signal.aborted) return;
        setPreviewStocks(approachingStocksOf(json));
        setPreviewLoading(false);
      })
      .catch((err: unknown) => {
        if (controller.signal.aborted) return;
        console.error("Failed to load screener preview:", err);
        setPreviewStocks([]);
        setPreviewLoading(false);
      });
  };

  createEffect(() => {
    void props.activeScreener;
    const timer = setTimeout(loadPreview, 500);
    onCleanup(() => clearTimeout(timer));
  });
  onCleanup(() => previewAbort?.abort());

  const columnDefs = createMemo<ColumnDef[]>(() =>
    columns().map((key) => ({
      key,
      label: ALL_COLUMNS.find((c) => c.key === key)?.label || key,
      sortable: true,
    })),
  );

  const handleCreate = async () => {
    const f = form();
    if (!f.label || f.columns.length === 0) return;
    setSaving(true);
    setActionError(null);
    try {
      await createScreener({
        name: f.label,
        description: f.description,
        indicators: f.indicators,
        columns: f.columns,
        filters: Object.fromEntries((f.filters || []).map((filter) => [filter.key, filter.default])),
        default_sort: f.defaultSortColumn
          ? { column: f.defaultSortColumn, direction: f.defaultSortDirection }
          : undefined,
      });
      setCreateModalOpen(false);
      setForm(EMPTY_FORM);
      await loadScreeners(false);
    } catch (e) {
      setActionError(`Could not create screener: ${errorText(e)}`);
    } finally {
      setSaving(false);
    }
  };

  const handleUpdate = async () => {
    const f = form();
    const editing = editingScreener();
    if (!f.label || f.columns.length === 0 || !editing) return;
    setSaving(true);
    setActionError(null);
    try {
      await updateScreener(editing.id, {
        name: f.label,
        description: f.description,
        indicators: f.indicators,
        columns: f.columns,
        filters: Object.fromEntries((f.filters || []).map((filter) => [filter.key, filter.default])),
        default_sort: f.defaultSortColumn
          ? { column: f.defaultSortColumn, direction: f.defaultSortDirection }
          : undefined,
      });
      setEditModalOpen(false);
      setEditingScreener(null);
      setForm(EMPTY_FORM);
      await loadScreeners(false);
    } catch (e) {
      setActionError(`Could not update screener: ${errorText(e)}`);
    } finally {
      setSaving(false);
    }
  };

  const handleDelete = async () => {
    const id = deletingId();
    if (!id) return;
    setSaving(true);
    setActionError(null);
    try {
      await deleteScreener(id);
      setDeleteConfirmOpen(false);
      setDeletingId(null);
      if (props.activeScreener === id) {
        props.onScreenerChange("trending");
      }
      await loadScreeners(false);
    } catch (e) {
      setActionError(`Could not delete screener: ${errorText(e)}`);
    } finally {
      setSaving(false);
    }
  };

  const openEditModal = (screener: ScreenerOption) => {
    setEditingScreener(screener);
    setForm({
      id: screener.id,
      label: screener.label,
      description: screener.description || "",
      indicators: screener.indicators || [],
      columns: screener.columns || [],
      filters: Array.isArray(screener.filters)
        ? screener.filters
        : normalizeScreenerFilters(screener.filters).map((entry) => {
            const generated = GENERATED_FILTER_BY_KEY[entry.key];
            return {
              key: entry.key,
              label: labelForFilterKey(entry.key, screener.filters),
              type: generated?.type ?? ("number" as const),
              options: generated?.options,
              default: entry.default as number | string,
            };
          }),
      defaultSortColumn: screener.default_sort?.column || "score",
      defaultSortDirection: screener.default_sort?.direction || "desc",
    });
    setActionError(null);
    setEditModalOpen(true);
  };

  const openDeleteConfirm = (id: string) => {
    setDeletingId(id);
    setActionError(null);
    setDeleteConfirmOpen(true);
  };

  const handleIndicatorToggle = (indicator: string, checked: boolean) => {
    const f = form();
    const filterKey = INDICATOR_FILTER_KEYS[indicator];
    const generated = filterKey ? GENERATED_FILTER_BY_KEY[filterKey] : undefined;
    let newIndicators: string[];
    let newFilters: ProfileFilter[];

    if (checked) {
      newIndicators = [...f.indicators, indicator];
      newFilters =
        generated && !f.filters.some((filter) => filter.key === generated.key)
          ? [...f.filters, { ...generated }]
          : [...f.filters];
    } else {
      newIndicators = f.indicators.filter((i) => i !== indicator);
      newFilters = f.filters.filter((filter) => filter.key !== filterKey);
    }
    setForm({ ...f, indicators: newIndicators, filters: newFilters });
  };

  const updateFilterValue = (key: string, value: number | string) => {
    const f = form();
    const newFilters = f.filters.map((filter) => (filter.key === key ? { ...filter, default: value } : filter));
    setForm({ ...f, filters: newFilters });
  };

  const renderFilterInput = (filter: ProfileFilter): JSX.Element => {
    if (filter.type === "number") {
      return (
        <Box className="flex items-center w-[120px]">
          <NumberInput
            label={filter.label}
            value={filter.default as number}
            onChange={(val: number | string) => updateFilterValue(filter.key, Number(val) || 0)}
            min={filter.min}
            max={filter.max}
            step={filter.step}
            className="w-[120px]"
          />
        </Box>
      );
    }
    if (filter.type === "select" && filter.options) {
      // `ProfileFilter.options` allows bare numbers, but `Select` only accepts
      // strings or `{value,label}` — a number used to reach `normalizeOptions`
      // and produce `{value: undefined, label: undefined}` (an unlabelled
      // option). Normalise here.
      const options = filter.options.map((option) =>
        typeof option === "object" ? option : { value: String(option), label: String(option) },
      );
      return (
        <Box className="flex items-center w-[120px]">
          <Select
            label={filter.label}
            data={options}
            value={filter.default as string}
            onChange={(val) => updateFilterValue(filter.key, val || "")}
            className="w-[120px]"
          />
        </Box>
      );
    }
    return <></>;
  };

  const activeFilterBadges = createMemo(() =>
    filterArr().filter(
      (entry) =>
        entry.default !== undefined &&
        entry.default !== null &&
        String(entry.default).trim() !== "",
    ),
  );

  const filterLabel = (key: string): string => labelForFilterKey(key, activeOption()?.filters);

  const formOpen = () => createModalOpen() || editModalOpen();

  return (
    <Box flex={1} p={1} gap={1} bg={palette.BG} className="h-full min-h-0 min-w-0 flex">
      <Paper
        w={260}
        radius={2}
        data-testid="screener-list-panel"
        className="flex-shrink-0 flex flex-col overflow-hidden border border-fin-border"
      >
        <Box className="flex items-center justify-between gap-2 px-3 py-2 h-[36px] flex-shrink-0 border-b border-fin-border bg-fin-surface-alt">
          <Text fw={600} size="xs" data-testid="screener-configs-title" style={{ "font-size": `${typeSize("micro")}px`, "letter-spacing": "0.5px", color: palette.TEXT_MUTED }}>
            CONFIGS
          </Text>
          <Button
            size="xs"
            variant="outline"
            onClick={() => {
              setForm({
                ...EMPTY_FORM,
                columns: ["symbol", "score", "rsi", "day_change", "volume_m", "perf_w", "sector"],
                filters: (["min_rsi", "min_volume_m"] as const).flatMap((key) => {
                  const generated = GENERATED_FILTER_BY_KEY[key];
                  return generated ? [{ ...generated }] : [];
                }),
              });
              setActionError(null);
              setCreateModalOpen(true);
            }}
            data-testid="create-screener-btn"
            style={{ "font-size": `${typeSize("micro")}px`, height: "24px", color: palette.TEXT }}
          >
            + Create
          </Button>
        </Box>
        <ScrollArea h="100%" type="auto">
          <Stack gap={0} p={1}>
            <For each={props.screenerOptions}>
              {(option) => (
                <Box
                  p={1}
                  data-testid={`screener-row-${option.id}`}
                  className={[
                    "rounded-sm cursor-pointer mb-1 border-fin-border",
                    option.id === props.activeScreener ? "bg-fin-surface-alt border" : "bg-transparent border-0",
                  ].join(" ")}
                  onClick={() => props.onScreenerChange(option.id)}
                >
                  <Box className="flex items-center justify-between gap-2 mb-1">
                    <Group gap={1} align="center">
                      <Text size="xs" fw={500} style={{ "font-size": `${typeSize("micro")}px`, color: palette.TEXT }}>
                        {option.label}
                      </Text>
                      <Show when={option.id === props.activeScreener}>
                        <Badge size="xs" color="default" variant="light" data-testid="screener-active-badge">
                          Active
                        </Badge>
                      </Show>
                    </Group>
                    <Group className="gap-1" align="center">
                      <Button
                        size="xs"
                        variant="outline"
                        onClick={(e: MouseEvent) => {
                          e.stopPropagation();
                          openEditModal(option);
                        }}
                        data-testid={`edit-screener-${option.id}`}
                        style={{ "font-size": `${typeSize("micro")}px`, height: "22px", padding: "0 6px", "border-color": palette.BORDER, color: palette.TEXT }}
                      >
                        Edit
                      </Button>
                      <Button
                        size="xs"
                        variant="outline"
                        color="error"
                        onClick={(e: MouseEvent) => {
                          e.stopPropagation();
                          openDeleteConfirm(option.id);
                        }}
                        data-testid={`delete-screener-${option.id}`}
                        style={{ "font-size": `${typeSize("micro")}px`, height: "22px", padding: "0 6px" }}
                      >
                        Del
                      </Button>
                    </Group>
                  </Box>
                </Box>
              )}
            </For>
          </Stack>
        </ScrollArea>
      </Paper>

      <Paper
        data-testid="screener-preview-panel"
        radius={2}
        className="flex-1 min-w-0 flex flex-col overflow-hidden border border-fin-border"
      >
        <Box data-testid="preview-header" className="flex items-center justify-between gap-2 px-3 py-2 h-[36px] flex-shrink-0 border-b border-fin-border bg-fin-surface-alt">
          <Group gap={1} wrap="wrap" data-testid="screener-filters" align="center">
            <Show
              when={activeOption()}
              fallback={
                <Text size="xs" c="dimmed" style={{ "font-size": `${typeSize("micro")}px`, color: palette.TEXT_MUTED }}>
                  Select a screener
                </Text>
              }
            >
              {(active) => (
                <>
                  <Badge size="xs" color="default" variant="light" data-testid="screener-name-badge">
                    {active().label}
                  </Badge>
                  <For each={activeFilterBadges()}>
                    {(entry) => (
                      <Badge size="xs" color="default" variant="light">
                        {filterLabel(entry.key)}: {String(entry.default)}
                      </Badge>
                    )}
                  </For>
                </>
              )}
            </Show>
          </Group>
          <Group gap={1} align="center" className="flex-shrink-0">
            <Text fw={600} size="xs" data-testid="preview-count" style={{ "font-size": `${typeSize("micro")}px`, color: palette.TEXT_MUTED }}>
              PREVIEW ({previewStocks().length})
            </Text>
            <Button
              size="xs"
              variant="outline"
              onClick={() => loadPreview()}
              aria-label="Refresh preview"
              loading={previewLoading()}
              data-testid="preview-refresh-btn"
              style={{ height: "24px", "font-size": `${typeSize("micro")}px` }}
            >
              <IconRefresh size={14} aria-hidden="true" />
            </Button>
          </Group>
        </Box>
        <Show when={actionError()}>
          <Box
            role="alert"
            data-testid="screener-config-error"
            className="border-b border-fin-border px-3 py-1"
          >
            <Text size="xs" c="error">
              {actionError()}
            </Text>
          </Box>
        </Show>
        <Show when={formOpen()}>
          <Box gap={2} bg={palette.BG} className="flex p-3 border-b border-fin-border max-h-[380px] overflow-auto" data-testid="inline-form">
            <Stack gap={1}>
              <Box className="flex items-center justify-between gap-2 mb-1">
                <Text fw={600} size="xs" style={{ "font-size": `${typeSize("micro")}px`, "letter-spacing": "0.5px", color: palette.TEXT_MUTED }}>{editModalOpen() ? "EDIT SCREENER" : "NEW SCREENER"}</Text>
                <Button size="xs" variant="subtle" aria-label="Close screener form" onClick={() => { setCreateModalOpen(false); setEditModalOpen(false); setEditingScreener(null); setForm(EMPTY_FORM); }} style={{ height: "22px" }}><IconX size={12} aria-hidden="true" /></Button>
              </Box>
              <ToolbarRow gap={8} wrap={false}>
                <Box className="flex-1 min-w-0">
                  <TextInput label="Name" data-testid="screener-name-input" placeholder="e.g., My Screener" value={form().label} onChange={(val) => setForm({ ...form(), label: val })} size="xs" style={{ width: "100%" }} />
                </Box>
                <Box className="flex-1 min-w-0">
                  <TextInput label="Description" placeholder="Brief description" value={form().description} onChange={(val) => setForm({ ...form(), description: val })} size="xs" style={{ width: "100%" }} />
                </Box>
              </ToolbarRow>
              <Text size="xs" fw={600} style={{ "font-size": `${typeSize("micro")}px`, "letter-spacing": "0.5px", color: palette.TEXT_MUTED }}>Indicators</Text>
              <ToolbarRow gap={8}>
                <For each={Object.keys(INDICATOR_FILTER_KEYS)}>
                  {(ind) => (
                    <Checkbox
                      label={ind}
                      checked={form().indicators.includes(ind)}
                      onChange={(checked) => handleIndicatorToggle(ind, checked)}
                      size="xs"
                    />
                  )}
                </For>
              </ToolbarRow>
              <Show when={form().filters.length > 0}>
                <Text size="xs" fw={600} style={{ "font-size": `${typeSize("micro")}px`, "letter-spacing": "0.5px", color: palette.TEXT_MUTED }}>Filters</Text>
                <ToolbarRow gap={8}><For each={form().filters}>{renderFilterInput}</For></ToolbarRow>
              </Show>
              <ToolbarRow gap={8} wrap={false}>
                <Box className="flex-1 min-w-0">
                  <Select label="Sort Column" data={ALL_COLUMNS.map((c) => ({ value: c.key, label: c.label }))} value={form().defaultSortColumn} onChange={(val) => setForm({ ...form(), defaultSortColumn: val || "score" })} size="xs" style={{ width: "100%" }} />
                </Box>
                <Box className="flex-1 min-w-0">
                  <Select label="Direction" data={[{ value: "desc", label: "Desc ↓" }, { value: "asc", label: "Asc ↑" }]} value={form().defaultSortDirection} onChange={(val) => setForm({ ...form(), defaultSortDirection: (val as "asc" | "desc") || "desc" })} size="xs" style={{ width: "100%" }} />
                </Box>
              </ToolbarRow>
              <Box className="flex justify-end gap-2 pt-2 border-t border-fin-border mt-2">
                <Button size="xs" variant="outline" onClick={() => { setCreateModalOpen(false); setEditModalOpen(false); setEditingScreener(null); setForm(EMPTY_FORM); }} data-testid="cancel-create-btn">Cancel</Button>
                {/* @/ui Button reads `disabled` once at construction, so it is keyed on the form to pick up edits */}
                <Show when={form()} keyed>
                  {(current) => (
                    <Button size="xs" data-testid="confirm-create-btn" onClick={() => (editModalOpen() ? handleUpdate() : handleCreate())} disabled={!current.label || current.columns.length === 0} loading={saving()}>{editModalOpen() ? "Update" : "Create"}</Button>
                  )}
                </Show>
              </Box>
            </Stack>
          </Box>
        </Show>
        <Show when={deleteConfirmOpen()}>
          <Box className="p-3 border-b border-fin-border flex items-center justify-between gap-2" style={{ "background-color": withAlpha(palette.NEGATIVE, 0.08) }}>
            <Text size="xs" style={{ color: palette.NEGATIVE }}>Delete “{deletingLabel()}”?</Text>
            <ToolbarRow gap={8}>
              <Button size="xs" variant="outline" onClick={() => { setDeleteConfirmOpen(false); setDeletingId(null); }}>Cancel</Button>
              <Button size="xs" color="error" onClick={handleDelete} loading={saving()}>Delete</Button>
            </ToolbarRow>
          </Box>
        </Show>
        <Box className="flex-1 overflow-auto p-2 min-h-0">
          <Switch>
            <Match when={previewLoading()}>
              <Stack gap={1} data-testid="preview-loading" role="status" aria-label="Loading preview">
                <Skeleton h={28} radius={1} />
                <Skeleton h={20} />
                <Skeleton h={20} />
                <Skeleton h={20} />
                <Skeleton h={20} />
              </Stack>
            </Match>
            <Match when={previewStocks().length === 0}>
              <Text size="sm" c="dimmed" ta="center" py="xl" data-testid="preview-empty">
                No stocks
              </Text>
            </Match>
            <Match when={previewStocks().length > 0}>
              <ScreenerTable
                stocks={previewStocks()}
                columns={columnDefs()}
                onSymbolClick={(symbol) => props.onSymbolClick?.(symbol)}
                testId="preview-table"
              />
            </Match>
          </Switch>
        </Box>
      </Paper>
    </Box>
  );
}
