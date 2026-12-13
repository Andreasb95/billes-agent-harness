# Shared Development Sandbox Reference

## Context & Risks
In a **shared Salesforce development sandbox**, multiple developers, declarative builders, and admins work in the same org concurrently. Local Git branches may lag behind metadata modified directly in the org (such as Flows, Permission Sets, Custom Fields, Trigger Handlers, or Apex classes), causing **org drift**. Editing stale local files and pushing or deploying them risks silently overwriting teammates' work.

## Key Principles
1. **Retrieve Existing Metadata Before Modifying**:
   - Before editing any pre-existing file (Apex, Trigger, Flow, LWC, Permission Set, Custom Field, or Test class), retrieve the live org version via `sf_cli` (`operation: "retrieve"`) and inspect it with `read_project_file`.
   - Preserve unrelated teammate changes already present in the retrieved metadata.
2. **Verify Live Org Schema Before Assuming**:
   - Use `sf_cli` `describe_sobject` and `soql_query` to confirm exact API names of custom fields, picklist values, record types, and existing automation in the shared org.
3. **Dry-Run Validation Only During Development & Testing**:
   - Use `sf_cli` `validate` / `validate_with_tests` (`sf project deploy validate`) or `run_apex_tests` to verify compilation and tests without mutating the shared org state.
   - Actual deployment (`sf project deploy start`) is reserved exclusively for the **Deploy Manager** after Reviewer approval, branch push, and explicit Human approval.
