// @vitest-environment happy-dom
import { afterEach, expect, test } from "vitest";
import { lockBodyScroll, resetBodyScrollLock } from "./scrollLock";

afterEach(() => {
  resetBodyScrollLock();
  document.body.style.overflow = "";
});

test("stacked locks keep the body locked until the last release", () => {
  document.body.style.overflow = "scroll";
  const lower = lockBodyScroll();
  const upper = lockBodyScroll();
  expect(document.body.style.overflow).toBe("hidden");

  // Closing the lower overlay while the upper is open must not unlock.
  lower();
  expect(document.body.style.overflow).toBe("hidden");

  upper();
  expect(document.body.style.overflow).toBe("scroll");
});

test("a double release is a no-op and cannot unlock an open overlay", () => {
  const first = lockBodyScroll();
  const second = lockBodyScroll();
  first();
  first();
  expect(document.body.style.overflow).toBe("hidden");
  second();
  expect(document.body.style.overflow).toBe("");
});
