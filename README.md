# Salesforce SDD Agent Harness (`sf-sdd-agent-harness`)

A deterministic, Spec-Driven Development (SDD) multi-agent harness for Salesforce delivery. It orchestrates a full 6-agent lifecycle from business requirement intake through architecture, shared-sandbox synchronization, parallel development, Apex unit testing with codebase-native mocking, critical code review, Git branch push, human approval, and Salesforce CLI deployment.

## 6-Agent Workflow

```
Stakeholder Feature Request
  │
  ▼
1. Business Developer (.agent/roles/business-developer.md)
  │  Translates feature request into a structured ArchitectBrief
  │  [Human approves specification]
  ▼
2. Solution Architect (.agent/roles/architect.md)
  │  Assesses complexity, detects existing codebase mocking pattern,
  │  decomposes conflict-free Developer & Tester WorkPackages
  │  [Human approves plan & selects base Git branch -> creates feature branch]
  ▼
3. Shared Development Sandbox Sync
  │  [Human selects dev sandbox or offline mode]
  │  Retrieves existing files from org BEFORE any coding starts
  ▼
4. Developer Swarm (.agent/roles/developer.md)
  │  Parallel DAG execution by specialty (Apex, Triggers, Flows, LWC, Metadata)
  │  Uses sf_cli (retrieve, soql_query, describe_sobject, validate) + Skills
  │  Produces Technical Handover (entry points & mockable collaborators only)
  ▼
5. Tester Swarm (.agent/roles/tester.md) ◄─── loops back to Developer on failure
  │  Receives authoritative Acceptance Criteria directly from Business Developer
  │  plus Technical Handover from Developer; writes Apex tests using codebase mocking
  │  and Assert.*, runs validate_with_tests / run_apex_tests
  ▼
6. Critical Code Reviewer (.agent/roles/reviewer.md) ◄─── loops back on major/critical issues
  │  Audits BOTH Developer & Tester code for simplicity, security, bulkification,
  │  and mocking compliance. Pushes approved changes to the Git feature branch
  ▼
7. Human Review & Deploy Manager (.agent/roles/deploy-manager.md)
     [Human reviews & approves deployment + selects target org and test level]
     Executes sf project deploy start locked to the human-selected org
```

## Agents & Permissions

| Role | Purpose | Key Tools & Restrictions |
| :--- | :--- | :--- |
| **Business Developer** | Translates raw feature requests into `ArchitectBrief` JSON (single source of truth for acceptance criteria) | Read-only workspace inspection (`list_project_files`, `read_project_file`) |
| **Solution Architect** | Evaluates complexity, detects mocking framework, plans WorkPackages | Read-only files, `load_skill`, `git_inspect`, `sf_org_list`, read-only `sf_cli` (`soql_query`, `describe_sobject`) |
| **Developer** | Implements assigned `WorkPackage` (`allowedFiles` scoped) and emits Technical Handover | `load_skill`, `read_project_file`, `write_project_file` (with shared-sandbox retrieve guard), `sf_cli` (`retrieve`, `soql_query`, `describe_sobject`, `validate`) |
| **Tester** | Verifies Business Developer Acceptance Criteria using Technical Handover, codebase mocking, and Apex CLI validation | `load_skill`, `read_project_file`, `write_project_file` (test files), `sf_cli` (`retrieve`, `soql_query`, `describe_sobject`, `validate_with_tests`, `run_apex_tests`) |
| **Reviewer** | Critically audits Developer + Tester code for simplicity, best practices & quality gates | Read-only (`load_skill`, `list_project_files`, `read_project_file`, `git_diff`, `run_quality_tool`) |
| **Deploy Manager** | Executes final deployment after human sign-off | Exclusive `sf_deploy` tool locked to the exact human-approved target org |

## Shared Development Sandbox Safeguard

When a shared development sandbox is active:
1. Before any Developer runs, the orchestrator deterministically retrieves pre-existing planned files from the target sandbox (`sf project retrieve start`).
2. `write_project_file` enforces a **Shared Sandbox Write Guard**: attempting to overwrite an existing file that has not been retrieved in the current session is rejected with an explicit error requiring `sf_cli` `retrieve` first.

## Included Salesforce Skills (`.agent/skills/`)

### Official `forcedotcom/sf-skills` (Apache-2.0)
Synced via `npm run sync:skills` ([scripts/sync-sf-skills.mjs](scripts/sync-sf-skills.mjs)):
- `platform-apex-generate`: Official Apex authoring, architecture, and review standards (with bundled `references/`).
- `platform-apex-test-generate`: Official Apex test generation, TestDataFactory, mocking patterns (`references/mocking-patterns.md`), and bulk testing.
- `platform-apex-test-run`: Apex test execution, coverage analysis, and test-fix loops.
- `experience-lwc-generate`: Official LWC PICKLES methodology, wire service, SLDS, and Jest testing.
- `platform-permission-set-generate`: Permission Set XML authoring and FLS/object permissions.
- `platform-custom-object-generate`: Custom Object metadata XML and sharing models.
- `platform-custom-field-generate`: Custom Field metadata XML authoring.
- `platform-custom-metadata-type-generate`: Custom Metadata Type (`__mdt`) definitions and records.
- `platform-validation-rule-generate`: Validation Rule metadata XML authoring.
- `platform-soql-query`: SOQL/SOSL authoring, relationships, aggregates, and selectivity optimization.
- `platform-metadata-retrieve`: `sf project retrieve start` patterns.
- `platform-metadata-deploy`: `sf project deploy` validation, quick-deploy, and troubleshooting.
- `dx-code-analyzer-run`: Salesforce Code Analyzer static analysis guidance.

### Harness-Specific Complementary Skills
- `triggers`: Logic-less triggers, handler delegation, recursion guards, `.trigger-meta.xml`.
- `flows`: Direct `.flow-meta.xml` authoring for Record-Triggered, Autolaunched, and Screen Flows without external MCP dependencies.

## Agent References (`.agent/references/`)

- `shared-sandbox.md`: Reference knowledge automatically injected for the Architect, Developer, and Tester describing org drift risks, retrieve-before-edit expectations, and dry-run validation rules in shared development sandboxes.

## Configurable Code Quality Tools (Reviewer)

Copy [sf-sdd.config.example.json](sf-sdd.config.example.json) to `sf-sdd.config.json` in your Salesforce project root to enable automated quality checks before and during the **Critical Code Reviewer** stage:

- **`sonarqube`**: Queries SonarQube / SonarCloud Quality Gate & open issues via Web API (`mode: "api"`) or runs `sonar-scanner` (`mode: "scanner"`). Reads tokens securely from an environment variable (default `SONAR_TOKEN`) or directly in memory via 1Password CLI (`"onePasswordRef": "op://Vault/Item/field"`, working in both CLI and VS Code). Alternatively, launch the CLI with `op run --env-file=".env.op" -- node dist/cli.js ...`.
- **`sf-code-analyzer`**: Runs `sf code-analyzer run` against changed files with configurable `ruleSelector` and `severityThreshold`.
- **`pmd`**: Runs PMD Apex rulesets against modified `.cls`/`.trigger` files.
- **`eslint`**: Runs ESLint against modified `.js`/`.ts` files (such as LWC controllers and Jest tests).
- **`custom`**: Runs any project-specific CLI linter/scanner with `{files}`, `{filesCsv}`, `{branch}`, and `{workspaceRoot}` placeholders.

Tools with `autoRunBeforeReview: true` execute automatically before each review round, and the Reviewer can also invoke any enabled tool on demand via `run_quality_tool`.

## Setup & Usage

```bash
npm install
npm run typecheck
npm run build
npm test
```

### CLI Usage

Run from inside a Salesforce DX workspace:

```bash
node dist/cli.js "Add an Account tier calculation service and trigger with validation rule" --dev-org dev-sandbox --base-branch main
```

Optional flags:
- `--dev-org <alias>` (or `--org <alias>`): Shared development sandbox alias/username.
- `--base-branch <branch>`: Base Git branch to create the new feature branch from (if omitted, the CLI prompts the human).
- `--yes` / `-y`: Auto-approve intermediate specification/plan gates (never bypasses human branch choice when unset, human deployment confirmation, or target deployment org selection).

### VS Code Chat Participant

Package or run the extension in VS Code and invoke `@sf-sdd <feature request>` in GitHub Copilot Chat.
