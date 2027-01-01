# Test Strategy

## Rules
- Never report a test as passing without having run it, or without saying whose log is quoted. Record exact command, result, date.
- A security fix has a regression test that fails before the fix and passes after.
- Synthetic data and fakes only. No real provider, credential or external request without explicit approval.
- A connector is "working" only after a test against a real supported environment.
- Check before running a suite that it cannot touch live data or the network. The nexus-poc suite writes into its project.
- Tasks that change nothing executable are checked by review and file validation.

## Levels
Unit, widget, integration (device or emulator), API contract, security, performance, accessibility, manual device checks.

## Commands (run only inside an approved task)
| Project | Command |
|---|---|
| nexus-mobile | `flutter analyze` then `flutter test`; `flutter build apk --debug` |
| nexus-poc | `npm test` (node --test test/*.test.mjs, Node 22.14 or later) |

## Known evidence, none of it run by the documentation task
| Evidence | Source | Verified here |
|---|---|---|
| Mobile: 136 tests passed, analyze clean | .tmp\test.log (12:17), analyze.log (12:16), written by another session | Read only |
| Mobile: debug APK built | .tmp\gradle.log and the APK file (12:17) | File exists; not launched |
| Backend: 251 of 251 passed twice | PHASE-B-DATA-PRIVACY-PLAN.md section 17 | No; not rerun by the review either |

The backend baseline is established by “Record the Backend Security Test Baseline” (NXM-004).
