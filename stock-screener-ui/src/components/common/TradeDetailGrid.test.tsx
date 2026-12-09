// @vitest-environment happy-dom
import "@testing-library/jest-dom/vitest";
import { describe, expect, test, afterEach } from "vitest";
import type { JSX } from "solid-js";
import { render, screen, cleanup } from "@solidjs/testing-library";
import { UIProvider } from "@/ui";
import { TradeDetailGrid } from "./TradeDetailGrid";

afterEach(() => cleanup());

function Wrapper({ children }: { children: JSX.Element }) {
  return <UIProvider>{children}</UIProvider>;
}

const sections = [
  { title: "Entry", rows: [{ label: "Trade ID", value: "#42" }, { label: "Entry Time", value: "09:15" }] },
  { title: "Exit", rows: [{ label: "Net P&L", value: "+₹1.0K" }], footer: <span>reason-badge</span> },
];

describe("TradeDetailGrid paper variant", () => {
  test("renders paper classes, id builders and footer verbatim", () => {
    render(
      () => (
        <TradeDetailGrid
          variant="paper"
          sections={sections}
          ids={{
            container: "paper-trade-stats-42",
            section: (t) => `paper-trade-stats-${t.toLowerCase()}-42`,
            title: (t) => `paper-trade-stats-${t.toLowerCase()}-title-42`,
            row: (label) => `paper-trade-stats-row-42-${label.replace(/\s+/g, "-").toLowerCase()}`,
          }}
        />
      ),
      { wrapper: Wrapper },
    );
    expect(document.getElementById("paper-trade-stats-42")).toHaveClass("paper-trade-stats");
    expect(document.getElementById("paper-trade-stats-entry-42")).toHaveClass("paper-trade-stats-entry");
    expect(document.getElementById("paper-trade-stats-entry-title-42")).toHaveTextContent("Entry");
    expect(document.getElementById("paper-trade-stats-row-42-entry-time")).toHaveTextContent("09:15");
    expect(screen.getByText("reason-badge")).toBeInTheDocument();
  });
});

describe("TradeDetailGrid replay variant", () => {
  test("renders replay inline-style rows with no paper ids/classes", () => {
    render(
      () => (
        <TradeDetailGrid
          variant="replay"
          sections={[
            { title: "ENTRY", rows: [{ label: "Risk", value: "27.4 pts" }] },
            { title: "EXIT", rows: [{ label: "P&L", value: "+14.4 pts" }], footer: <span>OPEN</span> },
          ]}
        />
      ),
      { wrapper: Wrapper },
    );
    expect(screen.getByText("ENTRY")).toBeInTheDocument();
    expect(screen.getByText("27.4 pts")).toBeInTheDocument();
    expect(screen.getByText("+14.4 pts")).toBeInTheDocument();
    expect(screen.getByText("OPEN")).toBeInTheDocument();
    expect(document.querySelector(".paper-trade-stats")).toBeNull();
  });
});
