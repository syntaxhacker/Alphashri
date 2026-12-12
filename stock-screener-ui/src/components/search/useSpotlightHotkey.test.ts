// @vitest-environment happy-dom
import { createRoot } from "solid-js";
import { afterEach, describe, expect, test, vi } from "vitest";
import { isSpotlightHotkey, useSpotlightHotkey } from "./useSpotlightHotkey";

function keydown(init: KeyboardEventInit): KeyboardEvent {
  return new KeyboardEvent("keydown", { bubbles: true, cancelable: true, ...init });
}

const roots: Array<() => void> = [];

function mount(onToggle: () => void): { dispose: () => void; result: unknown } {
  let disposeRoot!: () => void;
  let result: unknown = "unset";
  createRoot((d) => {
    disposeRoot = d;
    result = useSpotlightHotkey(onToggle);
  });
  const dispose = () => {
    const i = roots.indexOf(dispose);
    if (i >= 0) roots.splice(i, 1);
    disposeRoot();
  };
  roots.push(dispose);
  return { dispose, result };
}

afterEach(() => {
  while (roots.length) roots.pop()!();
  document.body.replaceChildren();
  vi.restoreAllMocks();
});

describe("isSpotlightHotkey", () => {
  test("meta+k and ctrl+k (and both together) match", () => {
    expect(isSpotlightHotkey(keydown({ key: "k", metaKey: true }))).toBe(true);
    expect(isSpotlightHotkey(keydown({ key: "k", ctrlKey: true }))).toBe(true);
    expect(isSpotlightHotkey(keydown({ key: "k", metaKey: true, ctrlKey: true }))).toBe(true);
  });

  test("plain k, shift+k without a modifier, and other keys do not match", () => {
    expect(isSpotlightHotkey(keydown({ key: "k" }))).toBe(false);
    expect(isSpotlightHotkey(keydown({ key: "K", shiftKey: true }))).toBe(false);
    expect(isSpotlightHotkey(keydown({ key: "x", metaKey: true }))).toBe(false);
    expect(isSpotlightHotkey(keydown({ key: "Escape", ctrlKey: true }))).toBe(false);
  });

  test("shift is allowed: ctrl/meta+shift+K matches via the uppercase key", () => {
    expect(isSpotlightHotkey(keydown({ key: "K", ctrlKey: true, shiftKey: true }))).toBe(true);
    expect(isSpotlightHotkey(keydown({ key: "K", metaKey: true, shiftKey: true }))).toBe(true);
    expect(isSpotlightHotkey(keydown({ key: "K", metaKey: true }))).toBe(true);
  });

  test("alt with meta/ctrl does not match", () => {
    expect(isSpotlightHotkey(keydown({ key: "k", metaKey: true, altKey: true }))).toBe(false);
    expect(isSpotlightHotkey(keydown({ key: "k", ctrlKey: true, altKey: true }))).toBe(false);
  });

  test("repeat and IME-composing keydowns do not match", () => {
    expect(isSpotlightHotkey(keydown({ key: "k", metaKey: true, repeat: true }))).toBe(false);
    expect(isSpotlightHotkey(keydown({ key: "k", ctrlKey: true, isComposing: true }))).toBe(false);
  });
});

describe("useSpotlightHotkey", () => {
  test("meta+k fires onToggle once and preventDefaults", () => {
    const onToggle = vi.fn();
    mount(onToggle);
    const event = keydown({ key: "k", metaKey: true });
    const preventDefault = vi.spyOn(event, "preventDefault");
    window.dispatchEvent(event);
    expect(onToggle).toHaveBeenCalledTimes(1);
    expect(preventDefault).toHaveBeenCalledTimes(1);
  });

  test("ctrl+k fires onToggle once and preventDefaults", () => {
    const onToggle = vi.fn();
    mount(onToggle);
    const event = keydown({ key: "k", ctrlKey: true });
    const preventDefault = vi.spyOn(event, "preventDefault");
    window.dispatchEvent(event);
    expect(onToggle).toHaveBeenCalledTimes(1);
    expect(preventDefault).toHaveBeenCalledTimes(1);
  });

  test("plain k, other keys, and alt chords neither fire nor preventDefault", () => {
    const onToggle = vi.fn();
    mount(onToggle);
    for (const event of [
      keydown({ key: "k" }),
      keydown({ key: "x", ctrlKey: true }),
      keydown({ key: "k", metaKey: true, altKey: true }),
      keydown({ key: "k", ctrlKey: true, altKey: true }),
    ]) {
      const preventDefault = vi.spyOn(event, "preventDefault");
      window.dispatchEvent(event);
      expect(preventDefault).not.toHaveBeenCalled();
    }
    expect(onToggle).not.toHaveBeenCalled();
  });

  test("ctrl+shift+K fires (shift allowed, documented semantics)", () => {
    const onToggle = vi.fn();
    mount(onToggle);
    window.dispatchEvent(keydown({ key: "K", ctrlKey: true, shiftKey: true }));
    expect(onToggle).toHaveBeenCalledTimes(1);
  });

  test("repeat keydowns are ignored", () => {
    const onToggle = vi.fn();
    mount(onToggle);
    window.dispatchEvent(keydown({ key: "k", metaKey: true }));
    window.dispatchEvent(keydown({ key: "k", metaKey: true, repeat: true }));
    expect(onToggle).toHaveBeenCalledTimes(1);
  });

  test("IME-composing keydowns are ignored", () => {
    const onToggle = vi.fn();
    mount(onToggle);
    window.dispatchEvent(keydown({ key: "k", ctrlKey: true, isComposing: true }));
    expect(onToggle).not.toHaveBeenCalled();
  });

  test("fires from input and contenteditable targets (no typing-target guard)", () => {
    const onToggle = vi.fn();
    mount(onToggle);
    const input = document.createElement("input");
    const editable = document.createElement("div");
    editable.contentEditable = "true";
    document.body.append(input, editable);
    input.dispatchEvent(keydown({ key: "k", metaKey: true }));
    editable.dispatchEvent(keydown({ key: "k", ctrlKey: true }));
    expect(onToggle).toHaveBeenCalledTimes(2);
  });

  test("dispose removes the listener and the hook returns undefined", () => {
    const onToggle = vi.fn();
    const { dispose, result } = mount(onToggle);
    expect(result).toBeUndefined();
    window.dispatchEvent(keydown({ key: "k", metaKey: true }));
    expect(onToggle).toHaveBeenCalledTimes(1);
    dispose();
    window.dispatchEvent(keydown({ key: "k", metaKey: true }));
    expect(onToggle).toHaveBeenCalledTimes(1);
  });
});
