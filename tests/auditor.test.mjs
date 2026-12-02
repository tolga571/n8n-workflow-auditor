import test from "node:test";
import assert from "node:assert/strict";
import { auditWorkflow } from "../src/auditor.mjs";

test("flags silent continueOnFail, missing errorWorkflow, and unvalidated LLM sink", () => {
  const sample = {
    name: "Broken Lead Pipeline",
    nodes: [
      { id: "1", name: "Webhook", type: "n8n-nodes-base.webhook", parameters: { authentication: "none" } },
      { id: "2", name: "OpenAI", type: "@n8n/n8n-nodes-langchain.openAi", continueOnFail: true, parameters: { apiKey: "sk-proj-1234567890abcdef1234" } },
      { id: "3", name: "Postgres", type: "n8n-nodes-base.postgres", parameters: {} },
    ],
    connections: {
      Webhook: { main: [[{ node: "OpenAI", type: "main", index: 0 }]] },
      OpenAI: { main: [[{ node: "Postgres", type: "main", index: 0 }]] },
    },
    settings: {},
  };

  const report = auditWorkflow(sample, "broken.json");
  const ids = new Set(report.findings.map((f) => f.ruleId));

  assert.ok(ids.has("MISSING_ERROR_WORKFLOW"));
  assert.ok(ids.has("SILENT_CONTINUE_ON_FAIL"));
  assert.ok(ids.has("LLM_UNVALIDATED_TO_SINK"));
  assert.ok(ids.has("HARDCODED_SECRET"));
  assert.ok(ids.has("UNAUTHENTICATED_WEBHOOK"));
  assert.ok(report.score < 50);
});

test("passes clean hardened workflow with high score", () => {
  const clean = {
    name: "Hardened Pipeline",
    nodes: [
      { id: "1", name: "Webhook", type: "n8n-nodes-base.webhook", parameters: { authentication: "headerAuth" } },
      { id: "2", name: "Fetch API", type: "n8n-nodes-base.httpRequest", retryOnFail: true, onError: "continueErrorOutput", parameters: { method: "GET" } },
      { id: "3", name: "DLQ", type: "n8n-nodes-base.set", parameters: {} },
    ],
    connections: {
      Webhook: { main: [[{ node: "Fetch API", type: "main", index: 0 }]] },
      "Fetch API": { main: [[], [{ node: "DLQ", type: "main", index: 0 }]] },
    },
    settings: { errorWorkflow: "global-triage-001" },
  };

  const report = auditWorkflow(clean, "clean.json");
  assert.equal(report.findings.length, 0);
  assert.equal(report.score, 100);
  assert.equal(report.grade, "A");
});
