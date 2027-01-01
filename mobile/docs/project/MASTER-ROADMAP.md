# Nexus: Master Engineering Roadmap (proposal, 2026-12-21)

Status: PROPOSED. Nothing here is implemented or approved. **mob** = D:\nexus-mobile, **poc** = D:\nexus-poc, **orig** = D:\Nexus (read-only).

> **Status note, 2026-12-21 (added when this roadmap was saved; the statements below are kept as written at inspection time, about 12:00).**
> - **Android debug build now succeeds.** .tmp\gradle.log ends "BUILD SUCCESSFUL" (12:17) and build\app\outputs\flutter-apk\app-debug.apk exists (158,029,047 bytes, 12:17). This supersedes "Android build fails" and "No APK exists". The build was run by another session, not by this task. The APK has not been installed or launched on a device or emulator, so “Make the Android Debug Build Work and Launch” (NXM-031) is not complete.
> - **The mobile app changed after inspection** (another session): README.md, lib\nds\render\format.dart and test\fixtures_test.dart at 12:14, and a new test\zz_shots_test.dart at 12:15, described by that session as a throwaway test.
> - **Saved logs written by that session:** test.log (12:17) "+136: All tests passed"; analyze.log (12:16) "No issues found". Not rerun by this task.
> - **nexus-poc source, web and test files are unchanged since before 11:00**; data\store.json changed. No egress-switches.json exists.
> - **Task titles:** every task now has a descriptive title. IDs are secondary references. IDs, scope, dependencies, ordering, acceptance criteria and gates are unchanged.

## Task naming convention
Every task is named by a descriptive title of the work. The ID (NXM-000 form) is a secondary reference for dependencies and traceability only. Reports, progress updates, approval requests and task documents show the title first. Approval is never requested by ID alone. New or split tasks get their own descriptive title.

## How to read this
Product → Milestone → Task. A task's subtasks are the steps in its "Implementation approach"; "Tests" and "Acceptance criteria" close it. Every task follows your protocol: inspect, wait for approval, implement, test, review, explain, report a status, stop. A task found too big at inspection is split (NXM-014a, 014b). IDs are never reused.

## Inspected state
- **mob already holds a Flutter app**: five-tab shell, design system, NDS 2 typed models, validator, renderers for the 12 widget types, synthetic demo repository, assistant and integration placeholders. No HTTP client, auth, secure storage, iOS folder or git repository.
- **mob tests**: the saved log .tmp/test.log (11:53) ends "+136: All tests passed"; analyze.log reports no issues. Not rerun during this assessment.
- **Android build fails**: CMake 3.22.1 is not in the SDK (.tmp/gradle.log, 12:02). No APK exists. That build was not started by this assessment.
- **poc** is the only running backend: Node, loopback-only HTTP, JSON-file storage, Clerk development instance, synthetic data. Its plan claims 251 passing tests (not rerun). Not a git repository.
- A mobile client **cannot** read poc today: loopback/Host restriction, no TLS, /api accepts browser sessions only.
- **No reachable path creates or updates a dashboard**: /mcp registers only nexus_status and destination_list, both consent-gated.
- **No** real connectors, push senders, alerts, pagination, drill-down or period comparison.
- **orig** holds the NDS contracts, an SSRF guard, and an end-to-end-encrypted hub/agent design that does not use Clerk and serves no dashboard methods.
- **Security review**: 0 Critical, 2 High, 8 Medium, 10 Low; all 20 still present on code reading. Recorded only in a Claude transcript (%USERPROFILE%\.claude\projects\D--nexus-poc\a75396d5-d893-4eec-a2bb-f38c9ba43cee.jsonl, record 8671). The implementer ran that review, so it is not fully independent. The L1–L10 numbering was added during this assessment.
- **Egress today**: chat cannot transmit (no provider wired). MCP can transmit destination IDs and names only if an operator turns both switches on and a user consents. **Do not run the egress global-on / org-enable commands until H1 is fixed.**

## Security gates
| Gate | Blocks | Opens when |
|---|---|---|
| G0 Rollback baseline | code changes in poc or mob | “Initialize Git and Establish a Safe Project Baseline” (NXM-002) done |
| G1 Provider egress | real AI provider, turning switches on, external MCP clients | every task from “Correct the MCP Consent Disclosure” (NXM-005) through “Test Consent and Approval Screens in a Real Browser” (NXM-023) fixed AND “Obtain an Independent Review of the Security Fixes” (NXM-025) passed AND your written approval |
| G2 Network exposure | backend reachable beyond loopback, real data on mobile | every task from “Specify the Mobile API Contract and Versioning” (NXM-100) through “Design Secure HTTPS Access to the Backend” (NXM-102) done and “Review Mobile API Security Before Exposure” (NXM-129) passed |
| G3 External credentials | real connector or provider credentials | “Protect Stored Source Credentials” (NXM-203) and your approval per source |
| G4 Writes | create/update/delete from assistant or MCP | every task from “Save Assistant Changes as Drafts” (NXM-188) through “Require Human Confirmation to Apply Changes” (NXM-190) done and the write path reviewed |
| G5 Device surfaces | push and widgets with real values | “Keep Notification Payloads Private” (NXM-230) and “Protect Widget Values on the Lock Screen” (NXM-245) reviewed |
| G6 Release | stores or production | “Hold the Final Release Gate Review” (NXM-297) and your approval |

## Approval rules
Every task needs your go-ahead. Separately and explicitly: package or SDK installs; any external request (Clerk included); real credentials; anything costing money or needing an account; copying from orig; deployment; turning on any egress switch.

## Milestone 0: Security remediation and backend safety
Common to every task from “Correct the MCP Consent Disclosure” (NXM-005) through “Require Fresh Sign-In for Grants and Design MCP Write Approval” (NXM-022): poc only, fakes only; the regression test fails before the fix and passes after; run `npm test`; confirm data\egress-switches.json is absent (tests use temporary directories) and server.mjs passes no provider; record that no external transmission occurred; independent review of the batch is “Obtain an Independent Review of the Security Fixes” (NXM-025).

Finding map:
- H1 → Correct the MCP Consent Disclosure (NXM-005)
- H2 → Strengthen Secret Detection Before Sharing (NXM-006)
- M1 → Quarantine Blocked Messages Before They Enter History (NXM-007)
- M2 → Block Cancelled or Revoked Navigation Commands (NXM-009)
- M3 → Revalidate Organization Membership During AI Turns (NXM-010)
- M4 → Bind Consent to the Provider That Actually Sends (NXM-011)
- M5 → Make Egress Switch Changes Safe Under Concurrency (NXM-012)
- M6 → Reject Unknown or Reserved IDs in Egress Switches (NXM-013)
- M7 → Prevent Lost Revocations in the Data Store (NXM-015)
- M8 → Keep the Consent Panel in Step With the Server (NXM-017)
- L1 → Bind Consent to the Provider That Actually Sends (NXM-011)
- L2 → Stop Resending Stopped Messages and Storing Held Secrets (NXM-008)
- L3 → Reject Unknown or Reserved IDs in Egress Switches (NXM-013)
- L4 → Keep Expired Switches Off After Clock Changes (NXM-014)
- L5 → Make Store Permission Defaults Fail Closed (NXM-016)
- L6 → Record Token Spend for Stopped Replies (NXM-019)
- L7 → Show Every Failed Revoke to the User (NXM-018)
- L8 → Correct the MCP Consent Disclosure (NXM-005)
- L9 → Stop Resending Stopped Messages and Storing Held Secrets (NXM-008)
- L10 → Record Operator Identity on Switch Changes (NXM-020)

### Save the Complete Project Roadmap and Security Findings
*Reference: NXM-001*
- **Objective:** Create the tracking files and copy all 20 findings into SECURITY-GATES.md.
- **Why it matters:** The findings exist only in a transcript that can be lost.
- **Current state:** No tracking docs in any project.
- **Scope:** New files in mob docs\project.
- **Out of scope:** Code changes and poc edits.
- **Dependencies:** None
- **Files involved:** mob docs\project\*.md
- **Implementation approach:** Write the 8 files from this roadmap; transcribe findings with current file and line.
- **Tests:** Manual: each finding has severity, location and task ID; spot-check 5 locations against code.
- **Acceptance criteria:** 8 files exist; 20 of 20 findings mapped.
- **Security considerations:** These docs describe live weaknesses: keep local, no secrets.
- **Expected deliverables:** 8 Markdown files.
- **Estimated complexity:** Small
- **Approval required:** Yes, go-ahead for this task.

### Initialize Git and Establish a Safe Project Baseline
*Reference: NXM-002*
- **Objective:** Put poc and mob under local git with safe ignore rules.
- **Why it matters:** Without history there is no diff review or rollback.
- **Current state:** Neither is a repository.
- **Scope:** git init, .gitignore, first commit, no remote.
- **Out of scope:** Pushing, orig, code changes.
- **Dependencies:** “Save the Complete Project Roadmap and Security Findings” (NXM-001)
- **Files involved:** poc and mob .gitignore
- **Implementation approach:** Ignore secrets, data, .state, .claude-profile, .tmp, build, node_modules; review staged list before committing.
- **Tests:** Manual: git ls-files reviewed; secret scan of staged files.
- **Acceptance criteria:** Clean status; no secret or data file tracked.
- **Security considerations:** Committing a key or user data: verify before commit.
- **Expected deliverables:** Two baseline commits.
- **Estimated complexity:** Small
- **Approval required:** Yes, go-ahead for this task; also explicit approval for git init and commit.

### Select and Document the Backend Architecture
*Reference: NXM-003*
- **Objective:** Choose the backend the mobile app talks to.
- **Why it matters:** It determines every API, auth and push task.
- **Current state:** Two designs: poc (Clerk and central server) and orig (encrypted hub and local agent).
- **Scope:** Decision record only.
- **Out of scope:** Implementation.
- **Dependencies:** “Save the Complete Project Roadmap and Security Findings” (NXM-001)
- **Files involved:** mob DECISIONS.md, ARCHITECTURE.md
- **Implementation approach:** Compare auth, tenancy, hosting, push, offline, effort. Recommendation: evolve poc, reusing orig contracts, SSRF guard and push design.
- **Tests:** Review: each mobile requirement traced to a component.
- **Acceptance criteria:** You approve one option in writing.
- **Security considerations:** Choosing orig changes the trust model and Milestone 4; record what is dropped.
- **Expected deliverables:** ADR-001 and architecture draft.
- **Estimated complexity:** Medium
- **Approval required:** Yes, go-ahead for this task; also explicit approval for the choice itself.

### Record the Backend Security Test Baseline
*Reference: NXM-004*
- **Objective:** Run the poc suite and record the true result.
- **Why it matters:** Later regressions need a known start.
- **Current state:** 251 of 251 claimed, not rerun.
- **Scope:** Run and record; fix nothing.
- **Out of scope:** Code changes.
- **Dependencies:** “Initialize Git and Establish a Safe Project Baseline” (NXM-002)
- **Files involved:** poc test\; mob TEST-STRATEGY.md
- **Implementation approach:** Confirm tests use fakes and temp dirs, then npm test.
- **Tests:** npm test.
- **Acceptance criteria:** Exact output recorded; failures filed as tasks.
- **Security considerations:** Check no test touches live data or network first.
- **Expected deliverables:** Baseline report.
- **Estimated complexity:** Small
- **Approval required:** Yes, go-ahead for this task.

### Correct the MCP Consent Disclosure
*Reference: NXM-005*
- **Objective:** State truthfully what an MCP client receives and may do with it.
- **Why it matters:** Consent without accurate disclosure is not consent.
- **Current state:** web/consent.js reuses chat wording; omits onward sending, destination IDs, tool outcomes, hashed user ID.
- **Scope:** Recipient-specific wording and labels. Grouped: same file.
- **Out of scope:** Unrelated code, orig, real provider calls, turning switches on.
- **Dependencies:** “Record the Backend Security Test Baseline” (NXM-004)
- **Files involved:** poc web/consent.js; test/consent-ui (new)
- **Implementation approach:** Separate chat and MCP panels; derive listed fields from egress-policy.
- **Tests:** Render tests for each disclosed field, both kinds, and the no-provider case.
- **Acceptance criteria:** MCP panel states onward transmission; never says nothing can be sent beside MCP buttons.
- **Security considerations:** Wording drift: test text against policy.
- **Expected deliverables:** Fix and tests.
- **Estimated complexity:** Medium
- **Approval required:** Yes, go-ahead for this task; also explicit approval for the final wording.

### Strengthen Secret Detection Before Sharing
*Reference: NXM-006*
- **Objective:** Catch commonly missed secret formats.
- **Why it matters:** Secrets must not leave or be stored.
- **Current state:** content.mjs has a narrow regex list and no normalisation.
- **Scope:** Normalise; add AWS secret, URL password, Basic, token:, zero-width, split and base64 cases.
- **Out of scope:** Unrelated code, orig, real provider calls, turning switches on.
- **Dependencies:** “Record the Backend Security Test Baseline” (NXM-004)
- **Files involved:** poc src/content.mjs; test/consent.test.mjs
- **Implementation approach:** Unicode normalise, strip zero-width, decode bounded base64 candidates, extend patterns.
- **Tests:** Positive and benign table; length and time limit.
- **Acceptance criteria:** Listed cases blocked; benign set passes; limits documented.
- **Security considerations:** Regex denial of service and false confidence.
- **Expected deliverables:** Fix and tests.
- **Estimated complexity:** Medium
- **Approval required:** Yes, go-ahead for this task.

### Quarantine Blocked Messages Before They Enter History
*Reference: NXM-007*
- **Objective:** Screen once, on the form actually sent, before remembering.
- **Why it matters:** A message can poison a conversation.
- **Current state:** Intake and full-request gates disagree (app.mjs, turn.mjs).
- **Scope:** One gate; held messages never enter history.
- **Out of scope:** Unrelated code, orig, real provider calls, turning switches on.
- **Dependencies:** “Strengthen Secret Detection Before Sharing” (NXM-006)
- **Files involved:** poc src/app.mjs, turn.mjs
- **Implementation approach:** Apply the serialised-form check at intake.
- **Tests:** A pwd: path message, then a normal turn.
- **Acceptance criteria:** Held message absent; next turn works.
- **Security considerations:** Error must not echo the text.
- **Expected deliverables:** Fix and test.
- **Estimated complexity:** Small
- **Approval required:** Yes, go-ahead for this task.

### Stop Resending Stopped Messages and Storing Held Secrets
*Reference: NXM-008*
- **Objective:** Do not resend stopped messages or store held secrets.
- **Why it matters:** Stored text is future egress and disk exposure.
- **Current state:** Stopped messages resent; held messages saved in plaintext.
- **Scope:** Message state and persistence. Grouped: same write path.
- **Out of scope:** Unrelated code, orig, real provider calls, turning switches on.
- **Dependencies:** “Quarantine Blocked Messages Before They Enter History” (NXM-007)
- **Files involved:** poc app.mjs, turn.mjs, conversations store
- **Implementation approach:** Persist a placeholder; mark stopped messages excluded.
- **Tests:** Stop then send; inspect stored file.
- **Acceptance criteria:** No held secret on disk; stopped text not resent.
- **Security considerations:** Existing files may hold secrets: report, delete only with approval.
- **Expected deliverables:** Fix and tests.
- **Estimated complexity:** Medium
- **Approval required:** Yes, go-ahead for this task.

### Block Cancelled or Revoked Navigation Commands
*Reference: NXM-009*
- **Objective:** Never execute a cancelled or revoked navigation.
- **Why it matters:** Revocation must be real.
- **Current state:** bridge.mjs and sessions.mjs ignore an already aborted signal.
- **Scope:** Check the signal before handler and before flush.
- **Out of scope:** Unrelated code, orig, real provider calls, turning switches on.
- **Dependencies:** “Record the Backend Security Test Baseline” (NXM-004)
- **Files involved:** poc src/bridge.mjs, sessions.mjs
- **Implementation approach:** Return early when aborted; recheck at flush.
- **Tests:** Cancel before run, during recheck, before flush, deterministically.
- **Acceptance criteria:** No command reaches the tab in any ordering.
- **Security considerations:** Cover every await point.
- **Expected deliverables:** Fix and tests.
- **Estimated complexity:** Medium
- **Approval required:** Yes, go-ahead for this task.

### Revalidate Organization Membership During AI Turns
*Reference: NXM-010*
- **Objective:** Stop a turn when the user leaves the organization.
- **Why it matters:** Tenant access must end promptly.
- **Current state:** consent.mjs alive() and turn rounds skip membership.
- **Scope:** Recheck before every provider round.
- **Out of scope:** Unrelated code, orig, real provider calls, turning switches on.
- **Dependencies:** “Record the Backend Security Test Baseline” (NXM-004)
- **Files involved:** poc consent.mjs, turn.mjs, app.mjs
- **Implementation approach:** Inject membership check; fail closed.
- **Tests:** Fake removes membership between rounds; lookup outage.
- **Acceptance criteria:** Next round refused; grant ended.
- **Security considerations:** Outage must deny.
- **Expected deliverables:** Fix and tests.
- **Estimated complexity:** Medium
- **Approval required:** Yes, go-ahead for this task.

### Bind Consent to the Provider That Actually Sends
*Reference: NXM-011*
- **Objective:** Bind disclosed identity and grant revision to the sending adapter.
- **Why it matters:** A user must not consent to one destination and send to another.
- **Current state:** provider and providerIdentity are independent; revision is a counter.
- **Scope:** Identity from adapter; revision includes provider and org. Grouped: same binding.
- **Out of scope:** Unrelated code, orig, real provider calls, turning switches on.
- **Dependencies:** “Record the Backend Security Test Baseline” (NXM-004)
- **Files involved:** poc app.mjs, consent.mjs, providers
- **Implementation approach:** One frozen adapter object exposing identity.
- **Tests:** Mismatch impossible; stale revision after provider or org change.
- **Acceptance criteria:** Old revision rejected.
- **Security considerations:** Identity must not be caller supplied.
- **Expected deliverables:** Fix and tests.
- **Estimated complexity:** Medium
- **Approval required:** Yes, go-ahead for this task.

### Make Egress Switch Changes Safe Under Concurrency
*Reference: NXM-012*
- **Objective:** Make switch writes atomic across processes.
- **Why it matters:** A lost global-off leaves egress on.
- **Current state:** Unlocked read-modify-write in switches.mjs.
- **Scope:** File lock; off wins.
- **Out of scope:** Unrelated code, orig, real provider calls, turning switches on.
- **Dependencies:** “Record the Backend Security Test Baseline” (NXM-004)
- **Files involved:** poc src/switches.mjs
- **Implementation approach:** Exclusive-create lock and unique temp names.
- **Tests:** Two processes racing global-off and org-enable.
- **Acceptance criteria:** Global-off never undone over repeated runs.
- **Security considerations:** Stale lock fails closed.
- **Expected deliverables:** Fix and test.
- **Estimated complexity:** Medium
- **Approval required:** Yes, go-ahead for this task.

### Reject Unknown or Reserved IDs in Egress Switches
*Reference: NXM-013*
- **Objective:** Reject unknown or reserved organization IDs.
- **Why it matters:** Operators must not believe a failed action worked.
- **Current state:** disableOrg accepts typos; __proto__ passes the pattern.
- **Scope:** Validate shape and existence. Grouped: same functions.
- **Out of scope:** Unrelated code, orig, real provider calls, turning switches on.
- **Dependencies:** “Make Egress Switch Changes Safe Under Concurrency” (NXM-012)
- **Files involved:** poc switches.mjs, admin.mjs
- **Implementation approach:** Own-property map; error for unknown org.
- **Tests:** Typo, __proto__, constructor.
- **Acceptance criteria:** Non-zero exit and no write.
- **Security considerations:** Prototype keys.
- **Expected deliverables:** Fix and tests.
- **Estimated complexity:** Small
- **Approval required:** Yes, go-ahead for this task.

### Keep Expired Switches Off After Clock Changes
*Reference: NXM-014*
- **Objective:** An expired switch stays expired.
- **Why it matters:** Time changes must not re-enable egress.
- **Current state:** Expiry trusts the wall clock.
- **Scope:** Persist expired state and high-water time.
- **Out of scope:** Unrelated code, orig, real provider calls, turning switches on.
- **Dependencies:** “Make Egress Switch Changes Safe Under Concurrency” (NXM-012)
- **Files involved:** poc switches.mjs
- **Implementation approach:** Mark expiry durably; refuse when clock is below high-water.
- **Tests:** Injected clock forward then back.
- **Acceptance criteria:** Stays off.
- **Security considerations:** Damaged state fails closed.
- **Expected deliverables:** Fix and test.
- **Estimated complexity:** Small
- **Approval required:** Yes, go-ahead for this task.

### Prevent Lost Revocations in the Data Store
*Reference: NXM-015*
- **Objective:** No lost updates between server and admin CLI.
- **Why it matters:** A lost disconnect restores revoked access.
- **Current state:** Unlocked read-modify-write and shared temp name in store.mjs.
- **Scope:** Lock, unique temp, fsync.
- **Out of scope:** Database migration.
- **Dependencies:** “Make Egress Switch Changes Safe Under Concurrency” (NXM-012)
- **Files involved:** poc src/store.mjs, admin.mjs
- **Implementation approach:** Reuse the “Make Egress Switch Changes Safe Under Concurrency” (NXM-012) lock.
- **Tests:** Concurrent disconnect and write, on Windows.
- **Acceptance criteria:** Revocation survives every ordering.
- **Security considerations:** Rename behaviour on Windows.
- **Expected deliverables:** Fix and test.
- **Estimated complexity:** Medium
- **Approval required:** Yes, go-ahead for this task.

### Make Store Permission Defaults Fail Closed
*Reference: NXM-016*
- **Objective:** Missing or odd data must not grant access.
- **Why it matters:** Defaults favour access.
- **Current state:** Missing store reads empty; role defaults to editor; only true counts as revoked.
- **Scope:** Explicit roles; corrupt or missing-after-init denies.
- **Out of scope:** Unrelated code, orig, real provider calls, turning switches on.
- **Dependencies:** “Prevent Lost Revocations in the Data Store” (NXM-015)
- **Files involved:** poc store.mjs, authz.mjs
- **Implementation approach:** Init marker and strict parsing.
- **Tests:** Deleted store, non-boolean revoked, unknown user.
- **Acceptance criteria:** Each case denies.
- **Security considerations:** Default viewer changes behaviour.
- **Expected deliverables:** Fix and tests.
- **Estimated complexity:** Small
- **Approval required:** Yes, go-ahead for this task; also explicit approval for the default role.

### Keep the Consent Panel in Step With the Server
*Reference: NXM-017*
- **Objective:** The panel reflects server state.
- **Why it matters:** A false On or Off misleads.
- **Current state:** web/chat.js fetches consent only at a few points.
- **Scope:** Refresh on server change event, timer and focus.
- **Out of scope:** Visual redesign.
- **Dependencies:** “Correct the MCP Consent Disclosure” (NXM-005)
- **Files involved:** poc web/chat.js, app.mjs
- **Implementation approach:** Add consent revision to the existing event stream.
- **Tests:** Server-side revoke updates the panel.
- **Acceptance criteria:** Corrects within one beat; unknown shown as unknown.
- **Security considerations:** Never keep a cached On after errors.
- **Expected deliverables:** Fix and tests.
- **Estimated complexity:** Medium
- **Approval required:** Yes, go-ahead for this task.

### Show Every Failed Revoke to the User
*Reference: NXM-018*
- **Objective:** A failed revoke is visible.
- **Why it matters:** Users may think sharing stopped.
- **Current state:** Some revoke errors are not displayed; least firmly verified finding.
- **Scope:** Reproduce, then surface the error.
- **Out of scope:** Unrelated code, orig, real provider calls, turning switches on.
- **Dependencies:** “Keep the Consent Panel in Step With the Server” (NXM-017)
- **Files involved:** poc web/chat.js
- **Implementation approach:** Reproduce first; close as not reproducible only with evidence.
- **Tests:** Fake failing revoke.
- **Acceptance criteria:** Error visible with retry.
- **Security considerations:** No server internals in message.
- **Expected deliverables:** Fix and test.
- **Estimated complexity:** Small
- **Approval required:** Yes, go-ahead for this task.

### Record Token Spend for Stopped Replies
*Reference: NXM-019*
- **Objective:** Record tokens for aborted replies.
- **Why it matters:** Budget limits must not be bypassed.
- **Current state:** The generator is abandoned before accounting.
- **Scope:** Close generator and await accounting.
- **Out of scope:** Budget redesign.
- **Dependencies:** “Record the Backend Security Test Baseline” (NXM-004)
- **Files involved:** poc turn.mjs, providers/anthropic.mjs
- **Implementation approach:** Call return() and record an estimate if unknown.
- **Tests:** Abort mid-stream with fake.
- **Acceptance criteria:** Spend recorded exactly once.
- **Security considerations:** Avoid double counting.
- **Expected deliverables:** Fix and test.
- **Estimated complexity:** Small
- **Approval required:** Yes, go-ahead for this task.

### Record Operator Identity on Switch Changes
*Reference: NXM-020*
- **Objective:** Know who changed a switch.
- **Why it matters:** Accountability for egress control.
- **Current state:** Operator unauthenticated; audit names none.
- **Scope:** Require and record operator identity.
- **Out of scope:** Web console.
- **Dependencies:** “Reject Unknown or Reserved IDs in Egress Switches” (NXM-013)
- **Files involved:** poc admin.mjs, audit.mjs
- **Implementation approach:** OS user plus explicit confirmation; document that this is weak identity.
- **Tests:** Audit line includes operator.
- **Acceptance criteria:** Every switch change attributable.
- **Security considerations:** State the residual risk.
- **Expected deliverables:** Fix, test and note.
- **Estimated complexity:** Medium
- **Approval required:** Yes, go-ahead for this task; also explicit approval for the identity approach.

### Audit Tool Calls and Make Audit Records Durable
*Reference: NXM-021*
- **Objective:** Audit tool calls and survive crashes.
- **Why it matters:** Investigations need evidence.
- **Current state:** Audit covers grants and switches only; durability on Windows unverified.
- **Scope:** Append-only tool audit, flush, rotation.
- **Out of scope:** SIEM export.
- **Dependencies:** “Record Operator Identity on Switch Changes” (NXM-020)
- **Files involved:** poc audit.mjs, tools.mjs
- **Implementation approach:** Metadata only: actor, tool, decision, time.
- **Tests:** No content in audit; crash-append test.
- **Acceptance criteria:** Allow and deny both audited.
- **Security considerations:** Never log arguments or results.
- **Expected deliverables:** Fix and tests.
- **Estimated complexity:** Medium
- **Approval required:** Yes, go-ahead for this task.

### Require Fresh Sign-In for Grants and Design MCP Write Approval
*Reference: NXM-022*
- **Objective:** Require fresh sign-in for grants; design MCP write approval.
- **Why it matters:** Open blockers in the privacy plan.
- **Current state:** No re-auth; no per-action approval over MCP.
- **Scope:** Fresh-session check and written design.
- **Out of scope:** Enabling writes.
- **Dependencies:** “Revalidate Organization Membership During AI Turns” (NXM-010)
- **Files involved:** poc auth.mjs, consent.mjs; doc
- **Implementation approach:** Check auth age with fake verifier.
- **Tests:** Old session refused.
- **Acceptance criteria:** Stale session cannot grant.
- **Security considerations:** Confirm Clerk claim behaviour in “Implement Secure Mobile Authentication” (NXM-101).
- **Expected deliverables:** Fix and design note.
- **Estimated complexity:** Medium
- **Approval required:** Yes, go-ahead for this task.

### Test Consent and Approval Screens in a Real Browser
*Reference: NXM-023*
- **Objective:** Exercise consent and approval end to end.
- **Why it matters:** Never tested in a browser.
- **Current state:** No UI test.
- **Scope:** Local run with fakes.
- **Out of scope:** Real provider and accounts.
- **Dependencies:** “Correct the MCP Consent Disclosure” (NXM-005),“Keep the Consent Panel in Step With the Server” (NXM-017),“Show Every Failed Revoke to the User” (NXM-018)
- **Files involved:** poc test\ UI harness
- **Implementation approach:** Loopback app with fake verifier and provider.
- **Tests:** Grant, revoke, restart, org off.
- **Acceptance criteria:** All flows observed and recorded.
- **Security considerations:** Synthetic data only.
- **Expected deliverables:** Test report.
- **Estimated complexity:** Medium
- **Approval required:** Yes, go-ahead for this task; also explicit approval for any browser-test package.

### Record AI Provider Retention and Training Terms
*Reference: NXM-024*
- **Objective:** Record retention, training and location terms.
- **Why it matters:** You cannot disclose what is unverified.
- **Current state:** Unverified.
- **Scope:** Research document.
- **Out of scope:** Activating a provider.
- **Dependencies:** “Save the Complete Project Roadmap and Security Findings” (NXM-001)
- **Files involved:** mob SECURITY-GATES.md
- **Implementation approach:** Read official terms; date and cite.
- **Tests:** Your review.
- **Acceptance criteria:** Each claim has a source.
- **Security considerations:** Terms change over time.
- **Expected deliverables:** Document.
- **Estimated complexity:** Small
- **Approval required:** Yes, go-ahead for this task; also explicit approval for web reading of provider pages.

### Obtain an Independent Review of the Security Fixes
*Reference: NXM-025*
- **Objective:** Someone who did not write the fixes verifies all 20.
- **Why it matters:** Closes G1.
- **Current state:** The prior review was not fully independent.
- **Scope:** Read-only review and reproduction.
- **Out of scope:** Fixing inside the review.
- **Dependencies:** every task from “Correct the MCP Consent Disclosure” (NXM-005) through “Record AI Provider Retention and Training Terms” (NXM-024)
- **Files involved:** poc; report in mob docs
- **Implementation approach:** Fresh session or human reviewer reruns probes and suite.
- **Tests:** npm test plus adversarial probes, offline.
- **Acceptance criteria:** No open High or Medium; Lows fixed or accepted by you.
- **Security considerations:** Reviewer has no implementer context.
- **Expected deliverables:** Signed-off report.
- **Estimated complexity:** Large
- **Approval required:** Yes, go-ahead for this task; also explicit approval for choice of reviewer.


## Milestone 1: Flutter project foundation
The project exists. These tasks audit and complete it. Do not run `flutter create` over it.

### Audit the Existing Flutter Application
*Reference: NXM-030*
- **Objective:** Verify what was built.
- **Why it matters:** Trust only verified work.
- **Current state:** 29 test declarations (136 cases logged); not reviewed.
- **Scope:** Review, rerun analyze and test, report.
- **Out of scope:** Backend, orig, provider calls.
- **Dependencies:** “Initialize Git and Establish a Safe Project Baseline” (NXM-002)
- **Files involved:** mob lib\, test\, pubspec.yaml
- **Implementation approach:** Read all code and run checks.
- **Tests:** flutter analyze; flutter test.
- **Acceptance criteria:** Findings list with exact output.
- **Security considerations:** Check for network or secret use.
- **Expected deliverables:** Audit report.
- **Estimated complexity:** Medium
- **Approval required:** Yes, go-ahead for this task.

### Make the Android Debug Build Work and Launch
*Reference: NXM-031*
- **Objective:** Produce an installable debug APK.
- **Why it matters:** Android is the first target.
- **Current state:** Fails: CMake 3.22.1 missing.
- **Scope:** Install the component; fix build config only.
- **Out of scope:** Backend, orig, provider calls.
- **Dependencies:** “Audit the Existing Flutter Application” (NXM-030)
- **Files involved:** mob android\; Android SDK
- **Implementation approach:** Install CMake 3.22.1, build, run on emulator or device.
- **Tests:** flutter build apk --debug; launch check.
- **Acceptance criteria:** App launches and five tabs work.
- **Security considerations:** Official SDK source only.
- **Expected deliverables:** APK and notes.
- **Estimated complexity:** Small
- **Approval required:** Yes, go-ahead for this task; also explicit approval for installing the SDK component.

### Set the Android Application Identity and Build Flavours
*Reference: NXM-032*
- **Objective:** Set application ID, SDK levels, flavours, signing plan.
- **Why it matters:** IDs are hard to change after release.
- **Current state:** app.nexus.nexus_mobile with TODOs; release uses debug keys.
- **Scope:** Gradle and manifests.
- **Out of scope:** Creating the release key.
- **Dependencies:** “Make the Android Debug Build Work and Launch” (NXM-031)
- **Files involved:** mob android\app\build.gradle.kts, manifests
- **Implementation approach:** dev and prod flavours; release stays without INTERNET until “Connect the Mobile App to the Backend API” (NXM-104).
- **Tests:** Build each flavour; permission test.
- **Acceptance criteria:** Flavours install side by side.
- **Security considerations:** No keys in repository.
- **Expected deliverables:** Configuration.
- **Estimated complexity:** Small
- **Approval required:** Yes, go-ahead for this task; also explicit approval for the application ID.

### Choose the Mobile Architecture and Dependencies
*Reference: NXM-033*
- **Objective:** Fix layering; choose HTTP, auth, storage and state packages.
- **Why it matters:** Avoid ad-hoc packages.
- **Current state:** Layered folders; only material_ui and nds_contracts.
- **Scope:** Decision records.
- **Out of scope:** Installing.
- **Dependencies:** “Select and Document the Backend Architecture” (NXM-003),“Audit the Existing Flutter Application” (NXM-030)
- **Files involved:** mob ARCHITECTURE.md, DECISIONS.md
- **Implementation approach:** Compare maintenance, licence, iOS support.
- **Tests:** Review.
- **Acceptance criteria:** Each dependency justified.
- **Security considerations:** Supply-chain check per package.
- **Expected deliverables:** ADRs.
- **Estimated complexity:** Medium
- **Approval required:** Yes, go-ahead for this task.

### Complete the Design System and Theming
*Reference: NXM-034*
- **Objective:** Complete tokens, typography, dark mode, icons.
- **Why it matters:** Premium, consistent UI.
- **Current state:** tokens, theme, components exist.
- **Scope:** Gaps, launcher icon, splash.
- **Out of scope:** Rendering engine.
- **Dependencies:** “Audit the Existing Flutter Application” (NXM-030)
- **Files involved:** mob lib\design\, android res
- **Implementation approach:** Replace hard-coded values.
- **Tests:** Golden tests light, dark, large text.
- **Acceptance criteria:** No overflow at 320dp and 2x text.
- **Security considerations:** No new data flow; keep existing checks.
- **Expected deliverables:** Components and goldens.
- **Estimated complexity:** Medium
- **Approval required:** Yes, go-ahead for this task; also explicit approval for brand assets.

### Build the App Navigation and Route Model
*Reference: NXM-035*
- **Objective:** Typed routes, back behaviour, restore.
- **Why it matters:** Needed by notifications and widgets.
- **Current state:** IndexedStack and MaterialPageRoute.
- **Scope:** Route table and in-app links.
- **Out of scope:** External links.
- **Dependencies:** “Choose the Mobile Architecture and Dependencies” (NXM-033)
- **Files involved:** mob lib\app\
- **Implementation approach:** Central route definitions.
- **Tests:** Back, restore, unknown route.
- **Acceptance criteria:** Every screen reachable by route.
- **Security considerations:** Link IDs are untrusted; server authorises.
- **Expected deliverables:** Code and tests.
- **Estimated complexity:** Medium
- **Approval required:** Yes, go-ahead for this task; also explicit approval for a router package if chosen.

### Define Error Handling and Safe Logging
*Reference: NXM-036*
- **Objective:** One failure model and a redacting logger.
- **Why it matters:** Diagnosable without leaking.
- **Current state:** load_state.dart; no logging.
- **Scope:** Global handlers, logger, policy.
- **Out of scope:** Crash reporting service.
- **Dependencies:** “Choose the Mobile Architecture and Dependencies” (NXM-033)
- **Files involved:** mob lib\core\
- **Implementation approach:** Allowlisted fields only.
- **Tests:** Redaction tests.
- **Acceptance criteria:** No response body or token can be logged.
- **Security considerations:** Logs can exfiltrate data.
- **Expected deliverables:** Code and policy.
- **Estimated complexity:** Small
- **Approval required:** Yes, go-ahead for this task.

### Set Up Development and Production Configuration
*Reference: NXM-037*
- **Objective:** Dev and prod settings without secrets in the app.
- **Why it matters:** Safe switching.
- **Current state:** Demo hard-wired in main.dart.
- **Scope:** Compile-time config with explicit demo mode.
- **Out of scope:** Real endpoints.
- **Dependencies:** “Choose the Mobile Architecture and Dependencies” (NXM-033)
- **Files involved:** mob lib\app\config.dart (new)
- **Implementation approach:** dart-define with validation; refuse http outside dev.
- **Tests:** Validation tests.
- **Acceptance criteria:** Invalid config fails closed.
- **Security considerations:** APK contents are public.
- **Expected deliverables:** Code and tests.
- **Estimated complexity:** Small
- **Approval required:** Yes, go-ahead for this task.

### Create the Flutter Test Harness and Check Script
*Reference: NXM-038*
- **Objective:** Fakes, fixtures and one command to verify.
- **Why it matters:** Cheap regression safety.
- **Current state:** 5 test files and support.dart.
- **Scope:** Script, coverage, golden policy.
- **Out of scope:** CI service.
- **Dependencies:** “Audit the Existing Flutter Application” (NXM-030)
- **Files involved:** mob test\, tools\
- **Implementation approach:** PowerShell script: analyze, test, coverage.
- **Tests:** Run the script.
- **Acceptance criteria:** One command passes or fails clearly.
- **Security considerations:** Synthetic fixtures only.
- **Expected deliverables:** Script.
- **Estimated complexity:** Small
- **Approval required:** Yes, go-ahead for this task.


## Milestone 2: NDS dashboard contract
NDS 2 from orig stays authoritative. No competing protocol.

### Document the NDS 2 Contract and Its Limits
*Reference: NXM-050*
- **Objective:** Document NDS 2 and what it cannot express.
- **Why it matters:** Basis for rendering and NDS 3.
- **Current state:** 12 widget types; no pages, drill-down or comparison.
- **Scope:** Document only.
- **Out of scope:** Schema changes.
- **Dependencies:** “Save the Complete Project Roadmap and Security Findings” (NXM-001)
- **Files involved:** orig protocol\contracts\v1 (read); mob docs
- **Implementation approach:** Trace schema, vendored copy and mobile copy.
- **Tests:** Compare SHA-256 of copies.
- **Acceptance criteria:** Gaps and hashes recorded.
- **Security considerations:** orig is read only.
- **Expected deliverables:** Contract document.
- **Estimated complexity:** Small
- **Approval required:** Yes, go-ahead for this task.

### Audit the Typed Dart Dashboard Models
*Reference: NXM-051*
- **Objective:** Check Dart models against every schema field.
- **Why it matters:** Silent field loss shows wrong data.
- **Current state:** Models exist and drop query details and some fields.
- **Scope:** Fill display-relevant fields.
- **Out of scope:** Query execution on phone.
- **Dependencies:** “Document the NDS 2 Contract and Its Limits” (NXM-050)
- **Files involved:** mob lib\nds\model\, validation\
- **Implementation approach:** Field-by-field table.
- **Tests:** Parse test per field.
- **Acceptance criteria:** Every field mapped or listed as ignored with reason.
- **Security considerations:** Input stays typed.
- **Expected deliverables:** Code and table.
- **Estimated complexity:** Medium
- **Approval required:** Yes, go-ahead for this task.

### Verify Dashboard Validation Against the Original Contract
*Reference: NXM-052*
- **Objective:** Prove the Dart validator matches the original.
- **Why it matters:** Bad documents must be refused.
- **Current state:** Copied validator; vectors run.
- **Scope:** Size and depth tests; drift check.
- **Out of scope:** Editing the validator here first.
- **Dependencies:** “Document the NDS 2 Contract and Its Limits” (NXM-050)
- **Files involved:** mob packages\nds_contracts, test\nds_test.dart
- **Implementation approach:** Test recorded hashes.
- **Tests:** All vectors; oversized and nested input.
- **Acceptance criteria:** All vectors match; drift fails a test.
- **Security considerations:** Resource exhaustion.
- **Expected deliverables:** Tests.
- **Estimated complexity:** Small
- **Approval required:** Yes, go-ahead for this task.

### Isolate Failing and Unknown Dashboard Widgets
*Reference: NXM-053*
- **Objective:** Unknown or failing widgets degrade safely.
- **Why it matters:** Forward compatibility.
- **Current state:** Registry and UnsupportedWidget exist.
- **Scope:** Per-widget error isolation.
- **Out of scope:** New widget types.
- **Dependencies:** “Audit the Typed Dart Dashboard Models” (NXM-051)
- **Files involved:** mob lib\nds\render\registry.dart
- **Implementation approach:** Catch builder failures per card.
- **Tests:** Throwing builder; unknown type.
- **Acceptance criteria:** One bad widget never blanks the dashboard.
- **Security considerations:** No raw error text.
- **Expected deliverables:** Code and test.
- **Estimated complexity:** Small
- **Approval required:** Yes, go-ahead for this task.

### Handle Phone, Tablet and Wide Dashboard Layouts
*Reference: NXM-054*
- **Objective:** Honour wide, medium and compact.
- **Why it matters:** Readable on phones and tablets.
- **Current state:** Compact rows are always stacked.
- **Scope:** Confirm against contract; orientation.
- **Out of scope:** Free-form editor.
- **Dependencies:** “Audit the Typed Dart Dashboard Models” (NXM-051)
- **Files involved:** mob dashboard_view.dart
- **Implementation approach:** Spec from “Document the NDS 2 Contract and Its Limits” (NXM-050).
- **Tests:** Three widths and rotation.
- **Acceptance criteria:** Follows contract or documents the deviation.
- **Security considerations:** No new data flow; keep existing checks.
- **Expected deliverables:** Code and tests.
- **Estimated complexity:** Small
- **Approval required:** Yes, go-ahead for this task.

### Document the Dashboard Rendering Architecture
*Reference: NXM-055*
- **Objective:** Fix boundaries between model, data, registry and state.
- **Why it matters:** Stable base for Milestone 3.
- **Current state:** Implemented, undocumented.
- **Scope:** Document; justified small refactors.
- **Out of scope:** Rewrite.
- **Dependencies:** “Isolate Failing and Unknown Dashboard Widgets” (NXM-053),“Handle Phone, Tablet and Wide Dashboard Layouts” (NXM-054)
- **Files involved:** mob ARCHITECTURE.md
- **Implementation approach:** Diagram and rules.
- **Tests:** Existing tests.
- **Acceptance criteria:** You approve it.
- **Security considerations:** Renderer never fetches or runs code.
- **Expected deliverables:** Document.
- **Estimated complexity:** Small
- **Approval required:** Yes, go-ahead for this task.

### Test That Web and Mobile Show the Same Dashboard Values
*Reference: NXM-056*
- **Objective:** Same document and data mean the same on web and mobile.
- **Why it matters:** One dashboard, one meaning.
- **Current state:** Fixtures generated from poc.
- **Scope:** Edge-case fixtures.
- **Out of scope:** Pixel parity.
- **Dependencies:** “Verify Dashboard Validation Against the Original Contract” (NXM-052),“Record the Backend Security Test Baseline” (NXM-004)
- **Files involved:** mob tools\, test\fixtures_test.dart
- **Implementation approach:** Nulls, long text, negatives, huge values.
- **Tests:** Fixture and value comparison.
- **Acceptance criteria:** Same values; differences listed.
- **Security considerations:** Synthetic only.
- **Expected deliverables:** Tests.
- **Estimated complexity:** Medium
- **Approval required:** Yes, go-ahead for this task.

### Design the NDS 3 Contract Extension
*Reference: NXM-057*
- **Objective:** Design pages, drill-down, comparison, pagination additively.
- **Why it matters:** Needed for BI parity.
- **Current state:** Not in NDS 2; NDS 1 still used by orig connectors.
- **Scope:** Design and draft vectors.
- **Out of scope:** Implementation; editing orig.
- **Dependencies:** “Document the NDS 2 Contract and Its Limits” (NXM-050)
- **Files involved:** mob docs\nds3.md
- **Implementation approach:** Version negotiation; NDS 2 stays valid.
- **Tests:** Review against NDS 2 vectors.
- **Acceptance criteria:** You approve; schema owner named.
- **Security considerations:** No client-executed expressions.
- **Expected deliverables:** Design document.
- **Estimated complexity:** Large
- **Approval required:** Yes, go-ahead for this task; also explicit approval for where the canonical schema lives.


## Milestone 3: Dashboard rendering engine
A first implementation of each widget exists. Each task hardens it against the contract.

### Harden the KPI Metric Widgets
*Reference: NXM-070*
- **Objective:** Correct value, format and null handling.
- **Why it matters:** Core BI reading experience.
- **Current state:** Reads the first row; value.aggregate not applied on client (verify).
- **Scope:** Formats, aggregate meaning, long numbers.
- **Out of scope:** Backend and other widgets.
- **Dependencies:** “Document the Dashboard Rendering Architecture” (NXM-055)
- **Files involved:** mob builtin.dart, format.dart
- **Implementation approach:** Write failing cases first, then close the gaps.
- **Tests:** Format and null table.
- **Acceptance criteria:** Matches web values.
- **Security considerations:** Values are untrusted text; bound row and item counts.
- **Expected deliverables:** Code and widget tests.
- **Estimated complexity:** Small
- **Approval required:** Yes, go-ahead for this task.

### Harden the Line, Bar, Area and Pie Charts
*Reference: NXM-071*
- **Objective:** Readable line, bar, area and pie with tooltips and legends.
- **Why it matters:** Core BI reading experience.
- **Current state:** Custom-painted charts.
- **Scope:** Axes, negatives, many points, legend, semantics.
- **Out of scope:** Backend and other widgets.
- **Dependencies:** “Document the Dashboard Rendering Architecture” (NXM-055)
- **Files involved:** mob charts.dart
- **Implementation approach:** Write failing cases first, then close the gaps.
- **Tests:** Goldens and tap tests for 4 kinds.
- **Acceptance criteria:** No overlap at 320dp; point cap stated.
- **Security considerations:** Values are untrusted text; bound row and item counts.
- **Expected deliverables:** Code and widget tests.
- **Estimated complexity:** Large
- **Approval required:** Yes, go-ahead for this task.

### Harden the Data Table Widget
*Reference: NXM-072*
- **Objective:** Scrollable, legible tables.
- **Why it matters:** Core BI reading experience.
- **Current state:** DataTable capped at 50 rows.
- **Scope:** Header, local sort of shown rows, truncation notice.
- **Out of scope:** Backend and other widgets.
- **Dependencies:** “Document the Dashboard Rendering Architecture” (NXM-055)
- **Files involved:** mob builtin.dart
- **Implementation approach:** Write failing cases first, then close the gaps.
- **Tests:** Wide, empty and 1000-row cases.
- **Acceptance criteria:** Smooth scroll; truncation visible.
- **Security considerations:** Values are untrusted text; bound row and item counts.
- **Expected deliverables:** Code and widget tests.
- **Estimated complexity:** Medium
- **Approval required:** Yes, go-ahead for this task.

### Harden the List Widget
*Reference: NXM-073*
- **Objective:** Primary and secondary lists.
- **Why it matters:** Core BI reading experience.
- **Current state:** Basic ListTile.
- **Scope:** Long text, lazy build, selection.
- **Out of scope:** Backend and other widgets.
- **Dependencies:** “Document the Dashboard Rendering Architecture” (NXM-055)
- **Files involved:** mob builtin.dart
- **Implementation approach:** Write failing cases first, then close the gaps.
- **Tests:** Overflow and selection.
- **Acceptance criteria:** No overflow.
- **Security considerations:** Values are untrusted text; bound row and item counts.
- **Expected deliverables:** Code and widget tests.
- **Estimated complexity:** Small
- **Approval required:** Yes, go-ahead for this task.

### Harden the Status Widget
*Reference: NXM-074*
- **Objective:** State shown by icon and text.
- **Why it matters:** Core BI reading experience.
- **Current state:** Chips.
- **Scope:** Unknown values and many items.
- **Out of scope:** Backend and other widgets.
- **Dependencies:** “Document the Dashboard Rendering Architecture” (NXM-055)
- **Files involved:** mob builtin.dart
- **Implementation approach:** Write failing cases first, then close the gaps.
- **Tests:** Ok, not-ok, null.
- **Acceptance criteria:** Colour is never the only signal.
- **Security considerations:** Values are untrusted text; bound row and item counts.
- **Expected deliverables:** Code and widget tests.
- **Estimated complexity:** Small
- **Approval required:** Yes, go-ahead for this task.

### Harden the Progress Widget
*Reference: NXM-075*
- **Objective:** Value against maximum.
- **Why it matters:** Core BI reading experience.
- **Current state:** Linear bar.
- **Scope:** Over, negative and zero maximum.
- **Out of scope:** Backend and other widgets.
- **Dependencies:** “Document the Dashboard Rendering Architecture” (NXM-055)
- **Files involved:** mob builtin.dart
- **Implementation approach:** Write failing cases first, then close the gaps.
- **Tests:** Boundary tests.
- **Acceptance criteria:** No invalid bar; readable by screen reader.
- **Security considerations:** Values are untrusted text; bound row and item counts.
- **Expected deliverables:** Code and widget tests.
- **Estimated complexity:** Small
- **Approval required:** Yes, go-ahead for this task.

### Harden the Timeline Widget
*Reference: NXM-076*
- **Objective:** Ordered dated entries.
- **Why it matters:** Core BI reading experience.
- **Current state:** Shared feed layout.
- **Scope:** Date formatting and order.
- **Out of scope:** Backend and other widgets.
- **Dependencies:** “Document the Dashboard Rendering Architecture” (NXM-055)
- **Files involved:** mob builtin.dart
- **Implementation approach:** Write failing cases first, then close the gaps.
- **Tests:** Ordering and locale.
- **Acceptance criteria:** Correct order and local time.
- **Security considerations:** Values are untrusted text; bound row and item counts.
- **Expected deliverables:** Code and widget tests.
- **Estimated complexity:** Small
- **Approval required:** Yes, go-ahead for this task.

### Harden the Event Feed Widget
*Reference: NXM-077*
- **Objective:** Messages with severity.
- **Why it matters:** Core BI reading experience.
- **Current state:** Shared feed layout.
- **Scope:** Severity style and long text.
- **Out of scope:** Backend and other widgets.
- **Dependencies:** “Document the Dashboard Rendering Architecture” (NXM-055)
- **Files involved:** mob builtin.dart
- **Implementation approach:** Write failing cases first, then close the gaps.
- **Tests:** Severity cases.
- **Acceptance criteria:** Severity readable without colour.
- **Security considerations:** Values are untrusted text; bound row and item counts.
- **Expected deliverables:** Code and widget tests.
- **Estimated complexity:** Small
- **Approval required:** Yes, go-ahead for this task.

### Harden Safe Text Rendering
*Reference: NXM-078*
- **Objective:** Safe restricted markdown.
- **Why it matters:** Core BI reading experience.
- **Current state:** Bold and link text only.
- **Scope:** Confirm contract subset; no link opening.
- **Out of scope:** Backend and other widgets.
- **Dependencies:** “Document the Dashboard Rendering Architecture” (NXM-055)
- **Files involved:** mob builtin.dart
- **Implementation approach:** Write failing cases first, then close the gaps.
- **Tests:** Malicious markdown.
- **Acceptance criteria:** Nothing executes or opens.
- **Security considerations:** Values are untrusted text; bound row and item counts.
- **Expected deliverables:** Code and widget tests.
- **Estimated complexity:** Small
- **Approval required:** Yes, go-ahead for this task.

### Implement Interactive Dashboard Filtering
*Reference: NXM-079*
- **Objective:** Select and toggle controls plus cross-filtering.
- **Why it matters:** Core BI reading experience.
- **Current state:** Dropdowns and onSelect work.
- **Scope:** Clear all, active chips, 100 options.
- **Out of scope:** Backend and other widgets.
- **Dependencies:** “Document the Dashboard Rendering Architecture” (NXM-055)
- **Files involved:** mob builtin.dart, viewer_controller.dart
- **Implementation approach:** Write failing cases first, then close the gaps.
- **Tests:** Race and reset.
- **Acceptance criteria:** Latest choice wins.
- **Security considerations:** Values are untrusted text; bound row and item counts.
- **Expected deliverables:** Code and widget tests.
- **Estimated complexity:** Medium
- **Approval required:** Yes, go-ahead for this task.

### Implement Dashboard Date Range Controls
*Reference: NXM-080*
- **Objective:** The six NDS ranges.
- **Why it matters:** Core BI reading experience.
- **Current state:** Dropdown.
- **Scope:** Sheet or segmented UI and defaults.
- **Out of scope:** Backend and other widgets.
- **Dependencies:** “Document the Dashboard Rendering Architecture” (NXM-055)
- **Files involved:** mob builtin.dart
- **Implementation approach:** Write failing cases first, then close the gaps.
- **Tests:** Each preset.
- **Acceptance criteria:** Only contract values sent.
- **Security considerations:** Values are untrusted text; bound row and item counts.
- **Expected deliverables:** Code and widget tests.
- **Estimated complexity:** Small
- **Approval required:** Yes, go-ahead for this task.

### Present Dashboard Actions Safely Without Execution
*Reference: NXM-081*
- **Objective:** Show actions safely without executing.
- **Why it matters:** Core BI reading experience.
- **Current state:** Disabled button.
- **Scope:** Keep disabled; design confirmation for later.
- **Out of scope:** Backend and other widgets.
- **Dependencies:** “Document the Dashboard Rendering Architecture” (NXM-055)
- **Files involved:** mob builtin.dart
- **Implementation approach:** Write failing cases first, then close the gaps.
- **Tests:** Nothing is invoked.
- **Acceptance criteria:** Cannot execute before gate G4.
- **Security considerations:** Values are untrusted text; bound row and item counts.
- **Expected deliverables:** Code and widget tests.
- **Estimated complexity:** Small
- **Approval required:** Yes, go-ahead for this task.

### Make Dashboards Responsive on All Screen Sizes
*Reference: NXM-082*
- **Objective:** Phone, tablet, landscape, large text.
- **Why it matters:** Core BI reading experience.
- **Current state:** Three breakpoints.
- **Scope:** Full-screen chart and safe areas.
- **Out of scope:** Backend and other widgets.
- **Dependencies:** “Document the Dashboard Rendering Architecture” (NXM-055)
- **Files involved:** mob dashboard_view.dart
- **Implementation approach:** Write failing cases first, then close the gaps.
- **Tests:** Size and scale matrix.
- **Acceptance criteria:** No overflow.
- **Security considerations:** Values are untrusted text; bound row and item counts.
- **Expected deliverables:** Code and widget tests.
- **Estimated complexity:** Medium
- **Approval required:** Yes, go-ahead for this task.

### Design Dashboard Loading and Empty States
*Reference: NXM-083*
- **Objective:** Clear first load and no data.
- **Why it matters:** Core BI reading experience.
- **Current state:** Spinner and StateMessage.
- **Scope:** Skeletons and per-widget empty.
- **Out of scope:** Backend and other widgets.
- **Dependencies:** “Document the Dashboard Rendering Architecture” (NXM-055)
- **Files involved:** mob viewer_screen.dart, components.dart
- **Implementation approach:** Write failing cases first, then close the gaps.
- **Tests:** State tests.
- **Acceptance criteria:** Each state distinct.
- **Security considerations:** Values are untrusted text; bound row and item counts.
- **Expected deliverables:** Code and widget tests.
- **Estimated complexity:** Small
- **Approval required:** Yes, go-ahead for this task.

### Show Dashboard Errors and Stale Data Honestly
*Reference: NXM-084*
- **Objective:** Never present old data as current.
- **Why it matters:** Core BI reading experience.
- **Current state:** Notice bar and 15-minute rule.
- **Scope:** Use server time; per-widget errors.
- **Out of scope:** Backend and other widgets.
- **Dependencies:** “Document the Dashboard Rendering Architecture” (NXM-055)
- **Files involved:** mob viewer_controller.dart
- **Implementation approach:** Write failing cases first, then close the gaps.
- **Tests:** Clock, offline, partial error.
- **Acceptance criteria:** Age shown from server time.
- **Security considerations:** Values are untrusted text; bound row and item counts.
- **Expected deliverables:** Code and widget tests.
- **Estimated complexity:** Medium
- **Approval required:** Yes, go-ahead for this task.

### Test Dashboard Interactions on a Device
*Reference: NXM-085*
- **Objective:** Dashboard interactions on a device.
- **Why it matters:** Core BI reading experience.
- **Current state:** Widget tests only.
- **Scope:** integration_test for filter, cross-filter, refresh, rotate.
- **Out of scope:** Backend and other widgets.
- **Dependencies:** every task from “Harden the KPI Metric Widgets” (NXM-070) through “Show Dashboard Errors and Stale Data Honestly” (NXM-084),“Make the Android Debug Build Work and Launch” (NXM-031)
- **Files involved:** mob integration_test\
- **Implementation approach:** Write failing cases first, then close the gaps.
- **Tests:** Run on emulator.
- **Acceptance criteria:** All flows pass on a device.
- **Security considerations:** Values are untrusted text; bound row and item counts.
- **Expected deliverables:** Code and widget tests.
- **Estimated complexity:** Medium
- **Approval required:** Yes, go-ahead for this task.


## Milestone 4: Mobile backend API
Assumes “Select and Document the Backend Architecture” (NXM-003) chooses to evolve poc. Existing read logic is reused. Every task includes tenant-isolation and denial tests on synthetic data.

### Specify the Mobile API Contract and Versioning
*Reference: NXM-100*
- **Objective:** Specify mobile routes, errors and paging.
- **Why it matters:** Agree before coding.
- **Current state:** /api serves the browser only.
- **Scope:** Specification.
- **Out of scope:** Real providers, connectors and production deployment.
- **Dependencies:** “Select and Document the Backend Architecture” (NXM-003),“Obtain an Independent Review of the Security Fixes” (NXM-025)
- **Files involved:** poc docs\mobile-api (new)
- **Implementation approach:** Map reusable routes; define /mobile/v1.
- **Tests:** Spec examples validated.
- **Acceptance criteria:** You approve the spec.
- **Security considerations:** Never accept org ID from the client as authority.
- **Expected deliverables:** Spec.
- **Estimated complexity:** Medium
- **Approval required:** Yes, go-ahead for this task.

### Implement Secure Mobile Authentication
*Reference: NXM-101*
- **Objective:** Sign in with Clerk from a native client.
- **Why it matters:** No mobile data without identity.
- **Current state:** Session verifier requires a browser azp; development instance only.
- **Scope:** PKCE, native verifier, refresh, secure storage, sign-out.
- **Out of scope:** Weakening browser checks.
- **Dependencies:** “Specify the Mobile API Contract and Versioning” (NXM-100),“Choose the Mobile Architecture and Dependencies” (NXM-033)
- **Files involved:** poc auth.mjs; mob lib\features\account\
- **Implementation approach:** Separate verifier with its own rules; first check what native tokens carry.
- **Tests:** Wrong issuer, audience, expiry, cross-surface token.
- **Acceptance criteria:** Only valid mobile tokens accepted.
- **Security considerations:** Token theft: keystore, system browser, no logs.
- **Expected deliverables:** Auth on both sides.
- **Estimated complexity:** Large
- **Approval required:** Yes, go-ahead for this task; also explicit approval for Clerk dashboard changes, packages, test accounts.

### Design Secure HTTPS Access to the Backend
*Reference: NXM-102*
- **Objective:** HTTPS beyond loopback.
- **Why it matters:** A phone cannot reach loopback.
- **Current state:** Binds 127.0.0.1; Host check; Windows-bound DPAPI secret.
- **Scope:** TLS, host allowlist, rate limits, secret storage, dev path.
- **Out of scope:** Deploying.
- **Dependencies:** “Specify the Mobile API Contract and Versioning” (NXM-100)
- **Files involved:** poc app.mjs, config.mjs; doc
- **Implementation approach:** Development over adb reverse; record hosting choice.
- **Tests:** Host, origin, rate and size tests.
- **Acceptance criteria:** Threat model approved.
- **Security considerations:** Exposure is gate G2.
- **Expected deliverables:** Design and config.
- **Estimated complexity:** Medium
- **Approval required:** Yes, go-ahead for this task; also explicit approval for hosting choice and debug network permission.

### Move Backend Storage to a Persistent Database
*Reference: NXM-103*
- **Objective:** Replace whole-file JSON for hosted use.
- **Why it matters:** Concurrency and history.
- **Current state:** store.mjs rewrites one file.
- **Scope:** Storage interface, database, migration.
- **Out of scope:** Deleting JSON data.
- **Dependencies:** “Select and Document the Backend Architecture” (NXM-003),“Prevent Lost Revocations in the Data Store” (NXM-015)
- **Files involved:** poc src\store*.mjs
- **Implementation approach:** Interface first, then adapter.
- **Tests:** Existing suite on both.
- **Acceptance criteria:** Parity and tenant constraints.
- **Security considerations:** Tenant keys and backups.
- **Expected deliverables:** Adapter and migration.
- **Estimated complexity:** Large
- **Approval required:** Yes, go-ahead for this task; also explicit approval for database and package.

### Connect the Mobile App to the Backend API
*Reference: NXM-104*
- **Objective:** Real DashboardRepository over HTTP.
- **Why it matters:** Connects app to server.
- **Current state:** Demo repository only.
- **Scope:** Client, timeouts, typed errors, INTERNET permission.
- **Out of scope:** Offline data cache.
- **Dependencies:** “Implement Secure Mobile Authentication” (NXM-101),“Design Secure HTTPS Access to the Backend” (NXM-102),“Serve the Dashboard Library to Mobile” (NXM-106)
- **Files involved:** mob lib\features\dashboards\data\
- **Implementation approach:** Implement the existing interface; keep demo.
- **Tests:** Fake server tests.
- **Acceptance criteria:** Demo or real chosen by config.
- **Security considerations:** No redirects carrying tokens; TLS outside dev.
- **Expected deliverables:** Client and tests.
- **Estimated complexity:** Medium
- **Approval required:** Yes, go-ahead for this task; also explicit approval for HTTP package.

### Add User Profile and Organization Context
*Reference: NXM-105*
- **Objective:** Who, which org, which role; switch org.
- **Why it matters:** Every screen is tenant scoped.
- **Current state:** admit() derives org from token.
- **Scope:** GET me; reset client on switch.
- **Out of scope:** Org administration.
- **Dependencies:** “Implement Secure Mobile Authentication” (NXM-101)
- **Files involved:** poc app.mjs; mob account
- **Implementation approach:** Clear all state on switch.
- **Tests:** Cross-org and removed member.
- **Acceptance criteria:** No data survives a switch.
- **Security considerations:** Server decides tenant.
- **Expected deliverables:** API and UI.
- **Estimated complexity:** Medium
- **Approval required:** Yes, go-ahead for this task.

### Serve the Dashboard Library to Mobile
*Reference: NXM-106*
- **Objective:** List own dashboards.
- **Why it matters:** Home of the app.
- **Current state:** GET /api/dashboards exists.
- **Scope:** Expose under mobile auth.
- **Out of scope:** Sharing.
- **Dependencies:** “Specify the Mobile API Contract and Versioning” (NXM-100),“Implement Secure Mobile Authentication” (NXM-101)
- **Files involved:** poc app.mjs
- **Implementation approach:** Reuse handler.
- **Tests:** Owner and org isolation.
- **Acceptance criteria:** Foreign items never listed.
- **Security considerations:** Foreign ID is not_found.
- **Expected deliverables:** API and tests.
- **Estimated complexity:** Small
- **Approval required:** Yes, go-ahead for this task.

### Serve Dashboard Metadata
*Reference: NXM-107*
- **Objective:** Sources, revision, updated time, status.
- **Why it matters:** Library cards need it.
- **Current state:** Partial fields.
- **Scope:** Metadata fields.
- **Out of scope:** Editing.
- **Dependencies:** “Serve the Dashboard Library to Mobile” (NXM-106)
- **Files involved:** poc dashboards.mjs
- **Implementation approach:** Server-computed values.
- **Tests:** Contract tests.
- **Acceptance criteria:** Matches spec.
- **Security considerations:** No queries or secrets in output.
- **Expected deliverables:** API.
- **Estimated complexity:** Small
- **Approval required:** Yes, go-ahead for this task.

### Serve Dashboard Definitions for Mobile Display
*Reference: NXM-108*
- **Objective:** Validated definition without unnecessary query internals.
- **Why it matters:** Phone needs only drawing information.
- **Current state:** /api returns the full definition.
- **Scope:** Presentation projection.
- **Out of scope:** NDS changes.
- **Dependencies:** “Serve the Dashboard Library to Mobile” (NXM-106),“Verify Dashboard Validation Against the Original Contract” (NXM-052)
- **Files involved:** poc dashboards.mjs
- **Implementation approach:** Project, or record why the full definition is needed.
- **Tests:** Validator and projection tests.
- **Acceptance criteria:** Mobile renders it.
- **Security considerations:** Avoid schema disclosure.
- **Expected deliverables:** API.
- **Estimated complexity:** Medium
- **Approval required:** Yes, go-ahead for this task.

### Serve Dashboard Data With Timestamps
*Reference: NXM-109*
- **Objective:** Binding values with timestamps.
- **Why it matters:** The numbers.
- **Current state:** /data exists over synthetic sources.
- **Scope:** Server time, per-binding errors, size caps.
- **Out of scope:** Real sources.
- **Dependencies:** “Serve Dashboard Definitions for Mobile Display” (NXM-108)
- **Files involved:** poc data.mjs, app.mjs
- **Implementation approach:** Reuse runDashboard.
- **Tests:** Caps and isolation.
- **Acceptance criteria:** Server time returned.
- **Security considerations:** No caller-supplied queries.
- **Expected deliverables:** API.
- **Estimated complexity:** Small
- **Approval required:** Yes, go-ahead for this task.

### Validate Server-Side Dashboard Filters
*Reference: NXM-110*
- **Objective:** Accept validated control values only.
- **Why it matters:** Interactive BI.
- **Current state:** controlValues exists.
- **Scope:** Strict validation and errors.
- **Out of scope:** Ad-hoc filters.
- **Dependencies:** “Serve Dashboard Data With Timestamps” (NXM-109)
- **Files involved:** poc data.mjs
- **Implementation approach:** Allow only declared controls and options.
- **Tests:** Unknown, injection, long values.
- **Acceptance criteria:** Bad input rejected.
- **Security considerations:** Injection.
- **Expected deliverables:** API and tests.
- **Estimated complexity:** Small
- **Approval required:** Yes, go-ahead for this task.

### Add Pagination for Large Results
*Reference: NXM-111*
- **Objective:** Page through large results.
- **Why it matters:** Tables beyond one page.
- **Current state:** Limit only.
- **Scope:** Cursor paging in query and API.
- **Out of scope:** Bulk export.
- **Dependencies:** “Serve Dashboard Data With Timestamps” (NXM-109),“Design the NDS 3 Contract Extension” (NXM-057)
- **Files involved:** poc query core and data.mjs; mob table
- **Implementation approach:** Signed opaque cursor. The query core is vendored from orig: decide where to patch.
- **Tests:** Stable order; tampered cursor.
- **Acceptance criteria:** No gaps or duplicates.
- **Security considerations:** Cursor bound to user and query.
- **Expected deliverables:** API and UI.
- **Estimated complexity:** Medium
- **Approval required:** Yes, go-ahead for this task; also explicit approval for changing vendored code.

### Add Server-Side Sorting and Searching
*Reference: NXM-112*
- **Objective:** User sort and search on the server.
- **Why it matters:** Exploration.
- **Current state:** Sort fixed in definition.
- **Scope:** Allowlisted fields.
- **Out of scope:** Free-form queries.
- **Dependencies:** “Add Pagination for Large Results” (NXM-111)
- **Files involved:** poc data.mjs
- **Implementation approach:** Validate against selected fields.
- **Tests:** Disallowed field.
- **Acceptance criteria:** Works across pages.
- **Security considerations:** Do not reveal unselected fields.
- **Expected deliverables:** API and UI.
- **Estimated complexity:** Medium
- **Approval required:** Yes, go-ahead for this task.

### Add Comparison Period Calculations
*Reference: NXM-113*
- **Objective:** Current against previous period.
- **Why it matters:** Standard BI.
- **Current state:** Not supported.
- **Scope:** Server computation and delta.
- **Out of scope:** Forecasting.
- **Dependencies:** “Serve Dashboard Data With Timestamps” (NXM-109),“Design the NDS 3 Contract Extension” (NXM-057)
- **Files involved:** poc query; mob metric
- **Implementation approach:** Field designed in “Design the NDS 3 Contract Extension” (NXM-057).
- **Tests:** Boundaries and zero base.
- **Acceptance criteria:** Correct deltas on fixtures.
- **Security considerations:** Same access rules.
- **Expected deliverables:** API and UI.
- **Estimated complexity:** Medium
- **Approval required:** Yes, go-ahead for this task.

### Implement Dashboard Drill-Down
*Reference: NXM-114*
- **Objective:** Summary to detail along declared paths.
- **Why it matters:** Core BI behaviour.
- **Current state:** Cross-filter only.
- **Scope:** Hierarchies and endpoint.
- **Out of scope:** Arbitrary row access.
- **Dependencies:** “Add Server-Side Sorting and Searching” (NXM-112),“Design the NDS 3 Contract Extension” (NXM-057)
- **Files involved:** poc data; mob viewer
- **Implementation approach:** Declared paths only.
- **Tests:** Undeclared path denied; small-group rules.
- **Acceptance criteria:** Back keeps filters.
- **Security considerations:** Re-identification through detail.
- **Expected deliverables:** API and UI.
- **Estimated complexity:** Large
- **Approval required:** Yes, go-ahead for this task.

### Add Data Refresh Requests
*Reference: NXM-115*
- **Objective:** Ask the server to refresh.
- **Why it matters:** Freshness.
- **Current state:** Data generated per request; no jobs.
- **Scope:** Rate-limited request.
- **Out of scope:** Scheduling.
- **Dependencies:** “Serve Dashboard Data With Timestamps” (NXM-109)
- **Files involved:** poc jobs (new)
- **Implementation approach:** Idempotency key.
- **Tests:** Duplicate and rate.
- **Acceptance criteria:** One job per key.
- **Security considerations:** Refresh abuse.
- **Expected deliverables:** API.
- **Estimated complexity:** Medium
- **Approval required:** Yes, go-ahead for this task.

### Report the Status of Long-Running Operations
*Reference: NXM-116*
- **Objective:** Report long operations.
- **Why it matters:** Honest progress.
- **Current state:** None.
- **Scope:** Status resource.
- **Out of scope:** Push.
- **Dependencies:** “Add Data Refresh Requests” (NXM-115)
- **Files involved:** poc (new)
- **Implementation approach:** queued, running, done, failed.
- **Tests:** Foreign operation hidden.
- **Acceptance criteria:** Always reaches a final state.
- **Security considerations:** Safe error text.
- **Expected deliverables:** API.
- **Estimated complexity:** Small
- **Approval required:** Yes, go-ahead for this task.

### Serve the Activity and Events Feed
*Reference: NXM-117*
- **Objective:** Paged event feed.
- **Why it matters:** Activity tab.
- **Current state:** Live NDJSON for chat and tab only.
- **Scope:** Read endpoint over event store.
- **Out of scope:** Delivery.
- **Dependencies:** “Store Events Securely” (NXM-221),“Specify the Mobile API Contract and Versioning” (NXM-100)
- **Files involved:** poc (new); mob activity
- **Implementation approach:** Cursor paging.
- **Tests:** Isolation and paging.
- **Acceptance criteria:** Real events replace demo.
- **Security considerations:** No values in events by default.
- **Expected deliverables:** API and UI.
- **Estimated complexity:** Medium
- **Approval required:** Yes, go-ahead for this task.

### Build the Integration Management API
*Reference: NXM-118*
- **Objective:** List, add, test, remove connections.
- **Why it matters:** Multiple accounts.
- **Current state:** Destination registry stores links only.
- **Scope:** Metadata API; write-only secrets.
- **Out of scope:** Provider-specific code.
- **Dependencies:** “Declare Connector Capabilities” (NXM-201),“Protect Stored Source Credentials” (NXM-203)
- **Files involved:** poc (new); mob integrations
- **Implementation approach:** Capability-driven responses.
- **Tests:** Secrets never returned.
- **Acceptance criteria:** Editor-only writes.
- **Security considerations:** SSRF and credential leakage.
- **Expected deliverables:** API and UI.
- **Estimated complexity:** Medium
- **Approval required:** Yes, go-ahead for this task.

### Review Mobile API Security Before Exposure
*Reference: NXM-129*
- **Objective:** Independent review before exposure.
- **Why it matters:** Protects tenants.
- **Current state:** None.
- **Scope:** Review and abuse tests.
- **Out of scope:** Fixes inside the review.
- **Dependencies:** “Implement Secure Mobile Authentication” (NXM-101),“Design Secure HTTPS Access to the Backend” (NXM-102),every task from “Add User Profile and Organization Context” (NXM-105) through “Validate Server-Side Dashboard Filters” (NXM-110)
- **Files involved:** poc and mob
- **Implementation approach:** Fresh reviewer.
- **Tests:** Local auth and isolation probes.
- **Acceptance criteria:** No open High or Medium.
- **Security considerations:** Gate G2.
- **Expected deliverables:** Report.
- **Estimated complexity:** Medium
- **Approval required:** Yes, go-ahead for this task; also explicit approval for choice of reviewer.


## Milestone 5: Dashboard library and management
**Preference** = per-user presentation setting. **Server change** = changes the dashboard and needs server authorization.

### Build the Dashboard Library
*Reference: NXM-130*
- **Objective:** Read: list many from several sources.
- **Why it matters:** Central promise.
- **Current state:** Three demo dashboards.
- **Scope:** Paged library grouped by source.
- **Out of scope:** New connectors.
- **Dependencies:** “Connect the Mobile App to the Backend API” (NXM-104),“Serve the Dashboard Library to Mobile” (NXM-106)
- **Files involved:** mob library files
- **Implementation approach:** Paging in controller.
- **Tests:** 100-item fake.
- **Acceptance criteria:** Smooth and correct.
- **Security considerations:** Clear per-user state on sign-out.
- **Expected deliverables:** UI.
- **Estimated complexity:** Medium
- **Approval required:** Yes, go-ahead for this task.

### Add Dashboard Search
*Reference: NXM-131*
- **Objective:** Find by title, tag, source.
- **Why it matters:** Scale.
- **Current state:** In-memory search.
- **Scope:** Server search when paged.
- **Out of scope:** Searching data.
- **Dependencies:** “Build the Dashboard Library” (NXM-130)
- **Files involved:** mob library_controller; poc
- **Implementation approach:** Debounced query.
- **Tests:** Query tests.
- **Acceptance criteria:** Finds across pages.
- **Security considerations:** Tenant scoped.
- **Expected deliverables:** UI and API.
- **Estimated complexity:** Small
- **Approval required:** Yes, go-ahead for this task.

### Persist Favorite Dashboards
*Reference: NXM-132*
- **Objective:** Preference: persist favorites.
- **Why it matters:** Quick access.
- **Current state:** Memory only.
- **Scope:** Stored per user.
- **Out of scope:** Sharing.
- **Dependencies:** “Build the Dashboard Library” (NXM-130)
- **Files involved:** mob; poc preferences (new)
- **Implementation approach:** Optimistic with rollback.
- **Tests:** Failure and reinstall.
- **Acceptance criteria:** Survive restart.
- **Security considerations:** Keyed by user and org.
- **Expected deliverables:** Feature.
- **Estimated complexity:** Small
- **Approval required:** Yes, go-ahead for this task.

### Pin Dashboards to the Home Screen
*Reference: NXM-133*
- **Objective:** Preference: order chosen dashboards on Home.
- **Why it matters:** Home control.
- **Current state:** None.
- **Scope:** Pin and order.
- **Out of scope:** Widgets.
- **Dependencies:** “Persist Favorite Dashboards” (NXM-132)
- **Files involved:** mob overview, library
- **Implementation approach:** Extend preferences.
- **Tests:** Order tests.
- **Acceptance criteria:** Persisted.
- **Security considerations:** As “Persist Favorite Dashboards” (NXM-132).
- **Expected deliverables:** Feature.
- **Estimated complexity:** Small
- **Approval required:** Yes, go-ahead for this task.

### Organize Dashboards Into Collections
*Reference: NXM-134*
- **Objective:** Preference: user-made groups.
- **Why it matters:** Organisation.
- **Current state:** Chips from demo metadata.
- **Scope:** Create, rename, assign.
- **Out of scope:** Sharing.
- **Dependencies:** “Persist Favorite Dashboards” (NXM-132)
- **Files involved:** mob; poc
- **Implementation approach:** Preference model.
- **Tests:** CRUD tests.
- **Acceptance criteria:** Deleting a group keeps dashboards.
- **Security considerations:** Tenant scoped.
- **Expected deliverables:** Feature.
- **Estimated complexity:** Medium
- **Approval required:** Yes, go-ahead for this task.

### Browse Server Workspaces
*Reference: NXM-135*
- **Objective:** Read: show server workspaces.
- **Why it matters:** BI structure.
- **Current state:** nws:1 schema and read routes exist.
- **Scope:** Read and navigate.
- **Out of scope:** Editing.
- **Dependencies:** “Serve Dashboard Definitions for Mobile Display” (NXM-108)
- **Files involved:** mob workspaces (new); poc app.mjs
- **Implementation approach:** Validate nws.
- **Tests:** Contract tests.
- **Acceptance criteria:** Navigable.
- **Security considerations:** Owner-only today: say so.
- **Expected deliverables:** Feature.
- **Estimated complexity:** Medium
- **Approval required:** Yes, go-ahead for this task.

### Rename Dashboards Safely
*Reference: NXM-136*
- **Objective:** Server change with revision check.
- **Why it matters:** Management.
- **Current state:** No write route.
- **Scope:** Title update by editor.
- **Out of scope:** Content editing.
- **Dependencies:** “Build the Dashboard Library” (NXM-130),“Move Backend Storage to a Persistent Database” (NXM-103)
- **Files involved:** poc dashboards.mjs; mob
- **Implementation approach:** Revision precondition and audit.
- **Tests:** Viewer denied; conflict.
- **Acceptance criteria:** No lost update.
- **Security considerations:** Gate G4 review applies to this first write.
- **Expected deliverables:** API and UI.
- **Estimated complexity:** Small
- **Approval required:** Yes, go-ahead for this task.

### Add Manual Dashboard Refresh
*Reference: NXM-137*
- **Objective:** Server operation from library and viewer.
- **Why it matters:** Freshness.
- **Current state:** Viewer reloads.
- **Scope:** Use operations API.
- **Out of scope:** Scheduling.
- **Dependencies:** “Add Data Refresh Requests” (NXM-115),“Report the Status of Long-Running Operations” (NXM-116)
- **Files involved:** mob
- **Implementation approach:** Status indicator.
- **Tests:** Failure keeps old data.
- **Acceptance criteria:** State visible.
- **Security considerations:** Rate limit.
- **Expected deliverables:** UI.
- **Estimated complexity:** Small
- **Approval required:** Yes, go-ahead for this task.

### Show Connection Status and Last Update Time
*Reference: NXM-138*
- **Objective:** Read: source health and age.
- **Why it matters:** Trust in numbers.
- **Current state:** Demo snapshot date.
- **Scope:** Server-provided status.
- **Out of scope:** Alerts.
- **Dependencies:** “Serve Dashboard Metadata” (NXM-107),“Report Source Errors and Health” (NXM-208)
- **Files involved:** mob tiles
- **Implementation approach:** Unknown is its own state.
- **Tests:** All states.
- **Acceptance criteria:** Never shows healthy when unknown.
- **Security considerations:** No internal errors.
- **Expected deliverables:** UI.
- **Estimated complexity:** Small
- **Approval required:** Yes, go-ahead for this task.

### Implement Safe Dashboard Removal and Restore
*Reference: NXM-139*
- **Objective:** Separate hide (preference) from delete (server).
- **Why it matters:** Prevent loss.
- **Current state:** Neither.
- **Scope:** Hide; recoverable delete with confirm.
- **Out of scope:** Permanent purge.
- **Dependencies:** “Rename Dashboards Safely” (NXM-136)
- **Files involved:** poc; mob
- **Implementation approach:** Restore window.
- **Tests:** Role, undo, conflict.
- **Acceptance criteria:** Delete is reversible.
- **Security considerations:** Audit destructive actions.
- **Expected deliverables:** Feature.
- **Estimated complexity:** Medium
- **Approval required:** Yes, go-ahead for this task.

### Add Dashboard Revision History
*Reference: NXM-140*
- **Objective:** Server: view and restore revisions.
- **Why it matters:** Safety for AI edits.
- **Current state:** Revision number only.
- **Scope:** Store revisions; restore as new revision.
- **Out of scope:** Diff editor.
- **Dependencies:** “Move Backend Storage to a Persistent Database” (NXM-103),“Rename Dashboards Safely” (NXM-136)
- **Files involved:** poc; mob
- **Implementation approach:** Append only.
- **Tests:** Restore tests.
- **Acceptance criteria:** Any revision recoverable.
- **Security considerations:** History is tenant scoped.
- **Expected deliverables:** Feature.
- **Estimated complexity:** Medium
- **Approval required:** Yes, go-ahead for this task.


## Milestone 6: MCP integration
Deny by default. A defined tool is not a reachable or authorized tool. The server enforces permissions whatever the client or model says. Until gate G1 opens, everything runs in-process or on loopback with fake identities and synthetic data. “Obtain an Independent MCP Security Review” (NXM-170) is the independent review.

### Map the Existing MCP Architecture
*Reference: NXM-150*
- **Objective:** Map transport, registration and enforcement.
- **Why it matters:** The assistant depends on knowing the real surface.
- **Current state:** poc defines more tools than it registers; orig specifies 18.
- **Scope:** Reachability table.
- **Out of scope:** Turning on egress; registering new tools.
- **Dependencies:** “Save the Complete Project Roadmap and Security Findings” (NXM-001)
- **Files involved:** poc src/{tools,egress-policy,authz,consent,content,audit}.mjs; test/mcp.test.mjs
- **Implementation approach:** Test against the real server with fakes; fix only proven defects.
- **Tests:** List tools in a fake session.
- **Acceptance criteria:** Table matches live registration.
- **Security considerations:** Assume a hostile client and model; fail closed; no content in logs.
- **Expected deliverables:** Tests and short note.
- **Estimated complexity:** Small
- **Approval required:** Yes, go-ahead for this task.
- **MCP detail:** Capability: Map transport, registration and enforcement. Owner: backend. Reuse: tools.mjs. APIs: /mcp and OAuth metadata. Proof: List tools in a fake session. Stays disabled: all writes and T2+ reads.

### Define MCP Client and Server Responsibilities
*Reference: NXM-151*
- **Objective:** Define who does what.
- **Why it matters:** The phone is neither MCP server nor authority.
- **Current state:** Implicit.
- **Scope:** Document.
- **Out of scope:** Turning on egress; registering new tools.
- **Dependencies:** “Map the Existing MCP Architecture” (NXM-150),“Select and Document the Backend Architecture” (NXM-003)
- **Files involved:** poc src/{tools,egress-policy,authz,consent,content,audit}.mjs; test/mcp.test.mjs
- **Implementation approach:** Test against the real server with fakes; fix only proven defects.
- **Tests:** Design review.
- **Acceptance criteria:** You approve the document.
- **Security considerations:** Assume a hostile client and model; fail closed; no content in logs.
- **Expected deliverables:** Tests and short note.
- **Estimated complexity:** Small
- **Approval required:** Yes, go-ahead for this task.
- **MCP detail:** Capability: Define who does what. Owner: architecture. Reuse: ARCHITECTURE.md. APIs: none new. Proof: Design review. Stays disabled: direct phone-to-MCP access.

### Define MCP Authentication and Authorization Boundaries
*Reference: NXM-152*
- **Objective:** Define token, scope, role, org and consent layers.
- **Why it matters:** Prevents confused-deputy access.
- **Current state:** OAuth audience, scopes, permission map.
- **Scope:** Document and gap list.
- **Out of scope:** Turning on egress; registering new tools.
- **Dependencies:** “Define MCP Client and Server Responsibilities” (NXM-151)
- **Files involved:** poc src/{tools,egress-policy,authz,consent,content,audit}.mjs; test/mcp.test.mjs
- **Implementation approach:** Test against the real server with fakes; fix only proven defects.
- **Tests:** Wrong audience and scope tests.
- **Acceptance criteria:** Every layer has a test ID.
- **Security considerations:** Assume a hostile client and model; fail closed; no content in logs.
- **Expected deliverables:** Tests and short note.
- **Estimated complexity:** Small
- **Approval required:** Yes, go-ahead for this task.
- **MCP detail:** Capability: Define token, scope, role, org and consent layers. Owner: backend. Reuse: auth.mjs, authz.mjs. APIs: OAuth metadata. Proof: Wrong audience and scope tests. Stays disabled: browser sessions on /mcp.

### Create the Supported MCP Tool Registry
*Reference: NXM-153*
- **Objective:** One explicit allowlist with tier and reachability.
- **Why it matters:** No accidental exposure.
- **Current state:** Policy table TOOLS exists.
- **Scope:** Test registry equals registration.
- **Out of scope:** Turning on egress; registering new tools.
- **Dependencies:** “Define MCP Authentication and Authorization Boundaries” (NXM-152)
- **Files involved:** poc src/{tools,egress-policy,authz,consent,content,audit}.mjs; test/mcp.test.mjs
- **Implementation approach:** Test against the real server with fakes; fix only proven defects.
- **Tests:** Drift test.
- **Acceptance criteria:** A new tool fails the test until reviewed.
- **Security considerations:** Assume a hostile client and model; fail closed; no content in logs.
- **Expected deliverables:** Tests and short note.
- **Estimated complexity:** Small
- **Approval required:** Yes, go-ahead for this task.
- **MCP detail:** Capability: One explicit allowlist with tier and reachability. Owner: backend. Reuse: egress-policy.mjs. APIs: tools/list. Proof: Drift test. Stays disabled: every unlisted tool.

### Test MCP Identity and Tenant Isolation
*Reference: NXM-154*
- **Objective:** No cross-user or cross-org result.
- **Why it matters:** Core mobile safety.
- **Current state:** Owner and org scoping.
- **Scope:** Matrix tests.
- **Out of scope:** Turning on egress; registering new tools.
- **Dependencies:** “Create the Supported MCP Tool Registry” (NXM-153)
- **Files involved:** poc src/{tools,egress-policy,authz,consent,content,audit}.mjs; test/mcp.test.mjs
- **Implementation approach:** Test against the real server with fakes; fix only proven defects.
- **Tests:** Two users, two orgs, removed member.
- **Acceptance criteria:** All cross access denied.
- **Security considerations:** Assume a hostile client and model; fail closed; no content in logs.
- **Expected deliverables:** Tests and short note.
- **Estimated complexity:** Medium
- **Approval required:** Yes, go-ahead for this task.
- **MCP detail:** Capability: No cross-user or cross-org result. Owner: backend. Reuse: mcp.test.mjs. APIs: tools/call. Proof: Two users, two orgs, removed member. Stays disabled: sharing.

### Test MCP Dashboard Discovery
*Reference: NXM-155*
- **Objective:** Control what a client can learn exists.
- **Why it matters:** Assistant needs dashboard context.
- **Current state:** list_dashboards is tier T2, not on /mcp.
- **Scope:** Verify /mcp denial and in-process scoping.
- **Out of scope:** Turning on egress; registering new tools.
- **Dependencies:** “Test MCP Identity and Tenant Isolation” (NXM-154)
- **Files involved:** poc src/{tools,egress-policy,authz,consent,content,audit}.mjs; test/mcp.test.mjs
- **Implementation approach:** Test against the real server with fakes; fix only proven defects.
- **Tests:** Denied and scoped cases.
- **Acceptance criteria:** Behaviour recorded.
- **Security considerations:** Assume a hostile client and model; fail closed; no content in logs.
- **Expected deliverables:** Tests and short note.
- **Estimated complexity:** Small
- **Approval required:** Yes, go-ahead for this task.
- **MCP detail:** Capability: Control what a client can learn exists. Owner: backend. Reuse: list_dashboards. APIs: tools/list. Proof: Denied and scoped cases. Stays disabled: discovery over /mcp.

### Test MCP Dashboard Listing
*Reference: NXM-156*
- **Objective:** List own dashboards.
- **Why it matters:** Choosing a dashboard.
- **Current state:** Chat bridge only.
- **Scope:** Schema, limit and scope tests.
- **Out of scope:** Turning on egress; registering new tools.
- **Dependencies:** “Test MCP Dashboard Discovery” (NXM-155)
- **Files involved:** poc src/{tools,egress-policy,authz,consent,content,audit}.mjs; test/mcp.test.mjs
- **Implementation approach:** Test against the real server with fakes; fix only proven defects.
- **Tests:** Size and isolation cases.
- **Acceptance criteria:** Own items only.
- **Security considerations:** Assume a hostile client and model; fail closed; no content in logs.
- **Expected deliverables:** Tests and short note.
- **Estimated complexity:** Small
- **Approval required:** Yes, go-ahead for this task.
- **MCP detail:** Capability: List own dashboards. Owner: backend. Reuse: list_dashboards. APIs: bridge; GET /api/dashboards. Proof: Size and isolation cases. Stays disabled: /mcp listing.

### Test MCP Dashboard Retrieval
*Reference: NXM-157*
- **Objective:** Read one definition.
- **Why it matters:** Explain and edit.
- **Current state:** get_dashboard is tier T4, cannot be consented.
- **Scope:** Projection and denial tests.
- **Out of scope:** Turning on egress; registering new tools.
- **Dependencies:** “Test MCP Dashboard Listing” (NXM-156)
- **Files involved:** poc src/{tools,egress-policy,authz,consent,content,audit}.mjs; test/mcp.test.mjs
- **Implementation approach:** Test against the real server with fakes; fix only proven defects.
- **Tests:** Foreign ID and oversized cases.
- **Acceptance criteria:** Foreign ID is not_found.
- **Security considerations:** Assume a hostile client and model; fail closed; no content in logs.
- **Expected deliverables:** Tests and short note.
- **Estimated complexity:** Small
- **Approval required:** Yes, go-ahead for this task.
- **MCP detail:** Capability: Read one definition. Owner: backend. Reuse: get_dashboard. APIs: bridge. Proof: Foreign ID and oversized cases. Stays disabled: /mcp retrieval and source data.

### Test Dashboard Creation With Synthetic Data
*Reference: NXM-158*
- **Objective:** Validate create logic.
- **Why it matters:** Later natural-language creation.
- **Current state:** create_dashboard is tier never and unregistered.
- **Scope:** In-process tests only.
- **Out of scope:** Turning on egress; registering new tools.
- **Dependencies:** “Test MCP Dashboard Retrieval” (NXM-157)
- **Files involved:** poc src/{tools,egress-policy,authz,consent,content,audit}.mjs; test/mcp.test.mjs
- **Implementation approach:** Test against the real server with fakes; fix only proven defects.
- **Tests:** Valid, invalid and over-limit NDS.
- **Acceptance criteria:** Only valid NDS stored; unreachable externally.
- **Security considerations:** Assume a hostile client and model; fail closed; no content in logs.
- **Expected deliverables:** Tests and short note.
- **Estimated complexity:** Medium
- **Approval required:** Yes, go-ahead for this task.
- **MCP detail:** Capability: Validate create logic. Owner: backend. Reuse: create_dashboard, checkDashboard. APIs: none public. Proof: Valid, invalid and over-limit NDS. Stays disabled: the tool on /mcp and bridge.

### Test Dashboard Updates With Synthetic Data
*Reference: NXM-159*
- **Objective:** Validate update and revision conflict.
- **Why it matters:** Safe edits.
- **Current state:** update_dashboard unregistered.
- **Scope:** In-process tests.
- **Out of scope:** Turning on egress; registering new tools.
- **Dependencies:** “Test Dashboard Creation With Synthetic Data” (NXM-158)
- **Files involved:** poc src/{tools,egress-policy,authz,consent,content,audit}.mjs; test/mcp.test.mjs
- **Implementation approach:** Test against the real server with fakes; fix only proven defects.
- **Tests:** Stale revision and foreign owner.
- **Acceptance criteria:** No lost updates.
- **Security considerations:** Assume a hostile client and model; fail closed; no content in logs.
- **Expected deliverables:** Tests and short note.
- **Estimated complexity:** Medium
- **Approval required:** Yes, go-ahead for this task.
- **MCP detail:** Capability: Validate update and revision conflict. Owner: backend. Reuse: update_dashboard. APIs: none public. Proof: Stale revision and foreign owner. Stays disabled: the tool on /mcp and bridge.

### Test Denial of Unsupported MCP Tools
*Reference: NXM-160*
- **Objective:** Refuse unknown and gated calls.
- **Why it matters:** Least privilege.
- **Current state:** Partial tests.
- **Scope:** Cover every defined tool.
- **Out of scope:** Turning on egress; registering new tools.
- **Dependencies:** “Create the Supported MCP Tool Registry” (NXM-153)
- **Files involved:** poc src/{tools,egress-policy,authz,consent,content,audit}.mjs; test/mcp.test.mjs
- **Implementation approach:** Test against the real server with fakes; fix only proven defects.
- **Tests:** Table test over all tools.
- **Acceptance criteria:** Each denial has no side effect.
- **Security considerations:** Assume a hostile client and model; fail closed; no content in logs.
- **Expected deliverables:** Tests and short note.
- **Estimated complexity:** Small
- **Approval required:** Yes, go-ahead for this task.
- **MCP detail:** Capability: Refuse unknown and gated calls. Owner: backend. Reuse: mcpGuard. APIs: tools/call. Proof: Table test over all tools. Stays disabled: all but nexus_status and destination_list.

### Test Malformed MCP Requests
*Reference: NXM-161*
- **Objective:** Survive bad JSON-RPC and arguments.
- **Why it matters:** Robustness.
- **Current state:** 128 KiB body limit.
- **Scope:** Fuzz-style cases.
- **Out of scope:** Turning on egress; registering new tools.
- **Dependencies:** “Test Denial of Unsupported MCP Tools” (NXM-160)
- **Files involved:** poc src/{tools,egress-policy,authz,consent,content,audit}.mjs; test/mcp.test.mjs
- **Implementation approach:** Test against the real server with fakes; fix only proven defects.
- **Tests:** Bad types, huge, deep, wrong method.
- **Acceptance criteria:** No crash and no leak.
- **Security considerations:** Assume a hostile client and model; fail closed; no content in logs.
- **Expected deliverables:** Tests and short note.
- **Estimated complexity:** Small
- **Approval required:** Yes, go-ahead for this task.
- **MCP detail:** Capability: Survive bad JSON-RPC and arguments. Owner: backend. Reuse: zod schemas. APIs: /mcp. Proof: Bad types, huge, deep, wrong method. Stays disabled: verbose errors.

### Test MCP Permission Failures
*Reference: NXM-162*
- **Objective:** Block viewers, missing scopes, revoked clients.
- **Why it matters:** Role enforcement.
- **Current state:** allowed() check.
- **Scope:** Role and scope matrix.
- **Out of scope:** Turning on egress; registering new tools.
- **Dependencies:** “Test MCP Identity and Tenant Isolation” (NXM-154),“Make Store Permission Defaults Fail Closed” (NXM-016)
- **Files involved:** poc src/{tools,egress-policy,authz,consent,content,audit}.mjs; test/mcp.test.mjs
- **Implementation approach:** Test against the real server with fakes; fix only proven defects.
- **Tests:** Viewer, no scope, revoked.
- **Acceptance criteria:** All denied and audited.
- **Security considerations:** Assume a hostile client and model; fail closed; no content in logs.
- **Expected deliverables:** Tests and short note.
- **Estimated complexity:** Small
- **Approval required:** Yes, go-ahead for this task.
- **MCP detail:** Capability: Block viewers, missing scopes, revoked clients. Owner: backend. Reuse: authz.mjs. APIs: tools/call. Proof: Viewer, no scope, revoked. Stays disabled: default editor access.

### Test MCP Consent Requirements
*Reference: NXM-163*
- **Objective:** No result without grant and switches.
- **Why it matters:** The egress gate.
- **Current state:** consent.mjs and switches.
- **Scope:** T0/T1, expiry and restart matrix.
- **Out of scope:** Turning on egress; registering new tools.
- **Dependencies:** “Correct the MCP Consent Disclosure” (NXM-005),“Bind Consent to the Provider That Actually Sends” (NXM-011),“Make Egress Switch Changes Safe Under Concurrency” (NXM-012)
- **Files involved:** poc src/{tools,egress-policy,authz,consent,content,audit}.mjs; test/mcp.test.mjs
- **Implementation approach:** Test against the real server with fakes; fix only proven defects.
- **Tests:** Temporary switch directory tests.
- **Acceptance criteria:** No grant, no data.
- **Security considerations:** Assume a hostile client and model; fail closed; no content in logs.
- **Expected deliverables:** Tests and short note.
- **Estimated complexity:** Medium
- **Approval required:** Yes, go-ahead for this task.
- **MCP detail:** Capability: No result without grant and switches. Owner: backend. Reuse: consent.mjs. APIs: /api/consent. Proof: Temporary switch directory tests. Stays disabled: T2 and above.

### Test Revocation During an MCP Operation
*Reference: NXM-164*
- **Objective:** Revoke stops in-flight results.
- **Why it matters:** A trustworthy off switch.
- **Current state:** Partly covered.
- **Scope:** Race tests at each await.
- **Out of scope:** Turning on egress; registering new tools.
- **Dependencies:** “Block Cancelled or Revoked Navigation Commands” (NXM-009),“Revalidate Organization Membership During AI Turns” (NXM-010),“Test MCP Consent Requirements” (NXM-163)
- **Files involved:** poc src/{tools,egress-policy,authz,consent,content,audit}.mjs; test/mcp.test.mjs
- **Implementation approach:** Test against the real server with fakes; fix only proven defects.
- **Tests:** Deterministic interleavings.
- **Acceptance criteria:** Nothing released after revoke.
- **Security considerations:** Assume a hostile client and model; fail closed; no content in logs.
- **Expected deliverables:** Tests and short note.
- **Estimated complexity:** Medium
- **Approval required:** Yes, go-ahead for this task.
- **MCP detail:** Capability: Revoke stops in-flight results. Owner: backend. Reuse: consent guard. APIs: /api/consent/revoke. Proof: Deterministic interleavings. Stays disabled: delivery after revoke.

### Test MCP Disconnect and Reconnect
*Reference: NXM-165*
- **Objective:** Old grants never revive.
- **Why it matters:** Session safety.
- **Current state:** connectionEpoch exists.
- **Scope:** Epoch tests.
- **Out of scope:** Turning on egress; registering new tools.
- **Dependencies:** “Test Revocation During an MCP Operation” (NXM-164),“Prevent Lost Revocations in the Data Store” (NXM-015)
- **Files involved:** poc src/{tools,egress-policy,authz,consent,content,audit}.mjs; test/mcp.test.mjs
- **Implementation approach:** Test against the real server with fakes; fix only proven defects.
- **Tests:** Disconnect, reconnect, restart.
- **Acceptance criteria:** A new grant is always required.
- **Security considerations:** Assume a hostile client and model; fail closed; no content in logs.
- **Expected deliverables:** Tests and short note.
- **Estimated complexity:** Small
- **Approval required:** Yes, go-ahead for this task.
- **MCP detail:** Capability: Old grants never revive. Owner: backend. Reuse: store.mjs. APIs: admin disconnect. Proof: Disconnect, reconnect, restart. Stays disabled: persisted grants.

### Prevent Duplicate Actions on MCP Retries
*Reference: NXM-166*
- **Objective:** Retries cause no double action.
- **Why it matters:** Mobile networks retry.
- **Current state:** No idempotency keys.
- **Scope:** Design and test keys.
- **Out of scope:** Turning on egress; registering new tools.
- **Dependencies:** “Test Dashboard Updates With Synthetic Data” (NXM-159),“Block Cancelled or Revoked Navigation Commands” (NXM-009)
- **Files involved:** poc src/{tools,egress-policy,authz,consent,content,audit}.mjs; test/mcp.test.mjs
- **Implementation approach:** Test against the real server with fakes; fix only proven defects.
- **Tests:** Replay the same request.
- **Acceptance criteria:** One effect per key.
- **Security considerations:** Assume a hostile client and model; fail closed; no content in logs.
- **Expected deliverables:** Tests and short note.
- **Estimated complexity:** Medium
- **Approval required:** Yes, go-ahead for this task.
- **MCP detail:** Capability: Retries cause no double action. Owner: backend. Reuse: sessions.mjs. APIs: tools/call. Proof: Replay the same request. Stays disabled: write retry without a key.

### Standardize Safe MCP Error Reporting
*Reference: NXM-167*
- **Objective:** Stable, safe error codes.
- **Why it matters:** Usable failure screens.
- **Current state:** Mixed reasons.
- **Scope:** Error catalogue.
- **Out of scope:** Turning on egress; registering new tools.
- **Dependencies:** “Test Malformed MCP Requests” (NXM-161)
- **Files involved:** poc src/{tools,egress-policy,authz,consent,content,audit}.mjs; test/mcp.test.mjs
- **Implementation approach:** Test against the real server with fakes; fix only proven defects.
- **Tests:** Error snapshots.
- **Acceptance criteria:** Every code documented.
- **Security considerations:** Assume a hostile client and model; fail closed; no content in logs.
- **Expected deliverables:** Tests and short note.
- **Estimated complexity:** Small
- **Approval required:** Yes, go-ahead for this task.
- **MCP detail:** Capability: Stable, safe error codes. Owner: backend. Reuse: tools.mjs. APIs: /mcp. Proof: Error snapshots. Stays disabled: internal detail.

### Verify MCP Audit Records
*Reference: NXM-168*
- **Objective:** Record every allow and deny.
- **Why it matters:** Accountability.
- **Current state:** Tool calls only in console.
- **Scope:** Verify “Audit Tool Calls and Make Audit Records Durable” (NXM-021) across MCP.
- **Out of scope:** Turning on egress; registering new tools.
- **Dependencies:** “Audit Tool Calls and Make Audit Records Durable” (NXM-021),“Test MCP Permission Failures” (NXM-162)
- **Files involved:** poc src/{tools,egress-policy,authz,consent,content,audit}.mjs; test/mcp.test.mjs
- **Implementation approach:** Test against the real server with fakes; fix only proven defects.
- **Tests:** One record per call without content.
- **Acceptance criteria:** Complete and clean.
- **Security considerations:** Assume a hostile client and model; fail closed; no content in logs.
- **Expected deliverables:** Tests and short note.
- **Estimated complexity:** Small
- **Approval required:** Yes, go-ahead for this task.
- **MCP detail:** Capability: Record every allow and deny. Owner: backend. Reuse: audit.mjs. APIs: none public. Proof: One record per call without content. Stays disabled: content logging.

### Connect the Mobile Assistant to Backend Tools
*Reference: NXM-169*
- **Objective:** Assistant reaches tools only through the backend.
- **Why it matters:** The product feature.
- **Current state:** DisabledAssistant only.
- **Scope:** Contract with fake provider.
- **Out of scope:** Turning on egress; registering new tools.
- **Dependencies:** “Define MCP Client and Server Responsibilities” (NXM-151),“Store Conversation State on the Server” (NXM-181),“Build a Deterministic Fake AI Provider” (NXM-183)
- **Files involved:** poc src/{tools,egress-policy,authz,consent,content,audit}.mjs; test/mcp.test.mjs
- **Implementation approach:** Test against the real server with fakes; fix only proven defects.
- **Tests:** End to end with fake.
- **Acceptance criteria:** Fake round trip works.
- **Security considerations:** Assume a hostile client and model; fail closed; no content in logs.
- **Expected deliverables:** Tests and short note.
- **Estimated complexity:** Medium
- **Approval required:** Yes, go-ahead for this task.
- **MCP detail:** Capability: Assistant reaches tools only through the backend. Owner: backend and mobile. Reuse: bridge.mjs. APIs: mobile assistant API. Proof: End to end with fake. Stays disabled: MCP tokens on the phone and real provider.

### Obtain an Independent MCP Security Review
*Reference: NXM-170*
- **Objective:** Review the whole MCP surface.
- **Why it matters:** Required before any external client.
- **Current state:** Not done.
- **Scope:** Read-only review.
- **Out of scope:** Turning on egress; registering new tools.
- **Dependencies:** every task from “Map the Existing MCP Architecture” (NXM-150) through “Connect the Mobile Assistant to Backend Tools” (NXM-169),“Obtain an Independent Review of the Security Fixes” (NXM-025)
- **Files involved:** poc src/{tools,egress-policy,authz,consent,content,audit}.mjs; test/mcp.test.mjs
- **Implementation approach:** Test against the real server with fakes; fix only proven defects.
- **Tests:** Offline probes.
- **Acceptance criteria:** No open High or Medium.
- **Security considerations:** Assume a hostile client and model; fail closed; no content in logs.
- **Expected deliverables:** Tests and short note.
- **Estimated complexity:** Medium
- **Approval required:** Yes, go-ahead for this task.
- **MCP detail:** Capability: Review the whole MCP surface. Owner: independent reviewer. Reuse: all MCP tests. APIs: all of the above. Proof: Offline probes. Stays disabled: everything until passed.


## Milestone 7: Claude assistant
A deterministic fake provider until gate G1. The model proposes, a person approves, the server executes.

### Build the Assistant Conversation Screen
*Reference: NXM-180*
- **Objective:** Messages, streaming, cancel.
- **Why it matters:** Natural-language entry.
- **Current state:** Disabled placeholder screen.
- **Scope:** UI against a fake gateway.
- **Out of scope:** Real provider before gate G1; model self-approval ever.
- **Dependencies:** “Complete the Design System and Theming” (NXM-034)
- **Files involved:** mob features\assistant\
- **Implementation approach:** Extend AssistantGateway.
- **Tests:** Widget tests.
- **Acceptance criteria:** Streams and cancels.
- **Security considerations:** Label fake replies.
- **Expected deliverables:** UI.
- **Estimated complexity:** Medium
- **Approval required:** Yes, go-ahead for this task.

### Store Conversation State on the Server
*Reference: NXM-181*
- **Objective:** Server-held history for mobile.
- **Why it matters:** Continuity.
- **Current state:** /api/conversations for browser.
- **Scope:** Mobile-authorised routes.
- **Out of scope:** History stored on phone.
- **Dependencies:** “Implement Secure Mobile Authentication” (NXM-101),“Build the Assistant Conversation Screen” (NXM-180),“Stop Resending Stopped Messages and Storing Held Secrets” (NXM-008)
- **Files involved:** poc app.mjs; mob
- **Implementation approach:** Reuse existing.
- **Tests:** Isolation and resume.
- **Acceptance criteria:** Reload restores.
- **Security considerations:** Same screening as web.
- **Expected deliverables:** API.
- **Estimated complexity:** Medium
- **Approval required:** Yes, go-ahead for this task.

### Attach Dashboard Context to Assistant Requests
*Reference: NXM-182*
- **Objective:** Attach the chosen dashboard with minimal fields.
- **Why it matters:** Relevant answers.
- **Current state:** Selection chips only.
- **Scope:** Server builds context by consent tier.
- **Out of scope:** Sending rows.
- **Dependencies:** “Store Conversation State on the Server” (NXM-181),“Test MCP Dashboard Retrieval” (NXM-157)
- **Files involved:** poc; mob
- **Implementation approach:** Server side only.
- **Tests:** Payload allowlist test.
- **Acceptance criteria:** Exact fields disclosed.
- **Security considerations:** Higher tiers need new consent.
- **Expected deliverables:** API.
- **Estimated complexity:** Medium
- **Approval required:** Yes, go-ahead for this task.

### Build a Deterministic Fake AI Provider
*Reference: NXM-183*
- **Objective:** Deterministic natural-language scenarios.
- **Why it matters:** Test without egress.
- **Current state:** Fakes exist in poc tests.
- **Scope:** Scenario set and mobile fake.
- **Out of scope:** Real model.
- **Dependencies:** “Record the Backend Security Test Baseline” (NXM-004)
- **Files involved:** poc and mob test fakes
- **Implementation approach:** Scripted intents.
- **Tests:** Scenario suite.
- **Acceptance criteria:** Repeatable.
- **Security considerations:** Cannot be enabled in production.
- **Expected deliverables:** Harness.
- **Estimated complexity:** Medium
- **Approval required:** Yes, go-ahead for this task.

### Route Natural-Language Requests to Allowed Tools
*Reference: NXM-184*
- **Objective:** Map requests to allowed tools.
- **Why it matters:** Controlled capability.
- **Current state:** bridge.mjs.
- **Scope:** Routing by user, tier, surface.
- **Out of scope:** New tools.
- **Dependencies:** “Build a Deterministic Fake AI Provider” (NXM-183),“Create the Supported MCP Tool Registry” (NXM-153)
- **Files involved:** poc bridge.mjs
- **Implementation approach:** Allowlist.
- **Tests:** Hidden tool cannot be called.
- **Acceptance criteria:** Matches registry.
- **Security considerations:** Prompt injection from data.
- **Expected deliverables:** Code and tests.
- **Estimated complexity:** Medium
- **Approval required:** Yes, go-ahead for this task.

### Enforce Permissions on Every Assistant Tool Call
*Reference: NXM-185*
- **Objective:** Enforce each call server side.
- **Why it matters:** The model is untrusted.
- **Current state:** authz exists.
- **Scope:** Recheck at execution.
- **Out of scope:** Real provider before gate G1; model self-approval ever.
- **Dependencies:** “Route Natural-Language Requests to Allowed Tools” (NXM-184),“Revalidate Organization Membership During AI Turns” (NXM-010)
- **Files involved:** poc bridge.mjs, authz.mjs
- **Implementation approach:** Single choke point.
- **Tests:** Forged tool calls.
- **Acceptance criteria:** All denial paths covered.
- **Security considerations:** Identity never from model arguments.
- **Expected deliverables:** Code.
- **Estimated complexity:** Small
- **Approval required:** Yes, go-ahead for this task.

### Manage AI Sharing Consent on Mobile
*Reference: NXM-186*
- **Objective:** Show and change sharing on the phone.
- **Why it matters:** Informed user.
- **Current state:** Web panel only.
- **Scope:** Mobile disclosure and revoke.
- **Out of scope:** Turning switches on.
- **Dependencies:** “Correct the MCP Consent Disclosure” (NXM-005),“Require Fresh Sign-In for Grants and Design MCP Write Approval” (NXM-022),“Store Conversation State on the Server” (NXM-181)
- **Files involved:** mob assistant; poc consent
- **Implementation approach:** Server-reported state only.
- **Tests:** Revoke and stale tests.
- **Acceptance criteria:** Matches server.
- **Security considerations:** Fresh authentication.
- **Expected deliverables:** UI.
- **Estimated complexity:** Medium
- **Approval required:** Yes, go-ahead for this task.

### Recover From Assistant Failures
*Reference: NXM-187*
- **Objective:** Timeouts, offline, retry, partial streams.
- **Why it matters:** Reliability.
- **Current state:** None on mobile.
- **Scope:** Retry rules.
- **Out of scope:** Real provider before gate G1; model self-approval ever.
- **Dependencies:** “Store Conversation State on the Server” (NXM-181)
- **Files involved:** mob
- **Implementation approach:** Never auto-retry writes.
- **Tests:** Network fault fakes.
- **Acceptance criteria:** Clear recovery path.
- **Security considerations:** Duplicate actions.
- **Expected deliverables:** Code.
- **Estimated complexity:** Small
- **Approval required:** Yes, go-ahead for this task.

### Save Assistant Changes as Drafts
*Reference: NXM-188*
- **Objective:** Changes are saved as drafts first.
- **Why it matters:** Nothing changes silently.
- **Current state:** No drafts or write path.
- **Scope:** Draft model and validated API.
- **Out of scope:** Applying drafts.
- **Dependencies:** “Move Backend Storage to a Persistent Database” (NXM-103),“Serve Dashboard Definitions for Mobile Display” (NXM-108),“Verify Dashboard Validation Against the Original Contract” (NXM-052)
- **Files involved:** poc drafts (new)
- **Implementation approach:** NDS validation on save.
- **Tests:** Invalid and foreign drafts.
- **Acceptance criteria:** Live dashboard untouched.
- **Security considerations:** Gate G4.
- **Expected deliverables:** API.
- **Estimated complexity:** Medium
- **Approval required:** Yes, go-ahead for this task.

### Preview Dashboard Changes Before Approval
*Reference: NXM-189*
- **Objective:** Show draft against current.
- **Why it matters:** Informed approval.
- **Current state:** None.
- **Scope:** Preview and change list.
- **Out of scope:** Editing UI.
- **Dependencies:** “Save Assistant Changes as Drafts” (NXM-188)
- **Files involved:** mob assistant, viewer
- **Implementation approach:** Reuse renderer.
- **Tests:** Added, removed, changed.
- **Acceptance criteria:** Preview equals applied result.
- **Security considerations:** Highlight data source changes.
- **Expected deliverables:** UI.
- **Estimated complexity:** Medium
- **Approval required:** Yes, go-ahead for this task.

### Require Human Confirmation to Apply Changes
*Reference: NXM-190*
- **Objective:** Apply only the exact draft a person confirmed.
- **Why it matters:** Core rule.
- **Current state:** Approval exists for chat navigation only.
- **Scope:** Token bound to draft hash and user.
- **Out of scope:** Auto-apply.
- **Dependencies:** “Preview Dashboard Changes Before Approval” (NXM-189),“Enforce Permissions on Every Assistant Tool Call” (NXM-185),“Require Fresh Sign-In for Grants and Design MCP Write Approval” (NXM-022)
- **Files involved:** poc; mob
- **Implementation approach:** Endpoint unreachable by tools.
- **Tests:** Model attempt, replay, changed draft.
- **Acceptance criteria:** No write without a person.
- **Security considerations:** Gate G4.
- **Expected deliverables:** API and UI.
- **Estimated complexity:** Medium
- **Approval required:** Yes, go-ahead for this task.

### Render Assistant Results Safely
*Reference: NXM-191*
- **Objective:** Metrics and charts in replies.
- **Why it matters:** Readable answers.
- **Current state:** None.
- **Scope:** Render validated NDS widgets only.
- **Out of scope:** HTML from the model.
- **Dependencies:** “Build the Assistant Conversation Screen” (NXM-180),“Document the Dashboard Rendering Architecture” (NXM-055)
- **Files involved:** mob
- **Implementation approach:** Reuse registry.
- **Tests:** Malformed output.
- **Acceptance criteria:** Unsafe content inert.
- **Security considerations:** Nothing auto-opens.
- **Expected deliverables:** UI.
- **Estimated complexity:** Medium
- **Approval required:** Yes, go-ahead for this task.

### Activate a Real AI Provider Under Control
*Reference: NXM-192*
- **Objective:** Controlled first real use.
- **Why it matters:** Delivers the assistant.
- **Current state:** No activation step exists.
- **Scope:** Procedure, budget, kill switch, one synthetic test.
- **Out of scope:** General availability.
- **Dependencies:** “Obtain an Independent Review of the Security Fixes” (NXM-025),“Obtain an Independent MCP Security Review” (NXM-170),“Manage AI Sharing Consent on Mobile” (NXM-186),“Require Human Confirmation to Apply Changes” (NXM-190),“Record AI Provider Retention and Training Terms” (NXM-024)
- **Files involved:** poc server.mjs, providers
- **Implementation approach:** Explicit flag, off by default.
- **Tests:** Offline rehearsal, then one approved call.
- **Acceptance criteria:** Call audited and switch-off verified.
- **Security considerations:** Gate G1; real egress and cost.
- **Expected deliverables:** Runbook.
- **Estimated complexity:** Medium
- **Approval required:** Yes, go-ahead for this task; also explicit approval for the API key, spend and the request.


## Milestone 8: Cloud and data integrations
Provider neutral. A connector counts as working only after testing against a real supported environment.

### Define the Data Connector Interface
*Reference: NXM-200*
- **Objective:** One contract for all sources.
- **Why it matters:** No single-cloud tie.
- **Current state:** orig connectors and registry; poc synthetic sources.
- **Scope:** Interface and fake connector.
- **Out of scope:** Real providers.
- **Dependencies:** “Select and Document the Backend Architecture” (NXM-003)
- **Files involved:** poc connectors\ (new); orig read
- **Implementation approach:** Port ideas from orig.
- **Tests:** Contract test kit.
- **Acceptance criteria:** Synthetic source moves behind it.
- **Security considerations:** No raw queries from clients.
- **Expected deliverables:** Interface and kit.
- **Estimated complexity:** Medium
- **Approval required:** Yes, go-ahead for this task; also explicit approval for copying orig code.

### Declare Connector Capabilities
*Reference: NXM-201*
- **Objective:** Each connector declares support.
- **Why it matters:** Honest UI.
- **Current state:** Mobile capabilities placeholder.
- **Scope:** Capability schema.
- **Out of scope:** Real credentials or external requests without approval.
- **Dependencies:** “Define the Data Connector Interface” (NXM-200)
- **Files involved:** poc; mob integration.dart
- **Implementation approach:** Server declared.
- **Tests:** Unsupported feature hidden.
- **Acceptance criteria:** UI follows server.
- **Security considerations:** No false claims.
- **Expected deliverables:** Schema.
- **Estimated complexity:** Small
- **Approval required:** Yes, go-ahead for this task.

### Design Server-Side Source Authentication
*Reference: NXM-202*
- **Objective:** Server-side OAuth and key flows.
- **Why it matters:** Phone never holds source credentials.
- **Current state:** None.
- **Scope:** Design.
- **Out of scope:** Implementation.
- **Dependencies:** “Define the Data Connector Interface” (NXM-200),“Implement Secure Mobile Authentication” (NXM-101)
- **Files involved:** doc
- **Implementation approach:** State, PKCE, redirect allowlist.
- **Tests:** Review.
- **Acceptance criteria:** Approved.
- **Security considerations:** Redirect attacks and CSRF.
- **Expected deliverables:** ADR.
- **Estimated complexity:** Medium
- **Approval required:** Yes, go-ahead for this task.

### Protect Stored Source Credentials
*Reference: NXM-203*
- **Objective:** Encrypted, tenant-bound, revocable storage.
- **Why it matters:** Highest-value secrets.
- **Current state:** DPAPI for one key.
- **Scope:** Vault abstraction.
- **Out of scope:** Real keys.
- **Dependencies:** “Design Server-Side Source Authentication” (NXM-202),“Move Backend Storage to a Persistent Database” (NXM-103)
- **Files involved:** poc vault (new)
- **Implementation approach:** Envelope encryption; write-only API.
- **Tests:** No plaintext on disk or logs.
- **Acceptance criteria:** Rotate and delete work.
- **Security considerations:** Gate G3.
- **Expected deliverables:** Module.
- **Estimated complexity:** Large
- **Approval required:** Yes, go-ahead for this task; also explicit approval for key management choice.

### Protect Outbound Connections Against SSRF
*Reference: NXM-204*
- **Objective:** Safe outbound requests.
- **Why it matters:** User URLs can reach internal hosts.
- **Current state:** orig guardedGet is solid; poc URL check does not protect server fetching.
- **Scope:** Adopt the guard.
- **Out of scope:** Real credentials or external requests without approval.
- **Dependencies:** “Define the Data Connector Interface” (NXM-200)
- **Files involved:** orig services\agent\src\core\net.ts (read); poc
- **Implementation approach:** Resolve and pin; no redirects.
- **Tests:** Private, metadata and rebinding cases.
- **Acceptance criteria:** All blocked.
- **Security considerations:** Every connector uses it.
- **Expected deliverables:** Module and tests.
- **Estimated complexity:** Medium
- **Approval required:** Yes, go-ahead for this task; also explicit approval for copying orig code.

### Test Source Connections Safely
*Reference: NXM-205*
- **Objective:** Test a connection safely.
- **Why it matters:** Setup feedback.
- **Current state:** None.
- **Scope:** Bounded test operation.
- **Out of scope:** Real credentials or external requests without approval.
- **Dependencies:** “Protect Stored Source Credentials” (NXM-203),“Protect Outbound Connections Against SSRF” (NXM-204)
- **Files involved:** poc
- **Implementation approach:** Sanitised errors.
- **Tests:** Fake failures.
- **Acceptance criteria:** Clear result, no secret.
- **Security considerations:** Port scanning: rate limit.
- **Expected deliverables:** API.
- **Estimated complexity:** Small
- **Approval required:** Yes, go-ahead for this task.

### Query Data Through Connectors
*Reference: NXM-206*
- **Objective:** Run NDS queries against connectors.
- **Why it matters:** Real numbers.
- **Current state:** In-memory engine.
- **Scope:** Pushdown or fetch and compute with caps.
- **Out of scope:** Joins.
- **Dependencies:** “Define the Data Connector Interface” (NXM-200),“Serve Dashboard Data With Timestamps” (NXM-109)
- **Files involved:** poc data.mjs
- **Implementation approach:** Parameterised only.
- **Tests:** Injection and caps.
- **Acceptance criteria:** Matches synthetic reference.
- **Security considerations:** Injection and cost.
- **Expected deliverables:** Adapter layer.
- **Estimated complexity:** Large
- **Approval required:** Yes, go-ahead for this task.

### Schedule and Cache Data Refresh
*Reference: NXM-207*
- **Objective:** Scheduled and manual refresh with cache.
- **Why it matters:** Freshness at cost.
- **Current state:** None.
- **Scope:** Scheduler, 30 to 86400 s intervals.
- **Out of scope:** Streaming.
- **Dependencies:** “Query Data Through Connectors” (NXM-206),“Add Data Refresh Requests” (NXM-115)
- **Files involved:** poc jobs
- **Implementation approach:** Backoff and single flight.
- **Tests:** Clock and failure.
- **Acceptance criteria:** No overlapping runs.
- **Security considerations:** Cache per tenant.
- **Expected deliverables:** Scheduler.
- **Estimated complexity:** Medium
- **Approval required:** Yes, go-ahead for this task.

### Report Source Errors and Health
*Reference: NXM-208*
- **Objective:** Uniform errors and status.
- **Why it matters:** Trust.
- **Current state:** None.
- **Scope:** Taxonomy and status.
- **Out of scope:** Alerts.
- **Dependencies:** “Query Data Through Connectors” (NXM-206)
- **Files involved:** poc
- **Implementation approach:** Safe codes.
- **Tests:** Each class.
- **Acceptance criteria:** Status accurate.
- **Security considerations:** No provider message passthrough.
- **Expected deliverables:** Code.
- **Estimated complexity:** Small
- **Approval required:** Yes, go-ahead for this task.

### Test Tenant Isolation Across Connectors
*Reference: NXM-209*
- **Objective:** Every connector proven isolated.
- **Why it matters:** Core safety.
- **Current state:** Owner scoping only.
- **Scope:** Shared test kit.
- **Out of scope:** Real credentials or external requests without approval.
- **Dependencies:** “Define the Data Connector Interface” (NXM-200),“Protect Stored Source Credentials” (NXM-203)
- **Files involved:** poc test
- **Implementation approach:** Two tenants per case.
- **Tests:** Cross-tenant matrix.
- **Acceptance criteria:** No leakage.
- **Security considerations:** Cache keys.
- **Expected deliverables:** Kit.
- **Estimated complexity:** Medium
- **Approval required:** Yes, go-ahead for this task.

### Build the First Real Data Connector
*Reference: NXM-210*
- **Objective:** One source chosen by you, with its suite.
- **Why it matters:** Proves the model.
- **Current state:** No real connector.
- **Scope:** Read-only connector.
- **Out of scope:** Writes to the source.
- **Dependencies:** every task from “Protect Stored Source Credentials” (NXM-203) through “Test Tenant Isolation Across Connectors” (NXM-209)
- **Files involved:** poc connectors\ (provider)
- **Implementation approach:** Sandbox account.
- **Tests:** Fake suite, then approved live tests.
- **Acceptance criteria:** Verified live; version recorded.
- **Security considerations:** Least-privilege credential.
- **Expected deliverables:** Connector and evidence.
- **Estimated complexity:** Large
- **Approval required:** Yes, go-ahead for this task; also explicit approval for provider, credentials and external calls.

### Add Further Data Connectors One at a Time
*Reference: NXM-211*
- **Objective:** One task per provider (211a, 211b).
- **Why it matters:** Multiple clouds.
- **Current state:** None.
- **Scope:** Same shape as “Build the First Real Data Connector” (NXM-210).
- **Out of scope:** Bulk additions.
- **Dependencies:** “Build the First Real Data Connector” (NXM-210)
- **Files involved:** poc connectors\
- **Implementation approach:** Reuse the kit.
- **Tests:** Kit plus live.
- **Acceptance criteria:** Verified live.
- **Security considerations:** As “Build the First Real Data Connector” (NXM-210).
- **Expected deliverables:** Connector.
- **Estimated complexity:** Large
- **Approval required:** Yes, go-ahead for this task; also explicit approval for each provider separately.


## Milestone 9: Events, monitoring and notifications

### Define the Backend Event Model
*Reference: NXM-220*
- **Objective:** Types, severity, subject.
- **Why it matters:** Shared vocabulary.
- **Current state:** Demo events only.
- **Scope:** Schema.
- **Out of scope:** Delivery.
- **Dependencies:** “Specify the Mobile API Contract and Versioning” (NXM-100)
- **Files involved:** poc events\ (new)
- **Implementation approach:** IDs and kinds, no values.
- **Tests:** Schema tests.
- **Acceptance criteria:** Approved.
- **Security considerations:** Minimal content.
- **Expected deliverables:** Model.
- **Estimated complexity:** Small
- **Approval required:** Yes, go-ahead for this task.

### Store Events Securely
*Reference: NXM-221*
- **Objective:** Tenant-scoped store with retention.
- **Why it matters:** History.
- **Current state:** None.
- **Scope:** Table and retention.
- **Out of scope:** Data values in push payloads.
- **Dependencies:** “Define the Backend Event Model” (NXM-220),“Move Backend Storage to a Persistent Database” (NXM-103)
- **Files involved:** poc
- **Implementation approach:** Append only.
- **Tests:** Isolation and expiry.
- **Acceptance criteria:** Persisted.
- **Security considerations:** Retention limits.
- **Expected deliverables:** Store.
- **Estimated complexity:** Medium
- **Approval required:** Yes, go-ahead for this task.

### Generate Events From System Operations
*Reference: NXM-222*
- **Objective:** Emit from system operations.
- **Why it matters:** A real feed.
- **Current state:** None.
- **Scope:** Emit points and dedupe key.
- **Out of scope:** Metric rules.
- **Dependencies:** “Store Events Securely” (NXM-221)
- **Files involved:** poc
- **Implementation approach:** One emitter.
- **Tests:** Each source once.
- **Acceptance criteria:** No duplicates.
- **Security considerations:** No content in events.
- **Expected deliverables:** Code.
- **Estimated complexity:** Medium
- **Approval required:** Yes, go-ahead for this task.

### Alert on Refresh Failures and Recovery
*Reference: NXM-223*
- **Objective:** Alert on failure and recovery.
- **Why it matters:** Most important signal.
- **Current state:** None.
- **Scope:** Threshold and recovery.
- **Out of scope:** Data values in push payloads.
- **Dependencies:** “Generate Events From System Operations” (NXM-222),“Schedule and Cache Data Refresh” (NXM-207)
- **Files involved:** poc
- **Implementation approach:** State machine.
- **Tests:** Flapping.
- **Acceptance criteria:** One alert per incident.
- **Security considerations:** Sanitised cause.
- **Expected deliverables:** Rule.
- **Estimated complexity:** Small
- **Approval required:** Yes, go-ahead for this task.

### Alert on Important Metric Changes
*Reference: NXM-224*
- **Objective:** User-defined thresholds.
- **Why it matters:** BI monitoring.
- **Current state:** Alert rules unimplemented.
- **Scope:** Server rules and UI.
- **Out of scope:** AI anomaly detection.
- **Dependencies:** “Generate Events From System Operations” (NXM-222),“Serve Dashboard Data With Timestamps” (NXM-109)
- **Files involved:** poc; mob
- **Implementation approach:** Evaluate on refresh.
- **Tests:** Boundaries and hysteresis.
- **Acceptance criteria:** Fires correctly.
- **Security considerations:** Rule access equals dashboard access.
- **Expected deliverables:** Feature.
- **Estimated complexity:** Medium
- **Approval required:** Yes, go-ahead for this task.

### Register Devices for Push Notifications
*Reference: NXM-225*
- **Objective:** Register and remove device tokens.
- **Why it matters:** Delivery target.
- **Current state:** orig hub has push.register for another backend.
- **Scope:** Endpoint bound to user and org.
- **Out of scope:** Sending.
- **Dependencies:** “Implement Secure Mobile Authentication” (NXM-101),“Move Backend Storage to a Persistent Database” (NXM-103)
- **Files involved:** poc; mob
- **Implementation approach:** Remove on sign-out.
- **Tests:** Sign-out and reassignment.
- **Acceptance criteria:** No push to signed-out device.
- **Security considerations:** Token is sensitive.
- **Expected deliverables:** API.
- **Estimated complexity:** Medium
- **Approval required:** Yes, go-ahead for this task; also explicit approval for Firebase project and package.

### Let Users Choose Notification Preferences
*Reference: NXM-226*
- **Objective:** Opt in per type.
- **Why it matters:** User control.
- **Current state:** Disabled switches.
- **Scope:** Server preferences and permission prompt.
- **Out of scope:** Data values in push payloads.
- **Dependencies:** “Register Devices for Push Notifications” (NXM-225)
- **Files involved:** mob activity; poc
- **Implementation approach:** Default off.
- **Tests:** Toggle tests.
- **Acceptance criteria:** Honoured server side.
- **Security considerations:** No new data flow; keep existing checks.
- **Expected deliverables:** Feature.
- **Estimated complexity:** Small
- **Approval required:** Yes, go-ahead for this task.

### Deliver Android Push Notifications
*Reference: NXM-227*
- **Objective:** Send through FCM.
- **Why it matters:** Timely alerts.
- **Current state:** Only disabled and recording senders in orig.
- **Scope:** Sender, fake first.
- **Out of scope:** APNs.
- **Dependencies:** “Register Devices for Push Notifications” (NXM-225),“Let Users Choose Notification Preferences” (NXM-226),“Generate Events From System Operations” (NXM-222),“Keep Notification Payloads Private” (NXM-230)
- **Files involved:** poc push; mob
- **Implementation approach:** Membership recheck before send.
- **Tests:** Fake sender, then approved live test.
- **Acceptance criteria:** Arrives on test device.
- **Security considerations:** Gate G5.
- **Expected deliverables:** Sender.
- **Estimated complexity:** Medium
- **Approval required:** Yes, go-ahead for this task; also explicit approval for Firebase credentials and live send.

### Update Events While the App Is Open
*Reference: NXM-228*
- **Objective:** Live refresh while open.
- **Why it matters:** Immediacy.
- **Current state:** NDJSON streams in poc.
- **Scope:** Stream or poll.
- **Out of scope:** Background service.
- **Dependencies:** “Serve the Activity and Events Feed” (NXM-117)
- **Files involved:** mob
- **Implementation approach:** Stop in background.
- **Tests:** Lifecycle tests.
- **Acceptance criteria:** No leaks or battery drain.
- **Security considerations:** Recheck auth on stream.
- **Expected deliverables:** Code.
- **Estimated complexity:** Small
- **Approval required:** Yes, go-ahead for this task.

### Prevent Lost or Duplicate Notifications
*Reference: NXM-229*
- **Objective:** Reliable delivery without repeats.
- **Why it matters:** Quality.
- **Current state:** None.
- **Scope:** Outbox, stable IDs, dead tokens.
- **Out of scope:** Data values in push payloads.
- **Dependencies:** “Deliver Android Push Notifications” (NXM-227)
- **Files involved:** poc
- **Implementation approach:** Backoff.
- **Tests:** Failure injection.
- **Acceptance criteria:** No duplicate shown.
- **Security considerations:** Retry storms.
- **Expected deliverables:** Code.
- **Estimated complexity:** Medium
- **Approval required:** Yes, go-ahead for this task.

### Keep Notification Payloads Private
*Reference: NXM-230*
- **Objective:** Content-free wake-up; fetch after unlock.
- **Why it matters:** Lock screens and push providers see payloads.
- **Current state:** orig design is content free.
- **Scope:** Payload allowlist.
- **Out of scope:** Rich previews.
- **Dependencies:** “Define the Backend Event Model” (NXM-220)
- **Files involved:** poc; doc
- **Implementation approach:** Opaque ID only.
- **Tests:** Payload schema test.
- **Acceptance criteria:** No names or values.
- **Security considerations:** Gate G5.
- **Expected deliverables:** Spec and test.
- **Estimated complexity:** Small
- **Approval required:** Yes, go-ahead for this task.


## Milestone 10: Android widgets
Proposed design: a widget caches only a few server-computed values with their age.

### Design the Android Widget Architecture
*Reference: NXM-240*
- **Objective:** Decide data path, storage, auth.
- **Why it matters:** Widgets run outside the app.
- **Current state:** None.
- **Scope:** ADR.
- **Out of scope:** Code.
- **Dependencies:** “Implement Secure Mobile Authentication” (NXM-101),“Serve Dashboard Data With Timestamps” (NXM-109)
- **Files involved:** doc
- **Implementation approach:** Narrow endpoint and scoped credential.
- **Tests:** Review.
- **Acceptance criteria:** Approved.
- **Security considerations:** Long-lived token risk.
- **Expected deliverables:** ADR.
- **Estimated complexity:** Small
- **Approval required:** Yes, go-ahead for this task.

### Create the Native Android Widget Shell
*Reference: NXM-241*
- **Objective:** A placeholder widget.
- **Why it matters:** Home screen presence.
- **Current state:** None.
- **Scope:** Provider and layout.
- **Out of scope:** Data.
- **Dependencies:** “Design the Android Widget Architecture” (NXM-240),“Set the Android Application Identity and Build Flavours” (NXM-032)
- **Files involved:** mob android\app\src\main\kotlin, res
- **Implementation approach:** Glance or RemoteViews per ADR.
- **Tests:** Add, resize, reboot.
- **Acceptance criteria:** Placeholder renders.
- **Security considerations:** Review exported components.
- **Expected deliverables:** Widget.
- **Estimated complexity:** Medium
- **Approval required:** Yes, go-ahead for this task; also explicit approval for native dependencies.

### Show Selected Metrics in the Android Widget
*Reference: NXM-242*
- **Objective:** Show chosen KPI values.
- **Why it matters:** Useful glance.
- **Current state:** None.
- **Scope:** Server endpoint and binding.
- **Out of scope:** Charts.
- **Dependencies:** “Create the Native Android Widget Shell” (NXM-241),“Set the Widget Refresh Strategy” (NXM-243),“Secure Widget Authentication and Access” (NXM-244)
- **Files involved:** poc; mob
- **Implementation approach:** Value, label, age.
- **Tests:** Missing and revoked.
- **Acceptance criteria:** Matches app.
- **Security considerations:** Minimum data stored.
- **Expected deliverables:** Feature.
- **Estimated complexity:** Medium
- **Approval required:** Yes, go-ahead for this task.

### Set the Widget Refresh Strategy
*Reference: NXM-243*
- **Objective:** Periodic and manual refresh.
- **Why it matters:** Freshness against battery.
- **Current state:** None.
- **Scope:** WorkManager schedule.
- **Out of scope:** Exact alarms.
- **Dependencies:** “Design the Android Widget Architecture” (NXM-240)
- **Files involved:** mob android
- **Implementation approach:** Respect OS limits.
- **Tests:** Doze and offline.
- **Acceptance criteria:** Age always shown.
- **Security considerations:** No tight loops.
- **Expected deliverables:** Code.
- **Estimated complexity:** Small
- **Approval required:** Yes, go-ahead for this task; also explicit approval for WorkManager dependency.

### Secure Widget Authentication and Access
*Reference: NXM-244*
- **Objective:** Scoped read-only credential checked by server.
- **Why it matters:** Removed users lose access.
- **Current state:** None.
- **Scope:** Credential issue and revoke.
- **Out of scope:** Reusing full session.
- **Dependencies:** “Design the Android Widget Architecture” (NXM-240),“Review Mobile API Security Before Exposure” (NXM-129)
- **Files involved:** poc; mob
- **Implementation approach:** Keystore backed.
- **Tests:** Expiry, removal, revoke.
- **Acceptance criteria:** Access ends on revocation.
- **Security considerations:** Token theft.
- **Expected deliverables:** Code.
- **Estimated complexity:** Medium
- **Approval required:** Yes, go-ahead for this task.

### Protect Widget Values on the Lock Screen
*Reference: NXM-245*
- **Objective:** Hide values unless opted in.
- **Why it matters:** Shoulder surfing.
- **Current state:** None.
- **Scope:** Redaction setting.
- **Out of scope:** Full datasets or provider tokens on the device.
- **Dependencies:** “Show Selected Metrics in the Android Widget” (NXM-242)
- **Files involved:** mob android
- **Implementation approach:** Hidden on keyguard by default.
- **Tests:** Locked-device test.
- **Acceptance criteria:** No values by default.
- **Security considerations:** Gate G5.
- **Expected deliverables:** Setting.
- **Estimated complexity:** Small
- **Approval required:** Yes, go-ahead for this task.

### Clear Widget Data on Sign-Out
*Reference: NXM-246*
- **Objective:** Erase widget data on sign-out or org switch.
- **Why it matters:** Data must not linger.
- **Current state:** None.
- **Scope:** Clear stores and jobs.
- **Out of scope:** Full datasets or provider tokens on the device.
- **Dependencies:** “Show Selected Metrics in the Android Widget” (NXM-242),“Add User Profile and Organization Context” (NXM-105)
- **Files involved:** mob
- **Implementation approach:** One cleanup hook.
- **Tests:** Sign out, switch, revoke.
- **Acceptance criteria:** Shows signed out.
- **Security considerations:** Exclude from backup.
- **Expected deliverables:** Code.
- **Estimated complexity:** Small
- **Approval required:** Yes, go-ahead for this task.

### Configure Which Metrics a Widget Shows
*Reference: NXM-247*
- **Objective:** Choose dashboard and metrics.
- **Why it matters:** Personalisation.
- **Current state:** None.
- **Scope:** Configuration screen.
- **Out of scope:** Full datasets or provider tokens on the device.
- **Dependencies:** “Show Selected Metrics in the Android Widget” (NXM-242)
- **Files involved:** mob
- **Implementation approach:** Only permitted items.
- **Tests:** Deleted dashboard.
- **Acceptance criteria:** Per-instance settings.
- **Security considerations:** Server revalidates IDs.
- **Expected deliverables:** UI.
- **Estimated complexity:** Medium
- **Approval required:** Yes, go-ahead for this task.

### Test Android Widgets Across Devices
*Reference: NXM-248*
- **Objective:** Device matrix and failure cases.
- **Why it matters:** OEM differences.
- **Current state:** None.
- **Scope:** Tests and checklist.
- **Out of scope:** Full datasets or provider tokens on the device.
- **Dependencies:** every task from “Create the Native Android Widget Shell” (NXM-241) through “Configure Which Metrics a Widget Shows” (NXM-247)
- **Files involved:** mob
- **Implementation approach:** Instrumented and manual.
- **Tests:** Matrix run.
- **Acceptance criteria:** Passes on agreed devices.
- **Security considerations:** Include privacy cases.
- **Expected deliverables:** Report.
- **Estimated complexity:** Small
- **Approval required:** Yes, go-ahead for this task.


## Milestone 11: iOS
Needs a Mac with Xcode and, for devices and release, a paid Apple Developer account. Android tests rerun after every task.

### Add the iOS Platform to the Flutter App
*Reference: NXM-260*
- **Objective:** Add the iOS platform and build.
- **Why it matters:** Second platform.
- **Current state:** No ios folder.
- **Scope:** ios scaffold, IDs, flavours.
- **Out of scope:** Features.
- **Dependencies:** “Make the Android Debug Build Work and Launch” (NXM-031),“Set the Android Application Identity and Build Flavours” (NXM-032)
- **Files involved:** mob ios\
- **Implementation approach:** Add the platform inside the existing project.
- **Tests:** Simulator build and Android suite.
- **Acceptance criteria:** Runs on simulator.
- **Security considerations:** No signing keys in repository.
- **Expected deliverables:** Project files.
- **Estimated complexity:** Medium
- **Approval required:** Yes, go-ahead for this task; also explicit approval for a Mac, Xcode and bundle ID.

### Implement Secure iOS Sign-In
*Reference: NXM-261*
- **Objective:** Sign in with the system browser.
- **Why it matters:** Access.
- **Current state:** None.
- **Scope:** Redirects and links.
- **Out of scope:** Changing Android behaviour.
- **Dependencies:** “Implement Secure Mobile Authentication” (NXM-101),“Add the iOS Platform to the Flutter App” (NXM-260)
- **Files involved:** mob ios
- **Implementation approach:** Same PKCE flow.
- **Tests:** Device sign-in.
- **Acceptance criteria:** Works.
- **Security considerations:** Redirect hijack.
- **Expected deliverables:** Config.
- **Estimated complexity:** Medium
- **Approval required:** Yes, go-ahead for this task; also explicit approval for Apple account.

### Set Up iOS Secure Storage
*Reference: NXM-262*
- **Objective:** Keychain settings.
- **Why it matters:** Token safety.
- **Current state:** None.
- **Scope:** Accessibility class and app group.
- **Out of scope:** Changing Android behaviour.
- **Dependencies:** “Implement Secure iOS Sign-In” (NXM-261)
- **Files involved:** mob ios
- **Implementation approach:** This device only.
- **Tests:** Reinstall and lock.
- **Acceptance criteria:** No tokens in backups.
- **Security considerations:** Keychain survives uninstall.
- **Expected deliverables:** Code.
- **Estimated complexity:** Small
- **Approval required:** Yes, go-ahead for this task.

### Handle the iOS App Lifecycle
*Reference: NXM-263*
- **Objective:** Background and resume.
- **Why it matters:** Correct state.
- **Current state:** None.
- **Scope:** Lifecycle handling.
- **Out of scope:** Background sync.
- **Dependencies:** “Add the iOS Platform to the Flutter App” (NXM-260)
- **Files involved:** mob
- **Implementation approach:** Refresh on resume.
- **Tests:** Suspend tests.
- **Acceptance criteria:** Nothing stale shown as current.
- **Security considerations:** Hide switcher snapshot.
- **Expected deliverables:** Code.
- **Estimated complexity:** Small
- **Approval required:** Yes, go-ahead for this task.

### Deliver iOS Push Notifications
*Reference: NXM-264*
- **Objective:** APNs delivery.
- **Why it matters:** Parity.
- **Current state:** None.
- **Scope:** APNs and permission.
- **Out of scope:** Changing Android behaviour.
- **Dependencies:** “Deliver Android Push Notifications” (NXM-227),“Keep Notification Payloads Private” (NXM-230),“Add the iOS Platform to the Flutter App” (NXM-260)
- **Files involved:** poc push; mob ios
- **Implementation approach:** Content free.
- **Tests:** Physical device.
- **Acceptance criteria:** Arrives.
- **Security considerations:** Key custody.
- **Expected deliverables:** Sender.
- **Estimated complexity:** Medium
- **Approval required:** Yes, go-ahead for this task; also explicit approval for APNs key and live send.

### Build iOS Widgets With WidgetKit
*Reference: NXM-265*
- **Objective:** Home and lock widgets.
- **Why it matters:** Parity.
- **Current state:** None.
- **Scope:** Extension.
- **Out of scope:** Changing Android behaviour.
- **Dependencies:** “Design the Android Widget Architecture” (NXM-240),“Set Up iOS Secure Storage” (NXM-262)
- **Files involved:** mob ios extension
- **Implementation approach:** Same server endpoint.
- **Tests:** Timeline and redaction.
- **Acceptance criteria:** Matches Android privacy rules.
- **Security considerations:** Redacted when locked.
- **Expected deliverables:** Widget.
- **Estimated complexity:** Large
- **Approval required:** Yes, go-ahead for this task; also explicit approval for app group.

### Declare iOS Privacy Practices
*Reference: NXM-266*
- **Objective:** Manifest and declarations.
- **Why it matters:** Store requirement.
- **Current state:** None.
- **Scope:** Privacy manifest and labels.
- **Out of scope:** Changing Android behaviour.
- **Dependencies:** “Deliver iOS Push Notifications” (NXM-264),“Build iOS Widgets With WidgetKit” (NXM-265)
- **Files involved:** mob ios
- **Implementation approach:** Inventory data use.
- **Tests:** Review.
- **Acceptance criteria:** Accurate.
- **Security considerations:** Third-party SDKs.
- **Expected deliverables:** Files.
- **Estimated complexity:** Small
- **Approval required:** Yes, go-ahead for this task.

### Test the App on iOS Devices
*Reference: NXM-267*
- **Objective:** Full suite on devices.
- **Why it matters:** Quality.
- **Current state:** None.
- **Scope:** Run and fix.
- **Out of scope:** Changing Android behaviour.
- **Dependencies:** every task from “Add the iOS Platform to the Flutter App” (NXM-260) through “Declare iOS Privacy Practices” (NXM-266)
- **Files involved:** mob
- **Implementation approach:** Device matrix.
- **Tests:** Integration tests.
- **Acceptance criteria:** Pass.
- **Security considerations:** Repeat security cases.
- **Expected deliverables:** Report.
- **Estimated complexity:** Medium
- **Approval required:** Yes, go-ahead for this task; also explicit approval for test devices.

### Prepare for App Store Review
*Reference: NXM-268*
- **Objective:** Assets, review notes, account deletion.
- **Why it matters:** Release.
- **Current state:** None.
- **Scope:** Checklist and TestFlight.
- **Out of scope:** Public release.
- **Dependencies:** “Test the App on iOS Devices” (NXM-267),“Implement Data Retention and Account Deletion” (NXM-290)
- **Files involved:** store docs
- **Implementation approach:** Follow current guidelines.
- **Tests:** TestFlight install.
- **Acceptance criteria:** Ready to submit.
- **Security considerations:** Demo account without real data.
- **Expected deliverables:** Checklist.
- **Estimated complexity:** Medium
- **Approval required:** Yes, go-ahead for this task; also explicit approval for upload.


## Milestone 12: Quality and release
Every feature task writes its own tests; these close product-wide gaps.

### Close Unit Test Coverage Gaps
*Reference: NXM-280*
- **Objective:** Cover untested logic.
- **Why it matters:** Regression safety.
- **Current state:** Partial.
- **Scope:** Gap-driven tests.
- **Out of scope:** New features.
- **Dependencies:** “Create the Flutter Test Harness and Check Script” (NXM-038)
- **Files involved:** mob and poc test
- **Implementation approach:** Use coverage report.
- **Tests:** Both suites.
- **Acceptance criteria:** Agreed threshold met.
- **Security considerations:** No new data flow; keep existing checks.
- **Expected deliverables:** Tests.
- **Estimated complexity:** Medium
- **Approval required:** Yes, go-ahead for this task.

### Test Every Screen State
*Reference: NXM-281*
- **Objective:** Cover every screen state.
- **Why it matters:** UI safety.
- **Current state:** Some.
- **Scope:** State matrix and goldens.
- **Out of scope:** New features.
- **Dependencies:** “Test Dashboard Interactions on a Device” (NXM-085)
- **Files involved:** mob test
- **Implementation approach:** State matrix.
- **Tests:** flutter test.
- **Acceptance criteria:** All states covered.
- **Security considerations:** No new data flow; keep existing checks.
- **Expected deliverables:** Tests.
- **Estimated complexity:** Medium
- **Approval required:** Yes, go-ahead for this task.

### Test the App Against a Local Backend
*Reference: NXM-282*
- **Objective:** App against a local backend.
- **Why it matters:** Proves the whole.
- **Current state:** None.
- **Scope:** integration_test with fakes.
- **Out of scope:** Real providers.
- **Dependencies:** “Connect the Mobile App to the Backend API” (NXM-104)
- **Files involved:** mob integration_test
- **Implementation approach:** Scripted server.
- **Tests:** Emulator run.
- **Acceptance criteria:** Core journeys pass.
- **Security considerations:** Test accounts only.
- **Expected deliverables:** Suite.
- **Estimated complexity:** Medium
- **Approval required:** Yes, go-ahead for this task.

### Test the Mobile API Contract on Both Sides
*Reference: NXM-283*
- **Objective:** Client and server match the spec.
- **Why it matters:** Prevent drift.
- **Current state:** None.
- **Scope:** Shared examples.
- **Out of scope:** New features.
- **Dependencies:** “Specify the Mobile API Contract and Versioning” (NXM-100),“Connect the Mobile App to the Backend API” (NXM-104)
- **Files involved:** poc and mob test
- **Implementation approach:** Same fixtures on both sides.
- **Tests:** Both suites.
- **Acceptance criteria:** Drift fails.
- **Security considerations:** No new data flow; keep existing checks.
- **Expected deliverables:** Tests.
- **Estimated complexity:** Small
- **Approval required:** Yes, go-ahead for this task.

### Assemble the Repeatable Security Test Suite
*Reference: NXM-284*
- **Objective:** Repeatable abuse cases.
- **Why it matters:** Keeps fixes fixed.
- **Current state:** poc tests.
- **Scope:** One runnable set.
- **Out of scope:** External scanning.
- **Dependencies:** “Obtain an Independent Review of the Security Fixes” (NXM-025),“Review Mobile API Security Before Exposure” (NXM-129),“Obtain an Independent MCP Security Review” (NXM-170)
- **Files involved:** poc test
- **Implementation approach:** Tag regressions.
- **Tests:** Offline run.
- **Acceptance criteria:** All pass.
- **Security considerations:** Synthetic only.
- **Expected deliverables:** Suite.
- **Estimated complexity:** Medium
- **Approval required:** Yes, go-ahead for this task.

### Meet Performance Budgets
*Reference: NXM-285*
- **Objective:** Startup, scroll, payload, query budgets.
- **Why it matters:** Premium feel.
- **Current state:** Unmeasured.
- **Scope:** Measure and fix.
- **Out of scope:** New features.
- **Dependencies:** “Test Dashboard Interactions on a Device” (NXM-085),“Serve Dashboard Data With Timestamps” (NXM-109)
- **Files involved:** mob and poc
- **Implementation approach:** Profile build.
- **Tests:** Benchmarks on a mid-range device.
- **Acceptance criteria:** Budgets met.
- **Security considerations:** No new data flow; keep existing checks.
- **Expected deliverables:** Report.
- **Estimated complexity:** Medium
- **Approval required:** Yes, go-ahead for this task; also explicit approval for the budgets.

### Meet Accessibility Requirements
*Reference: NXM-286*
- **Objective:** Screen reader, contrast, targets, text size.
- **Why it matters:** Usability.
- **Current state:** Some semantics.
- **Scope:** Audit and fix.
- **Out of scope:** New features.
- **Dependencies:** “Make Dashboards Responsive on All Screen Sizes” (NXM-082)
- **Files involved:** mob
- **Implementation approach:** TalkBack pass.
- **Tests:** Guideline tests and manual.
- **Acceptance criteria:** No blockers.
- **Security considerations:** Hidden values stay hidden to readers.
- **Expected deliverables:** Fixes.
- **Estimated complexity:** Medium
- **Approval required:** Yes, go-ahead for this task.

### Define Offline Behaviour
*Reference: NXM-287*
- **Objective:** Define what shows without network.
- **Why it matters:** Honesty; the phone owns no data.
- **Current state:** Offline states, no cache.
- **Scope:** Policy, and a cache only if approved.
- **Out of scope:** Offline editing.
- **Dependencies:** “Show Dashboard Errors and Stale Data Honestly” (NXM-084),“Connect the Mobile App to the Backend API” (NXM-104)
- **Files involved:** mob
- **Implementation approach:** No data cache by default.
- **Tests:** Airplane mode.
- **Acceptance criteria:** Matches policy.
- **Security considerations:** Any cache encrypted and purged.
- **Expected deliverables:** Policy and code.
- **Estimated complexity:** Medium
- **Approval required:** Yes, go-ahead for this task; also explicit approval for any local data cache.

### Recover From Crashes, Expiry and Outages
*Reference: NXM-288*
- **Objective:** Recover from crashes, expiry and outages.
- **Why it matters:** Reliability.
- **Current state:** Basic.
- **Scope:** Fault matrix.
- **Out of scope:** New features.
- **Dependencies:** “Recover From Assistant Failures” (NXM-187),“Test the App Against a Local Backend” (NXM-282)
- **Files involved:** mob and poc
- **Implementation approach:** Inject faults.
- **Tests:** Fault tests.
- **Acceptance criteria:** No dead ends.
- **Security considerations:** Expiry forces sign-in.
- **Expected deliverables:** Fixes.
- **Estimated complexity:** Medium
- **Approval required:** Yes, go-ahead for this task.

### Set Up Backend Deployment and Operations
*Reference: NXM-289*
- **Objective:** Deploy, monitor, back up.
- **Why it matters:** Production safety.
- **Current state:** None.
- **Scope:** Staging, logs, alerts, restore drill.
- **Out of scope:** Production launch.
- **Dependencies:** “Design Secure HTTPS Access to the Backend” (NXM-102),“Move Backend Storage to a Persistent Database” (NXM-103),“Review Mobile API Security Before Exposure” (NXM-129)
- **Files involved:** poc ops (new)
- **Implementation approach:** Configuration as files.
- **Tests:** Restore drill.
- **Acceptance criteria:** Staging healthy.
- **Security considerations:** Secret management.
- **Expected deliverables:** Runbooks.
- **Estimated complexity:** Large
- **Approval required:** Yes, go-ahead for this task; also explicit approval for hosting, cost and deployment.

### Implement Data Retention and Account Deletion
*Reference: NXM-290*
- **Objective:** Retention, export, account deletion, policy.
- **Why it matters:** Legal and store need.
- **Current state:** None.
- **Scope:** Endpoints and text.
- **Out of scope:** Legal advice.
- **Dependencies:** “Move Backend Storage to a Persistent Database” (NXM-103)
- **Files involved:** poc; docs
- **Implementation approach:** Data inventory.
- **Tests:** Deletion test.
- **Acceptance criteria:** Verified deletion.
- **Security considerations:** Irreversible actions confirmed.
- **Expected deliverables:** Feature and docs.
- **Estimated complexity:** Medium
- **Approval required:** Yes, go-ahead for this task; also explicit approval for policy text.

### Set Up Continuous Integration
*Reference: NXM-291*
- **Objective:** Automatic checks.
- **Why it matters:** Discipline.
- **Current state:** None for mob or poc.
- **Scope:** CI for both.
- **Out of scope:** Auto deploy.
- **Dependencies:** “Initialize Git and Establish a Safe Project Baseline” (NXM-002),“Create the Flutter Test Harness and Check Script” (NXM-038)
- **Files involved:** .github\
- **Implementation approach:** Pinned actions.
- **Tests:** Green and red check.
- **Acceptance criteria:** Runs on change.
- **Security considerations:** No secrets in logs.
- **Expected deliverables:** Workflows.
- **Estimated complexity:** Small
- **Approval required:** Yes, go-ahead for this task; also explicit approval for a remote repository, which uploads code.

### Build the Signed Android Release
*Reference: NXM-294*
- **Objective:** Signed, shrunk app bundle.
- **Why it matters:** Distribution.
- **Current state:** Debug signing.
- **Scope:** Keystore, shrinking, versioning.
- **Out of scope:** Upload.
- **Dependencies:** “Make the Android Debug Build Work and Launch” (NXM-031),“Set the Android Application Identity and Build Flavours” (NXM-032),every task from “Test Every Screen State” (NXM-281) through “Recover From Crashes, Expiry and Outages” (NXM-288)
- **Files involved:** mob android
- **Implementation approach:** Key kept outside the repository.
- **Tests:** Install release on a device.
- **Acceptance criteria:** Bundle verified.
- **Security considerations:** Losing the key blocks updates.
- **Expected deliverables:** AAB.
- **Estimated complexity:** Medium
- **Approval required:** Yes, go-ahead for this task; also explicit approval for the release key.

### Build the Signed iOS Release
*Reference: NXM-295*
- **Objective:** Signed archive.
- **Why it matters:** Distribution.
- **Current state:** None.
- **Scope:** Archive and signing.
- **Out of scope:** Submission.
- **Dependencies:** “Test the App on iOS Devices” (NXM-267)
- **Files involved:** mob ios
- **Implementation approach:** Automate where possible.
- **Tests:** TestFlight.
- **Acceptance criteria:** Installs.
- **Security considerations:** Certificate custody.
- **Expected deliverables:** Archive.
- **Estimated complexity:** Medium
- **Approval required:** Yes, go-ahead for this task; also explicit approval for Apple signing.

### Prepare Store Listings and Declarations
*Reference: NXM-296*
- **Objective:** Listings, screenshots, data safety.
- **Why it matters:** Launch.
- **Current state:** None.
- **Scope:** Assets and forms.
- **Out of scope:** Pressing publish.
- **Dependencies:** “Implement Data Retention and Account Deletion” (NXM-290),“Build the Signed Android Release” (NXM-294),“Build the Signed iOS Release” (NXM-295)
- **Files involved:** store docs
- **Implementation approach:** Synthetic screenshots.
- **Tests:** Checklist review.
- **Acceptance criteria:** Ready for your submission.
- **Security considerations:** No real data in images.
- **Expected deliverables:** Package.
- **Estimated complexity:** Medium
- **Approval required:** Yes, go-ahead for this task; also explicit approval for store accounts.

### Hold the Final Release Gate Review
*Reference: NXM-297*
- **Objective:** Final go or no-go.
- **Why it matters:** No blind release.
- **Current state:** None.
- **Scope:** Review all gates.
- **Out of scope:** Publishing.
- **Dependencies:** every task from “Close Unit Test Coverage Gaps” (NXM-280) through “Set Up Continuous Integration” (NXM-291),every task from “Build the Signed Android Release” (NXM-294) through “Prepare Store Listings and Declarations” (NXM-296)
- **Files involved:** docs
- **Implementation approach:** Evidence checklist.
- **Tests:** Full suites.
- **Acceptance criteria:** You sign off.
- **Security considerations:** Gate G6.
- **Expected deliverables:** Report.
- **Estimated complexity:** Small
- **Approval required:** Yes, go-ahead for this task; also explicit approval for production release.


## Proposed tracking files (mob docs\project\, created by “Save the Complete Project Roadmap and Security Findings” (NXM-001))
| File | Holds |
|---|---|
| MASTER-ROADMAP.md | this roadmap |
| TASK-REGISTER.md | ID, title, status, dependencies, date, evidence |
| CURRENT-TASK.md | the one active task, its step, approvals given |
| ARCHITECTURE.md | approved architecture only |
| DECISIONS.md | decisions with date and your approval |
| TEST-STRATEGY.md | test types, commands, evidence rules, baselines |
| SECURITY-GATES.md | G0–G6, the 20 findings with status, approvals |
| CHANGELOG.md | a plain-language summary per finished task |

## Suggested order
1. “Save the Complete Project Roadmap and Security Findings” (NXM-001)
2. “Initialize Git and Establish a Safe Project Baseline” (NXM-002)
3. “Select and Document the Backend Architecture” (NXM-003)
4. “Record the Backend Security Test Baseline” (NXM-004)
5. “Audit the Existing Flutter Application” (NXM-030)
6. “Make the Android Debug Build Work and Launch” (NXM-031)
7. Every task from “Correct the MCP Consent Disclosure” (NXM-005) through “Record AI Provider Retention and Training Terms” (NXM-024)
8. “Obtain an Independent Review of the Security Fixes” (NXM-025)

Flutter work (every task from “Set the Android Application Identity and Build Flavours” (NXM-032) through “Test Dashboard Interactions on a Device” (NXM-085)) can then alternate with Milestone 4. Push, widgets and iOS follow mobile authentication.

## First task: “Save the Complete Project Roadmap and Security Findings” (NXM-001)
It writes down the 20 findings, which today survive only in a chat transcript, and gives every later task a place to record evidence. It changes no code and needs no install or network.
