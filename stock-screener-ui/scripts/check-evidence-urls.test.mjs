import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { trackedDesktopSet } from "./check-evidence-urls.mjs";

const SCRIPT = fileURLToPath(new URL("./check-evidence-urls.mjs", import.meta.url));

function tempScreenshots(t) {
  const root = mkdtempSync(join(tmpdir(), "evidence-urls-test-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  return root;
}

function writeManifest(root, feature, manifest) {
  const dir = join(root, feature);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "manifest.json"), `${JSON.stringify(manifest, null, 2)}\n`);
}

test("tracked set is the manifest 1600 files only (390 and unlisted PNGs excluded)", (t) => {
  const root = tempScreenshots(t);
  writeManifest(root, "demo", {
    feature: "demo",
    states: [
      { id: "default", files: { 1600: "demo-1600.png", 390: "demo-390.png" } },
      { id: "empty", files: { 1600: "demo-empty-1600.png", 390: "demo-empty-390.png" } },
      { id: "390-only", files: { 390: "demo-390-only.png" } },
      { id: "alias", files: { 1600: "demo-1600.png", 390: "demo-390.png" } },
    ],
  });
  writeManifest(root, "other", {
    feature: "other",
    states: [{ id: "default", files: { 1600: "other-1600.png" } }],
  });

  assert.deepEqual(
    trackedDesktopSet(["demo", "other", "missing-feature"], root),
    new Set([
      "docs/screenshots/demo/demo-1600.png",
      "docs/screenshots/demo/demo-empty-1600.png",
      "docs/screenshots/other/other-1600.png",
    ]),
  );
});

test("a feature with no usable manifest contributes nothing", (t) => {
  const root = tempScreenshots(t);
  mkdirSync(join(root, "broken"), { recursive: true });
  writeFileSync(join(root, "broken", "manifest.json"), "{ not json");
  writeManifest(root, "states-not-array", { feature: "states-not-array", states: "nope" });

  assert.deepEqual(trackedDesktopSet(["broken", "states-not-array", "absent"], root), new Set());
});

test("--help still prints usage and exits 0 when run as a script", () => {
  const result = spawnSync(process.execPath, [SCRIPT, "--help"], { encoding: "utf8" });
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /Usage: node scripts\/check-evidence-urls\.mjs/);
});
