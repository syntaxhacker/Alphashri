import { createMemo, createSignal, For, Show } from "solid-js";
import { Box, Chip, Select, Text, TextInput, Tooltip } from "@/ui";
import { IconX, IconBookmarkPlus } from "@/ui/icons";
import { BUILTIN_PRESETS, type PatternPreset } from "@/config/patternCatalog";
import type { PatternFilters } from "@/types/chartPatterns";

export const PATTERN_PRESETS_STORAGE_KEY = "alphashri.patternPresets";

export interface PatternPresetsProps {
  filters: PatternFilters;
  applyFilters: (filters: Partial<PatternFilters>) => void;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** localStorage is user-writable; reject rows that cannot satisfy the chip contract. */
function isPatternPreset(value: unknown): value is PatternPreset {
  if (!isRecord(value)) return false;
  return (
    typeof value.id === "string" &&
    value.id.length > 0 &&
    typeof value.name === "string" &&
    value.name.length > 0 &&
    isRecord(value.filters)
  );
}

function readSavedPresets(): PatternPreset[] {
  if (typeof window === "undefined") return [];
  try {
    const raw = window.localStorage.getItem(PATTERN_PRESETS_STORAGE_KEY);
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.filter(isPatternPreset) : [];
  } catch {
    return [];
  }
}

function writeSavedPresets(presets: PatternPreset[]): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(PATTERN_PRESETS_STORAGE_KEY, JSON.stringify(presets));
  } catch {
    // Storage may be unavailable (private mode / quota) — keep in-memory state.
  }
}

function newPresetId(): string {
  return `preset_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`;
}

function sameValue(a: unknown, b: unknown): boolean {
  if (Array.isArray(a) || Array.isArray(b)) {
    if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false;
    return a.every((item, i) => item === b[i]);
  }
  return a === b;
}

/**
 * A preset is a filter state, not a universe. Applying one preserves the
 * current symbol scope in `applyDraftPreset`, so storing it here would only
 * promise a restore the apply path ignores.
 */
function snapshotFilters(filters: PatternFilters): Partial<PatternFilters> {
  const snapshot = JSON.parse(JSON.stringify(filters)) as Partial<PatternFilters>;
  delete snapshot.symbol;
  delete snapshot.symbols;
  return snapshot;
}

function presetIsActive(current: PatternFilters, patch: Partial<PatternFilters>): boolean {
  if (!patch || typeof patch !== "object") return false;
  return (Object.keys(patch) as Array<keyof PatternFilters>).every((key) =>
    sameValue(current[key], patch[key]),
  );
}

const ICON_BUTTON_CLASS =
  "inline-flex size-6 items-center justify-center rounded border-0 bg-transparent p-0 text-fin-text-muted transition-colors hover:bg-fin-surface-alt hover:text-fin-text disabled:cursor-not-allowed disabled:opacity-50";

interface StagedPreset {
  name: string;
  /** Deep-cloned draft taken just before the preset was applied, for revert. */
  snapshot: Partial<PatternFilters>;
}

export function PatternPresets(props: PatternPresetsProps) {
  const [saved, setSaved] = createSignal<PatternPreset[]>(readSavedPresets());
  const [naming, setNaming] = createSignal(false);
  const [name, setName] = createSignal("");
  // The preset select snaps back to its placeholder after applying, so without
  // this the staged draft gave no sign of which preset produced it. The modal
  // unmounts this component on close, scoping the chip to one modal session.
  const [staged, setStaged] = createSignal<StagedPreset | null>(null);

  const persist = (next: PatternPreset[]): void => {
    setSaved(next);
    writeSavedPresets(next);
  };

  const apply = (presetName: string, patch: Partial<PatternFilters>): void => {
    setStaged({ name: presetName, snapshot: snapshotFilters(props.filters) });
    props.applyFilters({ ...patch });
  };

  const clearStaged = (): void => {
    const current = staged();
    if (!current) return;
    setStaged(null);
    props.applyFilters(JSON.parse(JSON.stringify(current.snapshot)) as Partial<PatternFilters>);
  };

  const handleSave = (): void => {
    const trimmed = name().trim();
    if (!trimmed) return;
    const snapshot = snapshotFilters(props.filters);
    const preset: PatternPreset = { id: newPresetId(), name: trimmed, filters: snapshot };
    persist([...saved(), preset]);
    setName("");
    setNaming(false);
  };

  const handleDelete = (id: string): void => {
    persist(saved().filter((preset) => preset.id !== id));
  };

  const handleSelect = (value: string | null): void => {
    if (!value) return;
    const found = saved().find((preset) => preset.id === value);
    if (found) apply(found.name, found.filters);
  };

  const selectData = createMemo(() => [
    ...BUILTIN_PRESETS.map((preset) => ({
      value: `builtin:${preset.id}`,
      label: preset.name,
    })),
    ...saved().map((preset) => ({ value: `saved:${preset.id}`, label: preset.name })),
  ]);

  const savedSelectData = createMemo(() =>
    saved().map((preset) => ({ value: preset.id, label: preset.name })),
  );

  const nameIsEmpty = () => name().trim().length === 0;

  return (
    <Box
      data-testid="patterns-presets"
      className="flex min-w-0 flex-col gap-1.5"
    >
      <Box data-testid="patterns-preset-select">
        <Select
          data={selectData()}
          value=""
          onChange={(value) => {
            if (!value) return;
            if (value.startsWith("builtin:")) {
              const found = BUILTIN_PRESETS.find((preset) => preset.id === value.slice(8));
              if (found) apply(found.name, found.filters);
            } else if (value.startsWith("saved:")) {
              handleSelect(value.slice(6));
            }
          }}
          size="xs"
          placeholder="Apply preset…"
          aria-label="Presets"
          data-testid="patterns-preset-select-input"
        />
      </Box>

      <Show when={staged()}>
        {(current) => (
          <Box
            className="flex min-w-0 items-center gap-1"
            data-testid="patterns-preset-staged"
            title="Clear staged preset and restore the filters from before it was applied"
          >
            <Chip
              size="xs"
              variant="light"
              checked
              onClick={clearStaged}
              data-testid="patterns-preset-staged-chip"
            >
              {`Preset: ${current().name} ×`}
            </Chip>
          </Box>
        )}
      </Show>

      <Show when={saved().length > 0}>
        <Select
          data={savedSelectData()}
          value=""
          onChange={(value) => handleSelect(value as string | null)}
          size="sm"
          placeholder="Saved presets"
          aria-label="Saved presets"
          data-testid="patterns-preset-saved"
        />
        <Box className="flex flex-wrap gap-1" data-testid="patterns-preset-saved-list">
          <For each={saved()}>
            {(preset) => (
              <Box
                className="inline-flex min-w-0 items-center gap-0.5"
              >
                <Chip
                  size="xs"
                  variant="light"
                  checked={presetIsActive(props.filters, preset.filters)}
                  onClick={() => apply(preset.name, preset.filters)}
                  data-testid={`patterns-preset-apply-${preset.id}`}
                >
                  {preset.name}
                </Chip>
                <Tooltip label={`Delete ${preset.name}`}>
                  <button
                    type="button"
                    aria-label={`Delete ${preset.name}`}
                    onClick={() => handleDelete(preset.id)}
                    data-testid={`patterns-preset-delete-${preset.id}`}
                    className={`${ICON_BUTTON_CLASS} text-fin-negative`}
                  >
                    <IconX size={12} />
                  </button>
                </Tooltip>
              </Box>
            )}
          </For>
        </Box>
      </Show>

      <Show when={naming()} fallback={
        <Tooltip label="Save current filters as a preset (symbol scope excluded)">
          <button
            type="button"
            aria-label="Save current filters as a preset (symbol scope excluded)"
            onClick={() => setNaming(true)}
            data-testid="patterns-preset-save"
            className={`${ICON_BUTTON_CLASS} size-7 self-start`}
          >
            <IconBookmarkPlus size={14} />
          </button>
        </Tooltip>
      }>
        <Box className="flex min-w-0 flex-col gap-1">
          <Box className="flex min-w-0 items-center gap-1">
            <label
              htmlFor="patterns-preset-name-input"
              className="absolute h-px w-px overflow-hidden whitespace-nowrap border-0 p-0 [clip:rect(0_0_0_0)]"
            >
              Preset name
            </label>
            <TextInput
              id="patterns-preset-name-input"
              value={name()}
              onChange={setName}
              size="sm"
              placeholder="Preset name"
              data-testid="patterns-preset-name"
              w={140}
            />
            <button
              type="button"
              onClick={handleSave}
              disabled={nameIsEmpty()}
              data-testid="patterns-preset-name-save"
              className="inline-flex h-7 items-center rounded-fin bg-fin-primary px-2 text-xs font-semibold text-fin-bg transition-colors hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-50"
            >
              Save
            </button>
          </Box>
          <Show when={nameIsEmpty()}>
            <Text size="xs" c="dimmed" data-testid="patterns-preset-name-hint">
              Enter a name to save this preset.
            </Text>
          </Show>
        </Box>
      </Show>
    </Box>
  );
}
