---
name: agentforce-dx
description: >-
  Native Salesforce Agentforce DX metadata conventions and templates for GenAiPlannerBundle,
  GenAiPlanner, GenAiPlugin (Topics), GenAiFunction (Actions), GenAiPromptTemplate, and
  @InvocableMethod Agent Actions with rich LLM-routing descriptions and strict sharing/FLS.
---

# Salesforce Agentforce DX Authoring Guide (`agentforce-ai`)

Use this skill whenever designing, implementing, testing, or reviewing Salesforce Agentforce agents, Topics (`GenAiPlugin`), Actions (`GenAiFunction`), Planners (`GenAiPlannerBundle` / `GenAiPlanner`), Prompt Templates (`GenAiPromptTemplate`), or `@InvocableMethod` Apex Agent Actions.

## 1. Core Agentforce LLM-Routing & Security Rules

1. **Rich Semantic Descriptions Are Mandatory**:
   - The Agentforce Atlas Reasoning Engine routes user utterances to Topics (`GenAiPlugin`) and Actions (`GenAiFunction` / `@InvocableMethod`) purely from `<description>` and `description='...'`.
   - Every `<description>` in `GenAiPlanner*`, `GenAiPlugin`, and `GenAiFunction` — and every `@InvocableMethod(label='...' description='...')` and `@InvocableVariable(label='...' description='...')` — **MUST** clearly explain *when* to invoke the topic/action, *what inputs* it expects, and *what outcome* it returns (>= 15 characters; local pre-flight blocks missing or stub descriptions).
2. **Strict User-Mode Sharing & FLS**:
   - Every Agent Action Apex class MUST declare `public with sharing class ...` (or `inherited sharing`).
   - All SOQL queries MUST enforce `WITH USER_MODE` and DML operations MUST use `as user` (e.g. `insert as user records;` or `Database.update(records, true, AccessLevel.USER_MODE)`) so an Agentforce session can never escalate past the running user's permissions.
3. **Bulkified Invocable Signature**:
   - `@InvocableMethod` always accepts `List<Request>` and returns `List<Response>` with 1-to-1 positional correspondence (`responses.size() == requests.size()`). Never run SOQL or DML inside the request loop.

---

## 2. SFDX Directory Layout & XML Templates (API v62.0+)

### A. Apex Agent Action (`force-app/main/default/classes/<ActionName>.cls`)

```apex
public with sharing class TriageCaseAgentAction {
    public class Request {
        @InvocableVariable(
            label='Case Record ID'
            description='The 18-character Salesforce Case Id to evaluate and triage.'
            required=true
        )
        public Id caseId;
    }

    public class Response {
        @InvocableVariable(
            label='Assigned Priority'
            description='The resulting Case Priority assigned by the triage rules.'
        )
        public String assignedPriority;

        @InvocableVariable(
            label='Triage Summary'
            description='Human-readable explanation of why the Case received this priority.'
        )
        public String summary;
    }

    @InvocableMethod(
        label='Triage Support Case'
        description='Evaluates an open Support Case by Id, escalates Priority when SLA risk is detected, and returns the updated priority and rationale.'
    )
    public static List<Response> execute(List<Request> requests) {
        Set<Id> caseIds = new Set<Id>();
        for (Request req : requests) {
            if (req != null && req.caseId != null) {
                caseIds.add(req.caseId);
            }
        }
        Map<Id, Case> casesById = caseIds.isEmpty()
            ? new Map<Id, Case>()
            : new Map<Id, Case>([
                  SELECT Id, Subject, Priority, Status
                  FROM Case
                  WHERE Id IN :caseIds
                  WITH USER_MODE
              ]);

        List<Case> toUpdate = new List<Case>();
        List<Response> outputs = new List<Response>();
        for (Request req : requests) {
            Response res = new Response();
            Case c = req != null ? casesById.get(req.caseId) : null;
            if (c == null) {
                res.assignedPriority = 'Unknown';
                res.summary = 'Case not found or inaccessible.';
            } else {
                res.assignedPriority = 'High';
                res.summary = 'Escalated Case ' + c.Id + ' to High priority.';
                if (c.Priority != 'High') {
                    c.Priority = 'High';
                    toUpdate.add(c);
                }
            }
            outputs.add(res);
        }
        if (!toUpdate.isEmpty()) {
            update as user toUpdate;
        }
        return outputs;
    }
}
```

### B. `GenAiFunction` (`force-app/main/default/genAiFunctions/<FunctionApiName>/<FunctionApiName>.genAiFunction-meta.xml`)

```xml
<?xml version="1.0" encoding="UTF-8"?>
<GenAiFunction xmlns="http://soap.sforce.com/2006/04/metadata">
    <masterLabel>Triage Support Case</masterLabel>
    <description>Evaluates an open Support Case by Id, updates its Priority based on SLA risk, and returns a triage summary for the customer service agent.</description>
    <invocationTarget>TriageCaseAgentAction</invocationTarget>
    <invocationTargetType>apex</invocationTargetType>
    <isConfirmationRequired>false</isConfirmationRequired>
    <isIncludeInProgressIndicator>true</isIncludeInProgressIndicator>
    <progressIndicatorMessage>Evaluating case SLA and priority...</progressIndicatorMessage>
</GenAiFunction>
```

*(Optional companion JSON schemas live at `genAiFunctions/<FunctionApiName>/input/schema.json` and `output/schema.json` when deploying custom typed schemas.)*

### C. `GenAiPlugin` / Agent Topic (`force-app/main/default/genAiPlugins/<TopicApiName>.genAiPlugin-meta.xml`)

```xml
<?xml version="1.0" encoding="UTF-8"?>
<GenAiPlugin xmlns="http://soap.sforce.com/2006/04/metadata">
    <masterLabel>Case Triage Management</masterLabel>
    <description>Handles customer support case triage, SLA risk evaluation, and priority escalation requests.</description>
    <developerName>Case_Triage_Management</developerName>
    <language>en_US</language>
    <pluginType>Topic</pluginType>
    <scope>Your job is only to triage and prioritize Salesforce Support Cases accurately using the registered case triage actions.</scope>
    <genAiFunctions>
        <functionName>Triage_Support_Case</functionName>
    </genAiFunctions>
    <genAiPluginInstructions>
        <description>Always verify the Case Id before invoking Triage_Support_Case and summarize the resulting priority clearly.</description>
        <developerName>Verify_Case_Before_Triage</developerName>
        <language>en_US</language>
        <masterLabel>Verify Case Before Triage</masterLabel>
    </genAiPluginInstructions>
</GenAiPlugin>
```

### D. `GenAiPlanner` / `GenAiPlannerBundle` (`force-app/main/default/genAiPlanners/<PlannerName>.genAiPlanner-meta.xml`)

```xml
<?xml version="1.0" encoding="UTF-8"?>
<GenAiPlanner xmlns="http://soap.sforce.com/2006/04/metadata">
    <masterLabel>Service Triage Copilot Planner</masterLabel>
    <description>Autonomous reasoning planner for triaging incoming customer support cases and summarizing SLA escalations.</description>
    <plannerType>AiCopilot__ReAct</plannerType>
    <genAiPlugins>
        <genAiPluginName>Case_Triage_Management</genAiPluginName>
    </genAiPlugins>
</GenAiPlanner>
```

### E. `GenAiPromptTemplate` (`force-app/main/default/genAiPromptTemplates/<TemplateName>.genAiPromptTemplate-meta.xml`)

```xml
<?xml version="1.0" encoding="UTF-8"?>
<GenAiPromptTemplate xmlns="http://soap.sforce.com/2006/04/metadata">
    <masterLabel>Case Executive Summary Prompt</masterLabel>
    <developerName>Case_Executive_Summary_Prompt</developerName>
    <description>Generates a concise 3-bullet executive summary for an escalated Support Case.</description>
    <type>einstein_gpt__flex</type>
    <activeVersionIdentifier>1</activeVersionIdentifier>
    <templateVersions>
        <content>Summarize the following Support Case in 3 concise executive bullet points: {!$Input:CaseRecord.Subject}</content>
        <primaryModel>sfdc_ai__DefaultOpenAIGPT4OmniMini</primaryModel>
        <status>Published</status>
        <versionIdentifier>1</versionIdentifier>
    </templateVersions>
</GenAiPromptTemplate>
```

---

## 3. Testing & Verification

1. **Apex Unit Tests (`*Test.cls`)**:
   - Every `@InvocableMethod` Agent Action MUST have bulkified unit tests covering positive, null/missing record, and bulk (`200+` requests) invocations using `Assert.*` and codebase mocking (no `SeeAllData=true`).
2. **Agentforce Testing Center CLI**:
   - In connected orgs, Tester agents can execute Agentforce evaluation suites via `sf_cli` with `operation: "run_agent_tests"` (`sf agent test run --result-format json`).
