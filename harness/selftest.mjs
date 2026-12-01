#!/usr/bin/env node
/**
 * Harness self-test (the harness must be able to detect wrong output and be deterministic):
 *  1. run the suite → record pass/fail per case
 *  2. run again with --mutate (one expected value deliberately wrong) → H17 must FAIL, nothing else changes
 *  3. run again normally → identical pass/fail vector to run 1
 */
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const pass = process.argv.slice(2);
function run(extra, tag) {
  try {
    execFileSync(process.execPath, [join(HERE, "run.mjs"), "--quiet", ...pass, ...extra], { stdio: "inherit", env: { ...process.env, HARNESS_RUN_ID: `${tag}${Date.now().toString(36)}` } });
  } catch {
    /* non-zero exit is expected for the mutated run */
  }
  const f = extra.includes("--mutate") ? "latest-mutated.json" : "latest.json";
  const { results } = JSON.parse(readFileSync(join(HERE, "reports", f), "utf8"));
  return Object.fromEntries(results.map((r) => [r.id, r.status]));
}
const a = run([], "A");
const m = run(["--mutate"], "M");
const b = run([], "B");
const problems = [];
if (m.H17 !== "FAIL") problems.push("mutated expectation was NOT detected (H17 should FAIL)");
for (const k of Object.keys(a)) if (k !== "H17" && a[k] !== m[k]) problems.push(`mutation changed unrelated case ${k}: ${a[k]} → ${m[k]}`);
if (JSON.stringify(a) !== JSON.stringify(b)) problems.push(`runs 1 and 3 differ: ${JSON.stringify(a)} vs ${JSON.stringify(b)}`);
console.log("\nSelf-test:", problems.length ? "FAILED" : "PASSED");
for (const p of problems) console.log(" -", p);
console.log(" run1:", JSON.stringify(a));
console.log(" run3:", JSON.stringify(b));
process.exit(problems.length ? 1 : 0);
