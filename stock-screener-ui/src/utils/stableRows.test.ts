import { describe, expect, it } from "vitest";
import { contentEqual, createStableRows } from "./stableRows";

interface Quote {
  bid?: number | null;
  last?: number | null;
  oi?: number | null;
}
interface Row {
  strike: number;
  ce: Quote;
  pe: Quote;
}

const row = (strike: number, last = 100, oi = 10): Row => ({
  strike,
  ce: { bid: last - 1, last, oi },
  pe: { bid: last - 2, last: last + 20, oi: oi + 5 },
});

describe("contentEqual", () => {
  it("compares re-parsed plain objects and arrays structurally", () => {
    expect(contentEqual({ a: [1, { b: 2 }] }, { a: [1, { b: 2 }] })).toBe(true);
    expect(contentEqual({ a: [1, { b: 2 }] }, { a: [1, { b: 3 }] })).toBe(false);
    expect(contentEqual({ a: 1 }, { a: 1, b: undefined as unknown })).toBe(false);
    expect(contentEqual([], {})).toBe(false);
  });

  it("keeps NaN equal to itself and -0 distinct from 0", () => {
    expect(contentEqual({ v: NaN }, { v: NaN })).toBe(true);
    expect(contentEqual(-0, 0)).toBe(false);
  });

  it("compares non-plain objects by identity only", () => {
    const date = new Date(0);
    const map = new Map();
    expect(contentEqual({ d: date }, { d: date })).toBe(true);
    expect(contentEqual({ d: new Date(0) }, { d: new Date(0) })).toBe(false);
    expect(contentEqual({ m: map }, { m: new Map() })).toBe(false);
    // A class instance never masquerades as a plain object.
    class Enriched {
      x = 1;
    }
    expect(contentEqual(new Enriched(), { x: 1 })).toBe(false);
    expect(contentEqual(new Enriched(), new Enriched())).toBe(false);
  });
});

describe("createStableRows", () => {
  const keep = () => createStableRows<Row>((r) => String(r.strike));

  it("reuses row instances while content-equal and the array when all are", () => {
    const stable = keep();
    const first = [row(100), row(150)];
    const a = stable(first);
    expect(a).toEqual(first);
    const b = stable([row(100), row(150)]);
    expect(b).toBe(a);
    expect(b[0]).toBe(first[0]);
    expect(b[1]).toBe(first[1]);
  });

  it("replaces only the row that changed", () => {
    const stable = keep();
    const first = stable([row(100), row(150), row(200)]);
    const next = stable([row(100), row(150, 111), row(200)]);
    expect(next).not.toBe(first);
    expect(next[0]).toBe(first[0]);
    expect(next[1]).not.toBe(first[1]);
    expect(next[1].ce.last).toBe(111);
    expect(next[2]).toBe(first[2]);
  });

  it("keys duplicates apart and drops rows that left the set", () => {
    const stable = keep();
    const a = row(100);
    const duplicate = row(100);
    const first = stable([a, duplicate]);
    expect(first[0]).toBe(a);
    expect(first[1]).toBe(duplicate);
    // Content-equal but a duplicate slot: index disambiguation keeps both.
    const second = stable([row(100), row(100)]);
    expect(second).toBe(first);
    // A row that left must not pin its payload: coming back equal still
    // yields a fresh instance after eviction.
    stable([]);
    const back = stable([row(100)]);
    expect(back[0]).not.toBe(first[0]);
  });
});
