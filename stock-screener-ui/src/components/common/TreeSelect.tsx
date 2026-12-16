import { For, Show, createEffect, createMemo, createSignal, onCleanup, onMount, untrack } from "solid-js";
import type { IndiaTreeNode } from "@/config/indianMarketTree";

export interface TreeSelectProps {
  tree: IndiaTreeNode[];
  value: string[];
  onChange: (next: string[]) => void;
  placeholder?: string;
  testId?: string;
  maxChips?: number;
  defaultOpen?: boolean;
}

function isGroup(node: IndiaTreeNode): boolean {
  return !!node.children && node.children.length > 0;
}

function leafCount(node: IndiaTreeNode): number {
  if (!isGroup(node)) return 1;
  return (node.children ?? []).reduce((sum, child) => sum + leafCount(child), 0);
}

function collectLeaves(nodes: IndiaTreeNode[], out: IndiaTreeNode[] = []): IndiaTreeNode[] {
  for (const node of nodes) {
    if (isGroup(node)) collectLeaves(node.children ?? [], out);
    else out.push(node);
  }
  return out;
}

function filterNodes(nodes: IndiaTreeNode[], query: string): IndiaTreeNode[] {
  if (!query) return nodes;
  const out: IndiaTreeNode[] = [];
  for (const node of nodes) {
    if (isGroup(node)) {
      const children = filterNodes(node.children ?? [], query);
      if (children.length > 0) out.push({ ...node, children });
    } else if (
      node.label.toLowerCase().includes(query) ||
      (node.hint ?? "").toLowerCase().includes(query)
    ) {
      out.push(node);
    }
  }
  return out;
}

export function TreeSelect(props: TreeSelectProps) {
  const tid = () => props.testId ?? "tree-select";
  const [open, setOpen] = createSignal(props.defaultOpen ?? false);
  const [query, setQuery] = createSignal("");
  const [collapsed, setCollapsed] = createSignal<string[]>([]);

  let rootEl: HTMLDivElement | undefined;
  let searchEl: HTMLInputElement | undefined;

  createEffect(() => {
    if (!open()) return;
    queueMicrotask(() => {
      if (open()) searchEl?.focus();
    });
  });

  const search = createMemo(() => query().trim().toLowerCase());
  const visibleTree = createMemo(() => filterNodes(props.tree, search()));
  const leavesById = createMemo(() => new Map(collectLeaves(props.tree).map((n) => [n.id, n])));
  const selectedNodes = createMemo(() =>
    props.value.map(
      (id) => leavesById().get(id) ?? ({ id, label: id, kind: "sector" } as IndiaTreeNode),
    ),
  );
  const chipLimit = () => Math.max(0, props.maxChips ?? 2);
  const visibleChips = createMemo(() => selectedNodes().slice(0, chipLimit()));
  const overflowCount = createMemo(() => Math.max(0, selectedNodes().length - chipLimit()));
  const selectedSet = createMemo(() => new Set(props.value));

  const close = () => {
    setOpen(false);
    setQuery("");
  };

  onMount(() => {
    const onDocMouseDown = (event: MouseEvent) => {
      if (!open()) return;
      const target = event.target as Node | null;
      if (target && rootEl?.contains(target)) return;
      close();
    };
    const onDocKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape" && open()) close();
    };
    document.addEventListener("mousedown", onDocMouseDown);
    document.addEventListener("keydown", onDocKeyDown);
    onCleanup(() => {
      document.removeEventListener("mousedown", onDocMouseDown);
      document.removeEventListener("keydown", onDocKeyDown);
    });
  });

  const toggleLeaf = (id: string) => {
    // Handler runs with Owner=null: reading props.value here invokes the parent's
    // lazy getter, and conditional getters compile to a memo created on read —
    // an ownerless computation that warns and leaks. selectedSet already holds
    // the current value in an owned memo, so derive from it instead.
    const current = [...selectedSet()];
    const next = current.includes(id) ? current.filter((v) => v !== id) : [...current, id];
    untrack(() => props.onChange(next));
  };

  const toggleGroup = (id: string) => {
    setCollapsed((prev) => (prev.includes(id) ? prev.filter((v) => v !== id) : [...prev, id]));
  };

  const isExpanded = (node: IndiaTreeNode) => search() !== "" || !collapsed().includes(node.id);

  function TreeRows(rowProps: { nodes: IndiaTreeNode[]; depth: number }) {
    return (
      <For each={rowProps.nodes}>
        {(node) => (
          <Show
            when={isGroup(node)}
            fallback={
              <button
                type="button"
                data-testid={`${tid()}-leaf-${node.id}`}
                data-selected={selectedSet().has(node.id) ? "true" : "false"}
                aria-pressed={selectedSet().has(node.id)}
                aria-label={node.label}
                title={node.hint ?? node.label}
                onClick={() => toggleLeaf(node.id)}
                class={`flex w-full items-center gap-2 rounded-fin px-1 py-1 text-left text-ui-body hover:bg-fin-surface-alt ${
                  selectedSet().has(node.id)
                    ? "bg-fin-state-selected text-fin-text"
                    : "text-fin-text"
                }`}
                style={{ "padding-left": `${rowProps.depth * 16 + 8}px` }}
              >
                <span
                  aria-hidden="true"
                  data-part="tree-select-checkbox"
                  class={`flex h-4 w-4 shrink-0 items-center justify-center rounded-sm border text-ui-micro leading-none ${
                    selectedSet().has(node.id)
                      ? "border-fin-positive bg-fin-positive text-fin-bg"
                      : "border-fin-border-control bg-fin-surface text-fin-text"
                  }`}
                >
                  <Show when={selectedSet().has(node.id)}>✓</Show>
                </span>
                <span class="min-w-0 flex-1 truncate">{node.label}</span>
                <Show when={node.hint}>
                  <span
                    title={node.hint}
                    class="max-w-24 shrink-0 truncate text-ui-micro text-fin-text-muted"
                  >
                    {node.hint}
                  </span>
                </Show>
              </button>
            }
          >
            <button
              type="button"
              data-testid={`${tid()}-group-${node.id}`}
              aria-expanded={isExpanded(node)}
              onClick={() => toggleGroup(node.id)}
              class="flex w-full items-center gap-1 rounded-fin px-1 py-1 text-left text-ui-body text-fin-text hover:bg-fin-surface-alt"
              style={{ "padding-left": `${rowProps.depth * 16 + 8}px` }}
            >
              <span
                aria-hidden="true"
                data-testid={`${tid()}-toggle-${node.id}`}
                class={`shrink-0 text-ui-micro leading-none text-fin-text-muted motion-safe:transition-transform ${
                  isExpanded(node) ? "rotate-90" : ""
                }`}
              >
                ›
              </span>
              <span class="min-w-0 flex-1 truncate font-medium">{node.label}</span>
              <span
                data-testid={`${tid()}-count-${node.id}`}
                class="shrink-0 text-ui-micro tabular-nums text-fin-text-muted"
              >
                {leafCount(node)}
              </span>
            </button>
            <Show when={isExpanded(node)}>
              <TreeRows nodes={node.children ?? []} depth={rowProps.depth + 1} />
            </Show>
          </Show>
        )}
      </For>
    );
  }

  return (
    <div ref={(el) => (rootEl = el)} class="relative w-full min-w-0" data-testid={tid()}>
      <button
        type="button"
        data-testid={`${tid()}-trigger`}
        aria-haspopup="listbox"
        aria-expanded={open()}
        aria-controls={`${tid()}-panel`}
        onClick={() => (open() ? close() : setOpen(true))}
        class="flex w-full min-w-0 items-center gap-2 rounded-fin border border-fin-border-control bg-fin-surface px-2 py-1.5 text-left text-ui-body text-fin-text"
        style={{ "min-height": "34px" }}
      >
        <span class="flex min-w-0 flex-1 flex-nowrap items-center gap-1">
          <Show
            when={selectedNodes().length > 0}
            fallback={
              <span class="min-w-0 truncate text-fin-text-muted">
                {props.placeholder ?? "Select…"}
              </span>
            }
          >
            <For each={visibleChips()}>
              {(node) => (
                <span
                  data-testid={`${tid()}-chip-${node.id}`}
                  class="inline-flex min-w-0 shrink items-center gap-1 rounded-fin border border-fin-border-control bg-fin-surface-alt px-1.5 py-0.5 text-ui-micro leading-none text-fin-text"
                >
                  <span class="min-w-0 truncate" title={node.label}>
                    {node.label}
                  </span>
                  <span
                    role="button"
                    tabindex={-1}
                    aria-label={`Remove ${node.label}`}
                    data-testid={`${tid()}-chip-remove-${node.id}`}
                    class="shrink-0 leading-none text-fin-text-muted hover:text-fin-text"
                    onClick={(event) => {
                      event.stopPropagation();
                      toggleLeaf(node.id);
                    }}
                  >
                    ×
                  </span>
                </span>
              )}
            </For>
            <Show when={overflowCount() > 0}>
              <span
                data-testid={`${tid()}-overflow`}
                title={selectedNodes()
                  .slice(chipLimit())
                  .map((n) => n.label)
                  .join(", ")}
                class="inline-flex shrink-0 items-center rounded-fin border border-fin-border-control bg-fin-surface-alt px-1.5 py-0.5 text-ui-micro leading-none text-fin-text-muted"
              >
                {`+${overflowCount()} more`}
              </span>
            </Show>
          </Show>
        </span>
        <span
          aria-hidden="true"
          class={`shrink-0 text-ui-micro leading-none text-fin-text-muted motion-safe:transition-transform ${
            open() ? "rotate-180" : ""
          }`}
        >
          ⌄
        </span>
      </button>
      <Show when={open()}>
        <div
          id={`${tid()}-panel`}
          role="listbox"
          aria-multiselectable="true"
          aria-label="Market tree"
          data-testid={`${tid()}-panel`}
          class="absolute left-0 top-full mt-1 flex w-80 max-w-full flex-col overflow-hidden rounded-fin border border-fin-border bg-fin-surface text-fin-text"
          style={{ "z-index": "1300", "box-shadow": "var(--elevation-1)" }}
        >
          <div class="shrink-0 border-b border-fin-border p-2">
            <input
              ref={(el) => (searchEl = el)}
              type="text"
              value={query()}
              placeholder="Search"
              aria-label="Search"
              data-testid={`${tid()}-search`}
              onInput={(event) => setQuery(event.currentTarget.value)}
              class="w-full rounded-fin border border-fin-border-control bg-fin-surface-alt px-2 py-1 text-ui-body text-fin-text outline-none placeholder:text-fin-text-muted"
            />
          </div>
          <div class="max-h-64 min-h-0 overflow-y-auto p-1">
            <Show
              when={visibleTree().length > 0}
              fallback={
                <span
                  data-testid={`${tid()}-empty`}
                  class="block px-2 py-2 text-ui-body text-fin-text-muted"
                >
                  No matches
                </span>
              }
            >
              <TreeRows nodes={visibleTree()} depth={0} />
            </Show>
          </div>
          <div class="flex shrink-0 items-center justify-between gap-2 border-t border-fin-border px-2 py-1.5">
            <span
              data-testid={`${tid()}-selected-count`}
              class="text-ui-micro tabular-nums text-fin-text-muted"
            >
              {`${props.value.length} selected`}
            </span>
            <span class="flex items-center gap-1">
              <button
                type="button"
                data-testid={`${tid()}-clear`}
                disabled={props.value.length === 0}
                onClick={() => untrack(() => props.onChange([]))}
                class="rounded-fin border border-fin-border-control bg-fin-surface px-2 py-0.5 text-ui-micro text-fin-text hover:bg-fin-surface-alt disabled:cursor-not-allowed disabled:opacity-50"
              >
                Clear
              </button>
              <button
                type="button"
                data-testid={`${tid()}-done`}
                onClick={() => close()}
                class="rounded-fin border border-fin-border-control bg-fin-surface-alt px-2 py-0.5 text-ui-micro text-fin-text hover:bg-fin-surface"
              >
                Done
              </button>
            </span>
          </div>
        </div>
      </Show>
    </div>
  );
}
