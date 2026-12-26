// @vitest-environment happy-dom
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { render, screen } from "@solidjs/testing-library";
import "@testing-library/jest-dom/vitest";
import { Grid } from "./Grid";
import { Row } from "./Row";
import { Col } from "./Col";

describe("Grid", () => {
  it("renders a semantic div with children", () => {
    render(() => (
      <Grid data-testid="grid">
        <span data-testid="child">cell</span>
      </Grid>
    ));
    expect(screen.getByTestId("grid").tagName).toBe("DIV");
    expect(screen.getByTestId("child")).toBeInTheDocument();
  });
});

describe("Row", () => {
  it("renders a semantic div with children", () => {
    render(() => (
      <Row data-testid="row">
        <span data-testid="child">cell</span>
      </Row>
    ));
    expect(screen.getByTestId("row").tagName).toBe("DIV");
    expect(screen.getByTestId("child")).toBeInTheDocument();
  });
});

describe("Col", () => {
  it("renders a semantic div with children", () => {
    render(() => <Col data-testid="col" span={6}>cell</Col>);
    expect(screen.getByTestId("col").tagName).toBe("DIV");
    expect(screen.getByTestId("col")).toHaveTextContent("cell");
  });

  it("clamps spans to the 1-12 range", () => {
    render(() => <Col data-testid="col" span={99} sm={0} md={7} />);
    const col = screen.getByTestId("col");
    expect(col).toHaveClass("col-span-12", "sm:col-span-1", "md:col-span-7");
  });
});

describe("layout primitive contracts", () => {
  it("does not mutate the caller's props object", () => {
    const gridProps = { "data-testid": "grid", cols: 6, gap: "sm" } as const;
    const rowProps = { "data-testid": "row", gap: "md", align: "center" } as const;
    const colProps = { "data-testid": "col", span: 4, sm: 6, order: 1 } as const;
    const gridBefore = { ...gridProps };
    const rowBefore = { ...rowProps };
    const colBefore = { ...colProps };

    render(() => (
      <>
        <Grid {...gridProps} />
        <Row {...rowProps} />
        <Col {...colProps} />
      </>
    ));

    expect(gridProps).toEqual(gridBefore);
    expect(rowProps).toEqual(rowBefore);
    expect(colProps).toEqual(colBefore);
  });

  it("uses no raw Mantine `styles={{...}}` prop in source or rendered DOM", () => {
    for (const file of ["Grid.tsx", "Row.tsx", "Col.tsx"]) {
      const src = readFileSync(join(process.cwd(), "src/ui/layout", file), "utf8");
      expect(src, file).not.toMatch(/styles=\{\{/);
    }
    render(() => (
      <>
        <Grid data-testid="grid" />
        <Row data-testid="row" />
        <Col data-testid="col" />
      </>
    ));
    expect(screen.getByTestId("grid")).not.toHaveAttribute("styles");
    expect(screen.getByTestId("row")).not.toHaveAttribute("styles");
    expect(screen.getByTestId("col")).not.toHaveAttribute("styles");
  });
});
