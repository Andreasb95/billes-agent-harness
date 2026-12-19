---
name: billes-agent-harness
description: >-
  Run the 6-agent Salesforce Spec-Driven Development (SDD) harness workflow directly inside Antigravity
  (or via MCP/CLI), enforcing role separation, shared-sandbox/scratch-org rules, local XML pre-flight,
  Apex/LWC validation, and blocking Production deployments.
---

# Salesforce SDD Harness Workflow (Antigravity)

Use this skill when the user wants Antigravity to execute the Salesforce SDD harness workflow directly, or to connect Antigravity to the harness via MCP.

## 1. Connect via MCP (Recommended)

Register the harness MCP server in your Antigravity MCP config (`mcp_config.json`) so Antigravity can invoke the deterministic harness gates directly:

```json
{
  "mcpServers": {
    "billes-agent-harness": {
      "command": "node",
      "args": ["<path-to-harness>/dist/cli.js", "mcp", "--project", "<salesforce-project-root>"]
    }
  }
}
```

Available MCP tools:
- `billes_get_config` — read `harness.config.json` (`orgStrategy`, `provider`, `validation`, `sandbox`)
- `billes_fingerprint` — detect mocking framework, triggers, and repository conventions
- `billes_preflight` — millisecond local XML & companion `-meta.xml` pre-flight check
- `billes_list_orgs` — list non-production orgs (Production/Dev Hub orgs are marked blocked)
- `billes_validate` — run scoped `sf project deploy validate` (enforces non-prod org & trigger coverage)
- `billes_list_specs` — list saved SDD specification sessions

## 2. Executing the 6-Agent SDD Flow in Antigravity

When executing a Salesforce feature request directly in Antigravity without an external API key:
1. **Business Developer** (`.agent/roles/business-developer.md`): Draft the `ArchitectBrief` & Acceptance Criteria and ask the user for approval before coding.
2. **Solution Architect** (`.agent/roles/architect.md`): Inspect the codebase fingerprint (`billes_fingerprint`), plan conflict-free `WorkPackage`s, and confirm the branch & `orgStrategy` (`shared-sandbox`, `scratch-org`, or `individual-sandbox`).
3. **Developer** (`.agent/roles/developer.md`): Load relevant `.agent/skills/*`, implement production files only (never `@IsTest` classes), and run `billes_preflight`.
4. **Tester** (`.agent/roles/tester.md`): Write tests with `Assert.*` (never `System.assert*` or `SeeAllData=true`), ensure trigger DML coverage > 0%, and validate via `billes_validate` or `sfdx-lwc-jest`.
5. **Reviewer** (`.agent/roles/reviewer.md`): Audit diffs, LWC ↔ Apex `@AuraEnabled` contracts, and security/sharing.
6. **Deploy Manager** (`.agent/roles/deploy-manager.md`): Deploy **only** to a human-approved non-production org (never Production).
