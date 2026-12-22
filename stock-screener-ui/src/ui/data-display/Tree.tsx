import {
  createContext,
  createEffect,
  createMemo,
  createSignal,
  For,
  onCleanup,
  Show,
  splitProps,
  useContext,
} from "solid-js";
import { cn } from "../cn";
import { IconChevronRight } from "../icons";
import { selectedPaint } from "../selection";
import type { UITreeProps, UITreeNode } from "../types";

type TreeContextValue = {
  expandedSet: () => Set<string>;
  onToggle: (value: string) => void;
  onNodeClick?: (node: UITreeNode) => void;
  levelOffset: number;
  visibleNodes: () => UITreeNode[];
  parentOf: (value: string) => UITreeNode | undefined;
  isActive: (value: string) => boolean;
  setActive: (value: string) => void;
  focusValue: (value: string | undefined) => void;
  registerNode: (value: string, el: HTMLElement | null) => void;
  selectValue: (value: string) => void;
  selectedValue: () => string | undefined;
};

const TreeContext = createContext<TreeContextValue>();

function useTreeContext() {
  const ctx = useContext(TreeContext);
  if (!ctx) throw new Error("TreeNode must be used within Tree");
  return ctx;
}

/** Decorative only: the treeitem owns expansion semantics and keyboard handling. */
function Chevron(props: { expanded: () => boolean }) {
  return (
    <span
      className="inline-flex items-center justify-center p-0 w-[22px] h-[22px] shrink-0 text-fin-text-muted transition-transform duration-150"
      style={{ transform: props.expanded() ? "rotate(90deg)" : undefined }}
      aria-hidden="true"
    >
      <IconChevronRight size={16} aria-hidden="true" />
    </span>
  );
}

type TreeNodeProps = {
  node: UITreeNode;
  level: number;
  posInSet: number;
  setSize: number;
  renderNode?: UITreeProps["renderNode"];
};

function TreeNode(props: TreeNodeProps) {
  const ctx = useTreeContext();
  const value = props.node.value;
  onCleanup(() => ctx.registerNode(value, null));

  const hasChildren = () => !!(props.node.children && props.node.children.length > 0);
  const disabled = () => props.node.disabled === true;
  const expanded = createMemo(() => ctx.expandedSet().has(value));
  const paddingLeft = () => props.level * ctx.levelOffset;

  const activate = () => {
    if (disabled()) return;
    ctx.selectValue(value);
    ctx.onNodeClick?.(props.node);
    if (hasChildren()) ctx.onToggle(value);
  };

  const handleClick = (e: MouseEvent) => {
    // Children are nested inside their parent treeitem; without this a click on
    // a descendant would also toggle every ancestor on the way to the root.
    e.stopPropagation();
    if (disabled()) return;
    ctx.setActive(value);
    activate();
  };

  const handleKeyDown = (e: KeyboardEvent) => {
    // Not focusable, but never trap Tab if focus lands here programmatically.
    if (disabled()) return;
    const nodes = ctx.visibleNodes();
    const index = nodes.findIndex((n) => n.value === value);
    if (index < 0) return;

    let next: string | undefined;
    switch (e.key) {
      case "ArrowDown":
        next = nodes[Math.min(index + 1, nodes.length - 1)]?.value;
        break;
      case "ArrowUp":
        next = nodes[Math.max(index - 1, 0)]?.value;
        break;
      case "Home":
        next = nodes[0]?.value;
        break;
      case "End":
        next = nodes[nodes.length - 1]?.value;
        break;
      case "ArrowRight":
        if (!hasChildren()) {
          // A leaf has nowhere to go; still cancel the browser's horizontal
          // page scroll, or Right inside the tree scrolls the layout sideways.
          e.preventDefault();
          return;
        }
        if (!expanded()) {
          e.preventDefault();
          e.stopPropagation();
          ctx.onToggle(value);
          return;
        }
        next = props.node.children?.[0]?.value;
        break;
      case "ArrowLeft":
        if (hasChildren() && expanded()) {
          e.preventDefault();
          e.stopPropagation();
          ctx.onToggle(value);
          return;
        }
        next = ctx.parentOf(value)?.value;
        break;
      case "Enter":
      case " ":
      case "Spacebar":
        e.preventDefault();
        e.stopPropagation();
        activate();
        return;
      default:
        return;
    }

    e.preventDefault();
    e.stopPropagation();
    if (next) ctx.focusValue(next);
  };

  const isSelected = () => ctx.selectedValue() === value;
  /**
   * The treeitem is a column: one row (toggle + label) and, below it, the
   * child group. Keeping them in a row made the group share the row's width,
   * squeezing the parent label to nothing once a branch expanded.
   */
  const nodeCls = () => cn("ui-tree-node group flex flex-col min-w-0");
  const rowCls = () =>
    cn(
      "ui-tree-node-row",
      "flex w-full min-w-0 items-center gap-2 cursor-pointer select-none rounded-sm py-0.5 pr-1 text-ui-label hover:bg-fin-surface-alt",
      // The treeitem owns focus, so the ring has to be keyed off its
      // focus-visible state rather than a child's.
      "group-focus-visible:outline-none group-focus-visible:ring-2 group-focus-visible:ring-inset group-focus-visible:ring-[var(--color-fin-state-focus)]",
      // Selection is a state, not just an ARIA attribute: the shared wash + ink
      // plus a primary rail. The rail is the selected edge in a list row.
      isSelected()
        ? `${selectedPaint()} shadow-[inset_2px_0_0_0_var(--color-fin-primary)]`
        : "text-fin-text",
      // The active descendant (keyboard cursor) gets the shared hover wash so
      // moving aria-activedescendant is visible, not just announced.
      "data-[active=true]:bg-fin-surface-alt",
      disabled() ? "opacity-50 cursor-not-allowed hover:bg-transparent" : "",
    );

  return (
    <li
      role="treeitem"
      ref={(el) => ctx.registerNode(value, el)}
      tabIndex={disabled() ? -1 : ctx.isActive(value) ? 0 : -1}
      aria-expanded={hasChildren() ? expanded() : undefined}
      aria-selected={ctx.selectedValue() === value}
      aria-disabled={disabled() || undefined}
      aria-level={props.level + 1}
      aria-posinset={props.posInSet}
      aria-setsize={props.setSize}
      className={nodeCls()}
      style={{ "padding-left": `${paddingLeft()}px` }}
      onClick={handleClick}
      onKeyDown={handleKeyDown}
      onFocus={() => ctx.setActive(value)}
    >
      <span className={rowCls()}>
        {hasChildren() && <Chevron expanded={expanded} />}
        {!hasChildren() && <span className="w-[22px] shrink-0" />}
        <span className="flex-1 min-w-0">
          {props.renderNode
            ? props.renderNode({
                node: props.node,
                expanded: expanded(),
                hasChildren: hasChildren(),
                level: props.level,
                elementProps: {},
              } as any)
            : props.node.label}
        </span>
      </span>
      <Show when={hasChildren() && expanded()}>
        <ul role="group" className="list-none p-0 m-0 pl-2 ml-[10px] border-l border-fin-border-subtle">
          <For each={props.node.children}>
            {(child, i) => (
              <TreeNode
                node={child}
                level={props.level + 1}
                posInSet={i() + 1}
                setSize={props.node.children!.length}
                renderNode={props.renderNode}
              />
            )}
          </For>
        </ul>
      </Show>
    </li>
  );
}

export function Tree(props: UITreeProps) {
  const [known, rest] = splitProps(props, [
    "data",
    "tree",
    "expanded",
    "onExpandedChange",
    "onNodeClick",
    "levelOffset",
    "renderNode",
    "className",
    "style",
    "id",
    "data-testid",
  ]);

  const levelOffset = known.levelOffset ?? 16;

  const treeExpanded = createMemo(() => {
    const t = known.tree;
    if (!t) return undefined;
    if (t.expandedState) return Object.keys(t.expandedState).filter((k) => (t.expandedState as any)[k]);
    return typeof t.expanded === "function" ? (t.expanded as () => string[])() : t.expanded;
  });

  const isControlled = createMemo(() => known.expanded !== undefined || treeExpanded() !== undefined);
  const controlled = createMemo(() => known.expanded ?? treeExpanded());

  const [internalValue, setInternal] = createSignal<string[]>(controlled() ?? []);
  const expandedArray = createMemo(() => (isControlled() ? (controlled() as string[]) : internalValue()));
  const expandedSet = createMemo(() => new Set(expandedArray()));

  const handleToggle = (value: string) => {
    const next = expandedSet().has(value) ? expandedArray().filter((v) => v !== value) : [...expandedArray(), value];
    if (!isControlled()) setInternal(next);
    known.onExpandedChange?.(next);
    known.tree?.setExpanded?.(next);
  };

  const nodeEls = new Map<string, HTMLElement>();
  const [activeValue, setActiveValue] = createSignal<string | undefined>(known.data?.[0]?.value);
  const [selectedValue, setSelectedValue] = createSignal<string | undefined>();

  const visibleNodes = createMemo(() => {
    const out: UITreeNode[] = [];
    const walk = (nodes: UITreeNode[]) => {
      for (const node of nodes ?? []) {
        out.push(node);
        if (node.children?.length && expandedSet().has(node.value)) walk(node.children);
      }
    };
    walk(known.data ?? []);
    return out;
  });

  const parentMap = createMemo(() => {
    const map = new Map<string, UITreeNode | undefined>();
    const walk = (nodes: UITreeNode[], parent?: UITreeNode) => {
      for (const node of nodes ?? []) {
        map.set(node.value, parent);
        walk(node.children ?? [], node);
      }
    };
    walk(known.data ?? []);
    return map;
  });

  createEffect(() => {
    const current = activeValue();
    if (current && !visibleNodes().some((n) => n.value === current)) {
      setActiveValue(visibleNodes()[0]?.value);
    }
  });

  const registerNode = (value: string, el: HTMLElement | null) => {
    if (el) nodeEls.set(value, el);
    else nodeEls.delete(value);
  };

  const focusValue = (value: string | undefined) => {
    if (!value) return;
    setActiveValue(value);
    nodeEls.get(value)?.focus();
  };

  const ctx: TreeContextValue = {
    expandedSet,
    onToggle: handleToggle,
    onNodeClick: known.onNodeClick,
    levelOffset,
    visibleNodes,
    parentOf: (value) => parentMap().get(value),
    isActive: (value) => (activeValue() ?? visibleNodes()[0]?.value) === value,
    setActive: setActiveValue,
    focusValue,
    registerNode,
    selectValue: setSelectedValue,
    selectedValue,
  };

  const cls = cn("ui-tree", "list-none p-0 m-0 text-ui-label", known.className);

  return (
    <TreeContext.Provider value={ctx}>
      <ul
        id={known.id}
        className={cls}
        style={known.style as Record<string, string | undefined>}
        data-testid={known["data-testid"]}
        {...(rest as Record<string, unknown>)}
        role="tree"
      >
        <For each={known.data}>
          {(node, i) => (
            <TreeNode
              node={node}
              level={0}
              posInSet={i() + 1}
              setSize={known.data.length}
              renderNode={known.renderNode}
            />
          )}
        </For>
      </ul>
    </TreeContext.Provider>
  );
}
