# n8n-workflow-auditor

Stop shipping **silent green failures** to production.

`n8n-workflow-auditor` is a zero-dependency static reliability scanner for exported `.json` n8n workflows. It catches the exact traps that corrupt databases and kill client pipelines silently:

- **`SILENT_CONTINUE_ON_FAIL`**: Flags `continueOnFail: true` / `onError: "continueRegularOutput"` nodes that mark broken runs green.
- **`MISSING_ERROR_WORKFLOW`**: Flags production workflows with no global `settings.errorWorkflow` attached.
- **`UNWIRED_ERROR_OUTPUT`**: Catches `continueErrorOutput` nodes whose second branch isn't wired to an alert or DLQ.
- **`LLM_UNVALIDATED_TO_SINK`**: Flags OpenAI / Anthropic / Agent nodes writing straight into Postgres, Airtable, HubSpot, or Google Sheets without `{}` / schema validation.
- **`HTTP_NO_RETRY` & `HTTP_BLIND_WRITE_RETRY`**: Flags missing retry logic or dangerous blind retries on `POST`/`PUT`/`DELETE`.
- **`HARDCODED_SECRET`**: Scans parameters for leaked `sk-`, `ghp_`, `xoxb-`, `AIza`, and `Bearer` tokens.
- **`UNAUTHENTICATED_WEBHOOK`** & **`UNBOUNDED_LOOP`**: Flags open public webhooks and infinite feedback loops.

## Quick Start

```bash
git clone https://github.com/tolga571/n8n-workflow-auditor.git
cd n8n-workflow-auditor
node ./bin/n8n-audit.mjs ./path/to/workflows --strict
```

### Example Output

```text
=== Broken Lead Pipeline (broken.json) ===
Nodes: 3 | Reliability Score: 0/100 (Grade D)
  [CRITICAL] SILENT_CONTINUE_ON_FAIL @ OpenAI
    Issue: Node uses continueOnFail=true, turning failures into green executions.
    Fix:   Switch to onError='continueErrorOutput' and route branch 2 to a Dead-Letter Queue or alert node.
  [HIGH] MISSING_ERROR_WORKFLOW @ (workflow.settings)
    Issue: No settings.errorWorkflow configured. Unhandled failures die silently without triage alerts.
    Fix:   Attach a dedicated Global Error Trigger workflow ID in Workflow Settings -> Error Workflow.
```

## Need Drop-In Production Sub-Workflows?

Auditing finds the cracks; **n8n Production Guardrails Pro ($29)** fixes them in 5 minutes with 4 tested, importable sub-workflows + an auto-patching CLI:

1. **Global Error-Triage & DLQ Router** (extracts `$execution.id`, `$execution.error.node.name`, direct execution URL, routes to Slack/Telegram + Dead-Letter Queue)
2. **Smart 429/502 Exponential Backoff vs 400 Fast-Fail Router**
3. **LLM JSON Validator & Auto-Repair Gate** (rejects `{}` & truncated JSON before DB writes)
4. **Dead-Letter Queue Replay Webhook Runner**
5. **`n8n-guard` CLI Auto-Patcher & Client HTML Audit Report Generator**

**[Get n8n Production Guardrails Pro ($29) on Gumroad ->](https://jumpertheme.gumroad.com/l/n8n-production-guardrails)**

## License

MIT
