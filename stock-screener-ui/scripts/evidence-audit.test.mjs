import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  chmodSync,
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { refreshManifestFile, refreshManifestHead } from "./evidence-audit.mjs";

const SCRIPT = fileURLToPath(new URL("./evidence-audit.mjs", import.meta.url));
const OLD_HEAD = "1111111111111111111111111111111111111111";
const NEW_HEAD = "2222222222222222222222222222222222222222";
const FRESH_HEAD = "3333333333333333333333333333333333333333";

function manifest(overrides = {}) {
  return {
    feature: "demo",
    route: "/screener",
    head: OLD_HEAD,
    viewports: [1600, 390],
    sha256: {
      "demo-1600.png": "a".repeat(64),
      "demo-390.png": "b".repeat(64),
    },
    states: [
      {
        id: "default",
        files: { 1600: "demo-1600.png", 390: "demo-390.png" },
        covers: "Default screener view.",
      },
    ],
    ...overrides,
  };
}

function manifestText(overrides) {
  return `${JSON.stringify(manifest(overrides), null, 2)}\n`;
}

function tempDir(t) {
  const dir = mkdtempSync(join(tmpdir(), "evidence-audit-test-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

test("stale head is refreshed and every other field stays byte-identical", () => {
  const text = manifestText();
  const result = refreshManifestHead(text, NEW_HEAD);
  assert.equal(result.changed, true);

  const before = text.split("\n");
  const after = result.text.split("\n");
  assert.equal(after.length, before.length);
  assert.deepEqual(
    before.filter((line, index) => line !== after[index]),
    [`  "head": "${OLD_HEAD}",`],
  );

  const parsed = JSON.parse(result.text);
  assert.equal(parsed.head, NEW_HEAD);
  assert.deepEqual(parsed.sha256, manifest().sha256);
  assert.deepEqual(parsed.states, manifest().states);
});

test("a manifest already at the target head is left alone", () => {
  assert.deepEqual(refreshManifestHead(manifestText({ head: NEW_HEAD }), NEW_HEAD), {
    changed: false,
  });
});

test("malformed manifests are rejected without producing an edit", () => {
  const cases = [
    ["{ not json", /cannot parse manifest/],
    [manifestText({ head: "not-a-hash" }), /no valid head field/],
    [JSON.stringify({ ...manifest(), head: 42 }), /no valid head field/],
    [JSON.stringify([manifest()]), /not a JSON object/],
  ];
  for (const [text, error] of cases) {
    const result = refreshManifestHead(text, NEW_HEAD);
    assert.equal(result.changed, false);
    assert.match(result.error, error);
    assert.equal(result.text, undefined);
  }
});

test("an ambiguous head entry is rejected rather than guessed", () => {
  const text = JSON.stringify(
    {
      ...manifest(),
      states: [{ ...manifest().states[0], head: OLD_HEAD }],
    },
    null,
    2,
  );
  const result = refreshManifestHead(text, NEW_HEAD);
  assert.equal(result.changed, false);
  assert.match(result.error, /exactly one "head" entry, found 2/);
});

test("an invalid target head is rejected", () => {
  for (const head of ["", "xyz", "123"]) {
    const result = refreshManifestHead(manifestText(), head);
    assert.equal(result.changed, false);
    assert.match(result.error, /invalid head/);
  }
});

test("refreshManifestFile rewrites the manifest on disk and leaves the PNGs untouched", (t) => {
  const dir = tempDir(t);
  const manifestPath = join(dir, "manifest.json");
  const pngPath = join(dir, "demo-1600.png");
  const pngBytes = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  writeFileSync(manifestPath, manifestText());
  writeFileSync(pngPath, pngBytes);

  const result = refreshManifestFile(manifestPath, NEW_HEAD);
  assert.equal(result.changed, true);

  const written = JSON.parse(readFileSync(manifestPath, "utf8"));
  assert.equal(written.head, NEW_HEAD);
  assert.deepEqual(written.sha256, manifest().sha256);
  assert.deepEqual(written.states, manifest().states);
  assert.deepEqual(readFileSync(pngPath), pngBytes);
});

test("a malformed manifest on disk is left byte-identical", (t) => {
  const dir = tempDir(t);
  const manifestPath = join(dir, "manifest.json");
  const original = "{ broken";
  writeFileSync(manifestPath, original);

  const result = refreshManifestFile(manifestPath, NEW_HEAD);
  assert.equal(result.changed, false);
  assert.match(result.error, /cannot parse manifest/);
  assert.equal(readFileSync(manifestPath, "utf8"), original);
});

// Minimal git stand-in so the --fix wiring (stale detection, dirty-tree
// refusal) is exercised without a real repository.
const STUB_GIT = `#!/usr/bin/env node
const args = process.argv.slice(2);
if (args[0] === "rev-parse" && args[1] === "HEAD") {
  console.log(process.env.STUB_HEAD);
  process.exit(0);
}
if (args[0] === "rev-parse" && args[1] === "--verify") {
  const head = args[2].replace(/\\^\\{commit\\}$/, "");
  if (/^[0-9a-f]{40}$/.test(head)) {
    console.log(head);
    process.exit(0);
  }
  process.exit(1);
}
if (args[0] === "fetch") process.exit(1);
if (args[0] === "diff") {
  if (args.includes(process.env.STUB_OLD_HEAD) && process.env.STUB_DIFF_PATHS) {
    console.log(process.env.STUB_DIFF_PATHS);
  }
  process.exit(0);
}
if (args[0] === "status") {
  if (process.env.STUB_DIRTY) console.log(process.env.STUB_DIRTY);
  process.exit(0);
}
process.exit(0);
`;

/** Copy the audit into a temp root with a stub git; returns helpers to drive it. */
function fixture(t) {
  const root = tempDir(t);
  mkdirSync(join(root, "scripts"), { recursive: true });
  mkdirSync(join(root, "bin"), { recursive: true });
  copyFileSync(SCRIPT, join(root, "scripts", "evidence-audit.mjs"));

  const manifestPath = (feature) => join(root, "docs", "screenshots", feature, "manifest.json");
  const writeManifest = (feature, head) => {
    mkdirSync(join(root, "docs", "screenshots", feature), { recursive: true });
    const text = `${JSON.stringify(manifest({ feature, head }), null, 2)}\n`;
    writeFileSync(manifestPath(feature), text);
    return text;
  };

  const gitPath = join(root, "bin", "git");
  writeFileSync(gitPath, STUB_GIT);
  chmodSync(gitPath, 0o755);

  const env = {
    ...process.env,
    PATH: `${join(root, "bin")}:${process.env.PATH}`,
    STUB_HEAD: NEW_HEAD,
    STUB_OLD_HEAD: OLD_HEAD,
    STUB_DIFF_PATHS: "",
    STUB_DIRTY: "",
  };
  const run = (args, extraEnv = {}) =>
    spawnSync(process.execPath, [join(root, "scripts", "evidence-audit.mjs"), ...args], {
      encoding: "utf8",
      env: { ...env, ...extraEnv },
    });

  return { run, writeManifest, manifestPath };
}

test("--fix refreshes stale manifests only and refuses a dirty src/api", (t) => {
  const { run, writeManifest, manifestPath } = fixture(t);
  writeManifest("stale", OLD_HEAD);
  const freshText = writeManifest("fresh", FRESH_HEAD);

  const gated = run([], { STUB_DIFF_PATHS: "src/api/client.ts" });
  assert.equal(gated.status, 1);
  assert.match(gated.stdout, /Stale evidence head/);
  assert.match(gated.stdout, /bun run audit:evidence --fix/);

  const fixed = run(["--fix", "--allow-missing"], { STUB_DIFF_PATHS: "src/api/client.ts" });
  assert.equal(fixed.status, 0, fixed.stderr);
  assert.match(fixed.stdout, new RegExp(`refreshed head to ${NEW_HEAD} in 1 manifest`));
  assert.equal(JSON.parse(readFileSync(manifestPath("stale"), "utf8")).head, NEW_HEAD);
  assert.equal(readFileSync(manifestPath("fresh"), "utf8"), freshText);

  writeManifest("stale", OLD_HEAD);
  const dirty = run(["--fix"], { STUB_DIRTY: " M src/api/client.ts" });
  assert.equal(dirty.status, 1);
  assert.match(dirty.stderr, /uncommitted changes/);
  const dirtyLines = dirty.stderr.split("\n").slice(0, -1);
  assert.equal(dirtyLines.some((line) => line.trim() === ""), false);
  assert.equal(JSON.parse(readFileSync(manifestPath("stale"), "utf8")).head, OLD_HEAD);
});

test("api test-only changes do not mark a manifest stale", (t) => {
  const { run, writeManifest } = fixture(t);
  writeManifest("demo", OLD_HEAD);

  const result = run(["--allow-missing"], {
    STUB_DIFF_PATHS: [
      "src/api/client.test.ts",
      "src/api/widget.test.tsx",
      "src/api/__tests__/helpers.ts",
      "src/api/test-utils/mockClient.ts",
      "src/api/fixtures/screener.json",
    ].join("\n"),
  });

  assert.equal(result.status, 0, result.stderr);
  assert.doesNotMatch(result.stdout, /Stale evidence head/);
});

test("a real api source change still marks a manifest stale", (t) => {
  const { run, writeManifest } = fixture(t);
  writeManifest("demo", OLD_HEAD);

  const result = run(["--allow-missing"], { STUB_DIFF_PATHS: "src/api/client.ts" });

  assert.match(result.stdout, /Stale evidence head/);
  assert.match(result.stdout, /src\/api\/client\.ts/);
});

test("--fix is not blocked by uncommitted test-only src/api changes", (t) => {
  const { run, writeManifest } = fixture(t);
  writeManifest("demo", OLD_HEAD);

  const result = run(["--fix", "--allow-missing"], { STUB_DIRTY: " M src/api/client.test.ts" });

  assert.equal(result.status, 0, result.stderr);
  assert.doesNotMatch(result.stderr, /uncommitted changes/);
});
