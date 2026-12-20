// @vitest-environment happy-dom
import { describe, expect, it } from "vitest";
import { toFieldMessage } from "./fieldError";

describe("toFieldMessage", () => {
  it("drops boolean flags and empty values", () => {
    expect(toFieldMessage(true)).toBeUndefined();
    expect(toFieldMessage(false)).toBeUndefined();
    expect(toFieldMessage("")).toBeUndefined();
    expect(toFieldMessage(null)).toBeUndefined();
    expect(toFieldMessage(undefined)).toBeUndefined();
  });

  it("passes strings and renderable JSX through unchanged", () => {
    expect(toFieldMessage("Required")).toBe("Required");

    const node = document.createElement("strong");
    node.textContent = "Required";
    expect(toFieldMessage(node)).toBe(node);

    const element = () => "Required";
    expect(toFieldMessage(element)).toBe(element);
  });

  it("unwraps Error and plain-object messages", () => {
    expect(toFieldMessage(new Error("Boom"))).toBe("Boom");
    expect(toFieldMessage({ message: "Nope" })).toBe("Nope");
  });

  it("falls back for an object without usable copy", () => {
    expect(toFieldMessage({ code: 500 })).toBe("Something went wrong");
    expect(toFieldMessage(new Error(""))).toBe("Something went wrong");
  });
});
