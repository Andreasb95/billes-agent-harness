---
name: triggers
description: Standards for Salesforce Apex Triggers, logic-less trigger files, bulkified Trigger Handlers, recursion control, and .trigger-meta.xml.
---

# Triggers

## 1. One Trigger Per SObject, Logic-Less Trigger File
- Never put SOQL, DML, or business logic directly inside a `.trigger` file.
- Keep one trigger per SObject and delegate immediately to the project's existing Trigger Framework (if one exists, e.g., `fflib_SObjectDomain`, `TriggerHandler`, Nebula) or a simple, clean Handler class.

Example minimal trigger:
```apex
trigger AccountTrigger on Account (before insert, before update, after insert, after update) {
    new AccountTriggerHandler().run();
}
```
(Or call static/instance dispatch matching existing triggers in `force-app/main/default/triggers/`.)

## 2. Context-Aware Bulk Handling
- Always process `Trigger.new` (`List<SObject>`) and `Trigger.oldMap` (`Map<Id, SObject>`) in bulk.
- Filter only records whose relevant fields actually changed during `update` (`newRec.Field__c != oldRec.Field__c`) before querying or queuing work.
- Use **before** triggers for same-record field updates and validations (`record.addError(...)`) to avoid extra DML.
- Use **after** triggers for cross-object DML, async work (Queueable/Platform Events), or operations requiring the record `Id`.

## 3. Recursion & Bypass Controls
- Include a lightweight static recursion guard (`Set<Id> processedIds` or depth guard) when an `after update` handler updates the same SObject.
- Respect any existing Custom Permission / Custom Setting trigger bypass pattern in the repository.

## 4. Required Metadata File
Always pair `<Object>Trigger.trigger` with `<Object>Trigger.trigger-meta.xml`:
```xml
<?xml version="1.0" encoding="UTF-8"?>
<ApexTrigger xmlns="http://soap.sforce.com/2006/04/metadata">
    <apiVersion>62.0</apiVersion>
    <status>Active</status>
</ApexTrigger>
```
