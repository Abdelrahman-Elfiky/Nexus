# Security Gates and Findings

Updated 2026-12-21. **External egress: OFF. All 20 findings are OPEN.** Keep this file private: it describes unfixed weaknesses.

## Egress state
- src/server.mjs configures no AI provider and no provider identity, so chat text cannot be sent.
- D:\nexus-poc\data contains only store.json: no egress-switches.json exists, which reads as off.
- MCP sharing becomes possible only if an operator runs the switch commands and a user then consents. **Do not run global-on or org-enable.**
- These are file and code checks. Running processes were not probed over the network.

## Independence of the previous review
The previous review was **not fully independent**: the implementer of the code ran it and wrote the summary; two fresh reviewers examined the code, and the implementer reran their probe scripts.
**A genuinely independent review is still required before gate G1 can close**, by someone who wrote neither the code nor the fixes: “Obtain an Independent Review of the Security Fixes” (NXM-025).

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

## Provenance
- **Recovered:** from the Claude transcript of the reviewing session, project folder D--nexus-poc, session a75396d5-d893-4eec-a2bb-f38c9ba43cee, record 8671 (2026-12-21T09:09Z), and its subagents agent-ad5c0e321bc92d8d3 and agent-a822e065d9a1aef6f.
- **Added here:** the L1 to L10 numbering (the final report did not number its Lows), the task mapping, and the "Done when" and regression test text taken from the roadmap.
- The reviewer reports in Appendices B and C use their own numbering, which differs from the numbering below.
- **Current-code check:** during the roadmap inspection all 20 were judged still present by reading the code. nexus-poc source, web and test files have not changed since. Nothing was executed.
- Line numbers are the review's. An earlier roadmap-inspection summary cited consent.mjs:88-100 for M3; the function concerned is at line 50, as the review says.

## Summary
| ID | Severity | Finding | Status | Remediation task |
|---|---|---|---|---|
| H1 | High | MCP consent misdescribed | OPEN | “Correct the MCP Consent Disclosure” (NXM-005) |
| H2 | High | Secret check misses common formats | OPEN | “Strengthen Secret Detection Before Sharing” (NXM-006) |
| M1 | Medium | One message can poison a conversation | OPEN | “Quarantine Blocked Messages Before They Enter History” (NXM-007) |
| M2 | Medium | Navigation sent after Stop or Revoke | OPEN | “Block Cancelled or Revoked Navigation Commands” (NXM-009) |
| M3 | Medium | Membership removal does not end the grant | OPEN | “Revalidate Organization Membership During AI Turns” (NXM-010) |
| M4 | Medium | Provider identity not bound to the sender | OPEN | “Bind Consent to the Provider That Actually Sends” (NXM-011) |
| M5 | Medium | Global off can be undone | OPEN | “Make Egress Switch Changes Safe Under Concurrency” (NXM-012) |
| M6 | Medium | Mistyped org-disable reports success | OPEN | “Reject Unknown or Reserved IDs in Egress Switches” (NXM-013) |
| M7 | Medium | Admin disconnect can be lost | OPEN | “Prevent Lost Revocations in the Data Store” (NXM-015) |
| M8 | Medium | Stale sharing panel | OPEN | “Keep the Consent Panel in Step With the Server” (NXM-017) |
| L1 | Low | Grant can apply to something not shown | OPEN | “Bind Consent to the Provider That Actually Sends” (NXM-011) |
| L2 | Low | Stopped message sent again | OPEN | “Stop Resending Stopped Messages and Storing Held Secrets” (NXM-008) |
| L3 | Low | org-enable __proto__ reports success | OPEN | “Reject Unknown or Reserved IDs in Egress Switches” (NXM-013) |
| L4 | Low | Clock rollback revives a switch | OPEN | “Keep Expired Switches Off After Clock Changes” (NXM-014) |
| L5 | Low | Store state fails open | OPEN | “Make Store Permission Defaults Fail Closed” (NXM-016) |
| L6 | Low | Stopped reply may not record spend | OPEN | “Record Token Spend for Stopped Replies” (NXM-019) |
| L7 | Low | Some revoke errors not shown | OPEN | “Show Every Failed Revoke to the User” (NXM-018) |
| L8 | Low | Disclosure is incomplete | OPEN | “Correct the MCP Consent Disclosure” (NXM-005) |
| L9 | Low | Held secrets saved in plain text | OPEN | “Stop Resending Stopped Messages and Storing Held Secrets” (NXM-008) |
| L10 | Low | Operator not authenticated | OPEN | “Record Operator Identity on Switch Changes” (NXM-020) |

## Findings
### H1 (High): MCP consent misdescribed
- **Status:** OPEN, unresolved
- **Description (recovered from the review):** The panel reuses chat labels for MCP clients: "conversation text" gives an MCP client nothing and "navigation" cannot open anything there. It never says the client may forward data to its own AI vendor, and can show "nothing can be sent" beside MCP consent buttons.
- **Affected files (recovered):** web/consent.js:19-33
- **How it was found (recovered):** Code reading only
- **Reproduction evidence (recovered):** No script.
- **Remediation requirement:** Separate MCP section and wording, one button naming the two tools and fields. Done when: MCP panel states onward transmission; never says nothing can be sent beside MCP buttons. Regression test: Render tests for each disclosed field, both kinds, and the no-provider case.
- **Remediation task:** “Correct the MCP Consent Disclosure” (NXM-005)
- **Still needs verification:** not reproduced again since the review; no regression test exists.

### H2 (High): Secret check misses common formats
- **Status:** OPEN, unresolved
- **Description (recovered from the review):** Misses AWS secret keys, passwords in URLs, Basic headers, token:, several vendor key formats, prose, split or zero-width text and base64.
- **Affected files (recovered):** src/content.mjs:5
- **How it was found (recovered):** Probe
- **Reproduction evidence (recovered):** review-b\a.mjs: hasSecret returned false for the listed cases; sk-ant- and password= controls returned true.
- **Remediation requirement:** Add formats, NFKC-normalise and strip zero-width first, state the limits. Done when: Listed cases blocked; benign set passes; limits documented. Regression test: Positive and benign table; length and time limit.
- **Remediation task:** “Strengthen Secret Detection Before Sharing” (NXM-006)
- **Still needs verification:** not reproduced again since the review; no regression test exists.

### M1 (Medium): One message can poison a conversation
- **Status:** OPEN, unresolved
- **Description (recovered from the review):** A message like pwd: C:\ab passes the first check but fails the check on the serialised request; every later message under that grant errors. Fails closed.
- **Affected files (recovered):** src/app.mjs:277; src/turn.mjs:142
- **How it was found (recovered):** Probe
- **Reproduction evidence (recovered):** review-b\a.mjs and b.mjs: "hello" completed, then that message and the next two ended in error; 1 send in total.
- **Remediation requirement:** Mark a message sendable only after it passes the full check. Done when: Held message absent; next turn works. Regression test: A pwd: path message, then a normal turn.
- **Remediation task:** “Quarantine Blocked Messages Before They Enter History” (NXM-007)
- **Still needs verification:** not reproduced again since the review; no regression test exists.

### M2 (Medium): Navigation sent after Stop or Revoke
- **Status:** OPEN, unresolved
- **Description (recovered from the review):** Stop or revoke during the sign-in recheck still sends the open-destination command to the tab.
- **Affected files (recovered):** src/bridge.mjs:40-59; src/sessions.mjs:175
- **How it was found (recovered):** Probe
- **Reproduction evidence (recovered):** review-a\p1.mjs: "sent to tab AFTER stop" for both cancel and revoke. Operator switch-off during the same wait: reading only.
- **Remediation requirement:** Return cancelled if already aborted; reject an aborted signal in hub.issue. Done when: No command reaches the tab in any ordering. Regression test: Cancel before run, during recheck, before flush, deterministically.
- **Remediation task:** “Block Cancelled or Revoked Navigation Commands” (NXM-009)
- **Still needs verification:** not reproduced again since the review; no regression test exists.

### M3 (Medium): Membership removal does not end the grant
- **Status:** OPEN, unresolved
- **Description (recovered from the review):** The next provider round still sends the user's text. In the running app a 30 s grace limits this for one reply; the grant itself can last 8 h.
- **Affected files (recovered):** src/consent.mjs:50-62
- **How it was found (recovered):** Probe
- **Reproduction evidence (recovered):** review-a\p2.mjs: "requests: 2 | round 2 carries user text: true | grant still active: true". The 30 s grace path was read, not probed.
- **Remediation requirement:** Recheck membership each round; revoke on failure. Done when: Next round refused; grant ended. Regression test: Fake removes membership between rounds; lookup outage.
- **Remediation task:** “Revalidate Organization Membership During AI Turns” (NXM-010)
- **Still needs verification:** not reproduced again since the review; no regression test exists.

### M4 (Medium): Provider identity not bound to the sender
- **Status:** OPEN, unresolved
- **Description (recovered from the review):** The identity the user consents to is supplied separately from the adapter that sends.
- **Affected files (recovered):** src/app.mjs:27; src/consent.mjs:16
- **How it was found (recovered):** Code reading only
- **Reproduction evidence (recovered):** No script. Latent: no provider is wired.
- **Remediation requirement:** Derive the identity from the adapter's own frozen configuration. Done when: Old revision rejected. Regression test: Mismatch impossible; stale revision after provider or org change.
- **Remediation task:** “Bind Consent to the Provider That Actually Sends” (NXM-011)
- **Still needs verification:** not reproduced again since the review; no regression test exists.

### M5 (Medium): Global off can be undone
- **Status:** OPEN, unresolved
- **Description (recovered from the review):** A global-off can be undone by an org-enable running at the same moment (unlocked read-modify-write).
- **Affected files (recovered):** src/switches.mjs:41-62
- **How it was found (recovered):** Probe
- **Reproduction evidence (recovered):** review-b\a.mjs: global-off returned true, afterwards global was true.
- **Remediation requirement:** Lock all switch changes. Done when: Global-off never undone over repeated runs. Regression test: Two processes racing global-off and org-enable.
- **Remediation task:** “Make Egress Switch Changes Safe Under Concurrency” (NXM-012)
- **Still needs verification:** not reproduced again since the review; no regression test exists.

### M6 (Medium): Mistyped org-disable reports success
- **Status:** OPEN, unresolved
- **Description (recovered from the review):** The real organization stays on; the ID is not validated.
- **Affected files (recovered):** src/switches.mjs:56; src/admin.mjs:22-25
- **How it was found (recovered):** Probe
- **Reproduction evidence (recovered):** Reviewer B marked it confirmed: after disableOrg("org_a") returned true, org_A was still on. Script file not named.
- **Remediation requirement:** Refuse unknown IDs; print the resulting state. Done when: Non-zero exit and no write. Regression test: Typo, __proto__, constructor.
- **Remediation task:** “Reject Unknown or Reserved IDs in Egress Switches” (NXM-013)
- **Still needs verification:** not reproduced again since the review; no regression test exists.

### M7 (Medium): Admin disconnect can be lost
- **Status:** OPEN, unresolved
- **Description (recovered from the review):** A concurrent server write can overwrite an admin disconnect; both use the same temporary file name.
- **Affected files (recovered):** src/store.mjs:28; src/admin.mjs:34
- **How it was found (recovered):** Probe
- **Reproduction evidence (recovered):** Reviewer B: confirmed by forced interleaving; isRevoked was false again. Script file not named.
- **Remediation requirement:** Separate locked revocation file and per-process temporary names. Done when: Revocation survives every ordering. Regression test: Concurrent disconnect and write, on Windows.
- **Remediation task:** “Prevent Lost Revocations in the Data Store” (NXM-015)
- **Still needs verification:** not reproduced again since the review; no regression test exists.

### M8 (Medium): Stale sharing panel
- **Status:** OPEN, unresolved
- **Description (recovered from the review):** The panel can show On after the server has turned sharing off. The server still denies, so it is a display fault.
- **Affected files (recovered):** web/chat.js:131-143
- **How it was found (recovered):** Code reading only
- **Reproduction evidence (recovered):** No script. Never exercised in a browser.
- **Remediation requirement:** Refresh consent state on a timer. Done when: Corrects within one beat; unknown shown as unknown. Regression test: Server-side revoke updates the panel.
- **Remediation task:** “Keep the Consent Panel in Step With the Server” (NXM-017)
- **Still needs verification:** not reproduced again since the review; no regression test exists.

### L1 (Low): Grant can apply to something not shown
- **Status:** OPEN, unresolved
- **Description (recovered from the review):** A grant can apply to a different provider or organization than the panel showed.
- **Affected files (recovered):** src/consent.mjs:38 (and :83 per reviewer A)
- **How it was found (recovered):** Probe
- **Reproduction evidence (recovered):** review-a\p2.mjs: grant after identity change succeeded; revision read in org1 accepted with an org2 token.
- **Remediation requirement:** Include both in the revision. Done when: Old revision rejected. Regression test: Mismatch impossible; stale revision after provider or org change.
- **Remediation task:** “Bind Consent to the Provider That Actually Sends” (NXM-011)
- **Still needs verification:** not reproduced again since the review; no regression test exists.

### L2 (Low): Stopped message sent again
- **Status:** OPEN, unresolved
- **Description (recovered from the review):** A message whose reply was stopped is sent with the next one.
- **Affected files (recovered):** src/turn.mjs:143; src/app.mjs:277
- **How it was found (recovered):** Probe
- **Reproduction evidence (recovered):** Reviewer A: "after Stop, next request includes stopped message: true". Script file not named.
- **Remediation requirement:** Drop it or say so. Done when: No held secret on disk; stopped text not resent. Regression test: Stop then send; inspect stored file.
- **Remediation task:** “Stop Resending Stopped Messages and Storing Held Secrets” (NXM-008)
- **Still needs verification:** not reproduced again since the review; no regression test exists.

### L3 (Low): org-enable __proto__ reports success
- **Status:** OPEN, unresolved
- **Description (recovered from the review):** Reports success and enables nothing.
- **Affected files (recovered):** src/switches.mjs:50 (and :7)
- **How it was found (recovered):** Probe
- **Reproduction evidence (recovered):** Reviewer B marked it confirmed. Script file not named.
- **Remediation requirement:** Reject reserved names. Done when: Non-zero exit and no write. Regression test: Typo, __proto__, constructor.
- **Remediation task:** “Reject Unknown or Reserved IDs in Egress Switches” (NXM-013)
- **Still needs verification:** not reproduced again since the review; no regression test exists.

### L4 (Low): Clock rollback revives a switch
- **Status:** OPEN, unresolved
- **Description (recovered from the review):** Turning the clock back revives an expired switch.
- **Affected files (recovered):** src/switches.mjs:34-36
- **How it was found (recovered):** Probe
- **Reproduction evidence (recovered):** Reviewer B marked the switch case confirmed; the matching grant case is reading only. Script file not named.
- **Remediation requirement:** Remember the latest time seen. Done when: Stays off. Regression test: Injected clock forward then back.
- **Remediation task:** “Keep Expired Switches Off After Clock Changes” (NXM-014)
- **Still needs verification:** not reproduced again since the review; no regression test exists.

### L5 (Low): Store state fails open
- **Status:** OPEN, unresolved
- **Description (recovered from the review):** A hand-edited "true" counts as not revoked; a missing store file makes everyone an editor.
- **Affected files (recovered):** src/store.mjs:27,42,45
- **How it was found (recovered):** Probe for the "true" string; reading for the missing file
- **Reproduction evidence (recovered):** Script file not named.
- **Remediation requirement:** Validate the store and deny. Done when: Each case denies. Regression test: Deleted store, non-boolean revoked, unknown user.
- **Remediation task:** “Make Store Permission Defaults Fail Closed” (NXM-016)
- **Still needs verification:** not reproduced again since the review; no regression test exists.

### L6 (Low): Stopped reply may not record spend
- **Status:** OPEN, unresolved
- **Description (recovered from the review):** The stream generator is abandoned before the budget is recorded.
- **Affected files (recovered):** src/turn.mjs:157; src/providers/anthropic.mjs
- **How it was found (recovered):** Code reading only
- **Reproduction evidence (recovered):** No script.
- **Remediation requirement:** Close the stream. Done when: Spend recorded exactly once. Regression test: Abort mid-stream with fake.
- **Remediation task:** “Record Token Spend for Stopped Replies” (NXM-019)
- **Still needs verification:** not reproduced again since the review; no regression test exists.

### L7 (Low): Some revoke errors not shown
- **Status:** OPEN, unresolved
- **Description (recovered from the review):** A failed revoke with no conversation selected shows no message.
- **Affected files (recovered):** web/chat.js:326
- **How it was found (recovered):** Code reading only
- **Reproduction evidence (recovered):** No script.
- **Remediation requirement:** Always show them. Done when: Error visible with retry. Regression test: Fake failing revoke.
- **Remediation task:** “Show Every Failed Revoke to the User” (NXM-018)
- **Still needs verification:** not reproduced again since the review; no regression test exists. Line reference to recheck: web/chat.js has 144 lines but the review cites 326.

### L8 (Low): Disclosure is incomplete
- **Status:** OPEN, unresolved
- **Description (recovered from the review):** Omits destination IDs, tool names and outcomes, open results and a hashed user ID.
- **Affected files (recovered):** web/consent.js:25-27; src/providers/anthropic.mjs:189
- **How it was found (recovered):** Code reading only
- **Reproduction evidence (recovered):** No script.
- **Remediation requirement:** List them. Done when: MCP panel states onward transmission; never says nothing can be sent beside MCP buttons. Regression test: Render tests for each disclosed field, both kinds, and the no-provider case.
- **Remediation task:** “Correct the MCP Consent Disclosure” (NXM-005)
- **Still needs verification:** not reproduced again since the review; no regression test exists.

### L9 (Low): Held secrets saved in plain text
- **Status:** OPEN, unresolved
- **Description (recovered from the review):** Messages held as secrets are stored in conversations.json and can become the title. They are not sent.
- **Affected files (recovered):** src/app.mjs:269; src/conversations.mjs:61
- **How it was found (recovered):** Code reading only
- **Reproduction evidence (recovered):** No script.
- **Remediation requirement:** Do not store the text. Done when: No held secret on disk; stopped text not resent. Regression test: Stop then send; inspect stored file.
- **Remediation task:** “Stop Resending Stopped Messages and Storing Held Secrets” (NXM-008)
- **Still needs verification:** not reproduced again since the review; no regression test exists.

### L10 (Low): Operator not authenticated
- **Status:** OPEN, unresolved
- **Description (recovered from the review):** Anyone who can write to data\ and run Node can change switches; audit lines name no operator.
- **Affected files (recovered):** src/admin.mjs:13-27
- **How it was found (recovered):** Code reading only
- **Reproduction evidence (recovered):** No script.
- **Remediation requirement:** Add an operator identity. Done when: Every switch change attributable. Regression test: Audit line includes operator.
- **Remediation task:** “Record Operator Identity on Switch Changes” (NXM-020)
- **Still needs verification:** not reproduced again since the review; no regression test exists.

## Probe scripts (temporary files, not copied into the project)
Folder: %USERPROFILE%\AppData\Local\Temp\claude\s\959303851676\scratchpad\
They can be lost at any cleanup or reboot. Their output was not saved apart from what the reports quote.

| Script | SHA-256 on 2026-12-21 |
|---|---|
| review-a\lib.mjs | ddc6fe8211ec0753c29a7aa957f998c0524ce9858c84c3a3475b9581d0b95bf6 |
| review-a\p1.mjs | 8d3b68072290432c6eecb6fa1282ac2a242f2d35ff27c95f70ad17b09ead3a67 |
| review-a\p2.mjs | 861ffbb24a0b0d172f50d73b33cc0571e853db9a7fdd8cec9df39cef4b69ee77 |
| review-b\a.mjs | 72f788be817f7baba7ddc396635284ea8ed783d5738b923fc2c1d2d48f778312 |
| review-b\b.mjs | 350cb48d5fad52ca6f2e209bd10b258369d81ae28ac494a246ef1bf52103868d |
| review-b\c.mjs | f98abf47c0d83d7466b3d7ba25063273004ab21c5707e588a9c3d8cbc3185d04 |
| review-b\lock.mjs | 01559253e221033573c61d60eced8803c4091f5bdbdedd2162667a35c931f087 |

## Not verified by the review
Browser behaviour (layout, approval buttons, revoke mid-reply, content security policy); real Clerk token contents; real provider behaviour and retention or training terms; the instance lock across Windows accounts or network paths; durability through power loss; the test suite, which was not rerun.

## Appendix A: final review report (verbatim)

~~~~text
record 8671 assistant 2026-12-21T09:09:29.188Z
# Nexus Phase B: security verification

**Verdict: 1. Safe for continued offline development only.** T0 and T1 are not eligible for activation. I found nothing Critical, but 2 High and 8 Medium problems.

**How independent this is:** I wrote the implementation, so two fresh reviewers examined the code, and I reran their probe scripts. No project file changed during the review.

**Two corrections to my last report**
- **Don't run the switch commands I gave you.** They would open MCP sharing, and its consent text is wrong (H1).
- **Two requirements are not met.** A blocked message can poison later ones (M1), and a navigation can still be sent after you revoke (M2).

## Confirmed findings

"Probe" means reproduced by a script; "code" means found by reading only.

| ID | Problem | Where | Evidence | Blocks | Smallest fix |
|---|---|---|---|---|---|
| **H1 High** | The consent panel misdescribes MCP sharing. It reuses chat labels: "conversation text" gives an MCP client nothing, and "navigation" cannot open anything there. It never says the client may forward data to its own AI vendor. It can show "nothing can be sent" beside MCP consent buttons. | [consent.js:19-33](web/consent.js:19) | code | MCP | Separate MCP section and wording, one button |
| **H2 High** | The secret check misses AWS secret keys, passwords in URLs, `Basic` headers, `token:`, several vendor key formats, prose, split or zero-width text and base64. | [content.mjs:5](src/content.mjs:5) | probe | T0, T1, production | Add formats, normalise text first, state the limits |
| **M1** | A message like `pwd: C:\ab` passes the first check but fails the check on the whole request. Every later message under that grant then errors. | [app.mjs:277](src/app.mjs:277), [turn.mjs:142](src/turn.mjs:142) | probe | T0, T1 | Mark a message sendable only after it passes the full check |
| **M2** | Stop or revoke during the sign-in recheck still sends the "open destination" command to the tab. | [bridge.mjs:40-59](src/bridge.mjs:40), [sessions.mjs:175](src/sessions.mjs:175) | probe | T1 | Return cancelled if already aborted |
| **M3** | Removing someone from the organization does not end their grant. The next provider round still sends their text. In the running app, a 30 s grace limits this for one reply. | [consent.mjs:50-62](src/consent.mjs:50) | probe | T0 with several users, production | Recheck membership each round; revoke on failure |
| **M4** | The provider identity you consent to is not tied to the adapter that sends. | [app.mjs:27](src/app.mjs:27), [consent.mjs:16](src/consent.mjs:16) | code | T0, T1 activation | Derive the identity from the adapter's own configuration |
| **M5** | A `global-off` can be undone by an `org-enable` running at the same moment. | [switches.mjs:41-62](src/switches.mjs:41) | probe | production | Lock all switch changes |
| **M6** | `org-disable` with a mistyped ID reports success while the real organization stays on. | [switches.mjs:56](src/switches.mjs:56) | probe | production | Refuse unknown IDs; print the resulting state |
| **M7** | An admin `disconnect` can be overwritten by a server write. | [store.mjs:28](src/store.mjs:28), [admin.mjs:34](src/admin.mjs:34) | probe | MCP, production | Locked, separate revocation file |
| **M8** | The sharing panel goes stale and can show "On" after the server has turned it off. | [chat.js:131-143](web/chat.js:131) | code | T0, T1, MCP | Refresh consent state on a timer |

**Low**

| Problem | Where | Evidence | Blocks | Fix |
|---|---|---|---|---|
| A grant can apply to a different provider or organization than the panel showed | [consent.mjs:38](src/consent.mjs:38) | probe | activation | Include both in the revision |
| A message whose reply you stopped is sent again with the next one | [turn.mjs:143](src/turn.mjs:143) | probe | none | Drop it or say so |
| `org-enable __proto__` reports success and enables nothing | [switches.mjs:50](src/switches.mjs:50) | probe | none | Reject reserved names |
| Turning the clock back revives an expired switch | [switches.mjs:34](src/switches.mjs:34) | probe | production | Remember the latest time seen |
| A hand-edited `"true"` counts as not revoked; a missing store file looks permissive | [store.mjs:42](src/store.mjs:42) | probe / code | production | Validate the store and deny |
| A stopped reply may not record its token spend | [turn.mjs:157](src/turn.mjs:157) | code | production | Close the stream |
| Some revoke errors are not shown | [chat.js:326](web/chat.js:326) | code | none | Always show them |
| The disclosure omits destination IDs, tool outcomes and a hashed user ID | [consent.js:25](web/consent.js:25) | code | T0, T1 | List them |
| Messages held as secrets are saved in plain text | [app.mjs:269](src/app.mjs:269) | code | production | Don't store the text |
| The operator is not authenticated, and audit lines name no operator | [admin.mjs:13](src/admin.mjs:13) | code | production | Add an operator identity |

## What held
- **Provider gate:** a missing, throwing, false, "truthy" or promise-returning gate each produced zero requests. There is no asynchronous gap before the request, and no retry or fallback path.
- **Today's server:** it configures no provider, so chat text cannot leave. MCP sharing can, once an operator switches it on and a user consents.
- **Consent:** grants live in memory, a new grant replays no old text, chat and MCP are separate, and I found no way for a model or MCP client to grant or approve.
- **MCP:** only `nexus_status` and `destination_list` are listed. Direct calls to the four write tools fail.
- **`/api`:** refuses OAuth tokens (by reading).
- **Single instance:** a second lock was refused through every path alias tried, and the lock freed after a crash.

## Operator controls
- **Who can run them:** anyone who can write to `data/` and run Node. I found no browser, MCP or model route.
- **Validation:** days must be 1 to 30. Organization IDs are checked for shape only, and not at all on disable.
- **Fail-closed:** malformed, missing or future-dated switch files read as off.
- **Audit:** a grant needs a flushed audit line. A revocation denies even if the audit fails, and reports failure.
- **Windows durability:** files are flushed, but survival of renames and new files through power loss is not established. `store.json` is not flushed at all.

## Repository integrity
- **No git:** `D:\nexus-poc` is not a repository, so there is no status or diff. I deleted my own pre-change copy after implementing, so you have a file list but no line-by-line diff.
- **Added (7):** `src/audit.mjs`, `consent.mjs`, `content.mjs`, `instance-lock.mjs`, `switches.mjs`, `test/consent.test.mjs`, `web/consent.js`.
- **Modified:** the files in `src/`, `test/`, `web/` and `scripts/` needed to wire these in, plus the plan.
- **Deleted:** no project source. Test folders and temporary files from my own runs were removed.
- **Outside the project:** the session record shows no direct file write outside it apart from temporary and memory files. That record can't show what a script did internally.
- **Backup `20261217-142934`:** present, both checksums OK. It predates later phases, so it is not a Phase B baseline.
- **`D:\Nexus`:** all 425 backed-up files match. Six extra `.dart_tool` build files are not in the backup and were not recently modified.
- **`D:\Newsletter Dashboard`:** git is clean. Its logs and output changed today at 10:49. The scheduled refresh last ran at 9:57, so I can't say what made that run.
- **`D:\nexus-claude-client`:** `.claude\settings.local.json` changed 12/18; my file edits don't include it.
- **`src/oauth-client.mjs`:** I disabled it on purpose. Until it is rewritten you have no real-Clerk tests of token lifecycle, revocation or tenant isolation. [README.md:13](README.md:13) still lists it.

## Not verified
- **Browser:** layout, approval buttons, revoking mid-reply and content security policy.
- **Real services:** Clerk token contents, the provider's behaviour, and its retention and training terms.
- **Windows:** the lock across user accounts or network paths, and power loss.
- **Tests:** I did not rerun the suite, because it writes into the project. The earlier 251 of 251 passes did not catch these findings.

The probe scripts are in `%USERPROFILE%\AppData\Local\Temp\claude\s\959303851676\scratchpad\review-a` and `%USERPROFILE%\AppData\Local\Temp\claude\s\959303851676\scratchpad\review-b`. These are temporary folders.
~~~~

## Appendix B: reviewer A, provider egress and consent (verbatim)

~~~~text
## Review A: provider egress, revocation, consent isolation

I changed nothing under `D:\nexus-poc`, made no network requests and started no servers. All probes are finished. They are in `%USERPROFILE%\AppData\Local\Temp\claude\s\959303851676\scratchpad\review-a\` (`lib.mjs`, `p1.mjs`, `p2.mjs`), with fake data directories beside them. They use the real consent, turn, bridge and Anthropic adapter with a fake `fetchImpl`.

**Bottom line:** I found no path by which the shipped `server.mjs` sends chat text to a provider. It passes no `provider` and no `providerIdentity` (`server.mjs:18-19`). MCP egress is reachable in that server once the operator switches and a user's consent are both on. I found no path in the Anthropic adapter that sends without a passing gate.

### Findings

**F1. Medium (action after revoke): navigation is still sent after Stop or Revoke. CONFIRMED.**
- **Where:** `bridge.mjs:40` awaits `recheck()`, which is a Clerk membership call in production. `bridge.mjs:56` sees the signal already aborted and calls `onAbort()`, but `bridge.mjs:59` still runs `entry.handler`. `sessions.mjs:175` adds its abort listener to an already-aborted signal, so it never fires and the command is flushed to the tab.
- **Scenario:** the user approves `destination_open`, then presses Stop or revokes while the membership check is in flight.
- **Probe `p1.mjs`:** `cancel | sent to tab AFTER stop: [["command","open"]]`, and the same for `revoke`. The revoke run also shows the notice that sharing was turned off.
- **Also affected:** an operator switch-off noticed during the same await (by reading).
- **What it does not do:** no extra provider request (count stayed 1). The row is honestly marked "unconfirmed".
- **Blocks:** chat navigation (T1), production.
- **Smallest fix:** in `bridge.call`, after `recheck()`, return `cancelled` if `signal?.aborted`, before building or calling the handler. Also have `hub.issue` reject an already-aborted signal.

**F2. Medium: membership removal does not stop provider transmission or end the grant. CONFIRMED.**
- **Where:** `consent.mjs:50-62`. `alive()` checks the local store role but not membership, and the gate at `consent.mjs:131` relies on it. `TurnRunner` has no `isMember`.
- **Probe `p2.mjs`:** `membership removed during round 1 -> requests: 2 | round 2 carries user text: true | grant still active: true`. The tool call was refused, but round 2 still sent the history.
- **Limit in the real app (by reading, not probed):** the event-stream recheck (`app.mjs:312`) ends the stream, and after the 30 s grace the turn stops. Rounds inside that window can still go. The grant itself survives for up to 8 h, so it works again if membership is restored.
- **Blocks:** chat egress for multi-user or production use.
- **Smallest fix:** re-admit before each provider round. Revoke the user's grants whenever `admit` fails for them.

**F3. Medium (latent): the consent identity is not bound to the adapter that actually sends. By reading.**
- **Where:** `app.mjs:27` takes `provider` and `providerIdentity` as unrelated arguments. `consent.mjs:16-20` hashes only the supplied identity. `providers/factory.mjs` and `providers/anthropic.mjs:181` expose no identity.
- **Effect:** an adapter whose model, base URL, system prompt or key differs from the static identity sends under the old disclosure, and grants are not invalidated. `account` is a free label, and `configVersion` covers prompt or tool changes only if someone bumps it.
- **Mitigation today:** nothing is wired, and a restart drops all grants.
- **Also:** nothing in `turn.mjs` enforces that an adapter calls `gate` at all. It is a contract (`provider.mjs:9-10`). The only adapter does honour it.
- **Blocks:** activation of a real provider.
- **Smallest fix:** have the factory return the identity derived from the frozen configuration (vendor, base, model, prompt hash, key fingerprint), and make `createApp` accept only that pair.

**F4. Low: a grant can apply to something other than what the user was shown. CONFIRMED.**
- **Where:** `consent.mjs:38` and `:83`. A never-touched key has revision `boot.0` for every provider and every organization.
- **Probe `p2.mjs`:** `disclosed A -> grant after identity change: { ok: true } recipient now B`, and `revision read in org1, POST with org2 token: { ok: true }`.
- **Reachability:** the identity case needs `providerIdentity` to change inside one process. The organization case needs the session token's active organization to change between loading the panel and clicking. I did not verify that in a browser.
- **Blocks:** chat activation (low).
- **Smallest fix:** make the revision include a hash of `[orgId, userId, kind, recipient]`, so a mismatch returns `stale`.

**F5. Low: a message whose reply the user stopped is sent again with the next message. CONFIRMED.**
- **Where:** `app.mjs:277` marks the message eligible at once, and `turn.mjs:143` includes every eligible user message.
- **Probe:** `after Stop, next request includes stopped message: true`.
- It stays within the same grant. A new grant did not replay it.
- **Blocks:** nothing strictly; it is a matter of user expectation.
- **Smallest fix:** say so in the UI, or drop a cancelled turn's user message from eligibility.

**F6. Low: a turn stopped between stream events may never record its token spend. By reading, not probed.**
- **Where:** `turn.mjs:157-160` abandons the generator without calling `it.return()`. If `stop()` fires while it is suspended at a `text_delta` yield, the `finally` at `providers/anthropic.mjs:169-174`, which calls `budget.record`, never runs.
- **Blocks:** budget accuracy in production.
- **Smallest fix:** call `it.return()` without awaiting it in the catch or finally of `#run`.

### What held
- **Gate variants (probe):** missing, throwing, truthy `1`, a Promise and `false` each gave 0 fetches and `egress_blocked`.
- **No async gap:** `providers/anthropic.mjs:126-130` runs serialize, gate and the `fetchImpl` call synchronously. Every round, including `pause_turn` continuations, goes through `streamOne`. There are no retries or fallback hosts, and redirects are errors. Undici's own connect delay happens after the call, covered only by the abort signal.
- **Screening and request data:** the gate scans the exact serialized body. I found no way for request data to set vendor, model or endpoint.
- **New grant:** starts with empty history (probe: old text not replayed). A tier upgrade or re-grant aborts running turns. Old turn guards cannot add ids to a new grant. Grants are memory-only.
- **Revocation (by reading):** in-app revoke aborts at once. Operator switch-off, disconnect (connection epoch), expiry and identity change are caught by the 250 ms watch and by every gate call. Off-then-on does not restore a grant. Text already received stays stored and shown (marked cancelled); no later text is appended. A failed revoke audit blocks the user until restart.
- **Cached and duplicate results (by reading):** kept per turn, re-authorized, and already minimized and screened. A blocked guard stops the next round.
- **Errors:** thrown text and provider error bodies are not forwarded. Tool errors are reduced to short codes.
- **Who can grant (by reading):** granting and approving need a browser session, `viaSession`, and a same-origin POST. OAuth and MCP tokens and model output have no path to either. Chat and MCP grants use separate keys and recipients. Unknown or unseen clients cannot be granted.
- **MCP calls (by reading):** consent is checked before and after each call, and confirm-required tools are not offered.

### Not verified
- Real Clerk token claims, including whether an OAuth token could ever satisfy the session verifier. The checks in `auth.mjs:52-69` look sound on reading.
- Real Anthropic wire behaviour, and undici behaviour between the fetch call and bytes leaving.
- Browser behaviour, including organization switching for F4.
- The full HTTP routes end to end; I probed the modules, not a running app.
- The operator CLI (`admin.mjs`), which I did not run or read, and the instance lock under a real second process. Both are outside my area.
- The repo tests, which I did not run.
- Secret-scanner coverage, beyond noting that it cannot catch every secret or any personal data.
~~~~

## Appendix C: reviewer B, operator, MCP and interface (verbatim)

~~~~text
## Read-only review B of D:\nexus-poc: areas A–E

Nothing under the project was created, changed or deleted. I did not read data/ or secrets/, open a network port, or run the tests, admin, server or scripts. Probes are in `%USERPROFILE%\AppData\Local\Temp\claude\s\959303851676\scratchpad\review-b\` (`a.mjs`, `b.mjs`, `c.mjs`, `lock.mjs`). They import `src` in-process and use temp data directories. The lock probe used named pipes, and its child process was killed.

No Critical findings. `src/server.mjs` passes no provider, so conversation egress cannot occur in the shipped server. MCP egress can, once the operator switches are on and a user consents.

### High

**H1. The consent panel misdescribes MCP sharing** (read only). `web/consent.js:19-33`
- With no provider (the shipped server), line 22 says "nothing can be sent to one", while line 33 still offers consent for connected MCP programs. That consent sends destination names and ids, and tab status, to the program.
- The MCP rows reuse the chat labels. "Allow conversation text" (T0) gives an MCP client nothing. "Also allow navigation" (T1) offers no opening over MCP, only `destination_list` and `nexus_status`.
- The panel never says the MCP program may forward the data to its own AI vendor.
- Blocks: MCP.
- Fix: give MCP its own heading and text, a single button naming exactly the two tools and fields, and scope the "nothing can be sent" line to this chat.

**H2. Realistic credentials pass the scanner** (CONFIRMED, `a.mjs`). `src/content.mjs:5-10`
- `hasSecret` returned false for: `aws_secret_access_key = …`; `postgres://user:pass@host`; `Authorization: Basic …`; `npm_`; `glpat-`; `SG.`; `hf_`; `whsec_`; Azure `AccountKey=`; `token: …`; a Slack webhook URL; "my password is …"; a full-width colon; a zero-width or space split inside `sk-ant-`; base64 of an `sk-ant-` key.
- The `sk-ant-` and `password=` controls returned true.
- Blocks: conversation egress and production. For MCP it affects only destination names.
- Fix: add those formats (AWS secret, URL userinfo, Basic, `token`, `AccountKey`, webhook hosts, vendor prefixes), and NFKC-normalise and strip zero-width characters before scanning. Encodings and prose will still pass, so say so to users.

### Medium

**M1. One ordinary message can permanently break a conversation under its grant** (CONFIRMED, `a.mjs` and `b.mjs`)
- `pwd: C:\ab` passes the per-message scan, but JSON escaping makes the serialised payload match.
- `src/app.mjs:277` has already made the message eligible, so `src/turn.mjs:142` rejects every later turn. The probe showed "hello" complete, then that message and the next two ending in `error`, with only 1 send in total.
- It fails closed. Blocks: conversation use.
- Fix: scan each message in its serialised form too, or call `remember` only after the whole payload passes the gate.

**M2. `global-off` can be silently undone by a concurrent `org-enable`** (CONFIRMED, `a.mjs`). `src/switches.mjs:51-57` (and 41-49, 58-63)
- The read-modify-write has no lock. A `global-off` landing between the read and the write returned true, and afterwards `global` was true and the other org was still on.
- The same pattern can lose an `org-disable`.
- Blocks: production operator control.
- Fix: an exclusive operator lock around all switch mutations.

**M3. `org-disable` reports success for an org id that does not exist** (CONFIRMED). `src/switches.mjs:58-62`, `src/admin.mjs:22-25`
- After `disableOrg("org_a")` returned true, `org_A` was still on.
- The id is not validated either.
- Fix: return not-confirmed when the id is invalid or absent, and print the effective state.

**M4. An admin `disconnect` can be lost to a concurrent server write** (CONFIRMED by forced interleaving). `src/store.mjs:28-29,47`, `src/admin.mjs:34`
- After the interleaved write, `isRevoked` was false again.
- Both processes also share the `store.json.tmp` name. Admin does not take the instance lock and prints nothing.
- Blocks: MCP and production.
- Fix: keep revocations in a separate file with a cross-process lock, or route changes through the server. Use per-process temp names.

**M5. The sharing panel goes stale** (read only). `web/chat.js:366,415,419-425`
- State is fetched only at mount, after a send and after a consent click. An operator switch-off, a disconnect, expiry or a restart leaves "On" displayed, and MCP programs that connect later do not appear.
- The server still denies, so this is display only.
- Fix: poll `/api/consent` in the existing 1 s or a slower timer.

### Low
- **L1.** `org-enable __proto__` reports success and enables nothing (CONFIRMED). `src/switches.mjs:7,54`. Fix: reject `__proto__`, `constructor` and `prototype`.
- **L2.** Clock rollback revives an expired org switch (CONFIRMED). `src/switches.mjs:36`. A grant not yet observed as expired would likewise revive (`src/consent.mjs:53`, reading only). Fix: monotonic deadline for grants, and a persisted high-water time for switches.
- **L3.** Store authorization state fails open. `src/store.mjs:27,42,45`
  - A hand-edited `"true"` string is treated as not revoked (CONFIRMED).
  - A missing `store.json` makes everyone an editor and reconnects disconnected clients (reading only).
  - A corrupt file throws, which denies.
- **L4.** Operator authority is assumed from write access, with no authentication (`src/admin.mjs:13-27`). Audit lines carry no operator identity.
  - No HTTP, MCP or model path reaches these functions.
  - A local agent with shell access in this folder could run them.
- **L5.** The chat error line renders only when a conversation is selected (`web/chat.js:326`). A failed or unaudited revoke with no conversation selected shows no message.
- **L6.** The disclosure at `web/consent.js:25-27` omits that destination ids, tool names and outcomes, open results (status, frame), and a hashed per-person `user_id` (`src/providers/anthropic.mjs:189`) are sent.
- **L7.** Held messages containing secrets are stored in plaintext in `conversations.json`, and can become the title (`src/conversations.mjs:61`, `src/app.mjs:269`). They are not sent.

### What held
- **MCP tool surface (probe).**
  - `tools/list` returned only `destination_list` and `nexus_status`.
  - Direct calls to the four dashboard and workspace writes, `destination_open` and `source_query` returned "Tool not found".
  - `resources/list` and `prompts/list` returned "Method not found".
  - A call without consent returned `consent_required`.
- **Unknown client.** A client id of `unknown` gets no grant and does not appear in the client list (probe).
- **T0.** It does not allow `destination_list` (probe).
- **`/api` (reading).** `app.mjs:79` refuses every principal without `viaSession`, which only the session verifier sets. `/api` writes therefore do not expose the dashboard tools to OAuth tokens. `/mcp` uses only the OAuth verifier.
- **Tiers and tenancy (reading).**
  - Chat offers only the T1 tools, so no definitions, schemas or rows leak.
  - Results are reduced to allowlisted fields and error messages are dropped.
  - Destination list and status are scoped by user and org.
- **Consent (reading).**
  - A grant requires an audit append that wrote and fsynced.
  - Revoke removes the grant first and, if audit fails, blocks that user until restart and reports failure.
  - Consent POSTs require a session, same origin and JSON.
- **Switches (probe).** A future-dated entry and a non-boolean `global` are off. With a failing audit, `global-off` still applied and returned false.
- **Logs and errors (reading).** I saw no user text or provider payload in app, turn or adapter logs, and thrown text is not stored.
- **Instance lock (probe).**
  - A second acquire was refused for the same path, upper case, junction, 8.3 name, forward slashes and the `\\?\` prefix.
  - The lock was reacquired after the holder was killed, and released cleanly.
- **`oauth-client.mjs`.** It exits before doing any work.

### Not verified
- Lock behaviour across user sessions or elevation, `subst` drives and UNC aliases. Pipe-name squatting should only deny service (reading).
- Windows durability: the audit file and the switch temp file are fsynced, but directory entry and rename durability are not established. `store.json` and `conversations.json` are not fsynced at all. I did not test a rename failing while another process holds the file open.
- Real Clerk token header types and claims, including whether an OAuth token could ever satisfy the session verifier.
- **Needs a real browser:** that the panel renders off by default and the two tiers read as distinct, stale state and error visibility, revocation mid-reply, the approval buttons, and CSP behaviour.
~~~~
