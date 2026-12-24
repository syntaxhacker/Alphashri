// @vitest-environment happy-dom
import "@testing-library/jest-dom/vitest";
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, screen } from "@solidjs/testing-library";
import { renderWithProviders } from "@/test-utils/renderWithProviders";
import { OPTIONS_LOSS, OPTIONS_PROFIT, OPTIONS_TEXT } from "@/ui/palette";
import { WorkspaceToolbar } from "./WorkspaceToolbar";

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

/** Pin only Date so waitFor/timers keep running normally. */
function pinNow(iso: string) {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date(iso));
}

describe("WorkspaceToolbar", () => {
  it("shows underlying metadata with tabular numerals and a labelled status", () => {
    pinNow("2026-11-27T10:00:00+05:30");
    const onRefresh = vi.fn();
    renderWithProviders(() => (
      <WorkspaceToolbar
        symbol="NIFTY"
        spot={24850.5}
        spotChangePct={0.42}
        asOf="2026-11-27T09:15:00+05:30"
        expiry="2026-11-27"
        dte={2}
        atmIv={12.4}
        expectedMove={248}
        status="delayed"
        onRefresh={onRefresh}
      >
        <button data-testid="toolbar-extra">Underlying</button>
      </WorkspaceToolbar>
    ));

    expect(screen.getByTestId("options-toolbar-symbol")).toHaveTextContent("NIFTY");
    const spot = screen.getByTestId("options-toolbar-spot");
    expect(spot).toHaveTextContent("24,850.5");
    expect(spot.className).toContain("text-ui-display");
    expect(spot.className).toContain("font-mono");
    expect(spot.className).toContain("tabular-nums");
    expect(spot).toHaveStyle({ color: OPTIONS_TEXT });
    const spotChange = screen.getByTestId("options-toolbar-spot-change");
    expect(spotChange).toHaveTextContent("+0.42%");
    expect(spotChange.className).toContain("text-ui-body");
    expect(spotChange).toHaveStyle({ color: OPTIONS_PROFIT });
    expect(screen.getByTestId("options-toolbar-dte")).toHaveTextContent("2d");
    expect(screen.getByTestId("options-toolbar-iv")).toHaveTextContent("12.4%");
    expect(screen.getByTestId("options-toolbar-expected-move")).toHaveTextContent("±1σ ₹248");
    expect(screen.getByTestId("options-toolbar-as-of")).toHaveTextContent("09:15 IST");
    expect(screen.getByTestId("options-toolbar-as-of")).toHaveAttribute(
      "title",
      "2026-11-27T09:15:00+05:30",
    );
    expect(screen.getByTestId("options-toolbar-expiry")).toHaveTextContent("27 NOV");
    expect(screen.getByTestId("options-toolbar-status")).toHaveAttribute("data-status", "delayed");
    expect(screen.getByTestId("options-toolbar-status")).toHaveTextContent("delayed");
    expect(screen.getByTestId("toolbar-extra")).toBeInTheDocument();

    fireEvent.click(screen.getByTestId("options-toolbar-refresh"));
    expect(onRefresh).toHaveBeenCalledTimes(1);
  });

  it("omits the refresh control when no callback is supplied", () => {
    renderWithProviders(() => <WorkspaceToolbar symbol="BANKNIFTY" />);

    expect(screen.queryByTestId("options-toolbar-refresh")).not.toBeInTheDocument();
    // D6/m3: absent data -> no segment/node at all (no "—" spot, no blank
    // EXPIRY label), while symbol row, meta container and hero min-h stay.
    expect(screen.queryByTestId("options-toolbar-as-of")).not.toBeInTheDocument();
    expect(screen.getByTestId("options-toolbar-meta")).toBeInTheDocument();
    expect(screen.getByTestId("options-toolbar-meta")).not.toHaveTextContent("AS OF");
    expect(screen.getByTestId("options-toolbar-meta")).not.toHaveTextContent("Expiry");
    expect(screen.queryByTestId("options-toolbar-expiry")).not.toBeInTheDocument();
    expect(screen.queryByTestId("options-toolbar-spot")).not.toBeInTheDocument();
    expect(screen.getByTestId("options-toolbar-symbol")).toHaveTextContent("BANKNIFTY");
    // No meta segments -> no min-h floor: hero shrinks to the spot row.
    expect(screen.getByTestId("options-toolbar").className.split(/\s+/)).not.toContain("min-h-[100px]");
    expect(screen.queryByTestId("options-toolbar-spot-change")).not.toBeInTheDocument();
    expect(screen.queryByTestId("options-toolbar-dte")).not.toBeInTheDocument();
    expect(screen.queryByTestId("options-toolbar-iv")).not.toBeInTheDocument();
    expect(screen.queryByTestId("options-toolbar-expected-move")).not.toBeInTheDocument();
    expect(screen.getByTestId("options-toolbar-status")).toHaveAttribute("data-status", "snapshot");
    expect(screen.getByTestId("options-toolbar-status")).toHaveTextContent("snapshot");
  });

  it("stacks metadata above the selector row at 390 without clipping the expiry", () => {
    pinNow("2026-12-05T10:00:00+05:30");
    Object.defineProperty(window, "innerWidth", { configurable: true, value: 390 });
    renderWithProviders(() => (
      <WorkspaceToolbar
        symbol="NIFTY"
        spot={24850.5}
        asOf="2026-11-27T09:15:00+05:30"
        expiry="2026-11-27"
        status="live"
        onRefresh={() => undefined}
      >
        <button data-testid="toolbar-extra">Underlying</button>
      </WorkspaceToolbar>
    ));

    const toolbar = screen.getByTestId("options-toolbar");
    const toolbarClasses = toolbar.className.split(/\s+/);
    expect(toolbarClasses).toContain("flex-wrap");
    expect(toolbarClasses).toContain("lg:flex-nowrap");
    expect(toolbarClasses).toContain("min-h-[100px]");
    expect(toolbarClasses).toContain("px-2");
    expect(toolbarClasses).toContain("py-1.5");
    expect(toolbarClasses).not.toContain("px-4");
    expect(toolbarClasses).not.toContain("py-2");
    expect(toolbarClasses).toContain("max-w-[1440px]");
    expect(toolbarClasses).not.toContain("overflow-hidden");

    const meta = screen.getByTestId("options-toolbar-meta");
    const metaClasses = meta.className.split(/\s+/);
    expect(metaClasses).toContain("flex-wrap");
    expect(metaClasses).not.toContain("lg:flex-nowrap");
    expect(metaClasses).toContain("lg:flex-col");
    expect(metaClasses).not.toContain("hidden");
    expect(meta).toContainElement(screen.getByTestId("options-toolbar-as-of"));
    expect(meta).toContainElement(screen.getByTestId("options-toolbar-expiry"));
    expect(screen.getByTestId("options-toolbar-as-of")).toHaveTextContent("09:15 IST");
    expect(screen.getByTestId("options-toolbar-expiry")).toHaveTextContent("27 NOV");

    const selectors = screen.getByTestId("options-toolbar-selectors");
    const selectorClasses = selectors.className.split(/\s+/);
    expect(selectorClasses).toContain("w-full");
    expect(selectorClasses).toContain("lg:w-auto");
    expect(selectorClasses).toContain("min-w-0");
    expect(selectors).toContainElement(screen.getByTestId("toolbar-extra"));
    expect(meta.compareDocumentPosition(selectors) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();

    for (const node of Array.from(toolbar.querySelectorAll("*"))) {
      expect(node.style.overflow, `<${node.tagName}>`).not.toBe("hidden");
      expect((node.getAttribute("class") ?? "").split(/\s+/)).not.toContain("truncate");
    }
  });

  it("keeps one toolbar row at 1600 with the selectors inline", () => {
    pinNow("2026-12-05T10:00:00+05:30");
    Object.defineProperty(window, "innerWidth", { configurable: true, value: 1600 });
    renderWithProviders(() => (
      <WorkspaceToolbar symbol="NIFTY" spot={24850.5} asOf="2026-11-27T09:15:00+05:30" expiry="2026-11-27">
        <button data-testid="toolbar-extra">Underlying</button>
      </WorkspaceToolbar>
    ));

    expect(screen.getByTestId("options-toolbar").className.split(/\s+/)).toContain("lg:flex-nowrap");
    expect(screen.getByTestId("options-toolbar-meta").className.split(/\s+/)).not.toContain("lg:flex-nowrap");
    const selectorClasses = screen.getByTestId("options-toolbar-selectors").className.split(/\s+/);
    expect(selectorClasses).toContain("lg:w-auto");
    expect(selectorClasses).toContain("lg:shrink-0");
    expect(screen.getByTestId("options-toolbar-expiry")).toHaveTextContent("27 NOV");
    expect(screen.getByTestId("options-toolbar-as-of")).toHaveTextContent("09:15 IST");
    expect(screen.queryByTestId("options-toolbar-refresh")).not.toBeInTheDocument();
  });

  it("formats a negative day change in loss ink and keeps zero-valued meta segments", () => {
    renderWithProviders(() => (
      <WorkspaceToolbar
        symbol="FINNIFTY"
        spot={21000}
        spotChangePct={-1.2}
        expiry="2026-12-09"
        dte={0}
        atmIv={15}
        expectedMove={1234.4}
        status="live"
      />
    ));

    const spotChange = screen.getByTestId("options-toolbar-spot-change");
    expect(spotChange).toHaveTextContent("-1.20%");
    expect(spotChange).toHaveStyle({ color: OPTIONS_LOSS });
    expect(screen.getByTestId("options-toolbar-dte")).toHaveTextContent("0d");
    expect(screen.getByTestId("options-toolbar-iv")).toHaveTextContent("15%");
    expect(screen.getByTestId("options-toolbar-expected-move")).toHaveTextContent("±1σ ₹1,234");
  });

  it("groups expiry and DTE in one nowrap segment so ·5d never orphans alone", () => {
    renderWithProviders(() => (
      <WorkspaceToolbar symbol="NIFTY" spot={24850.5} expiry="2026-12-09" dte={5} atmIv={12.4} />
    ));

    // No asOf -> the whole Chain-as-of segment is absent (D6), expiry stays.
    expect(screen.queryByTestId("options-toolbar-as-of")).not.toBeInTheDocument();
    const expiry = screen.getByTestId("options-toolbar-expiry");
    const dte = screen.getByTestId("options-toolbar-dte");
    expect(dte).toHaveTextContent("5d");
    // Expiry and its DTE share one flex segment: wrapping moves them together.
    expect(expiry.parentElement).toBe(dte.parentElement);
    const segmentClasses = (expiry.parentElement?.className ?? "").split(/\s+/);
    expect(segmentClasses).toContain("shrink-0");
    expect(segmentClasses).toContain("whitespace-nowrap");
    // IV (when present) is its own shrink-0 segment too.
    const ivSegment = screen.getByTestId("options-toolbar-iv").parentElement;
    expect(ivSegment?.className.split(/\s+/)).toContain("shrink-0");
  });

  it("wraps the meta at lg instead of crushing the AS-OF value to a fragment", () => {
    pinNow("2026-12-10T14:08:00+05:30");
    renderWithProviders(() => (
      <WorkspaceToolbar
        symbol="SENSEX"
        spot={79300}
        asOf="2026-12-10T14:08:00+05:30"
        expiry="2026-12-10"
        dte={0}
        atmIv={18.1}
        expectedMove={793}
        status="live"
        onRefresh={() => undefined}
      >
        <button data-testid="toolbar-extra">Underlying</button>
      </WorkspaceToolbar>
    ));

    // Meta wraps at every width (no lg:flex-nowrap): when the left column is
    // squeezed by the shrink-0 right cluster, whole segments wrap to a
    // second line instead of the AS-OF value crushing to a 1-char fragment.
    const metaClasses = screen.getByTestId("options-toolbar-meta").className.split(/\s+/);
    expect(metaClasses).toContain("min-w-0");
    expect(metaClasses).toContain("flex-wrap");
    expect(metaClasses).not.toContain("lg:flex-nowrap");
    expect(metaClasses).toContain("lg:flex-col");
    expect(metaClasses).toContain("gap-x-2");
    expect(metaClasses).not.toContain("gap-x-3");

    // Fixed grouping at lg: AS-OF+EXPIRY in group 1, IV+±1σ in group 2
    // (display:contents below lg). ±1σ can never orphan alone — it shares
    // group 2 with IV, which always fits one line at 1600.
    const expiryGroup = screen.getByTestId("options-toolbar-expiry").parentElement?.parentElement;
    const ivGroup = screen.getByTestId("options-toolbar-iv").parentElement?.parentElement;
    expect(screen.getByTestId("options-toolbar-as-of").parentElement?.parentElement).toBe(expiryGroup);
    expect(screen.getByTestId("options-toolbar-expected-move").parentElement?.parentElement).toBe(ivGroup);
    expect(expiryGroup).not.toBe(ivGroup);
    const group1Classes = (expiryGroup?.className ?? "").split(/\s+/);
    expect(group1Classes).toContain("contents");
    expect(group1Classes).toContain("lg:flex");
    expect(group1Classes).toContain("lg:flex-wrap");
    const group2Classes = (ivGroup?.className ?? "").split(/\s+/);
    expect(group2Classes).toContain("contents");
    expect(group2Classes).toContain("lg:flex");
    expect(group2Classes).toContain("lg:flex-nowrap");
    const asOf = screen.getByTestId("options-toolbar-as-of");
    // Compact by construction: time-only 24h IST, full ISO in title.
    expect(asOf).toHaveTextContent("14:08 IST");
    expect(asOf).toHaveAttribute("title", "2026-12-10T14:08:00+05:30");
    const asOfSegmentClasses = (asOf.parentElement?.className ?? "").split(/\s+/);
    expect(asOfSegmentClasses).toContain("shrink-0");
    // No hard segment floor: at lg the segment may shrink (lg:min-w-0 +
    // lg:shrink) but its min-content (label ~48 + gap 4 + value min 72 =
    // 124px, by value min-width + label shrink-0) keeps label and full
    // compact time whole — group 1 fits one line even at CTA-max width.
    expect(asOfSegmentClasses).toContain("lg:min-w-0");
    expect(asOfSegmentClasses).toContain("lg:shrink");
    expect(asOfSegmentClasses).not.toContain("min-w-[128px]");
    expect(asOfSegmentClasses).not.toContain("lg:min-w-[92px]");
    // The segment clips at its own box: content never paints over EXPIRY.
    expect(asOfSegmentClasses).toContain("overflow-hidden");
    const asOfClasses = asOf.className.split(/\s+/);
    // Hard floor fitting the full "14:32 IST" (72px); lg:truncate remains
    // only as a belt that can never engage at ≥72px box width.
    expect(asOfClasses).toContain("min-w-[72px]");
    expect(asOfClasses).toContain("lg:truncate");
    expect(asOfClasses).not.toContain("truncate");
    expect(asOfClasses).not.toContain("lg:min-w-0");
    expect(asOfClasses).not.toContain("min-w-0");
    // The label never truncates: only the value gives up width. Short label
    // "AS OF" with the full phrase + ISO kept in its title.
    expect(asOfSegmentClasses).toContain("whitespace-nowrap");
    const asOfLabel = asOf.parentElement?.children[0];
    expect(asOfLabel).toHaveTextContent("AS OF");
    expect(asOfLabel).toHaveAttribute("title", "Chain as of 2026-12-10T14:08:00+05:30");
    expect((asOfLabel?.className ?? "").split(/\s+/)).toContain("shrink-0");

    // Short expiry format keeps group 1 on one line at minimum left width.
    expect(screen.getByTestId("options-toolbar-expiry")).toHaveTextContent("10 DEC");
    expect(screen.getByTestId("options-toolbar-expiry")).toHaveAttribute("title", "2026-12-10");

    // Every other meta segment keeps its shrink-0 contract at all widths.
    for (const testId of ["options-toolbar-expiry", "options-toolbar-iv", "options-toolbar-expected-move"]) {
      const segmentClasses = (screen.getByTestId(testId).parentElement?.className ?? "").split(/\s+/);
      expect(segmentClasses, testId).toContain("shrink-0");
      expect(segmentClasses, testId).not.toContain("lg:shrink");
      expect(segmentClasses, testId).not.toContain("lg:min-w-0");
    }

    // The right cluster (status + Refresh) is never squeezed by long meta.
    const rightClusterClasses = (
      screen.getByTestId("options-toolbar-status").parentElement?.className ?? ""
    ).split(/\s+/);
    expect(rightClusterClasses).toContain("shrink-0");
    expect(rightClusterClasses).toContain("ml-auto");
    expect(screen.getByTestId("options-toolbar-refresh")).toHaveTextContent("Refresh");
    expect(screen.getByTestId("options-toolbar-expected-move")).toHaveTextContent("±1σ ₹793");
  });

  it("clears the display-size spot glyphs from the meta row for short symbols", () => {
    renderWithProviders(() => (
      <WorkspaceToolbar
        symbol="HAL"
        spot={5489}
        asOf="2026-12-29T09:15:00+05:30"
        expiry="2026-12-29"
        status="live"
        onRefresh={() => undefined}
      />
    ));

    expect(screen.getByTestId("options-toolbar-symbol")).toHaveTextContent("HAL");
    expect(screen.getByTestId("options-toolbar-spot")).toHaveTextContent("5,489");
    expect(screen.getByTestId("options-toolbar-expiry")).toHaveTextContent("29 DEC");

    // Clearance contract (token maths): spot-row pb-3 (12px) + column gap-1
    // (4px) = 16px between the spot line box and the meta box; meta ink sits
    // further inside its 16px line box. pb-1 (8px) and pb-2 (12px) were both
    // screenshot-verified insufficient at text-ui-display.
    const spotRowClasses = (
      screen.getByTestId("options-toolbar-symbol").parentElement?.className ?? ""
    ).split(/\s+/);
    expect(spotRowClasses).toContain("pb-3");
    expect(spotRowClasses).not.toContain("pb-2");
    expect(spotRowClasses).not.toContain("pb-1");
    expect(spotRowClasses).toContain("items-baseline");

    const columnClasses = (
      screen.getByTestId("options-toolbar-meta").parentElement?.className ?? ""
    ).split(/\s+/);
    expect(columnClasses).toContain("gap-1");

    // Meta is never pulled up into the spot row. Hero min-height = fixed
    // two-line grouped content (py-1.5 12 + spot 32 + pb-3 12 + gap-1 4 +
    // meta 2 lines = 100px token) so height is identical with/without the
    // Replay CTA; clearance pb-3+gap-1=16px intact.
    const metaClasses = screen.getByTestId("options-toolbar-meta").className.split(/\s+/);
    expect(metaClasses).not.toContain("-mt-1");
    expect(metaClasses).not.toContain("-mt-0.5");
    expect(screen.getByTestId("options-toolbar").className.split(/\s+/)).toContain("min-h-[100px]");
    // AS-OF segment clips at its box — no horizontal spill into EXPIRY — and
    // is floored at label+gap+full-value width so neither label nor the
    // compact time ever clips/ellipsizes to a fragment.
    const asOfSegmentClasses = (
      screen.getByTestId("options-toolbar-as-of").parentElement?.className ?? ""
    ).split(/\s+/);
    expect(asOfSegmentClasses).toContain("overflow-hidden");
    expect(asOfSegmentClasses).toContain("lg:min-w-0");
    expect(asOfSegmentClasses).not.toContain("min-w-[128px]");
    expect(screen.getByTestId("options-toolbar-spot").className).toContain("text-ui-display");
  });

  it("dates a closed-market chain by its session instead of the request time", () => {
    renderWithProviders(() => (
      <WorkspaceToolbar
        symbol="NIFTY"
        asOf="2026-12-24T01:11:00+05:30"
        asOfSessionDate="2026-12-23"
        status="snapshot"
      />
    ));

    const value = screen.getByTestId("options-toolbar-as-of");
    expect(value).toHaveTextContent("23 Dec");
    expect(value).not.toHaveTextContent("01:11");
    expect(value.parentElement?.children[0]).toHaveAttribute(
      "title",
      "Quotes not live (market closed) · last completed session 2026-12-23 · chain fetched 2026-12-24T01:11:00+05:30",
    );
  });

  it("keeps the clock while the chain is live even when a session date is known", () => {
    renderWithProviders(() => (
      <WorkspaceToolbar
        symbol="NIFTY"
        asOf="2026-12-24T10:11:00+05:30"
        asOfSessionDate="2026-12-24"
        status="live"
      />
    ));

    expect(screen.getByTestId("options-toolbar-as-of")).toHaveTextContent("10:11 IST");
  });
});
