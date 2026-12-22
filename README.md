# Billes Agent Harness (`billes-agent-harness`)

<a href="https://buymeacoffee.com/andreasb95"><img src="https://img.shields.io/badge/Buy%20Me%20a%20Coffee-Donate-yellow.svg?logo=buy-me-a-coffee" alt="Buy Me A Coffee" /></a>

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

## Shared Development Sandbox Safeguard & Rollback

When a shared development sandbox is active:
1. Before any Developer runs, the orchestrator batch-retrieves pre-existing planned files from the target sandbox in a single `sf project retrieve start` invocation and reports any **Org Drift** (SHA-256 diff vs. Git base).
2. `write_project_file` and `edit_project_file` enforce a **Shared Sandbox Write Guard** and **Line-Shrinkage Guard**: overwriting an un-retrieved existing file or truncating >35% of a large file is blocked deterministically.
3. **Local Millisecond Pre-Flight & Coverage Gates**: Missing companion `-meta.xml` files, malformed XML, `@IsTest(SeeAllData=true)`, and deprecated `System.assert*` calls are caught locally in milliseconds before invoking `sf project deploy validate`, alongside deterministic LWC Jest and per-class Apex coverage thresholds (`validation.minApexCoveragePct` in `harness.config.json`).
4. **Pre-Deploy Rollback Snapshots & Conflict Re-Check**: Before Deploy Manager executes, pre-deploy metadata and companion `-meta.xml` files are saved to `.harness/rollback/<run-id>/`, and a SHA-256 re-check warns if another developer modified planned files in the shared sandbox since initial retrieve. Reverse-deploy or dry-run preview anytime via `billes-harness rollback <run-id> [--dry-run]` or the **Sandboxes** view in the Visual UI.

## Enterprise Delivery Capabilities

- **Dynamic Blast Radius & Dependency Graph (`billes-harness blast-radius <query>`)**: Scans local Apex classes/triggers, Flows, Validation Rules, Permission Sets, and LWC (plus optional Tooling API `MetadataComponentDependency` against `--dev-org`) to feed exact callers, triggers, flows, and impacted `*Test` classes to the Solution Architect and target `RunSpecifiedTests` in Deploy Manager.
- **Deterministic Time-Travel & Replay (`--resume-from <target>`)**: Saves workspace file snapshots, handover JSON, and token usage after each stage and WorkPackage under `.harness/checkpoints/<specId>/`. Resume directly from any stage, role (`tester`, `reviewer`), or WorkPackage ID (`dev-1`, `test-1`), or replay recorded runs against the eval suite with `billes-harness eval --replay <recording.json> [--offline]`.
- **Automated PR / Copado-Ready Handoff & Review Pack**: Generates `.harness/handoffs/<specId>.md` and populates the GitHub/GitLab PR body with checked Acceptance Criteria from `TesterReport`, `0Af` Validation ID, Org Drift SHA-256 report, Quality Tool Scorecard, and auto-detected Pre-/Post-Deploy & Destructive flags (Permission Sets, Custom Metadata, Flows, Triggers/Validation Rules, deleted components).
- **Append-Only KV-Cache & Off-Context Scratchpad (`.harness/scratch/`)**: Preserves prefix KV-caches 100% intact across turns (rolling Anthropic `cache_control` breakpoints & OpenAI `prompt_cache_key`), deterministically offloading oversized tool outputs (>12,000 chars) to `.harness/scratch/<session>/<toolCallId>.txt` with head/tail excerpts and triggering discrete history resets only at 65% of `maxPromptTokens`.
- **Parallel `Promise.all` Tooling, Reasoning Budgets & Native Structured Outputs**: Executes independent tool calls concurrently while serializing writes to identical files via a per-file async write mutex. Supports configurable `reasoningEffort` / `thinkingBudgetTokens` across Anthropic Extended Thinking, OpenAI `/v1/responses` (with automatic `/chat/completions` fallback), and Gemini `thinkingConfig` (`thoughtSignature` preserved), plus grammar-constrained JSON Schema Structured Outputs.
- **Git Worktree Isolation (`--worktree`), Speculative Best-of-N (`swarm.bestOfN`) & Dynamic Re-Planning**: Runs concurrent feature pipelines inside `.harness/worktrees/<specId>/` without switching branches in your primary workspace, evaluates `N` speculative candidates in isolated worktrees for `high`-complexity packages against pre-flight & compile gates, and dynamically triggers Solution Architect `SwarmPlan` re-planning on structural blockers.
- **MCP 2.0 Outbound Client (`.mcp.json`) & `2025-06-18` Inbound Server**: Dependency-free `stdio` + Streamable HTTP outbound client loading `.mcp.json` / `.vscode/mcp.json` (including `salesforce-ai-atlas`) with role/sandbox policy filtering, plus an inbound `2025-06-18` MCP server (`billes-harness mcp [--http --port 3333]`) exposing Tool Annotations, `resources/*` (`SpecSession`s, `ArchitectBrief`s, handoffs, eval scorecards), and `prompts/*` for all 6 SDD roles.
- **Fast `ripgrep` Search, Structural Apex AST Lexer & LWC Browser-QA Gate**: Accelerates `search_project_files` with `rg --json` (falling back to Node.js), eliminates comment/string false positives via `apexAst.ts` + `.vscode/sf-intelligence-index.json`, and optionally runs visual/functional LWC Browser-QA (`validation.enforceLwcBrowserQa` / `verify_lwc_browser`) for DOM runtime, SLDS, LWS, and ARIA checks.
- **Statistical `pass^k` Evals, OpenTelemetry GenAI & Prompt-Injection Security**: Supports `--trials <k>` reporting both `pass@k` and `pass^k` consistency, exports dependency-free OTLP/HTTP JSON `gen_ai.*` spans (`OTEL_EXPORTER_OTLP_ENDPOINT` / `telemetry.otlpEndpoint`), wraps untrusted PR comments, SOQL records, and attached files in `<untrusted_external_data>` boundaries, and auto-enables the Copilot OS sandbox when supported.
- **Native Salesforce Agentforce DX (`agentforce-ai`)**: First-class `agentforce-ai` developer specialty, bundled `agentforce-dx` skill, millisecond pre-flight XML validation for `GenAiPlanner*`, `GenAiPlugin`, `GenAiFunction`, `GenAiPromptTemplate`, and `@InvocableMethod(label=... description=...)`, plus `sf agent test run --result-format json` (`run_agent_tests`) and a dedicated Agentforce SDD benchmark scenario.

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
- `agentforce-dx`: Metadata conventions and templates for `GenAiPlannerBundle`, `GenAiPlanner`, `GenAiPlugin`, `GenAiFunction`, `GenAiPromptTemplate`, and bulkified `with sharing` `@InvocableMethod` Agent Actions.

## Agent References (`.agent/references/`)

- `shared-sandbox.md`: Reference knowledge automatically injected for the Architect, Developer, and Tester describing org drift risks, retrieve-before-edit expectations, and dry-run validation rules in shared development sandboxes.

## Project Configuration (`.harness/`)

Project-scoped configuration files live in `.harness/` in your project root (safe to commit to Git; runtime state in `.harness/specs/`, `.harness/evals/`, `.harness/improvements/`, `.harness/scratch/`, and `.harness/worktrees/` is gitignored):

- **`.harness/harness.config.json`** (copy from [harness.config.example.json](harness.config.example.json)): Main harness settings — `features` (`salesforce` and `agentforce` toggles; disabling `salesforce` runs the harness in general local Git repository mode without Salesforce orgs, SFDX gates, or Deploy Manager), LLM provider, **Tier & Per-Agent Model Routing** (`fast`, `standard`, `reasoning`, `reasoningEffort`, and `thinkingBudgetTokens`; defaults to Copilot Fusion), budgets, KV-cache scratchpad (`context`), Git worktrees (`git.useWorktrees`), Best-of-N swarm (`swarm.bestOfN`), OpenTelemetry OTLP export (`telemetry.otlpEndpoint`), sandbox mode (`auto` by default, `copilot`, `docker`, or `none`), quality tools, and 1Password CLI (`account`, `vault`, and `secrets` supporting `Item/field` shorthand when `vault` is set).
- **`.harness/allowed-hosts.json`**: Outbound network domain allowlist for the Copilot OS Sandbox.
- **`.harness/allowed-paths.json`**: Extra read/write filesystem paths for Copilot OS Sandbox and extra `:rw` mounts in Docker Container mode.

### Configurable Code Quality Tools (Reviewer)

Configure under `reviewer.qualityTools` in `.harness/harness.config.json` to enable automated quality checks before and during the **Critical Code Reviewer** stage:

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

Optional flags & commands:
- `--provider <copilot|anthropic|openai|gemini>`: Select LLM backend (defaults to `copilot`; direct providers use `ANTHROPIC_API_KEY`, `OPENAI_API_KEY`, or `GEMINI_API_KEY` with prompt caching).
- `--dev-org <alias>` (or `--org <alias>`): Shared development sandbox alias/username.
- `--base-branch <branch>`: Base Git branch to create the new feature branch from (if omitted, the CLI prompts the human).
- `--worktree`: Execute the pipeline inside an isolated `.harness/worktrees/<specId>/` Git worktree without switching branches in your primary workspace.
- `--resume <specId>` & `--resume-from <stage|role|wp-id>`: Time-travel resume from a saved checkpoint.
- `--yes` / `-y`: Auto-approve intermediate specification/plan gates (never bypasses human branch choice when unset, human deployment confirmation, or target deployment org selection).
- `billes-harness mcp [--http --port 3333]`: Start the MCP `2025-06-18` server over stdio or Streamable HTTP.
- `billes-harness blast-radius <query> [--dev-org <alias>]`: Inspect local + Tooling API metadata blast radius.
- `billes-harness rollback [<run-id>] [--dry-run] [--org <alias>]`: List or reverse-deploy pre-deploy rollback snapshots.

### Benchmark Evaluation Suite (`billes-harness eval`)

```bash
# List the 7 built-in Salesforce SDD benchmark scenarios (including Agentforce)
billes-harness eval --list

# Run evaluation suite with statistical consistency trials (computes pass@k and pass^k)
billes-harness eval --scenario trigger-handler-one-per-object --trials 3 --provider anthropic

# What-if replay of a recorded run against evals
billes-harness eval --replay .harness/recordings/run-....json --offline
```

### Visual Browser UI (`billes-harness ui`)

Launch the React-based Visual UI (`billes-harness ui`) for a full interactive workspace:
- **3 Themes**: Switch between **Dark**, **Aurora** (multi-color gradient dark mode), and **Light** (`Theme: ...` in the sidebar).
- **`Ctrl+K` Command Palette**: Quick-jump across views, actions, themes, and recent specs.
- **Per-Agent & Tier Model Routing**: Configure global override, tier routing, or per-role models in **Settings → Provider & Models** (only shows configured providers).
- **Sandboxes, Allowed Hosts & Allowed Paths**: Dedicated management views with one-click presets saved directly to `.harness/`.
- **1Password Default Vault**: Set a default vault in **Settings → 1Password** and add/remove secret mappings (`Item/field` or `op://Vault/Item/field`).
- **Capabilities Toggles (`Settings → Capabilities`)**: Independently enable or disable **Salesforce Development** (switches **Start Flow**, **Active Run** stepper, and pipeline stages to general Git repository mode without org prompts, SFDX gates, or Deploy Manager), **Agentforce AI**, **Local Metadata Pre-flight**, **LWC Browser QA**, and **Git Worktree Isolation**.
- **MCP Servers (`Governance → MCP Servers`)**: Register, enable/pause, edit, and test outbound `stdio` and Streamable `http` MCP servers in `.mcp.json` (gitignored), configure `env`/HTTP `headers` using **1Password**, `Env / .env` (`${env:VAR_NAME}`), or direct values, set **Tool Permissions** (`Auto-allow` / `Require approval`), and scope servers by SDD agent role.
- **Floating General AI Chat (bottom-right)**: Unified chat drawer (sharing the same composer as **Active Run** chat) with `Agent` (read/write + MCP, default) and `Ask` (read-only + MCP) modes, optional **Bot-icon** agent role selector, model selector, drag-and-drop / paperclip file attachments, dynamic `/` slash commands (`/plan`, `/explain`, `/fix`, `/test`, `/review`, `/mcp`, `/compact`, `/skill:<name>`, and Copilot `.github/prompts/*.prompt.md`), and `#` context mentions (`#git-diff`, `#mcp`, `#config`, and live workspace files).
- **Modern File Attachments**: Drag-and-drop or browse reference files in **Start Flow**, **Active Run** chat, and the floating **AI Chat**.
- **Improvements Inbox & Eval-Gating**: Post-run evaluation agent distills friction and human review feedback into reusable **skill** (`.agent/skills/`) or **agent-role** (`.agent/roles/`) proposals, with one-click **"Test mod Eval Suite"** before/after scorecard diffs prior to acceptance.

### VS Code Copilot Chat & Command Palette

The VS Code extension uses the modern **Language Model Tool** (`vscode.lm.registerTool`) and **Custom Agent** APIs (replacing legacy deprecated Chat Participants):

- **Copilot Chat Custom Agent**: Select **Billes Agent Harness** from the Copilot Chat Agent Picker (defined in [.github/agents/agent-harness.agent.md](.github/agents/agent-harness.agent.md)) and describe your Salesforce feature.
- **Copilot Chat Tool Reference**: In Agent Mode, reference `#billesAgentHarness` directly in your prompt.
- **Command Palette (Visual UI)**: Run `Billes Agent Harness: Open Visual UI` (`Ctrl+Shift+P` / `Cmd+Shift+P`) to open the interactive Webview widget with a 7-step visual progress bar and inline approval/selection cards.
- **Command Palette (Quick Input)**: Run `Billes Agent Harness: Run Feature Pipeline` to execute the pipeline with live progress in the Output Channel.

---

## Support

If you find **Billes Agent Harness** useful in your Salesforce workflow, consider buying me a coffee:

<a href="https://buymeacoffee.com/andreasb95">
  <img src="https://img.buymeacoffee.com/button-api/?text=Buy%20me%20a%20coffee&emoji=%E2%98%95&slug=andreasb95&button_colour=FFDD00&font_colour=000000&font_family=Cookie&outline_colour=000000&coffee_colour=ffffff" alt="Buy Me A Coffee" />
</a>
