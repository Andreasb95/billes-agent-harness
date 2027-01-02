# Harness IDE Protocol

Two NDJSON-over-stdio contracts exist. **IDE hosts written in Rust should use the Bridge.**

| Contract | Server | Rust client | Version | Field casing |
| :--- | :--- | :--- | :--- | :--- |
| **Bridge** (IDE integration, canonical) | `src/adapters/rust/rustBridge.ts` (`billes-harness bridge`) | `crates/billes-harness-adapter` | `1.2` | camelCase fields, snake_case `type` tags |
| **RPC** (AI Command Center / gpui-kit) | `src/adapters/rpc/rpcProtocol.ts` | external | `1.0` | snake_case fields and tags |

## Transport
- One JSON object per line (`\n`-terminated) on stdin (commands) and stdout (events). stderr is for logs only.
- The server emits `bridge_ready { protocolVersion, workspaceRoot }` first. The client **must** check compatibility with `is_compatible_protocol()`.

## Versioning rules
- Same major = compatible. Minor bumps may add commands, events and optional fields. Clients must ignore unknown events and fields.
- Removing or renaming anything, or changing semantics, bumps the major.
- Bump `RUST_BRIDGE_PROTOCOL_VERSION` (TS) and `BRIDGE_PROTOCOL_VERSION` (Rust) together. `test/bridge-contract.test.ts` fails if they differ.

## Commands (host → harness)
`ping`, `start_run`, `cancel_run`, `respond_gate { gateId, value }`, `set_workspace`, `api_request { requestId, method, endpoint, body }`, `host_response`, `shutdown`.
Every command accepts an optional `requestId`. The reply is `ack`, `pong`, `api_response` or `bridge_error` carrying the same id.

### `start_run` optional flags
In addition to `featureRequest`, `flowMode`, `agentRole`, `resumeSpecId`, `resumeFrom`, `attachedFiles`, `devOrg`, `baseBranch`, `skipTests`, `routingProfile`, `useWorktrees`, `autoApproveSpec`, `forceSpecToPr`, `workspaceRoot`, `modelOverride`, and `providerOverride`, `start_run` accepts:
- `useHostFs?: boolean` — routes agent workspace file reads/writes through Host API (`fs/read`, `fs/write`).
- `useHostTerminal?: boolean` — routes allowlisted workspace commands through Host API (`permission/request`, `terminal/run`).
- `recordRun?: boolean` — records LLM completions and file writes/edits to `.harness/recordings/` for offline eval replay.

### `api_request` routes (shared headless API parity)
All standalone harness endpoints are dispatched via `api_request { requestId, method, endpoint, body }`:
- **Workspace & Context**: `GET /api/context` (`?includeOrgs=true`), `GET /api/config`, `POST /api/config`, `GET /api/flows` (returns `{ flows, diagnostics }`, including structured workspace flow-loader diagnostics), `GET /api/models`, `GET /api/monitoring`
- **Salesforce Orgs & Blast Radius**: `GET /api/orgs` (`?refresh=true`), `GET /api/orgs/limits?targetOrg=<alias>`, `POST /api/blast-radius` (`{ hints, devOrg? }`)
- **Salesforce DX Read-Only Inspection**:
  - `POST /api/sf/soql` (`{ targetOrg, query, tooling? }`) — read-only `SELECT` SOQL/Tooling query (rejects `;` stacked queries); returns `{ targetOrg, totalSize, done, records, truncated? }`
  - `POST /api/sf/describe` (`{ targetOrg, sobject, customOnly?, fieldFilter?, offset? }`) — cached SObject describe with pagination & field filtering
  - `GET /api/sf/logs?targetOrg=<alias>&logId=<07L...>&number=<1..10>` — lists latest 15 Apex logs (`{ targetOrg, logs }`) or fetches & compresses log(s) via `compressApexDebugLog` (`{ targetOrg, logId?, log }`)
  - `GET /api/sf/metadata?targetOrg=<alias>&metadataType=<type>&nameFilter=<f>` — lists org metadata components (capped at 100 entries; `{ targetOrg, metadataType, items }`)
  - `GET /api/sf/sobjects?targetOrg=<alias>&scope=<all|custom|standard>&nameFilter=<f>` — lists org SObjects (default `scope=custom`, capped at 150 entries; `{ targetOrg, scope, sobjects }`)
  - `POST /api/sf/manifest` (`{ changedFiles?, deletedFiles?, baseBranch?, apiVersion? }`) — generates delta `package.xml` / `destructiveChangesPost.xml` manifest summary from explicit file lists or `baseBranch` diff
- **Skills & Agent Policies**: `GET /api/skills`, `GET /api/skills/content?name=<skill>&file=<subfile>`, `GET /api/agents` (`?flowId=<id>` resolves flow-scoped role policies)
- **Git & Worktrees**: `GET /api/git/branches`, `GET /api/git/worktrees`, `DELETE /api/git/worktrees` (`?path=<path>` or `{ path }`)
- **Specs, Checkpoints & Rollback**: `GET /api/specs`, `GET /api/spec?id=<id>`, `DELETE /api/spec?id=<id>`, `GET /api/checkpoints?specId=<id>`, `GET /api/rollback`, `POST /api/rollback`, `POST /api/sandbox/conflicts`
- **Quarantine**: `GET /api/quarantine` (`?status=pending|all`), `POST /api/quarantine/release` (`{ quarantineId, action: 'discard'|'patch'|'force', patchedContent? }`)
- **Factory Queue & Worker**: `GET /api/factory/jobs`, `POST /api/factory/jobs` (accepts optional `orgMode?: 'sandbox' | 'scratch-org-pool'`), `POST /api/factory/jobs/ingest`, `POST /api/factory/inbox/save`, `POST /api/factory/jobs/action`, `GET /api/factory/jobs/log?id=<id>`, `GET /api/factory/jobs/detail?id=<id>`, `POST /api/factory/worker`, `GET /api/factory/scratch-pool`, `POST /api/factory/scratch-pool/prune`
- **Self-Healing, Improvements & Evals**: `GET /api/improvements`, `PATCH /api/improvements`, `POST /api/improvements/evaluate`, `POST /api/improvements/eval-gate`, `GET /api/eval/scenarios`, `GET /api/eval/latest`, `POST /api/eval/run`, `POST /api/eval/replay`, `POST /api/heal`
- **Routing, MCP, Sandbox, 1Password & Chat**: `GET/PUT /api/routing/config`, `POST /api/routing/simulate`, `GET/PUT/DELETE /api/mcp`, `POST /api/mcp/test`, `GET /api/sandbox/docker-check`, `POST /api/sandbox/allowed-hosts`, `POST /api/sandbox/write-paths`, `GET /api/onepassword/status`, `POST /api/onepassword/test`, `GET /api/chat/commands`, `GET /api/chat/files`, `POST /api/chat/compact`, `POST /api/chat`
- **Self-Updater**: `GET /api/update/check`, `POST /api/update/apply`

## Events (harness → host)
Bridge-level: `bridge_ready`, `pong`, `ack`, `api_response`, `bridge_error`. All UI and lifecycle events (`run_started`, `status`, `gate_request`, `gate_resolved`, `package_status`, `tool_activity`, `workflow_usage`, `heal_progress`, `quarantine_triggered`, `run_finished`, …) follow. The full list is the `BridgeEvent` enum in `protocol.rs`.

## Contract test
`test/bridge-contract.test.ts` (run by `npm test`) checks that:
1. the Rust `BridgeCommand` variants equal the TS `BridgeCommand` tags;
2. every bridge-level TS outbound frame exists in the Rust `BridgeEvent`;
3. both sides declare the same protocol version.

## Host API (protocol 1.2, harness → IDE)
The harness emits `host_request { requestId, method, params }`; the host answers with the command `host_response { requestId, ok, result?, error? }`. Unanswered requests time out. Pending requests are rejected when the bridge closes.

| Method | Params | Result |
| :--- | :--- | :--- |
| `fs/read` | `{ path }` | `{ content, dirty }`, from the editor buffer if unsaved |
| `fs/write` | `{ path, content }` | `{ ok }` |
| `diagnostics/get` | `{ path? }` | `{ diagnostics }` |
| `terminal/run` | `{ command, cwd?, timeoutMs? }` | `{ exitCode, stdout, stderr }` |
| `permission/request` | `{ action, detail }` | `{ granted }` |
| `change/propose` | `{ changeId, path, hunks[] }` | `{ accepted[], rejected[] }` (hunk ids) |

A hunk is `{ id, oldStart, oldLines, newStart, newLines, patch }`. The IDE should apply the accepted hunks as **one undo step**.

TS: `bridge.hostApi` (`src/adapters/rust/hostApi.ts`). Rust: `BridgeEvent::HostRequest` and `HarnessBridge::respond_host`.

> **Status:** `useHostFs` (`fs/read`, `fs/write`) and `useHostTerminal` (`permission/request`, `terminal/run`) host API routing is active when enabled on `start_run`. Diagnostics and interactive diff hunk proposals (`diagnostics/get`, `change/propose`) are defined in the transport and ready for IDE adoption.

## Not yet in the protocol (planned)
- Routing validator diagnostics and interactive hunk proposals (`diagnostics/get`, `change/propose`) automatically during review/edit cycles.
- Mapping to the Agent Client Protocol (ACP).
