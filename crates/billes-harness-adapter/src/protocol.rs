use serde::{Deserialize, Serialize};
use serde_json::Value;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AttachedFile {
    pub name: String,
    pub content: String,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StartRunParams {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub feature_request: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub flow_mode: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub agent_role: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub resume_spec_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub resume_from: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub attached_files: Option<Vec<AttachedFile>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub dev_org: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub base_branch: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub skip_tests: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub workspace_root: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub model_override: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub provider_override: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(untagged)]
pub enum GateResponse {
    Approval(bool),
    Review {
        action: String,
        #[serde(skip_serializing_if = "Option::is_none")]
        feedback: Option<String>,
    },
    Input(String),
}

impl GateResponse {
    pub fn approve() -> Self {
        Self::Approval(true)
    }

    pub fn reject() -> Self {
        Self::Approval(false)
    }

    pub fn review_approve() -> Self {
        Self::Review {
            action: "approve".to_string(),
            feedback: None,
        }
    }

    pub fn review_revise(feedback: impl Into<String>) -> Self {
        Self::Review {
            action: "revise".to_string(),
            feedback: Some(feedback.into()),
        }
    }

    pub fn review_cancel() -> Self {
        Self::Review {
            action: "cancel".to_string(),
            feedback: None,
        }
    }

    pub fn input(value: impl Into<String>) -> Self {
        Self::Input(value.into())
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum BridgeCommand {
    Ping {
        #[serde(rename = "requestId", skip_serializing_if = "Option::is_none")]
        request_id: Option<String>,
    },
    StartRun {
        #[serde(rename = "requestId", skip_serializing_if = "Option::is_none")]
        request_id: Option<String>,
        #[serde(flatten)]
        params: StartRunParams,
    },
    CancelRun {
        #[serde(rename = "requestId", skip_serializing_if = "Option::is_none")]
        request_id: Option<String>,
    },
    RespondGate {
        #[serde(rename = "requestId", skip_serializing_if = "Option::is_none")]
        request_id: Option<String>,
        #[serde(rename = "gateId")]
        gate_id: String,
        value: GateResponse,
    },
    SetWorkspace {
        #[serde(rename = "requestId", skip_serializing_if = "Option::is_none")]
        request_id: Option<String>,
        #[serde(rename = "workspaceRoot")]
        workspace_root: String,
    },
    ApiRequest {
        #[serde(rename = "requestId")]
        request_id: String,
        method: String,
        endpoint: String,
        #[serde(skip_serializing_if = "Option::is_none")]
        body: Option<Value>,
    },
    Shutdown {
        #[serde(rename = "requestId", skip_serializing_if = "Option::is_none")]
        request_id: Option<String>,
    },
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum GateKind {
    Approval,
    Review,
    Input,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum PackageKind {
    Developer,
    Tester,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum PackageStatus {
    Pending,
    Running,
    Passed,
    Failed,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum ToolActivityStatus {
    Running,
    Done,
    Error,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum BridgeEvent {
    BridgeReady {
        #[serde(rename = "protocolVersion")]
        protocol_version: String,
        #[serde(rename = "workspaceRoot")]
        workspace_root: String,
    },
    Pong {
        #[serde(rename = "requestId")]
        request_id: Option<String>,
        timestamp: String,
    },
    Ack {
        #[serde(rename = "requestId")]
        request_id: Option<String>,
        ok: bool,
        detail: Option<String>,
    },
    ApiResponse {
        #[serde(rename = "requestId")]
        request_id: String,
        status: u16,
        body: Value,
    },
    BridgeError {
        #[serde(rename = "requestId")]
        request_id: Option<String>,
        message: String,
    },
    RunStarted {
        #[serde(rename = "featureRequest")]
        feature_request: String,
        #[serde(rename = "flowMode")]
        flow_mode: Option<String>,
        #[serde(rename = "agentRole")]
        agent_role: Option<String>,
        #[serde(rename = "resumeSpecId")]
        resume_spec_id: Option<String>,
        #[serde(rename = "skipTests")]
        skip_tests: Option<bool>,
    },
    Status {
        message: String,
        #[serde(rename = "stageIndex")]
        stage_index: i32,
    },
    Markdown {
        chunk: String,
    },
    CycleUpdate {
        cycle: u32,
        #[serde(rename = "maxCycles")]
        max_cycles: u32,
    },
    PackageStatus {
        #[serde(rename = "packageId")]
        package_id: String,
        kind: PackageKind,
        title: String,
        specialty: Option<String>,
        status: PackageStatus,
        cycle: u32,
        #[serde(rename = "errorSummary")]
        error_summary: Option<String>,
    },
    ToolActivity {
        id: String,
        role: String,
        #[serde(rename = "packageId")]
        package_id: Option<String>,
        #[serde(rename = "toolName")]
        tool_name: String,
        summary: String,
        status: ToolActivityStatus,
        #[serde(rename = "durationMs")]
        duration_ms: Option<u64>,
        timestamp: String,
    },
    ModelUsed {
        role: String,
        #[serde(rename = "packageId")]
        package_id: Option<String>,
        tier: String,
        model: String,
        timestamp: String,
        #[serde(rename = "routingDecision")]
        routing_decision: Option<Value>,
    },
    WorkflowUsage {
        usage: Value,
    },
    ContextWindow {
        breakdown: Value,
    },
    GateRequest {
        #[serde(rename = "gateId")]
        gate_id: String,
        kind: GateKind,
        title: String,
        description: String,
        choices: Option<Vec<String>>,
        #[serde(rename = "defaultValue")]
        default_value: Option<String>,
        #[serde(rename = "allowCustom")]
        allow_custom: Option<bool>,
        #[serde(rename = "isDeployGate")]
        is_deploy_gate: Option<bool>,
        #[serde(rename = "isOrgSelectionGate")]
        is_org_selection_gate: Option<bool>,
        #[serde(rename = "isInteractiveChat")]
        is_interactive_chat: Option<bool>,
        #[serde(rename = "prUrl")]
        pr_url: Option<String>,
    },
    GateResolved {
        #[serde(rename = "gateId")]
        gate_id: String,
    },
    SpecUpdated {
        spec: Value,
    },
    SpecsUpdated {
        specs: Value,
    },
    RunFinished {
        success: bool,
        error: Option<String>,
        aborted: Option<bool>,
    },
    #[serde(other)]
    Unknown,
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn deserializes_gate_request_and_status() {
        let raw_status = r#"{"type":"status","message":"Architect planning","stageIndex":1}"#;
        let ev: BridgeEvent = serde_json::from_str(raw_status).expect("valid status json");
        match ev {
            BridgeEvent::Status { message, stage_index } => {
                assert_eq!(message, "Architect planning");
                assert_eq!(stage_index, 1);
            }
            other => panic!("unexpected event: {other:?}"),
        }

        let raw_gate = r#"{"type":"gate_request","gateId":"gate-1","kind":"approval","title":"Approve Spec","description":"Proceed?"}"#;
        let gate: BridgeEvent = serde_json::from_str(raw_gate).expect("valid gate json");
        match gate {
            BridgeEvent::GateRequest { gate_id, kind, title, .. } => {
                assert_eq!(gate_id, "gate-1");
                assert_eq!(kind, GateKind::Approval);
                assert_eq!(title, "Approve Spec");
            }
            other => panic!("unexpected event: {other:?}"),
        }
    }

    #[test]
    fn serializes_start_run_command() {
        let cmd = BridgeCommand::StartRun {
            request_id: Some("req-1".to_string()),
            params: StartRunParams {
                feature_request: Some("Add healthcheck endpoint".to_string()),
                base_branch: Some("main".to_string()),
                ..Default::default()
            },
        };
        let json = serde_json::to_string(&cmd).expect("serialize");
        assert!(json.contains(r#""type":"start_run""#));
        assert!(json.contains(r#""featureRequest":"Add healthcheck endpoint""#));
        assert!(json.contains(r#""requestId":"req-1""#));
    }
}
