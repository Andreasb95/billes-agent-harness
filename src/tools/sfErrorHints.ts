export type SfRemediationCategory =
  | 'metadata'
  | 'apex'
  | 'security'
  | 'dml'
  | 'governor'
  | 'coverage';

export interface SfRemediationHint {
  code: string;
  category: SfRemediationCategory;
  rootCause: string;
  checklist: string[];
}

interface SfRemediationRule {
  code: string;
  category: SfRemediationCategory;
  patterns: RegExp[];
  rootCause: string;
  checklist: string[];
}

const SPECIFIC_LIMIT_RULES: SfRemediationRule[] = [
  {
    code: 'LIMIT_SOQL_101',
    category: 'governor',
    patterns: [/Too many SOQL queries:\s*101/i, /System\.LimitException[^\n]*SOQL/i],
    rootCause:
      'A transaction exceeded the 100 synchronous (or 200 async) SOQL query governor limit, typically from querying inside a loop or re-entrant trigger.',
    checklist: [
      'Move all SOQL queries outside of for/while loops and bulkify using Set<Id> collections and Maps.',
      'Add static recursion guards in trigger handlers so updates do not re-query on trigger re-entry.',
      'Cache unchanging Custom Metadata, RecordType, or Profile lookups in a static Map per transaction.',
    ],
  },
  {
    code: 'LIMIT_DML_151',
    category: 'governor',
    patterns: [/Too many DML statements:\s*151/i, /System\.LimitException[^\n]*DML/i],
    rootCause:
      'A transaction executed more than 150 DML statements, typically caused by performing insert/update/delete inside a loop.',
    checklist: [
      'Collect SObjects in a List<SObject> inside loops and execute a single bulk DML statement after the loop.',
      'Consolidate chained trigger/Flow updates and guard against recursive DML cycles.',
      'In tests, insert setup data in bulk Lists inside @TestSetup rather than per-record DML.',
    ],
  },
  {
    code: 'LIMIT_CPU_TIME',
    category: 'governor',
    patterns: [/Apex CPU time limit exceeded/i, /System\.LimitException[^\n]*CPU/i],
    rootCause:
      'Synchronous Apex CPU execution exceeded 10,000 ms (60,000 ms async), often from nested loops, repeated describe calls, or heavy JSON/regex work.',
    checklist: [
      'Replace O(n^2) nested loops with Map-based lookups keyed by Id or composite key.',
      'Cache Schema.getGlobalDescribe() / SObjectType describe calls instead of invoking them repeatedly.',
      'Offload heavy non-interactive processing to Queueable or Batch Apex.',
    ],
  },
  {
    code: 'LIMIT_HEAP_SIZE',
    category: 'governor',
    patterns: [/Apex heap size too large/i, /System\.LimitException[^\n]*heap/i],
    rootCause:
      'Transaction memory exceeded the 6 MB synchronous (12 MB async) Apex heap limit due to large collections, blobs, or wide SOQL queries.',
    checklist: [
      'Query only required fields and use SOQL for-loops (for (List<SObject> batch : [SELECT ...])) to stream records.',
      'Clear references to large temporary Lists, Maps, JSON strings, or Blobs once processed.',
      'Use Batch Apex with a smaller scope size for large data volumes.',
    ],
  },
];

const GENERAL_LIMIT_RULE: SfRemediationRule = {
  code: 'SYSTEM_LIMIT_EXCEPTION',
  category: 'governor',
  patterns: [/System\.LimitException/i],
  rootCause:
    'Apex execution hit a Salesforce governor limit (SOQL, DML, CPU, heap, callouts, or async jobs).',
  checklist: [
    'Inspect the exact limit message and stack trace to identify the hot loop or bulkification gap.',
    'Bulkify queries and DML outside loops, and isolate test governor limits with Test.startTest() / Test.stopTest().',
  ],
};

const REMEDIATION_RULES: SfRemediationRule[] = [
  {
    code: 'FIELD_INTEGRITY_EXCEPTION',
    category: 'metadata',
    patterns: [/FIELD_INTEGRITY_EXCEPTION/i],
    rootCause:
      'A field value or metadata reference violates Salesforce schema integrity (e.g., invalid lookup ID/object type, restricted picklist value, or invalid Pricebook/Owner assignment).',
    checklist: [
      'Verify lookup/reference IDs point to the expected SObject type and exist in the target org or test context.',
      'Check restricted picklist values and dependent picklist controlling values against the field metadata.',
      'For OpportunityLineItem/OrderItem, confirm Pricebook2Id matches the PricebookEntry and Product2 is active.',
    ],
  },
  {
    code: 'INSUFFICIENT_ACCESS_OR_READONLY',
    category: 'security',
    patterns: [
      /INSUFFICIENT_ACCESS_OR_READONLY/i,
      /INSUFFICIENT_ACCESS_ON_CROSS_REFERENCE_ENTITY/i,
    ],
    rootCause:
      'The running user lacks object/field edit permission, record sharing access, or access to a referenced parent/cross-reference record.',
    checklist: [
      'Verify CRUD, FLS, and Permission Set assignments for the running user (especially under System.runAs in tests).',
      'Check Organization-Wide Defaults (OWD) and sharing rules for both the target record and any parent/lookup records.',
      'Confirm the field is not read-only (formula, roll-up, audit, or non-updateable Master-Detail without reparenting enabled).',
    ],
  },
  {
    code: 'DUPLICATE_VALUE',
    category: 'dml',
    patterns: [/DUPLICATE_VALUE/i],
    rootCause:
      'A DML operation attempted to insert or update a duplicate value on a Unique field, External ID, Username, or active Duplicate Rule.',
    checklist: [
      'Generate unique values per test/record (e.g., append timestamp or counter to Username, ExternalId__c, or unique fields).',
      'Check whether an upsert on an External ID or pre-query deduplication should be used instead of insert.',
      'Review active Duplicate Rules and Matching Rules if the error is raised during test data creation.',
    ],
  },
  {
    code: 'INVALID_CROSS_REFERENCE_KEY',
    category: 'dml',
    patterns: [/INVALID_CROSS_REFERENCE_KEY/i],
    rootCause:
      'A record references an invalid, deleted, or wrong-type Salesforce ID (such as a RecordTypeId, OwnerId, ProfileId, or lookup ID).',
    checklist: [
      'Never hardcode 15/18-character Salesforce IDs; query or use Schema.SObjectType.<Obj>.getRecordTypeInfosByDeveloperName().',
      'Verify parent records are inserted before referencing their Ids in child records.',
      'Confirm the referenced User/Queue OwnerId is active and valid for the target SObject.',
    ],
  },
  {
    code: 'DEPENDENT_CLASS_INVALID',
    category: 'apex',
    patterns: [/Dependent class is invalid(?:\s+and needs recompilation)?/i],
    rootCause:
      'A referenced Apex class failed to compile or had its signature changed, leaving dependent classes invalid in the org.',
    checklist: [
      'Include the modified dependency class and all affected callers/tests in the same deploy/validation set.',
      'Verify method signatures, visibility modifiers (public/global), and return types match all callers.',
      'Fix the root compile error in the referenced class first before re-validating dependents.',
    ],
  },
  {
    code: 'MIXED_DML_OPERATION',
    category: 'dml',
    patterns: [/MIXED_DML_OPERATION/i],
    rootCause:
      'A single transaction performed DML on both a Setup object (User, UserRole, Group, PermissionSetAssignment) and a non-Setup SObject.',
    checklist: [
      'In Apex tests, wrap Setup object DML inside System.runAs(new User(Id = UserInfo.getUserId())) { ... }.',
      'In production Apex, separate Setup and non-Setup DML using @future or Queueable Apex.',
    ],
  },
  {
    code: 'UNABLE_TO_LOCK_ROW',
    category: 'dml',
    patterns: [/UNABLE_TO_LOCK_ROW/i],
    rootCause:
      'Concurrent transactions attempted to lock the same record or shared parent record (lookup/Master-Detail/Account skew) simultaneously.',
    checklist: [
      'In tests, avoid sharing a single parent record across parallel test classes or use @isTest(isParallel=false) when unavoidable.',
      'Sort records by parent Id before DML and use FOR UPDATE selectively to reduce lock contention.',
      'Keep transactions short and avoid unnecessary updates to high-contention parent records.',
    ],
  },
  {
    code: 'CANNOT_INSERT_UPDATE_ACTIVATE_ENTITY',
    category: 'apex',
    patterns: [/CANNOT_INSERT_UPDATE_ACTIVATE_ENTITY/i],
    rootCause:
      'An Apex trigger, Flow, or Process threw an unhandled exception during a DML operation on the entity.',
    checklist: [
      'Read the nested exception and stack trace after CANNOT_INSERT_UPDATE_ACTIVATE_ENTITY (often NullPointerException, LimitException, or custom error).',
      'Check trigger/Flow assumptions for null fields, bulk lists, and missing test setup records.',
      'Ensure test data populates all fields required by existing triggers and record-triggered Flows on that object.',
    ],
  },
  {
    code: 'REQUIRED_FIELD_MISSING',
    category: 'dml',
    patterns: [/REQUIRED_FIELD_MISSING/i],
    rootCause:
      'One or more required fields (system-required, custom required, or Master-Detail parent) were omitted on insert or cleared on update.',
    checklist: [
      'Populate every field listed in the error message (e.g., LastName on Contact/Lead, StageName & CloseDate on Opportunity, Name on Account).',
      'Update TestDataFactory helpers so required fields are always populated with valid defaults.',
      'Check Master-Detail relationship fields and universally required custom fields on the target SObject.',
    ],
  },
  {
    code: 'INSUFFICIENT_CODE_COVERAGE',
    category: 'coverage',
    patterns: [
      /Average test coverage across all Apex Classes/i,
      /\bCode coverage\b/i,
      /Test coverage of selected Apex (?:Trigger|Class) is 0%/i,
    ],
    rootCause:
      'One or more Apex classes or triggers failed to meet the required code coverage threshold (75%+ for classes, >0% for triggers).',
    checklist: [
      'Inspect the uncovered line ranges and source snippets to target untested branches (catch blocks, else paths, guard clauses).',
      'Verify every trigger is exercised by a DML operation in a test class and every public/invocable/AuraEnabled method is called.',
      'Add positive, negative, and bulk (200+ record) test methods with meaningful assertions.',
    ],
  },
  {
    code: 'INVALID_FIELD',
    category: 'metadata',
    patterns: [
      /\bINVALID_FIELD\b/i,
      /\bINVALID_FIELD_FOR_INSERT_UPDATE\b/i,
      /No such column '[^']+' on (?:entity|sobject)/i,
    ],
    rootCause:
      'A SOQL query, DML statement, or metadata reference targeted a field that does not exist in the target org, has a misspelled API name (e.g., missing __c / __r or namespace prefix), or is hidden by Field-Level Security (FLS).',
    checklist: [
      'Verify the exact field API name (including __c, __r, or managed package namespace) against the target org schema or retrieved metadata.',
      'Ensure the custom field metadata is deployed before or in the same deployment bundle as the referencing Apex/Flow/LWC.',
      'Grant Read/Edit Field-Level Security (FLS) via a Permission Set for the running user or test profile.',
    ],
  },
  {
    code: 'ENTITY_IS_DELETED',
    category: 'dml',
    patterns: [/\bENTITY_IS_DELETED\b/i, /entity is deleted/i],
    rootCause:
      'A DML operation or reference attempted to update, delete, or link against a record ID that has already been deleted (often from a stale test fixture, recycled ID, or prior delete in the same transaction).',
    checklist: [
      'Query fresh record IDs instead of reusing cached or hardcoded IDs from deleted records or stale test fixtures.',
      'Guard DML lists against duplicate delete operations and filter out IDs already deleted earlier in the transaction.',
      'If referencing a parent/lookup record in tests, ensure the parent is inserted in @TestSetup or the current test and not deleted before child DML.',
    ],
  },
  {
    code: 'STRING_TOO_LONG',
    category: 'dml',
    patterns: [/\bSTRING_TOO_LONG\b/i, /data value too large/i],
    rootCause:
      'A text, textarea, or picklist value exceeded the target Salesforce field maximum <length> defined in metadata.',
    checklist: [
      'Inspect the target field metadata <length> (e.g., 80 for Name, 255 for Text) and compare against the incoming string length.',
      'Truncate non-critical strings safely using String.left(maxLength) or Schema.DescribeFieldResult.getLength() before DML.',
      'If longer values are legitimately required, increase the custom field <length> or switch to LongTextArea.',
    ],
  },
  {
    code: 'CANNOT_EXECUTE_FLOW_TRIGGER',
    category: 'apex',
    patterns: [/\bCANNOT_EXECUTE_FLOW_TRIGGER\b/i],
    rootCause:
      'A record-triggered Flow encountered an unhandled fault during DML execution (such as a failed DML/Get Records element, null reference, or missing permission).',
    checklist: [
      'Inspect the Flow fault message and fetch detailed execution traces using apex_logs to pinpoint the failing Flow element.',
      'Add or review <faultConnector> paths on DML and Action elements in the Flow to handle recoverable errors gracefully.',
      'Verify that test records populate all fields and related records expected by active record-triggered Flows on the object.',
    ],
  },
  {
    code: 'STORAGE_LIMIT_EXCEEDED',
    category: 'governor',
    patterns: [/\bSTORAGE_LIMIT_EXCEEDED\b/i, /storage limit exceeded/i],
    rootCause:
      'The target Salesforce org has exceeded its Data Storage or File Storage allocation, blocking further record inserts or file uploads.',
    checklist: [
      'Run org_limits to check DataStorageMB and FileStorageMB utilization in the target sandbox or scratch org.',
      'Purge stale test records, old logs, or bulk-loaded fixture data and empty the Recycle Bin if needed.',
      'Avoid persisting unnecessary records outside tests (tests roll back automatically unless SeeAllData or external callouts create side effects).',
    ],
  },
  {
    code: 'INVALID_TYPE',
    category: 'metadata',
    patterns: [
      /\bINVALID_TYPE\b/i,
      /Invalid type:\s*\S+/i,
      /sObject type '[^']+' is not supported/i,
    ],
    rootCause:
      'An Apex class, SOQL query, or metadata component referenced an SObject or Apex type that is missing in the target org, unaccessible due to CRUD/license settings, or missing a package dependency.',
    checklist: [
      'Confirm the referenced Custom Object (__c / __mdt / __e) or Apex class exists in the target org or is included in the same deployment.',
      'Check sfdx-project.json package dependencies and required org features/licenses (e.g., Person Accounts, Multi-Currency, Platform Events).',
      'Verify the running user has Read object permission and spelling matches the exact API name and namespace.',
    ],
  },
];

function cloneHint(rule: SfRemediationRule): SfRemediationHint {
  return {
    code: rule.code,
    category: rule.category,
    rootCause: rule.rootCause,
    checklist: [...rule.checklist],
  };
}

/**
 * Matches high-frequency Salesforce error messages against known root causes and
 * returns deduplicated, actionable remediation hints.
 */
export function extractSalesforceRemediationHints(errorMessages: string[]): SfRemediationHint[] {
  if (!Array.isArray(errorMessages) || errorMessages.length === 0) {
    return [];
  }

  const seenCodes = new Set<string>();
  const hints: SfRemediationHint[] = [];

  const addRule = (rule: SfRemediationRule): void => {
    if (seenCodes.has(rule.code)) return;
    seenCodes.add(rule.code);
    hints.push(cloneHint(rule));
  };

  for (const rawMsg of errorMessages) {
    if (typeof rawMsg !== 'string') continue;
    const msg = rawMsg.trim();
    if (!msg) continue;

    for (const rule of REMEDIATION_RULES) {
      if (rule.patterns.some((p) => p.test(msg))) {
        addRule(rule);
      }
    }

    let matchedSpecificLimit = false;
    for (const limitRule of SPECIFIC_LIMIT_RULES) {
      if (limitRule.patterns.some((p) => p.test(msg))) {
        addRule(limitRule);
        matchedSpecificLimit = true;
      }
    }
    if (!matchedSpecificLimit && GENERAL_LIMIT_RULE.patterns.some((p) => p.test(msg))) {
      addRule(GENERAL_LIMIT_RULE);
    }
  }

  return hints;
}
