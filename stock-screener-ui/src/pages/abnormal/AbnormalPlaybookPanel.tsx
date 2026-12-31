import { For, Show, createEffect, createMemo, createSignal, onCleanup, type JSX } from "solid-js";
import { Alert, Badge, Box, Button, Loader, SimpleGrid, Text, ToolbarRow } from "@/ui";
import { CompactPanel, CompactStat, CompactStatGrid } from "@/components/common/compact";
import { fetchAbnormalPlaybook, type AbnormalPlaybook } from "@/api/abnormalRadar";
import { isSafeSourceUrl } from "@/components/catalyst/catalystRows";
import { PlaybookTimeline, formatPlaybookIstStamp } from "@/components/abnormal/PlaybookTimeline";
import { PlaybookBookLadder } from "@/components/abnormal/PlaybookBookLadder";

export interface AbnormalPlaybookPanelProps {
  symbol: string;
  onClose: () => void;
}

const SEVERITY_TONE: Record<string, "info" | "warning" | "error"> = {
  info: "info",
  warning: "warning",
  high: "error",
  critical: "error",
};

function finite(value: unknown): number | null {
  if (value == null || typeof value === "boolean") return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

function text(value: unknown): string {
  return typeof value === "string" && value.trim() !== "" ? value : "";
}

function record(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function rows(value: unknown): Array<Record<string, unknown>> {
  return Array.isArray(value)
    ? value.filter((item): item is Record<string, unknown> => !!item && typeof item === "object")
    : [];
}

function formatPrice(value: unknown): string {
  const n = finite(value);
  return n == null ? "—" : n.toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

function formatInt(value: unknown): string {
  const n = finite(value);
  return n == null ? "—" : n.toLocaleString("en-IN", { maximumFractionDigits: 0 });
}

function formatPct(value: unknown, signed = false): string {
  const n = finite(value);
  if (n == null) return "—";
  return `${signed && n > 0 ? "+" : ""}${n.toFixed(2)}%`;
}

function formatCompact(value: unknown): string {
  const n = finite(value);
  if (n == null) return "—";
  if (Math.abs(n) >= 1e7) return `${(n / 1e7).toFixed(2)} Cr`;
  if (Math.abs(n) >= 1e5) return `${(n / 1e5).toFixed(2)} L`;
  return formatInt(n);
}

function DetailSection(props: {
  title: string;
  testId: string;
  note?: string;
  children: JSX.Element;
}) {
  return (
    <Box
      data-testid={props.testId}
      style={{
        "border-top": "1px solid var(--color-fin-border)",
        padding: "4px 0px",
      }}
    >
      <ToolbarRow gap={8} style={{ "justify-content": "space-between" }}>
        <Text size="xs" fw={700} c="primary" tt="uppercase" className="tracking-wider">
          {props.title}
        </Text>
        <Show when={props.note}>
          <Text size="xs" c="dimmed" className="font-mono tabular-nums">
            {props.note}
          </Text>
        </Show>
      </ToolbarRow>
      <Box style={{ "padding-top": "4px" }}>{props.children}</Box>
    </Box>
  );
}

function ReasonLine(props: { reason: string; testId?: string }) {
  return (
    <Text size="xs" c="dimmed" className="font-mono leading-[13px]" data-testid={props.testId}>
      {props.reason}
    </Text>
  );
}

function DerivativesDetail(props: { data: Record<string, unknown>; note?: string }) {
  const futures = createMemo(() => record(props.data?.futures));
  const positioning = createMemo(() => record(props.data?.positioning));
  const chainRows = createMemo(() => rows(props.data?.chain_rows));
  const expiry = () =>
    text(props.data?.chain_expiry) || text(positioning().expiry) || text(futures().expiry);
  const hasData = () =>
    Object.keys(futures()).length > 0 ||
    Object.keys(positioning()).length > 0 ||
    chainRows().length > 0;
  const biggestMove = createMemo(() => {
    const move = positioning().biggest_move;
    if (!move || typeof move !== "object") return "";
    const row = move as Record<string, unknown>;
    return `${text(row.side) || "?"} ${formatPrice(row.strike)}`;
  });

  return (
    <Box className="flex flex-col" style={{ display: "flex", "flex-direction": "column", gap: "4px" }}>
      <Show when={hasData()} fallback={
        <ReasonLine
          testId="derivatives-unavailable"
          reason={text(props.data?.unavailable_reason) || "derivatives_unavailable: no futures, option chain or positioning data returned"}
        />
      }>
        <Show when={expiry()}>
          <Text size="xs" c="dimmed" className="font-mono">
            EXPIRY {expiry()}
          </Text>
        </Show>
        <Show when={Object.keys(futures()).length > 0}>
          <Text size="xs" c="dimmed" data-testid="derivatives-futures">
            FUTURES · LTP ₹{formatPrice(futures().ltp)} · {formatPct(futures().change_pct, true)} · OI{" "}
            {formatCompact(futures().oi)} (prev {formatCompact(futures().previous_oi)}) · Vol{" "}
            {formatCompact(futures().volume)}
          </Text>
        </Show>
        <Show when={Object.keys(positioning()).length > 0}>
          <Text size="xs" c="dimmed" data-testid="derivatives-positioning">
            POSITIONING · {text(positioning().verdict) || "—"} · lean {formatPct(positioning().lean_pct)} ·
            initiated {formatCompact(positioning().initiated_cr)} Cr
            <Show when={biggestMove()}> · biggest move {biggestMove()}</Show>
          </Text>
        </Show>
        <Show when={chainRows().length > 0}>
          <Box data-testid="derivatives-chain" className="flex flex-col" style={{ display: "flex", "flex-direction": "column", gap: "0px" }}>
            <Box
              style={{
                display: "grid",
                "grid-template-columns": "64px minmax(0,1fr) minmax(0,1fr)",
                gap: "8px",
                "border-bottom": "1px solid var(--color-fin-border)",
                "padding-bottom": "2px",
                "line-height": "14px",
              }}
            >
              <Text size="xs" c="dimmed" fw={700} className="uppercase text-right leading-[13px]">Strike</Text>
              <Text size="xs" c="info" fw={700} className="uppercase text-right leading-[13px]">CE OI / LTP</Text>
              <Text size="xs" c="warning" fw={700} className="uppercase text-right leading-[13px]">PE OI / LTP</Text>
            </Box>
            <For each={chainRows()}>
              {(row, index) => {
                const ce = record(row.ce);
                const pe = record(row.pe);
                return (
                  <Box
                    data-testid={`chain-row-${index()}`}
                    style={{
                      display: "grid",
                      "grid-template-columns": "64px minmax(0,1fr) minmax(0,1fr)",
                      gap: "8px",
                      "line-height": "13px",
                    }}
                  >
                    <Text size="xs" className="font-mono tabular-nums text-right leading-[13px]">
                      {formatPrice(row.strike)}
                    </Text>
                    <Text size="xs" c="info" className="font-mono tabular-nums text-right leading-[13px]">
                      {formatCompact(ce.oi)} / {formatPrice(ce.ltp)}
                    </Text>
                    <Text size="xs" c="warning" className="font-mono tabular-nums text-right leading-[13px]">
                      {formatCompact(pe.oi)} / {formatPrice(pe.ltp)}
                    </Text>
                  </Box>
                );
              }}
            </For>
          </Box>
        </Show>
      </Show>
    </Box>
  );
}

function CatalystDetail(props: { items: Array<Record<string, unknown>>; note?: string }) {
  return (
    <Box className="flex flex-col" style={{ display: "flex", "flex-direction": "column", gap: "8px" }}>
      <For each={props.items}>
        {(item) => {
          const stamp = formatPlaybookIstStamp(
            text(item.published_at) || text(item.first_seen) || text(item.event_at) || item.as_of,
          );
          const url = text(item.url);
          return (
            <Box style={{ display: "flex", "flex-direction": "column", gap: "2px" }}>
              <Text size="xs" fw={700}>
                {text(item.headline) || text(item.title) || "Untitled news item"}
              </Text>
              <ToolbarRow gap={8}>
                <Text size="xs" c="dimmed" className="font-mono">
                  {text(item.source) || "news"} · {stamp}
                </Text>
                <Show when={isSafeSourceUrl(url)}>
                  <a href={url} target="_blank" rel="noreferrer" className="text-ui-micro text-fin-info">
                    Source
                  </a>
                </Show>
              </ToolbarRow>
            </Box>
          );
        }}
      </For>
    </Box>
  );
}

function LinkedNamesDetail(props: { items: Array<Record<string, unknown>>; note?: string }) {
  return (
    <SimpleGrid
      cols={2}
      style={{ gap: "8px", width: "100%" }}
      data-testid="linked-names-grid"
    >
      <For each={props.items}>
        {(item) => (
          <Box
            style={{
              "background-color": "var(--color-fin-surface-alt)",
              padding: "8px",
              "border-radius": "2px",
              display: "flex",
              "flex-direction": "column",
              gap: "4px",
            }}
          >
            <ToolbarRow gap={8} style={{ "justify-content": "space-between" }}>
              <Text size="xs" fw={700} className="font-mono">
                {text(item.linked_symbol) || text(item.symbol) || "—"}
              </Text>
              <Show when={text(item.relation)}>
                <Text size="xs" c="dimmed" className="uppercase">
                  {text(item.relation)}
                </Text>
              </Show>
            </ToolbarRow>
            <Show when={text(item.detail)}>
              <Text size="xs" c="dimmed">{text(item.detail)}</Text>
            </Show>
          </Box>
        )}
      </For>
    </SimpleGrid>
  );
}

function LevelsDetail(props: { data: Record<string, unknown>; note?: string }) {
  const entries = createMemo(() => {
    const raw = props.data?.levels;
    return Array.isArray(raw) ? raw : [];
  });
  const hasData = () =>
    finite(props.data?.spot) != null ||
    finite(props.data?.high_52w) != null ||
    finite(props.data?.low_52w) != null ||
    entries().length > 0;

  return (
    <Box className="flex flex-col" style={{ display: "flex", "flex-direction": "column", gap: "8px" }}>
      <Show when={hasData()} fallback={
        <ReasonLine
          testId="levels-unavailable"
          reason={text(props.data?.unavailable_reason) || "levels_unavailable: no levels data returned"}
        />
      }>
        <ToolbarRow gap={16} data-testid="levels-summary">
          <Text size="xs" c="dimmed" className="font-mono tabular-nums">
            SPOT ₹{formatPrice(props.data?.spot)}
          </Text>
          <Text size="xs" c="dimmed" className="font-mono tabular-nums">
            52W HIGH ₹{formatPrice(props.data?.high_52w)}
          </Text>
          <Text size="xs" c="dimmed" className="font-mono tabular-nums">
            52W LOW ₹{formatPrice(props.data?.low_52w)}
          </Text>
        </ToolbarRow>
        <Show when={entries().length > 0}>
          <Box
            className="flex flex-col"
            style={{
              display: "grid",
              "grid-template-columns": "repeat(2, minmax(0, 1fr))",
              gap: "2px 12px",
            }}
          >
            <For each={entries()}>
              {(entry) => {
                const item = entry && typeof entry === "object" ? (entry as Record<string, unknown>) : {};
                const price = finite(item.price ?? item.level ?? entry);
                const label = text(item.label) || text(item.kind) || text(item.type) || "LEVEL";
                const range = () => {
                  const bottom = finite(item.bottom);
                  const top = finite(item.top);
                  if (bottom != null && top != null && bottom > 0 && top > 0) {
                    return `₹${formatPrice(bottom)}–${formatPrice(top)}`;
                  }
                  const start = finite(item.start_price);
                  const end = finite(item.end_price);
                  if (start != null && end != null && start > 0 && end > 0) {
                    return `₹${formatPrice(start)}→${formatPrice(end)}`;
                  }
                  return price == null ? "—" : `₹${formatPrice(price)}`;
                };
                return (
                  <ToolbarRow gap={8} style={{ "justify-content": "space-between" }}>
                    <Text size="xs" c="dimmed" className="uppercase leading-[13px]">{label}</Text>
                    <Text size="xs" className="font-mono tabular-nums whitespace-nowrap leading-[13px]">
                      {range()}
                    </Text>
                  </ToolbarRow>
                );
              }}
            </For>
          </Box>
        </Show>
      </Show>
    </Box>
  );
}

export function AbnormalPlaybookPanel(props: AbnormalPlaybookPanelProps) {
  const [data, setData] = createSignal<AbnormalPlaybook | null>(null);
  const [loading, setLoading] = createSignal(true);
  const [error, setError] = createSignal<string | null>(null);
  let activeController: AbortController | null = null;

  createEffect(() => {
    const symbol = props.symbol;
    const controller = new AbortController();
    activeController = controller;
    setLoading(true);
    setError(null);
    setData(null);

    fetchAbnormalPlaybook(symbol, controller.signal)
      .then((payload) => {
        if (controller.signal.aborted || activeController !== controller) return;
        setData(payload);
        setLoading(false);
      })
      .catch((reason: unknown) => {
        if (controller.signal.aborted || activeController !== controller) return;
        setError(reason instanceof Error ? reason.message : "Failed to load abnormal playbook");
        setLoading(false);
      });

    onCleanup(() => {
      controller.abort();
      if (activeController === controller) activeController = null;
    });
  });

  const payload = () => data();
  const unavailable = createMemo(() => {
    const reasons: Array<[string, string]> = Object.entries(payload()?.unavailable_reasons ?? {})
      .filter(([, value]) => typeof value === "string" && value.trim() !== "");
    const nested: Array<[string, string]> = [
      ["quote", text(payload()?.unavailable_reasons?.quote) || text(record(payload()?.quote).unavailable_reason)],
      ["depth", text(payload()?.unavailable_reasons?.depth) || text(payload()?.depth?.unavailable_reason)],
      ["derivatives", text(payload()?.unavailable_reasons?.derivatives) || text(payload()?.derivatives?.unavailable_reason)],
      ["levels", text(payload()?.unavailable_reasons?.levels) || text(payload()?.levels?.unavailable_reason)],
    ];
    const seen = new Set(reasons.map(([, value]) => value));
    for (const [key, value] of nested) {
      if (value && !seen.has(value)) {
        reasons.push([key, value]);
        seen.add(value);
      }
    }
    return reasons;
  });
  const reasonFor = (key: string): string => text(payload()?.unavailable_reasons?.[key]);

  return (
    <CompactPanel
      testId="abnormal-playbook-panel"
      scrollable
      title={`ABNORMAL PLAYBOOK · ${props.symbol}`}
      action={
        <Button size="xs" variant="subtle" onClick={props.onClose} aria-label="Close playbook">
          Close
        </Button>
      }
      style={{ width: "100%", height: "100%", display: "flex", "flex-direction": "column", overflow: "hidden" }}
    >
      <Box
        className="flex-1 min-h-0 overflow-auto w-full"
        style={{
          display: "flex",
          "flex-direction": "column",
          flex: 1,
          "min-height": "0px",
          overflow: "auto",
          width: "100%",
          padding: "0px",
        }}
      >
        <Show when={loading()} fallback={
          <Show when={error()} fallback={
            <Show
              when={payload() && payload()!.status === "ok"}
              fallback={
                <Box data-testid="playbook-empty" className="py-2">
                  <Text size="xs" c="dimmed">
                    No abnormal playbook available for {props.symbol}
                    <Show when={payload() && payload()!.status !== "ok"}>
                      {" "}(status: {payload()!.status})
                    </Show>
                  </Text>
                </Box>
              }
            >
              {(() => {
                const playbook = () => payload()!;
                const quote = createMemo(() => record(playbook().quote));
                const assessment = createMemo(() => playbook().assessment ?? {
                  score: 0,
                  severity: "info",
                  tags: [],
                  caveats: [],
                });
                const catalyst = () => rows(playbook().catalyst);
                const linked = () => rows(playbook().linked_names);
                const depthShare = () => finite(record(playbook().depth).buy_share_ratio);
                const change = () => finite(quote().change_pct);

                return (
                  <>
                    <ToolbarRow gap={8} data-testid="playbook-header-row" style={{ "padding-bottom": "8px" }}>
                      <Text size="xs" fw={700} c="primary" tt="uppercase" className="tracking-wider">
                        {playbook().symbol}
                      </Text>
                      <Badge size="xs" variant="light" color={SEVERITY_TONE[assessment().severity] ?? "info"}>
                        {assessment().severity.toUpperCase()}
                      </Badge>
                      <Text size="xs" c="dimmed" className="font-mono tabular-nums">
                        SCORE {finite(assessment().score) ?? "—"}
                      </Text>
                      <For each={assessment().tags ?? []}>
                        {(tag) => <Badge size="xs" variant="outline" color="primary">{tag}</Badge>}
                      </For>
                      <Box style={{ flex: 1, "min-width": "0px" }} />
                      <Text size="xs" c="dimmed" className="font-mono">
                        SESSION {playbook().session_date}
                      </Text>
                    </ToolbarRow>

                    <Show
                      when={playbook().quote != null}
                      fallback={
                        <ReasonLine
                          testId="playbook-quote-unavailable"
                          reason={reasonFor("quote") || "quote_unavailable: no quote snapshot returned"}
                        />
                      }
                    >
                      <CompactStatGrid cols={5} data-testid="playbook-quote">
                        <CompactStat label="LTP (₹)" value={formatPrice(quote().ltp)} dense />
                        <CompactStat
                          label="CHANGE"
                          value={formatPct(change(), true)}
                          tone={change() != null && change()! < 0 ? "error" : change() != null && change()! > 0 ? "success" : undefined}
                          dense
                        />
                        <CompactStat label="VWAP (₹)" value={formatPrice(quote().vwap)} dense />
                        <CompactStat label="CIRCUIT" value={text(quote().circuit_status) || "—"} dense />
                        <CompactStat label="RESTING BID SHARE" value={formatPct(depthShare())} dense />
                      </CompactStatGrid>
                    </Show>

                    <Box
                      style={{
                        display: "grid",
                        "grid-template-columns": "minmax(0, 1.6fr) minmax(320px, 1fr)",
                        gap: "8px",
                      }}
                    >
                      <DetailSection title="1-Min Timeline & Circuit Steps" testId="playbook-timeline">
                        <PlaybookTimeline
                          rows={playbook().timeline ?? []}
                          assessment={playbook()}
                          unavailableReason={reasonFor("timeline")}
                        />
                      </DetailSection>
                      <DetailSection title="5-Level Order Book" testId="playbook-book-ladder">
                        <PlaybookBookLadder
                          depth={playbook().depth ?? {}}
                          unavailableReason={reasonFor("depth")}
                        />
                      </DetailSection>
                    </Box>

                    <Box
                      style={{
                        display: "grid",
                        "grid-template-columns": "minmax(0, 1.15fr) minmax(0, 0.8fr) minmax(0, 1.15fr)",
                        gap: "8px",
                      }}
                    >
                      <DetailSection title="Derivatives Evidence" testId="playbook-derivatives">
                        <DerivativesDetail data={playbook().derivatives ?? {}} />
                      </DetailSection>
                      <Box className="flex flex-col" style={{ display: "flex", "flex-direction": "column", gap: "8px" }}>
                        <DetailSection title="Catalyst News" testId="playbook-catalyst">
                          <Show
                            when={catalyst().length > 0}
                            fallback={
                              <ReasonLine
                                testId="catalyst-unavailable"
                                reason={reasonFor("catalyst") || "catalyst_unavailable: no news items returned"}
                              />
                            }
                          >
                            <CatalystDetail items={catalyst()} />
                          </Show>
                        </DetailSection>
                        <DetailSection title="Linked Names" testId="playbook-linked-names">
                          <Show
                            when={linked().length > 0}
                            fallback={
                              <ReasonLine
                                testId="linked-names-unavailable"
                                reason={reasonFor("linked_names") || "linked_names_unavailable: no linked names returned"}
                              />
                            }
                          >
                            <LinkedNamesDetail items={linked()} />
                          </Show>
                        </DetailSection>
                      </Box>
                      <DetailSection title="Levels" testId="playbook-levels">
                        <LevelsDetail data={playbook().levels ?? {}} />
                      </DetailSection>
                    </Box>

                    <DetailSection
                      title="Assessment · Caveats"
                      testId="playbook-assessment"
                      note={`Score ${finite(assessment().score) ?? "—"} · ${assessment().severity}`}
                    >
                      <Show
                        when={(assessment().caveats ?? []).length > 0}
                        fallback={<Text size="xs" c="dimmed">No caveats published for this snapshot.</Text>}
                      >
                        <Box className="flex flex-col" style={{ display: "flex", "flex-direction": "column", gap: "4px" }}>
                          <For each={assessment().caveats ?? []}>
                            {(caveat) => <Text size="xs" c="dimmed" className="leading-[13px]">• {caveat}</Text>}
                          </For>
                        </Box>
                      </Show>
                    </DetailSection>

                    <Show when={unavailable().length > 0}>
                      <DetailSection title="Unavailable Evidence" testId="playbook-unavailable-reasons">
                        <Box className="flex flex-col" style={{ display: "flex", "flex-direction": "column", gap: "4px" }}>
                          <For each={unavailable()}>
                            {([section, reason]) => (
                              <ReasonLine testId={`unavailable-${section}`} reason={`[${section}] ${reason}`} />
                            )}
                          </For>
                        </Box>
                      </DetailSection>
                    </Show>

                    <ToolbarRow
                      gap={8}
                      data-testid="playbook-footer"
                      style={{ "border-top": "1px solid var(--color-fin-border)", "padding-top": "8px" }}
                    >
                      <Text size="xs" c="dimmed" className="font-mono">
                        SOURCE {playbook().source || "—"}
                      </Text>
                      <Text size="xs" c="dimmed" className="font-mono">
                        AS OF {formatPlaybookIstStamp(playbook().as_of)}
                      </Text>
                      <Badge size="xs" variant="light" color={playbook().delayed ? "warning" : "info"}>
                        {playbook().delayed ? "DELAYED" : "NOT DELAYED"}
                      </Badge>
                      <Box style={{ flex: 1, "min-width": "0px" }} />
                      <Text size="xs" c="dimmed">Descriptive evidence only · not a trading signal</Text>
                    </ToolbarRow>
                  </>
                );
              })()}
            </Show>
          }>
            <Alert color="error" variant="light" data-testid="playbook-error">
              {error()}
            </Alert>
          </Show>
        }>
          <ToolbarRow gap={8} data-testid="playbook-loading">
            <Loader size="sm" />
            <Text size="xs" c="dimmed">Loading abnormal playbook for {props.symbol}…</Text>
          </ToolbarRow>
        </Show>
      </Box>
    </CompactPanel>
  );
}
