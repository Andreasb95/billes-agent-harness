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
`ping`, `start_run`, `cancel_run`, `respond_gate { gateId, value }`, `set_workspace`, `api_request { requestId, method, endpoint, body }`, `shutdown`.
Every command accepts an optional `requestId`. The reply is `ack`, `pong`, `api_response` or `bridge_error` carrying the same id.

## Events (harness → host)
Bridge-level: `bridge_ready`, `pong`, `ack`, `api_response`, `bridge_error`. All UI events (`run_started`, `status`, `gate_request`, `gate_resolved`, `package_status`, `tool_activity`, `run_finished`, …) follow. The full list is the `BridgeEvent` enum in `protocol.rs`.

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

> **Status:** the transport and API exist and are tested, but the agent tools (file writes, shell, validators) do not yet route through `hostApi`. Until they do, agents still read and write the disk directly.

## Not yet in the protocol (planned)
- Routing the agent tools through the Host API when a host is connected.
- Mapping to the Agent Client Protocol (ACP).
