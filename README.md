# Bille's Agent Harness (`billes-agent-harness`)

<a href="https://buymeacoffee.com/andreasb95"><img src="https://img.shields.io/badge/Buy%20Me%20a%20Coffee-Donate-yellow.svg?logo=buy-me-a-coffee" alt="Buy Me A Coffee" /></a>

A deterministic multi-agent engineering harness for **any Git/software repository**—with optional, first-class **Salesforce DX & Agentforce DX** support. It supports **SDD Flow** (Spec-Driven Development), **System Design** (Architect Sparring), and **Build on the Go** (Rapid Prototyping), orchestrating up to 6 specialized agents from requirement intake through architecture, parallel development, automated testing, critical code review, Git branch push, human approval, and optional deployment.

> **General Repo Mode vs. Salesforce Mode:** Disable `features.salesforce` (in `.harness/harness.config.json` or **Settings → Capabilities**) to run the harness in **General Git Repository Mode** for any codebase—skipping Salesforce org prompts, SFDX metadata gates, and Deploy Manager while keeping the full SDD workflow, parallel Developer/Tester swarms, quality gates, and Git PR handoffs.

## Multi-Agent Workflow (SDD Flow)

```mermaid
flowchart TD
    Start(["Stakeholder Feature Request"]) --> BD["1. Business Developer - Translates request into ArchitectBrief and Acceptance Criteria"]
    BD --> G1{"Human approves spec?"}
    G1 -- "No" --> Stop1(["Aborted"])
    G1 -- "Yes" --> Arch["2. Solution Architect - Evaluates complexity, detects patterns, plans developerPackages"]
    Arch --> G2{"Human approves plan & picks base branch"}
    G2 -- "No" --> Stop2(["Aborted"])
    G2 -- "Yes" --> Branch["Create Feature Branch (+ optional Shared Sandbox Retrieve)"]
    Branch --> Dev["3. Developer Swarm - Parallel DAG in isolated worktrees per package"]
    Dev -- "Worktrees & Technical Handover" --> Coord["Coordinator - Merges worktrees, checks conflicts & synthesizes TestPackages"]
    Coord --> Test["4. Tester Swarm - Automated unit/integration tests, coverage & validation"]
    BD -. "Authoritative Acceptance Criteria" .-> Test
    Test --> TestGate{"Tests & validation pass?"}
    TestGate -- "No (return failures)" --> Dev
    TestGate -- "Yes" --> Rev["5. Critical Code Reviewer - Simplicity, security, best practices + SonarQube / ESLint / PMD / Code Analyzer"]
    BD -. "Authoritative Acceptance Criteria" .-> Rev
    Rev --> RevGate{"Reviewer approves?"}
    RevGate -- "No (blocking issues)" --> Dev
    RevGate -- "Yes" --> Push["Commit & Push Feature Branch to origin"]
    Push --> G3{"Salesforce Deploy enabled & human approves?"}
    G3 -- "Skip / General Repo Mode" --> DoneNoDeploy(["Handover Complete"])
    G3 -- "Approve" --> Deploy["6. Deploy Manager - Exclusive sf project deploy start locked to human-selected org"]
```

## Agents & Permissions

| Role | Purpose | Key Tools & Restrictions |
| :--- | :--- | :--- |
| **Business Developer** | Translates raw feature requests into `ArchitectBrief` JSON (single source of truth for acceptance criteria) | Read-only workspace inspection (`list_project_files`, `search_project_files`, `read_project_file`) |
| **Solution Architect** | Evaluates complexity, receives deterministic codebase fingerprint, plans conflict-free `developerPackages` (`testPackages` optional/deferred to Coordinator) | Read-only files (`search_project_files`, `read_project_file`), `load_skill`, `git_inspect`, plus `sf_org_list` / read-only `sf_cli` when Salesforce is enabled |
| **Developer** | Implements assigned `WorkPackage` in an isolated Git worktree (`allowedFiles` scoped) and emits validated `DeveloperHandover` JSON | `load_skill`, `search_project_files`, `read_project_file`, `edit_project_file`, `write_project_file` (with line-shrinkage & optional shared-sandbox retrieve guards), plus `sf_cli` (`retrieve`, `soql_query`, `describe_sobject`, `validate`) when Salesforce is enabled |
| **Coordinator** *(deterministic)* | Merges all Developer worktrees back into the workspace (with 3-way `git merge-file` conflict detection) and synthesizes `TestPackage`s from actual delivered files and handovers | Deterministic orchestration (`mergeWorktreeFile`, `synthesizeTestPackagesFromDeveloperOutput`, preflight & checkpointing) — zero LLM cost |
| **Tester** | Verifies Business Developer Acceptance Criteria using Technical Handover, repo-native test patterns, and CLI validation + coverage | `load_skill`, `search_project_files`, `read_project_file`, `edit_project_file`, `write_project_file`, `run_workspace_command` (allowlisted), plus `run_lwc_jest` & `sf_cli` when Salesforce is enabled |
| **Reviewer** | Critically audits Developer + Tester code for simplicity, best practices & quality gates | Read-only (`load_skill`, `list_project_files`, `search_project_files`, `read_project_file`, `git_diff`, `run_quality_tool`) |
| **Deploy Manager** *(Salesforce mode)* | Executes final deployment (including `0Af` Quick-Deploy when validated hashes match) after human sign-off | Exclusive `sf_deploy` tool locked to the exact human-approved target org |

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
- **Git Worktree Isolation (`--worktree`), Per-Package Dev Worktrees, Auto-Sync & Coordinator Merge**: Runs concurrent feature pipelines inside `.harness/worktrees/<specId>/` without switching branches in your primary workspace, auto-fetches/syncs feature branches and worktrees with `origin/<baseBranch>` (`git.syncBaseBranch`), isolates each Developer `WorkPackage` in its own worktree, merges them via a deterministic **Coordinator** (3-way `git merge-file` + dynamic `TestPackage` synthesis from delivered files), evaluates `N` speculative candidates for `high`-complexity packages (`swarm.bestOfN`), and triggers Solution Architect `SwarmPlan` re-planning on structural blockers.
- **MCP 2.0 Outbound Client (`.mcp.json`) & `2025-06-18` Inbound Server**: Dependency-free `stdio` + Streamable HTTP outbound client loading `.mcp.json` / `.vscode/mcp.json` (including `salesforce-ai-atlas`) with role/sandbox policy filtering, plus an inbound `2025-06-18` MCP server (`billes-harness mcp [--http --port 3333]`) exposing Tool Annotations, `resources/*` (`SpecSession`s, `ArchitectBrief`s, handoffs, eval scorecards), and `prompts/*` for all 6 SDD roles.
- **Fast `ripgrep` Search, Structural Apex AST Lexer & LWC Browser-QA Gate**: Accelerates `search_project_files` with `rg --json` (falling back to Node.js), eliminates comment/string false positives via `apexAst.ts` + `.vscode/sf-intelligence-index.json`, and optionally runs visual/functional LWC Browser-QA (`validation.enforceLwcBrowserQa` / `verify_lwc_browser`) for DOM runtime, SLDS, LWS, and ARIA checks.
- **Statistical `pass^k` Evals, OpenTelemetry GenAI & Prompt-Injection Security**: Supports `--trials <k>` reporting both `pass@k` and `pass^k` consistency, exports dependency-free OTLP/HTTP JSON `gen_ai.*` spans (`OTEL_EXPORTER_OTLP_ENDPOINT` / `telemetry.otlpEndpoint`), wraps untrusted PR comments, SOQL records, and attached files in `<untrusted_external_data>` boundaries, and auto-enables the Copilot OS sandbox when supported.
- **Software Factory Worker Queue & Autonomous Spec-to-PR (`autonomy` / `factory`)**: Enqueue specs from markdown files (`.harness/inbox/`), CLI (`billes-harness enqueue`), or the Visual UI (**Factory Queue**), and process them concurrently in isolated worktrees via `billes-harness worker` with plan guardrails (`maxPackages`, `maxFilesChanged`, `protectedPaths`, `blockDestructiveChanges`), cost caps (`maxRunCostUsd`), automatic PR creation, and Slack/Discord/Teams/generic webhook + desktop notifications.
- **Validation Quarantine & Evidence-Gated Self-Healing (`billes-harness heal`)**: Isolates pre-existing base-branch failures (`unit_test`, `class_validation`, `quality_gate`) via `validation.quarantine` (verifying against the base branch and failing closed on ambiguity), and distills recurring friction from `--record` runs into human-gated `.agent/skills/` or `.agent/rules/` proposals (`proposal_file` or `pull_request` delivery) while enforcing immutable core paths (`src/`, `test/`, `.harness/`).
- **NDJSON RPC Sidecar (`--mode=rpc`) & Full-Parity Rust IDE Adapter (`crates/billes-harness-adapter`)**: Stream typed `HarnessEvent` / `HarnessCommand` NDJSON over stdin/stdout (`--mode=rpc` / `--json-stream`) or connect native Rust IDEs via `billes-harness bridge` and the [billes-harness-adapter](crates/billes-harness-adapter/README.md) Rust crate — featuring full headless standalone parity (General AI Chat, SOQL/SObject Describe/Apex Debug Logs/Org Metadata Discovery, Blast Radius, Rollback Snapshots, Checkpoints, Sandbox Conflicts, Quarantine, MCP, Model Routing, Evals, Self-Healing, Factory Queue), strongly-typed response structs, a typed `HostApiHandler` trait, `BridgeEventLoop` multi-subscriber fan-out, and `SupervisedBridge` crash auto-restart.
- **Advanced Salesforce DX Diagnostics, Auto-Remediation & Manifests**: Built-in `sfErrorHints` remediation engine, line-by-line uncovered Apex source snippets, `apex_logs` (with log compression), sandbox-only `apex_run`, `list_metadata` / `sobject_list` / `org_limits` pre-checks, auto-generated `package.xml` & `destructiveChangesPost.xml` handoff artifacts, and real-time SSE token/thinking streaming across Anthropic, OpenAI, and Gemini direct API providers.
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

- **`.harness/harness.config.json`** (copy from [harness.config.example.json](harness.config.example.json)): Main harness settings — `features` (`salesforce` and `agentforce` toggles; disabling `salesforce` runs the harness in general local Git repository mode without Salesforce orgs, SFDX gates, or Deploy Manager), `orgStrategy` (`shared-sandbox`, `scratch-org`, `individual-sandbox`) & `scratchOrg`, LLM `provider`, **Tier & Per-Agent Model Routing** (`models`, `routingProfile`, `modelRoutingConfigPath`, plus [model-routing.config.json](model-routing.config.json)), `retries`, `budgets`, `formatting`, KV-cache scratchpad (`context`), Git worktrees & base-branch sync (`git.useWorktrees`, `git.autoFetchBaseBranch`, `git.syncBaseBranch`), Best-of-N swarm (`swarm.bestOfN`), OpenTelemetry OTLP export (`telemetry.otlpEndpoint`), `validation` (including `quarantine`), `autonomy` (`spec-to-pr`, `planGuardrails`, `maxRunCostUsd`, `onFailure`), `factory` (`concurrency`, `pollIntervalMs`, `inboxDir`, `webhookUrl`, `webhookType`, `desktopNotifications`), `selfHealing` (`minOccurrences`, `delivery`, `mutablePathPrefixes`, `immutablePathPrefixes`), sandbox mode (`auto` by default, `copilot`, `docker`, or `none`), `workspaceCommands`, `agents` (skill/instruction overrides), `reviewer.qualityTools`, and 1Password CLI (`account`, `vault`, and `secrets` supporting `Item/field` shorthand when `vault` is set).
- **`.harness/allowed-hosts.json`**: Outbound network domain allowlist for the Copilot OS Sandbox.
- **`.harness/allowed-paths.json`**: Extra read/write filesystem paths for Copilot OS Sandbox and extra `:rw` mounts in Docker Container mode.
- **`.harness/inbox/`**: Drop `.md` feature specs here for automatic ingestion via `billes-harness jobs ingest` or the Factory Queue.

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

Then run `billes-harness` from inside any Git or Salesforce DX project (either interactively, via the Visual Browser UI, or with a feature prompt):

```bash
# Interactive terminal AI CLI (/ commands, @/# mentions, MCP tools)
billes-harness
billes-harness chat "Explain the Account trigger architecture" --ask

# Visual Browser UI widget (non-technical friendly)
billes-harness ui

# Direct SDD pipeline prompt (General Git repo or Salesforce DX with --dev-org)
billes-harness sdd "Add rate-limiting middleware and unit tests for the REST API" --base-branch main
billes-harness "Add an Account tier calculation service and trigger with validation rule" --dev-org dev-sandbox --base-branch main
```

Optional flags & commands:
- `--project <path>`: Target Git/Salesforce DX project folder.
- `--file <path>`: Attach a CSV/JSON/MD/TXT context file for Business Developer (repeatable).
- `--provider <copilot|anthropic|openai|gemini>`: Select LLM backend (defaults to `copilot`; direct providers use `ANTHROPIC_API_KEY`, `OPENAI_API_KEY`, or `GEMINI_API_KEY` with prompt caching).
- `--model <id>`: Override model ID for all agent tiers.
- `--dev-org <alias>` (or `--org <alias>`): Shared development sandbox alias/username.
- `--base-branch <branch>`: Base Git branch to create the new feature branch from (if omitted, the CLI prompts the human).
- `--worktree`: Execute the pipeline inside an isolated `.harness/worktrees/<specId>/` Git worktree without switching branches in your primary workspace.
- `--no-salesforce` / `--no-agentforce`: Disable Salesforce or Agentforce skills, org prompts, and Deploy Manager for this run.
- `--skip-tests` / `--record`: Skip Tester swarm and Apex tests, or record LLM responses and file writes to `.harness/recordings/`.
- `--resume <specId>` & `--resume-from <stage|role|wp-id>`: Time-travel resume from a saved checkpoint.
- `--yes` / `-y`: Auto-approve intermediate specification/plan gates (never bypasses human branch choice when unset, human deployment confirmation, or target deployment org selection).
- `--mode=rpc` / `--json-stream`: Start NDJSON RPC sidecar mode on stdin/stdout.
- `billes-harness config [get|set <key> <value>]`: View or update `.harness/harness.config.json` (e.g. `set features.salesforce false`).
- `billes-harness specs`: List open and completed specs in the workspace.
- `billes-harness mcp [list|test|remove <name>|--http --port 3333]`: List/test/remove outbound MCP servers, or start the MCP `2025-06-18` server over stdio or Streamable HTTP.
- `billes-harness blast-radius <query> [--dev-org <alias>]`: Inspect local + Tooling API metadata blast radius.
- `billes-harness rollback [<run-id>] [--dry-run] [--org <alias>]`: List or reverse-deploy pre-deploy rollback snapshots.
- `billes-harness enqueue <spec.md | "request"> [--title <t>] [--priority <n>]`: Enqueue a spec or prompt for background factory workers.
- `billes-harness jobs [ingest|retry <id>|cancel <id>|logs <id>]`: List, ingest `.harness/inbox/`, retry, cancel, or inspect factory jobs.
- `billes-harness worker [--concurrency <n>] [--once]`: Start the background Software Factory worker pool.
- `billes-harness heal --recording <path> [--min-occurrences <n>] [--dry-run]`: Run an evidence-gated self-healing pass on a recorded run.
- `billes-harness bridge`: Start the Rust IDE adapter JSON-RPC bridge over stdin/stdout.
- `billes-harness update [--check]`: Check for and install the latest GitHub Release.

### Benchmark Evaluation Suite (`billes-harness eval`)

```bash
# List the 14 built-in Salesforce SDD benchmark scenarios (including Agentforce, LWC+Jest, CMDT, Batch/Queueable, Platform Events, FLS/Sharing, Multi-Package & HTTP Callout)
billes-harness eval --list --json

# Run evaluation suite with statistical consistency trials (computes pass@k and pass^k)
billes-harness eval --scenario trigger-handler-one-per-object --trials 3 --provider anthropic

# What-if replay of a recorded run against evals
billes-harness eval --replay .harness/recordings/run-....json --offline
```

### Visual Browser UI (`billes-harness ui`)

Launch the React-based Visual UI (`billes-harness ui`) for a full interactive workspace:
- **3 Themes**: Switch between **Dark**, **Aurora** (multi-color gradient dark mode), and **Light** (`Theme: ...` in the sidebar).
- **`Ctrl+K` Command Palette**: Quick-jump across views, actions, themes, and recent specs.
- **3 Workflow Modes + Factory Queue**: Launch **SDD Flow**, **System Design** (Architect Sparring), or **Build on the Go** (Rapid Prototyping) from **Start Flow**, monitor **Factory Queue** (enqueue jobs, ingest `.harness/inbox/`, start/stop workers, inspect job logs), and browse **Spec History**, **Architect History**, and **Prototype History**.
- **Per-Agent & Tier Model Routing**: Configure global override, tier routing, or per-role models in **Configuration → Model Routing** (only shows configured providers) with live simulator and JSON config editor.
- **Sandboxes, Allowed Hosts & Write Paths**: Dedicated management views with one-click presets saved directly to `.harness/`.
- **1Password Default Vault**: Set a default vault in **Settings → 1Password** and add/remove secret mappings (`Item/field` or `op://Vault/Item/field`).
- **Capabilities Toggles (`Settings → Capabilities`)**: Independently enable or disable **Salesforce Development** (switches **Start Flow**, **Active Run** stepper, and pipeline stages to general Git repository mode without org prompts, SFDX gates, or Deploy Manager), **Agentforce AI**, **Local Metadata Pre-flight**, **LWC Browser QA**, and **Git Worktree Isolation**.
- **MCP Servers (`Governance → MCP Servers`)**: Register, enable/pause, edit, and test outbound `stdio` and Streamable `http` MCP servers in `.mcp.json` (gitignored), configure `env`/HTTP `headers` using **1Password**, `Env / .env` (`${env:VAR_NAME}`), or direct values, set **Tool Permissions** (`Auto-allow` / `Require approval`), and scope servers by SDD agent role.
- **Floating General AI Chat (bottom-right)**: Unified chat drawer (sharing the same composer as **Active Run** chat) with `Agent` (read/write + MCP, default) and `Ask` (read-only + MCP) modes, optional **Bot-icon** agent role selector, model selector, drag-and-drop / paperclip file attachments, dynamic `/` slash commands (`/plan`, `/explain`, `/fix`, `/test`, `/review`, `/mcp`, `/compact`, `/skill:<name>`, and Copilot `.github/prompts/*.prompt.md`), and `#` context mentions (`#git-diff`, `#mcp`, `#config`, and live workspace files).
- **Modern File Attachments**: Drag-and-drop or browse reference files in **Start Flow**, **Active Run** chat, and the floating **AI Chat**.
- **Context Window Breakdown Inspector (`Active Run → Context Window`)**: Live per-agent stacked progress bar (`System Prompt`, `Tool Definitions`, `User / Task`, `Assistant`, `Tool Results`) with `Calibrated` / `Estimated` status, section-level breakdowns (`systemParts`, `userParts`), per-tool definition token counts, and per-tool result token tracking (`toolResultItems`), paired with compacted skill index descriptions to keep system prompts lean.
- **Improvements Inbox & Eval-Gating**: Post-run evaluation agent distills friction and human review feedback into reusable **skill** (`.agent/skills/`) or **agent-role** (`.agent/roles/`) proposals, with one-click **"Test mod Eval Suite"** before/after scorecard diffs prior to acceptance.

### VS Code Copilot Chat & Command Palette

The VS Code extension uses the modern **Language Model Tool** (`vscode.lm.registerTool`) and **Custom Agent** APIs (replacing legacy deprecated Chat Participants):

- **Copilot Chat Custom Agent**: Select **Bille's Agent Harness** from the Copilot Chat Agent Picker (defined in [.github/agents/agent-harness.agent.md](.github/agents/agent-harness.agent.md)) and describe your Salesforce feature.
- **Copilot Chat Tool Reference**: In Agent Mode, reference `#billesAgentHarness` directly in your prompt.
- **Command Palette (Visual UI)**: Run `Bille's Agent Harness: Open Visual UI` (`Ctrl+Shift+P` / `Cmd+Shift+P`) to open the interactive Webview widget with a 7-step visual progress bar and inline approval/selection cards.
- **Command Palette (Quick Input)**: Run `Bille's Agent Harness: Run Feature Pipeline` to execute the pipeline with live progress in the Output Channel.

---

## Support

If you find **Bille's Agent Harness** useful in your workflow, consider buying me a coffee:

<a href="https://buymeacoffee.com/andreasb95">
  <img src="https://img.buymeacoffee.com/button-api/?text=Buy%20me%20a%20coffee&emoji=%E2%98%95&slug=andreasb95&button_colour=FFDD00&font_colour=000000&font_family=Cookie&outline_colour=000000&coffee_colour=ffffff" alt="Buy Me A Coffee" />
</a>
