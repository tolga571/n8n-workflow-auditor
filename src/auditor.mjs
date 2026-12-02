/**
 * Static reliability auditor for exported n8n workflow JSON files.
 * Detects silent-failure traps, unvalidated LLM outputs, missing errorWorkflows,
 * unsafe retry settings, unbounded loops, unauthenticated webhooks, and secrets.
 */

const SEVERITY_PENALTY = {
  critical: 22,
  high: 14,
  medium: 8,
  low: 4,
};

const SECRET_PATTERNS = [
  { name: "OpenAI/Stripe-style sk_ key", regex: /\bsk-[A-Za-z0-9_-]{16,}\b/ },
  { name: "GitHub PAT", regex: /\bgh[pousr]_[A-Za-z0-9]{20,}\b/ },
  { name: "Slack token", regex: /\bxox[baprs]-[A-Za-z0-9-]{12,}\b/ },
  { name: "Google API key", regex: /\bAIza[0-9A-Za-z_-]{20,}\b/ },
  { name: "Hardcoded Bearer token", regex: /Bearer\s+[A-Za-z0-9._-]{16,}/i },
];

const LLM_NODE_HINTS = [
  "openai",
  "anthropic",
  "langchain",
  "lmchat",
  "agent",
  "gemini",
  "ollama",
  "groq",
  "mistral",
];

const SINK_NODE_HINTS = [
  "postgres",
  "mysql",
  "supabase",
  "airtable",
  "googlesheets",
  "hubspot",
  "notion",
  "mongodb",
  "pipedrive",
  "salesforce",
];

function isObject(val) {
  return val !== null && typeof val === "object" && !Array.isArray(val);
}

function walkStrings(value, pathPrefix = "", out = []) {
  if (typeof value === "string") {
    out.push({ path: pathPrefix, value });
    return out;
  }
  if (Array.isArray(value)) {
    for (let i = 0; i < value.length; i += 1) {
      walkStrings(value[i], `${pathPrefix}[${i}]`, out);
    }
    return out;
  }
  if (isObject(value)) {
    for (const [k, v] of Object.entries(value)) {
      walkStrings(v, pathPrefix ? `${pathPrefix}.${k}` : k, out);
    }
  }
  return out;
}

function getOutgoingTargets(connections, nodeName) {
  const entry = connections?.[nodeName];
  if (!isObject(entry)) return [];
  const targets = [];
  for (const branches of Object.values(entry)) {
    if (!Array.isArray(branches)) continue;
    for (const branch of branches) {
      if (!Array.isArray(branch)) continue;
      for (const edge of branch) {
        if (edge?.node) targets.push({ node: edge.node, type: edge.type || "main" });
      }
    }
  }
  return targets;
}

function detectCycleNodes(nodes, connections) {
  const names = new Set(nodes.map((n) => n.name));
  const visited = new Set();
  const stack = new Set();
  const cycleHits = new Set();

  function dfs(name) {
    if (stack.has(name)) {
      cycleHits.add(name);
      return;
    }
    if (visited.has(name)) return;
    visited.add(name);
    stack.add(name);
    for (const edge of getOutgoingTargets(connections, name)) {
      if (names.has(edge.node)) dfs(edge.node);
    }
    stack.delete(name);
  }

  for (const n of nodes) {
    if (!visited.has(n.name)) dfs(n.name);
  }
  return [...cycleHits];
}

/**
 * Audit a parsed n8n workflow object.
 * @param {object} workflow - Parsed n8n workflow JSON.
 * @param {string} [sourceName] - Optional filename for reporting.
 * @returns {object} Audit report with score, findings, and summary.
 */
export function auditWorkflow(workflow, sourceName = "workflow.json") {
  if (!isObject(workflow) || !Array.isArray(workflow.nodes)) {
    throw new Error(`Invalid n8n workflow JSON in ${sourceName}: missing nodes array.`);
  }

  const nodes = workflow.nodes;
  const connections = isObject(workflow.connections) ? workflow.connections : {};
  const settings = isObject(workflow.settings) ? workflow.settings : {};
  const findings = [];

  const isErrorWorkflowItself = nodes.some((n) =>
    String(n.type || "").toLowerCase().includes("errortrigger")
  );

  // 1. Missing global errorWorkflow in settings
  if (!isErrorWorkflowItself && !settings.errorWorkflow) {
    findings.push({
      ruleId: "MISSING_ERROR_WORKFLOW",
      severity: "high",
      node: "(workflow.settings)",
      message: "No settings.errorWorkflow configured. Unhandled failures die silently without triage alerts.",
      fix: "Attach a dedicated Global Error Trigger workflow ID in Workflow Settings -> Error Workflow.",
    });
  }

  for (const node of nodes) {
    const typeLower = String(node.type || "").toLowerCase();
    const name = node.name || node.id || "Unnamed Node";
    const outgoing = connections?.[name]?.main || [];

    // 2. Silent Continue on Fail / continueRegularOutput trap
    const hasContinueFlag = node.continueOnFail === true;
    const onErrorMode = node.onError || "";
    if (hasContinueFlag || onErrorMode === "continueRegularOutput") {
      findings.push({
        ruleId: "SILENT_CONTINUE_ON_FAIL",
        severity: "critical",
        node: name,
        message: `Node uses ${hasContinueFlag ? "continueOnFail=true" : "onError=continueRegularOutput"}, turning failures into green executions.`,
        fix: "Switch to onError='continueErrorOutput' and route branch 2 to a Dead-Letter Queue or alert node.",
      });
    } else if (onErrorMode === "continueErrorOutput" && (!Array.isArray(outgoing[1]) || outgoing[1].length === 0)) {
      findings.push({
        ruleId: "UNWIRED_ERROR_OUTPUT",
        severity: "high",
        node: name,
        message: "Node enables continueErrorOutput, but its error output branch is disconnected.",
        fix: "Connect the second (error) output port to a Slack/Telegram alert or DLQ storage node.",
      });
    }

    // 3. HTTP Request retry / rate-limit / method check
    if (typeLower.includes("httprequest")) {
      const method = String(node.parameters?.method || "GET").toUpperCase();
      if (!node.retryOnFail) {
        findings.push({
          ruleId: "HTTP_NO_RETRY",
          severity: "medium",
          node: name,
          message: `HTTP Request (${method}) has retryOnFail disabled; transient 429/502 errors abort immediately.`,
          fix: "Enable retryOnFail for idempotent calls or route through a status-aware exponential backoff sub-workflow.",
        });
      } else if (["POST", "PUT", "PATCH", "DELETE"].includes(method)) {
        findings.push({
          ruleId: "HTTP_BLIND_WRITE_RETRY",
          severity: "medium",
          node: name,
          message: `HTTP Request (${method}) enables blind retryOnFail without distinguishing 400 vs 429/502.`,
          fix: "Use a status-classifier router so 4xx client errors fail fast to DLQ while 429/5xx back off.",
        });
      }
    }

    // 4. Unvalidated LLM output flowing directly into DB/CRM/Sheet sinks
    const isLlmNode = LLM_NODE_HINTS.some((h) => typeLower.includes(h));
    if (isLlmNode) {
      const nextEdges = getOutgoingTargets(connections, name);
      for (const edge of nextEdges) {
        const targetNode = nodes.find((n) => n.name === edge.node);
        const targetType = String(targetNode?.type || "").toLowerCase();
        if (SINK_NODE_HINTS.some((s) => targetType.includes(s))) {
          findings.push({
            ruleId: "LLM_UNVALIDATED_TO_SINK",
            severity: "high",
            node: `${name} -> ${edge.node}`,
            message: "LLM output flows directly into a data sink without empty-object ({}) or JSON schema validation.",
            fix: "Insert a Code/Schema Validator gate between the LLM node and downstream writes.",
          });
        }
      }
    }

    // 5. Hardcoded secrets inside parameters
    const strings = walkStrings(node.parameters, "parameters");
    for (const item of strings) {
      if (item.value.startsWith("={{") || item.value.startsWith("{{")) continue;
      for (const pat of SECRET_PATTERNS) {
        if (pat.regex.test(item.value)) {
          findings.push({
            ruleId: "HARDCODED_SECRET",
            severity: "critical",
            node: name,
            message: `Possible ${pat.name} hardcoded at ${item.path}.`,
            fix: "Move secret into n8n Credentials or environment variables ($env).",
          });
          break;
        }
      }
    }

    // 6. Unauthenticated Webhook triggers
    if (typeLower.endsWith(".webhook") || typeLower === "n8n-nodes-base.webhook") {
      const auth = String(node.parameters?.authentication || "none").toLowerCase();
      if (auth === "none") {
        findings.push({
          ruleId: "UNAUTHENTICATED_WEBHOOK",
          severity: "high",
          node: name,
          message: "Webhook trigger accepts unauthenticated public requests (authentication='none').",
          fix: "Enable Header Auth / Basic Auth / JWT or validate an HMAC signature in the first node.",
        });
      }
    }
  }

  // 7. Unbounded cycle / SplitInBatches check
  const cycleNodes = detectCycleNodes(nodes, connections);
  if (cycleNodes.length > 0) {
    const hasLoopGuard = nodes.some((n) => {
      const code = JSON.stringify(n.parameters || {}).toLowerCase();
      return code.includes("max_iter") || code.includes("maxiterations") || code.includes("runindex");
    });
    if (!hasLoopGuard) {
      findings.push({
        ruleId: "UNBOUNDED_LOOP",
        severity: "medium",
        node: cycleNodes.join(", "),
        message: "Workflow contains a feedback loop without an explicit max-iteration circuit breaker.",
        fix: "Add an IF / $runIndex cap before looping back so transient errors cannot spin forever.",
      });
    }
  }

  let penalty = 0;
  for (const f of findings) {
    penalty += SEVERITY_PENALTY[f.severity] || 5;
  }
  const score = Math.max(0, 100 - penalty);

  const counts = { critical: 0, high: 0, medium: 0, low: 0 };
  for (const f of findings) counts[f.severity] += 1;

  return {
    file: sourceName,
    workflowName: workflow.name || sourceName,
    nodeCount: nodes.length,
    score,
    grade: score >= 90 ? "A" : score >= 75 ? "B" : score >= 55 ? "C" : "D",
    counts,
    findings,
  };
}
