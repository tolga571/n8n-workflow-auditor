#!/usr/bin/env node
import fs from "node:fs";
import path from "node:path";
import { auditWorkflow } from "../src/auditor.mjs";

const args = process.argv.slice(2);
const jsonFlag = args.includes("--json");
const strictFlag = args.includes("--strict");
const targets = args.filter((a) => !a.startsWith("--"));

if (targets.length === 0 || args.includes("--help") || args.includes("-h")) {
  console.log(`n8n-audit v1.0.0 — Static reliability auditor for n8n workflow JSONs

Usage:
  n8n-audit <file-or-dir> [--json] [--strict]

Flags:
  --json     Output machine-readable JSON report
  --strict   Exit with code 1 if any critical or high finding is detected
`);
  process.exit(0);
}

function collectJsonFiles(targetPath) {
  const resolved = path.resolve(targetPath);
  if (!fs.existsSync(resolved)) {
    throw new Error(`Path not found: ${targetPath}`);
  }
  const stat = fs.statSync(resolved);
  if (stat.isFile()) return [resolved];
  const files = [];
  for (const entry of fs.readdirSync(resolved, { withFileTypes: true })) {
    const full = path.join(resolved, entry.name);
    if (entry.isDirectory()) {
      files.push(...collectJsonFiles(full));
    } else if (entry.isFile() && entry.name.endsWith(".json")) {
      files.push(full);
    }
  }
  return files;
}

const files = targets.flatMap(collectJsonFiles);
if (files.length === 0) {
  console.error("No .json files found.");
  process.exit(1);
}

const reports = [];
for (const file of files) {
  const raw = fs.readFileSync(file, "utf8");
  const parsed = JSON.parse(raw);
  reports.push(auditWorkflow(parsed, path.relative(process.cwd(), file)));
}

if (jsonFlag) {
  console.log(JSON.stringify(reports, null, 2));
} else {
  for (const r of reports) {
    console.log(`\n=== ${r.workflowName} (${r.file}) ===`);
    console.log(`Nodes: ${r.nodeCount} | Reliability Score: ${r.score}/100 (Grade ${r.grade})`);
    if (r.findings.length === 0) {
      console.log("  [OK] Zero silent-failure traps detected.");
    } else {
      for (const f of r.findings) {
        console.log(`  [${f.severity.toUpperCase()}] ${f.ruleId} @ ${f.node}`);
        console.log(`    Issue: ${f.message}`);
        console.log(`    Fix:   ${f.fix}`);
      }
    }
  }
  console.log("\nWant drop-in Global Error Triage, DLQ Replay, Smart 429/502 Backoff & LLM JSON Repair sub-workflows?");
  console.log("-> https://jumpertheme.gumroad.com/l/n8n-production-guardrails");
}

if (strictFlag) {
  const hasSevere = reports.some((r) => r.counts.critical > 0 || r.counts.high > 0);
  if (hasSevere) process.exit(1);
}
