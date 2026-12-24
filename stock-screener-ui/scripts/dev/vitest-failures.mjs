#!/usr/bin/env node
/**
 * Run vitest and print the failing tests without a second run.
 *
 * Usage:
 *   node scripts/dev/vitest-failures.mjs src/components/patterns src/pages/patterns
 *   npm run test:failures -- src/components/patterns/PatternCard.test.tsx
 *   node scripts/dev/vitest-failures.mjs --from-report <path>   # print only
 *
 * Every run writes a JSON report to node_modules/.cache/vitest-last.json
 * (never into the tree), then prints a compact list:
 *   FAIL <file> :: <test name>
 *        <first lines of the failure message>
 * Large suites only pay for the run once; read the report later with
 * `--from-report` or by opening the JSON directly.
 */
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const REPORT = resolve(ROOT, "node_modules/.cache/vitest-last.json");

const argv = process.argv.slice(2);
let exitCode = 0;
let fromReport = null;
const extra = [];
for (let i = 0; i < argv.length; i++) {
  if (argv[i] === "--from-report") {
    fromReport = resolve(process.cwd(), argv[++i] ?? REPORT);
  } else {
    extra.push(argv[i]);
  }
}

if (!fromReport) {
  mkdirSync(dirname(REPORT), { recursive: true });
  const res = spawnSync(
    "npx",
    [
      "vitest",
      "run",
      ...extra,
      "--reporter=default",
      "--reporter=json",
      `--outputFile.json=${REPORT}`,
    ],
    { cwd: ROOT, stdio: "inherit" },
  );
  exitCode = res.status ?? 1;
}

const reportPath = fromReport ?? REPORT;
if (!existsSync(reportPath)) {
  console.error(`[vitest-failures] no JSON report at ${reportPath}`);
  process.exit(exitCode || 1);
}

const report = JSON.parse(readFileSync(reportPath, "utf8"));
const failed = [];
for (const file of report.testResults ?? []) {
  for (const t of file.assertionResults ?? []) {
    if (t.status !== "failed") continue;
    const where = file.name.replace(`${ROOT}/`, "");
    const msg = (t.failureMessages ?? []).join("\n");
    const lines = msg
      .split("\n")
      .map((s) => s.replace(/\x1b\[[0-9;]*m/g, "").trim())
      .filter(Boolean);
    // Prefer the assertion/error line over stack frames.
    const head = lines
      .filter((s) => !s.startsWith("at ") && !s.startsWith("❯"))
      .slice(0, 4);
    failed.push({ where, name: t.fullName ?? t.title, head });
  }
}

const total = report.numTotalTests ?? 0;
const passed = report.numPassedTests ?? 0;
console.log(
  `\n[vitest-failures] ${failed.length} failed / ${passed} passed / ${total} tests`,
);
for (const f of failed) {
  console.log(`FAIL ${f.where} :: ${f.name}`);
  for (const l of f.head) console.log(`     ${l}`);
}
console.log(`[vitest-failures] report: ${reportPath}`);
process.exit(exitCode || (failed.length > 0 ? 1 : 0));
