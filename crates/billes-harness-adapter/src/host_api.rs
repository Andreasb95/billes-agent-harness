use std::collections::HashMap;

use serde::{Deserialize, Serialize};
use serde_json::Value;

use crate::protocol::HostMethod;

/// Parameters for `fs/read` Host API requests (protocol >= 1.2).
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct FsReadParams {
    pub path: String,
    #[serde(flatten)]
    pub extra: HashMap<String, Value>,
}

/// Result for `fs/read` Host API requests (buffer-aware editor read).
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct FsReadResult {
    pub content: String,
    pub dirty: bool,
    #[serde(flatten)]
    pub extra: HashMap<String, Value>,
}

/// Parameters for `fs/write` Host API requests (protocol >= 1.2).
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct FsWriteParams {
    pub path: String,
    pub content: String,
    #[serde(flatten)]
    pub extra: HashMap<String, Value>,
}

/// Result for `fs/write` Host API requests.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct FsWriteResult {
    pub ok: bool,
    #[serde(flatten)]
    pub extra: HashMap<String, Value>,
}

/// Parameters for `diagnostics/get` Host API requests (protocol >= 1.2).
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct DiagnosticsGetParams {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub path: Option<String>,
    #[serde(flatten)]
    pub extra: HashMap<String, Value>,
}

/// Result for `diagnostics/get` Host API requests.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct DiagnosticsGetResult {
    pub diagnostics: Vec<Value>,
    #[serde(flatten)]
    pub extra: HashMap<String, Value>,
}

/// Parameters for `terminal/run` Host API requests (protocol >= 1.2).
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct TerminalRunParams {
    pub command: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub cwd: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub timeout_ms: Option<u64>,
    #[serde(flatten)]
    pub extra: HashMap<String, Value>,
}

/// Result for `terminal/run` Host API requests.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct TerminalRunResult {
    pub exit_code: i32,
    pub stdout: String,
    pub stderr: String,
    #[serde(flatten)]
    pub extra: HashMap<String, Value>,
}

/// Parameters for `permission/request` Host API requests (protocol >= 1.2).
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct PermissionRequestParams {
    pub action: String,
    pub detail: String,
    #[serde(flatten)]
    pub extra: HashMap<String, Value>,
}

/// Result for `permission/request` Host API requests.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct PermissionRequestResult {
    pub granted: bool,
    #[serde(flatten)]
    pub extra: HashMap<String, Value>,
}

/// A single unified-diff hunk proposed via `change/propose`.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct DiffHunk {
    pub id: String,
    pub old_start: u32,
    pub old_lines: u32,
    pub new_start: u32,
    pub new_lines: u32,
    pub patch: String,
    #[serde(flatten)]
    pub extra: HashMap<String, Value>,
}

/// Parameters for `change/propose` Host API requests (protocol >= 1.2).
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct ChangeProposeParams {
    pub change_id: String,
    pub path: String,
    pub hunks: Vec<DiffHunk>,
    #[serde(flatten)]
    pub extra: HashMap<String, Value>,
}

/// Result for `change/propose` Host API requests.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct ChangeProposeResult {
    pub accepted: Vec<String>,
    pub rejected: Vec<String>,
    #[serde(flatten)]
    pub extra: HashMap<String, Value>,
}

/// Trait implemented by Rust IDEs/hosts to handle incoming `BridgeEvent::HostRequest`
/// frames (Protocol 1.2).
///
/// Every method has a default implementation returning an `"is not implemented"` error,
/// so hosts only need to override the capabilities they support.
pub trait HostApiHandler {
    fn fs_read(&self, _params: FsReadParams) -> Result<FsReadResult, String> {
        Err("Host method 'fs/read' is not implemented".to_string())
    }

    fn fs_write(&self, _params: FsWriteParams) -> Result<FsWriteResult, String> {
        Err("Host method 'fs/write' is not implemented".to_string())
    }

    fn diagnostics_get(
        &self,
        _params: DiagnosticsGetParams,
    ) -> Result<DiagnosticsGetResult, String> {
        Err("Host method 'diagnostics/get' is not implemented".to_string())
    }

    fn terminal_run(&self, _params: TerminalRunParams) -> Result<TerminalRunResult, String> {
        Err("Host method 'terminal/run' is not implemented".to_string())
    }

    fn permission_request(
        &self,
        _params: PermissionRequestParams,
    ) -> Result<PermissionRequestResult, String> {
        Err("Host method 'permission/request' is not implemented".to_string())
    }

    fn change_propose(&self, _params: ChangeProposeParams) -> Result<ChangeProposeResult, String> {
        Err("Host method 'change/propose' is not implemented".to_string())
    }
}

/// Parses raw JSON `params` for a Protocol 1.2 Host API `method`, invokes the matching
/// [`HostApiHandler`] method, and serializes the typed response back into JSON.
pub fn dispatch_host_api_call(
    handler: &dyn HostApiHandler,
    method: &str,
    params: Value,
) -> Result<Value, String> {
    let parsed_method =
        HostMethod::parse(method).ok_or_else(|| format!("Unknown host method '{method}'"))?;

    match parsed_method {
        HostMethod::FsRead => {
            let typed: FsReadParams = serde_json::from_value(params)
                .map_err(|e| format!("Invalid params for 'fs/read': {e}"))?;
            let result = handler.fs_read(typed)?;
            serde_json::to_value(result)
                .map_err(|e| format!("Failed to serialize 'fs/read' result: {e}"))
        }
        HostMethod::FsWrite => {
            let typed: FsWriteParams = serde_json::from_value(params)
                .map_err(|e| format!("Invalid params for 'fs/write': {e}"))?;
            let result = handler.fs_write(typed)?;
            serde_json::to_value(result)
                .map_err(|e| format!("Failed to serialize 'fs/write' result: {e}"))
        }
        HostMethod::DiagnosticsGet => {
            let typed: DiagnosticsGetParams = serde_json::from_value(params)
                .map_err(|e| format!("Invalid params for 'diagnostics/get': {e}"))?;
            let result = handler.diagnostics_get(typed)?;
            serde_json::to_value(result)
                .map_err(|e| format!("Failed to serialize 'diagnostics/get' result: {e}"))
        }
        HostMethod::TerminalRun => {
            let typed: TerminalRunParams = serde_json::from_value(params)
                .map_err(|e| format!("Invalid params for 'terminal/run': {e}"))?;
            let result = handler.terminal_run(typed)?;
            serde_json::to_value(result)
                .map_err(|e| format!("Failed to serialize 'terminal/run' result: {e}"))
        }
        HostMethod::PermissionRequest => {
            let typed: PermissionRequestParams = serde_json::from_value(params)
                .map_err(|e| format!("Invalid params for 'permission/request': {e}"))?;
            let result = handler.permission_request(typed)?;
            serde_json::to_value(result)
                .map_err(|e| format!("Failed to serialize 'permission/request' result: {e}"))
        }
        HostMethod::ChangePropose => {
            let typed: ChangeProposeParams = serde_json::from_value(params)
                .map_err(|e| format!("Invalid params for 'change/propose': {e}"))?;
            let result = handler.change_propose(typed)?;
            serde_json::to_value(result)
                .map_err(|e| format!("Failed to serialize 'change/propose' result: {e}"))
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    struct DefaultOnlyHandler;
    impl HostApiHandler for DefaultOnlyHandler {}

    struct FullMockHandler;
    impl HostApiHandler for FullMockHandler {
        fn fs_read(&self, params: FsReadParams) -> Result<FsReadResult, String> {
            Ok(FsReadResult {
                content: format!("contents of {}", params.path),
                dirty: true,
                ..Default::default()
            })
        }

        fn fs_write(&self, params: FsWriteParams) -> Result<FsWriteResult, String> {
            if params.path.is_empty() {
                return Err("empty path".to_string());
            }
            Ok(FsWriteResult {
                ok: true,
                ..Default::default()
            })
        }

        fn diagnostics_get(
            &self,
            params: DiagnosticsGetParams,
        ) -> Result<DiagnosticsGetResult, String> {
            Ok(DiagnosticsGetResult {
                diagnostics: vec![json!({
                    "path": params.path.unwrap_or_else(|| "*".to_string()),
                    "severity": "warning",
                    "message": "Unused variable"
                })],
                ..Default::default()
            })
        }

        fn terminal_run(&self, params: TerminalRunParams) -> Result<TerminalRunResult, String> {
            Ok(TerminalRunResult {
                exit_code: 0,
                stdout: format!("ran: {}", params.command),
                stderr: String::new(),
                ..Default::default()
            })
        }

        fn permission_request(
            &self,
            params: PermissionRequestParams,
        ) -> Result<PermissionRequestResult, String> {
            Ok(PermissionRequestResult {
                granted: params.action == "terminal/run",
                ..Default::default()
            })
        }

        fn change_propose(
            &self,
            params: ChangeProposeParams,
        ) -> Result<ChangeProposeResult, String> {
            let accepted = params.hunks.iter().map(|h| h.id.clone()).collect();
            Ok(ChangeProposeResult {
                accepted,
                rejected: Vec::new(),
                ..Default::default()
            })
        }
    }

    #[test]
    fn dispatches_all_six_host_api_methods() {
        let handler = FullMockHandler;

        let read_val = dispatch_host_api_call(
            &handler,
            "fs/read",
            json!({ "path": "force-app/main/default/classes/AccountService.cls" }),
        )
        .expect("fs/read should succeed");
        let read_res: FsReadResult = serde_json::from_value(read_val).expect("decode FsReadResult");
        assert_eq!(
            read_res.content,
            "contents of force-app/main/default/classes/AccountService.cls"
        );
        assert!(read_res.dirty);

        let write_val = dispatch_host_api_call(
            &handler,
            "fs/write",
            json!({ "path": "a.cls", "content": "public class A {}" }),
        )
        .expect("fs/write should succeed");
        let write_res: FsWriteResult =
            serde_json::from_value(write_val).expect("decode FsWriteResult");
        assert!(write_res.ok);

        let diag_val =
            dispatch_host_api_call(&handler, "diagnostics/get", json!({ "path": "a.cls" }))
                .expect("diagnostics/get should succeed");
        let diag_res: DiagnosticsGetResult =
            serde_json::from_value(diag_val).expect("decode DiagnosticsGetResult");
        assert_eq!(diag_res.diagnostics.len(), 1);
        assert_eq!(diag_res.diagnostics[0]["path"], "a.cls");

        let term_val = dispatch_host_api_call(
            &handler,
            "terminal/run",
            json!({ "command": "sf apex run test", "cwd": "/repo", "timeoutMs": 30000 }),
        )
        .expect("terminal/run should succeed");
        let term_res: TerminalRunResult =
            serde_json::from_value(term_val).expect("decode TerminalRunResult");
        assert_eq!(term_res.exit_code, 0);
        assert_eq!(term_res.stdout, "ran: sf apex run test");

        let perm_val = dispatch_host_api_call(
            &handler,
            "permission/request",
            json!({ "action": "terminal/run", "detail": "Run sf apex run test" }),
        )
        .expect("permission/request should succeed");
        let perm_res: PermissionRequestResult =
            serde_json::from_value(perm_val).expect("decode PermissionRequestResult");
        assert!(perm_res.granted);

        let propose_val = dispatch_host_api_call(
            &handler,
            "change/propose",
            json!({
                "changeId": "chg-1",
                "path": "a.cls",
                "hunks": [{
                    "id": "h1",
                    "oldStart": 1,
                    "oldLines": 1,
                    "newStart": 1,
                    "newLines": 2,
                    "patch": "-old\n+new\n+line2"
                }]
            }),
        )
        .expect("change/propose should succeed");
        let propose_res: ChangeProposeResult =
            serde_json::from_value(propose_val).expect("decode ChangeProposeResult");
        assert_eq!(propose_res.accepted, vec!["h1"]);
        assert!(propose_res.rejected.is_empty());
    }

    #[test]
    fn default_trait_methods_return_not_implemented() {
        let handler = DefaultOnlyHandler;
        for (method, params) in [
            ("fs/read", json!({ "path": "x" })),
            ("fs/write", json!({ "path": "x", "content": "y" })),
            ("diagnostics/get", json!({})),
            ("terminal/run", json!({ "command": "echo hi" })),
            (
                "permission/request",
                json!({ "action": "a", "detail": "d" }),
            ),
            (
                "change/propose",
                json!({ "changeId": "c1", "path": "x", "hunks": [] }),
            ),
        ] {
            let err = dispatch_host_api_call(&handler, method, params)
                .expect_err("default implementation should return Err");
            assert!(
                err.contains("is not implemented") && err.contains(method),
                "unexpected error for {method}: {err}"
            );
        }
    }

    #[test]
    fn unknown_method_and_invalid_params_return_errors() {
        let handler = FullMockHandler;

        let err = dispatch_host_api_call(&handler, "editor/nonexistent", json!({}))
            .expect_err("unknown method should fail");
        assert!(err.contains("Unknown host method"));

        let bad_params = dispatch_host_api_call(&handler, "terminal/run", json!("not-an-object"))
            .expect_err("invalid params should fail");
        assert!(bad_params.contains("Invalid params for 'terminal/run'"));
    }

    #[test]
    fn preserves_forward_compatible_extra_fields() {
        let params: FsReadParams =
            serde_json::from_value(json!({ "path": "a.cls", "encoding": "utf-8" }))
                .expect("deserialize FsReadParams with extra field");
        assert_eq!(params.path, "a.cls");
        assert_eq!(params.extra.get("encoding"), Some(&json!("utf-8")));
    }
}
