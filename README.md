# Billes Agent Harness (`billes-agent-harness`)

A deterministic multi-agent harness for Salesforce delivery supporting **SDD Flow** (Spec-Driven Development), **System Design** (Architect Sparring), and **Build on the Go** (Rapid Prototyping). It orchestrates up to 6 specialized agents from business requirement intake through architecture, shared-sandbox synchronization, parallel development, Apex unit testing with codebase-native mocking, critical code review, Git branch push, human approval, and Salesforce CLI deployment.

## 6-Agent Workflow

```mermaid
flowchart TD
    Start(["Stakeholder Feature Request"]) --> BD["1. Business Developer - Translates request into ArchitectBrief and Acceptance Criteria"]
    BD --> G1{"Human approves spec?"}
    G1 -- "No" --> Stop1(["Aborted"])
    G1 -- "Yes" --> Arch["2. Solution Architect - Evaluates complexity, detects mocking pattern, builds SwarmPlan"]
    Arch --> G2{"Human approves plan & picks base branch"}
    G2 -- "No" --> Stop2(["Aborted"])
    G2 -- "Yes" --> Branch["Create Feature Branch & Shared Sandbox Retrieve before coding"]
    Branch --> Dev["3. Developer Swarm - Parallel DAG: Apex, Triggers, Flows, LWC, Metadata (sf_cli retrieve/query/validate)"]
    Dev -- "Technical Handover" --> Test["4. Tester Swarm - Codebase mocking, Assert.*, CLI validate_with_tests"]
    BD -. "Authoritative Acceptance Criteria" .-> Test
    Test --> TestGate{"Validation & Apex tests pass?"}
    TestGate -- "No (return failures)" --> Dev
    TestGate -- "Yes" --> Rev["5. Critical Code Reviewer - Simplicity, security, mocking + SonarQube / Code Analyzer / PMD / ESLint"]
    BD -. "Authoritative Acceptance Criteria" .-> Rev
    Rev --> RevGate{"Reviewer approves?"}
    RevGate -- "No (blocking issues)" --> Dev
    RevGate -- "Yes" --> Push["Commit & Push Feature Branch to origin"]
    Push --> G3{"Human reviews & approves deploy + selects target org"}
    G3 -- "Skip" --> DoneNoDeploy(["Handover Complete"])
    G3 -- "Approve" --> Deploy["6. Deploy Manager - Exclusive sf project deploy start locked to human-selected org"]
```

## Agents & Permissions

| Role | Purpose | Key Tools & Restrictions |
| :--- | :--- | :--- |
| **Business Developer** | Translates raw feature requests into `ArchitectBrief` JSON (single source of truth for acceptance criteria) | Read-only workspace inspection (`list_project_files`, `search_project_files`, `read_project_file`) |
| **Solution Architect** | Evaluates complexity, receives deterministic codebase fingerprint, plans conflict-free WorkPackages | Read-only files (`search_project_files`, `read_project_file`), `load_skill`, `git_inspect`, `sf_org_list`, read-only `sf_cli` (`soql_query`, `describe_sobject`) |
| **Developer** | Implements assigned `WorkPackage` (`allowedFiles` scoped) and emits validated `DeveloperHandover` JSON | `load_skill`, `search_project_files`, `read_project_file`, `edit_project_file`, `write_project_file` (with shared-sandbox retrieve & line-shrinkage guards), `sf_cli` (`retrieve`, `soql_query`, `describe_sobject`, `validate`) |
| **Tester** | Verifies Business Developer Acceptance Criteria using Technical Handover, codebase mocking, LWC Jest, and Apex CLI validation + coverage | `load_skill`, `search_project_files`, `read_project_file`, `edit_project_file`, `write_project_file` (with `Assert.*` & `SeeAllData` guards), `run_lwc_jest`, `sf_cli` (`retrieve`, `soql_query`, `describe_sobject`, `validate_with_tests`, `run_apex_tests`) |
| **Reviewer** | Critically audits Developer + Tester code for simplicity, best practices & quality gates | Read-only (`load_skill`, `list_project_files`, `search_project_files`, `read_project_file`, `git_diff`, `run_quality_tool`) |
| **Deploy Manager** | Executes final deployment (including `0Af` Quick-Deploy when validated hashes match) after human sign-off | Exclusive `sf_deploy` tool locked to the exact human-approved target org |

## Shared Development Sandbox Safeguard

When a shared development sandbox is active:
1. Before any Developer runs, the orchestrator batch-retrieves pre-existing planned files from the target sandbox in a single `sf project retrieve start` invocation and reports any **Org Drift** (SHA-256 diff vs. Git base).
2. `write_project_file` and `edit_project_file` enforce a **Shared Sandbox Write Guard** and **Line-Shrinkage Guard**: overwriting an un-retrieved existing file or truncating >35% of a large file is blocked deterministically.
3. **Local Millisecond Pre-Flight & Coverage Gates**: Missing companion `-meta.xml` files, malformed XML, `@IsTest(SeeAllData=true)`, and deprecated `System.assert*` calls are caught locally in milliseconds before invoking `sf project deploy validate`, alongside deterministic LWC Jest and per-class Apex coverage thresholds (`validation.minApexCoveragePct` in `harness.config.json`).

## Included Salesforce Skills (`.agent/skills/`)

### Official `forcedotcom/sf-skills` (Apache-2.0)
Synced via `npm run sync:skills` ([scripts/sync-sf-skills.mjs](scripts/sync-sf-skills.mjs)):
- `platform-apex-generate`: Official Apex authoring, architecture, and review standards (with bundled `references/`).
- `platform-apex-test-generate`: Official Apex test generation, TestDataFactory, mocking patterns (`references/mocking-patterns.md`), and bulk testing.
- `platform-apex-test-run`: Apex test execution, coverage analysis, and test-fix loops.
- `automation-flow-generate`: Official Flow generation skill (resolves cross-skill references; delegates to Salesforce MCP when connected).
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

Copy [harness.config.example.json](harness.config.example.json) to `harness.config.json` in your Salesforce project root to enable automated quality checks before and during the **Critical Code Reviewer** stage:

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

Link the CLI globally once from this repository:

```bash
npm link
```

Then run `billes-harness` from inside any Salesforce DX project (either interactively, via the Visual Browser UI, or with a feature prompt):

```bash
# Visual Browser UI widget (non-technical friendly)
billes-harness ui

# Interactive terminal mode
billes-harness

# Direct prompt and flags
billes-harness "Add an Account tier calculation service and trigger with validation rule" --dev-org dev-sandbox --base-branch main
```

Optional flags:
- `--provider <copilot|anthropic|openai|gemini>`: Select LLM backend (defaults to `copilot`; direct providers use `ANTHROPIC_API_KEY`, `OPENAI_API_KEY`, or `GEMINI_API_KEY` with prompt caching).
- `--dev-org <alias>` (or `--org <alias>`): Shared development sandbox alias/username.
- `--base-branch <branch>`: Base Git branch to create the new feature branch from (if omitted, the CLI prompts the human).
- `--yes` / `-y`: Auto-approve intermediate specification/plan gates (never bypasses human branch choice when unset, human deployment confirmation, or target deployment org selection).

### Benchmark Evaluation Suite (`billes-harness eval`)

```bash
# List the 6 built-in Salesforce SDD benchmark scenarios
billes-harness eval --list

# Run full evaluation suite or a specific scenario (writes Markdown + JSON scorecards to .harness/evals/)
billes-harness eval --scenario trigger-handler-one-per-object --provider anthropic
```

### VS Code Copilot Chat & Command Palette

The VS Code extension uses the modern **Language Model Tool** (`vscode.lm.registerTool`) and **Custom Agent** APIs (replacing legacy deprecated Chat Participants):

- **Copilot Chat Custom Agent**: Select **Salesforce SDD** from the Copilot Chat Agent Picker (defined in [.github/agents/agent-harness.agent.md](.github/agents/agent-harness.agent.md)) and describe your Salesforce feature.
- **Copilot Chat Tool Reference**: In Agent Mode, reference `#billesAgentHarness` directly in your prompt.
- **Command Palette (Visual UI)**: Run `Salesforce SDD: Open Visual UI` (`Ctrl+Shift+P` / `Cmd+Shift+P`) to open the interactive Webview widget with a 7-step visual progress bar and inline approval/selection cards.
- **Command Palette (Quick Input)**: Run `Salesforce SDD: Run Feature Pipeline` to execute the pipeline with live progress in the `Salesforce SDD Agent Harness` Output Channel.
