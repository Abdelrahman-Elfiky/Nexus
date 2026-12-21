# Architecture

Only approved architecture belongs here. **No backend architecture is approved yet.** It is decided by “Select and Document the Backend Architecture” (NXM-003).

## Fixed boundaries stated by the owner
- The mobile app is a real Flutter and Dart application, not a WebView wrapper. Android first; iOS supported by the architecture.
- The backend is the authority for data, permissions, integrations and processing. The phone does not own or process dashboard data.
- NDS 2 is the dashboard contract foundation; no competing protocol.
- D:\nexus-mobile is the only mobile project. D:\Nexus is read-only. D:\nz citizen mobile is never touched.

## Observed, not approved (inspection of 2026-12-21)
- **D:\nexus-mobile:** Flutter app; lib\app, core, design, nds (model, validation, render), features; packages\nds_contracts copied from D:\Nexus with hashes in SOURCE.md; synthetic demo repository only; no HTTP client or auth.
- **D:\nexus-poc:** Node HTTP backend on loopback; Clerk development instance; JSON-file storage; synthetic data; MCP server; web app.
- **D:\Nexus:** NDS schemas, protocol libraries, SSRF guard, end-to-end-encrypted hub and local agent.
- **D:\nexus-claude-client:** MCP client configuration pointing at the local backend.

## Open choice
Evolve nexus-poc (the roadmap's recommendation, assumed by Milestone 4) or adopt the hub and agent design in D:\Nexus.
