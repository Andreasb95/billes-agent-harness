---
name: flows
description: Standards and metadata XML conventions for Record-Triggered, Autolaunched, and Screen Flows (.flow-meta.xml).
---

# Flows

## 1. Choose the Right Flow & Save Context
- **Record-Triggered Flow — Fast Field Updates (`RecordBeforeSave`)**: Use for updating fields on the triggering record itself before save (faster, zero extra DML).
- **Record-Triggered Flow — Actions and Related Records (`RecordAfterSave`)**: Use when creating/updating related records, sending emails, or calling `@InvocableMethod` Apex.
- **Autolaunched Flow (`AutoLaunchedFlow`)**: Use for reusable headless orchestration invoked by Apex, Subflows, or Processes.
- **Screen Flow (`Flow`)**: Use for guided interactive Lightning UI steps.

## 2. Entry Criteria & Bulkification
- Always define selective `filters` / entry conditions (`doesRequireRecordChangedToMeetCriteria` where appropriate) on `<start>` so the flow never fires unnecessarily.
- **Never** place `recordLookups` (Get Records), `recordCreates`, `recordUpdates`, `recordDeletes`, or `actionCalls` inside a `<loops>` element. Collect record variables in an Assignment (`Add` to collection) inside the loop and execute a single DML element after the loop.

## 3. Fault Paths & Simplicity
- Connect `faultConnector` on DML and Apex `actionCalls` elements to error handling (logging, custom error message, or rollback-safe fault screen).
- Keep Flows small and readable; offload complex multi-object algorithms or dynamic maps to a clean Apex `@InvocableMethod` rather than deeply nested Flow loops.

## 4. Naming & Metadata XML Rules
- File path: `force-app/main/default/flows/<Flow_API_Name>.flow-meta.xml`.
- Follow `<Object>_<TriggerOrPurpose>` naming (e.g., `Account_Set_Default_Tier.flow-meta.xml`).
- Validate XML carefully: valid `<apiVersion>62.0</apiVersion>`, `<status>Active</status>` (or `Draft` if specified), valid `<connector><targetReference>...</targetReference></connector>` names, and no orphaned elements.
- If modifying an existing Flow in a shared sandbox, ALWAYS `retrieve` it from the org first so Flow Builder layout coordinates and existing elements are preserved cleanly.
