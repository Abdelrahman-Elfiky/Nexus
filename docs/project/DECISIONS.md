# Decisions

Only decisions the owner made. Each new one records date, approval and consequences.

| Date | Decision | Source |
|---|---|---|
| 2026-12-21 | Work one task at a time: inspect, wait for approval, implement, test, review, explain, report, stop. | Owner's planning brief |
| 2026-12-21 | No real external provider transmission until all security blockers are fixed and independently reviewed. External egress stays OFF. | Owner's planning brief and NXM-001 approval |
| 2026-12-21 | Keep project tracking in D:\nexus-mobile\docs\project\. | NXM-001 approval |
| 2026-12-21 | Tasks are named by descriptive titles; IDs are secondary references only. | Owner's naming instruction |
| 2026-12-21 | Git is not initialised during “Save the Complete Project Roadmap and Security Findings”. | NXM-001 approval |
| 2026-12-21 | The phone persists only the theme and favorite dashboard IDs, in `shared_preferences` (app-private, not encrypted). Dashboard definitions, data and filter values are never stored; filters reset on restart because the contract cannot mark a filter safe to keep. | Owner approval of the persistence plan |
| 2026-12-21 | Favorites use the fixed scope `demo`. This is not user or workspace isolation. Real scopes must use opaque backend IDs, and the backend must issue opaque dashboard IDs, before real accounts or dashboards are connected. | Owner approval of the persistence plan |
| 2026-12-21 | Android backup is off (`allowBackup=false` plus data extraction rules). This does not guarantee anything about manufacturer transfer tools. iOS has no equivalent setting here: its backup behaviour needs separate design and verification when iOS support is added. | Owner approval of the persistence plan |

## Pending
| Decision | Task that settles it |
|---|---|
| Backend architecture (ADR-001) | “Select and Document the Backend Architecture” (NXM-003) |
| Default role for a user with no stored role | “Make Store Permission Defaults Fail Closed” (NXM-016) |
| Android application ID | “Set the Android Application Identity and Build Flavours” (NXM-032) |
