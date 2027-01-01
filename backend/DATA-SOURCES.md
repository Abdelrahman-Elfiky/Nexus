# Uploaded data sources (Phase 2)

A person uploads a CSV from the phone. The **backend** owns the bytes, parsing, validation, storage and every query; the phone sends the file and shows what comes back.

**Routes** (only `/api/mobile/v1/datasets`, a verified human session; an OAuth/MCP token is refused):

| Route | What |
|---|---|
| `GET datasets` | the caller's own sources (metadata only) and the limits |
| `POST datasets?name=...` | upload, `Content-Type: text/csv`, raw body |
| `GET datasets/:id`, `GET datasets/:id/preview` | metadata, first rows (owner only) |
| `DELETE datasets/:id` | delete (refused while a dashboard of yours uses it) |
| `POST datasets/:id/dashboard` | a **controlled mapping** `{title, dimension, measure, aggregate, chart}`; the server writes the query, widgets and layout |

**Validation** (`src/csv-ingest.mjs`): 2 MiB, strict UTF-8 (BOM ok), no control characters or NUL, a header row with unique non-blank names (max 64 chars, 100 columns), comma delimiter only, every row the same width (the failing row number is reported), at most 50,000 rows, cells at most 2,000 characters, no unterminated quotes. Nothing is repaired silently. Typing comes from the Nexus tabular parser, so a stored table is exactly what queries see.

**Storage** (`src/user-sources.mjs`): metadata in the store (optional key `userSources`, no migration), the parsed table in `<data dir>/sources/<id>.json`, written atomically. Limits: 10 per person, 25 and 20 MiB per organization. A source belongs to one person in one organization.

**Isolation and T1:** a source is resolved only for the signed-in owner and only for a human session (`actor.viaSession`). MCP tools never see it: the source tools are not exposed over MCP at all, an MCP-created dashboard cannot bind to an uploaded source, the web `/api` refuses OAuth tokens. Existing synthetic sources and dashboards are unchanged.

**Tests:** `test/user-sources.test.mjs` (15). Phone: `test/data_sources_test.dart`, `test/data_sources_card_test.dart`, and a live test in `test/mobile_live_test.dart`.

**Not done:** the Android file picker (`pickCsv` in `MainActivity.kt`) is built and installed but has not been exercised on the phone (needs a real sign-in first). Web (browser) upload UI does not exist.

## Files sent by an assistant (T3 `propose_source`)

An outside assistant such as Claude Desktop can offer a CSV file it was given. Nothing is stored as a data source until the person approves it in the Nexus mobile app.

- Consent: a separate fourth choice, tier **T3** ("Sending data files for your approval"), needs a live T2 grant. Dashboard-proposal consent (T1) and names/columns consent (T2) do not allow it. Policy version 3.
- Tool: `propose_source { name (<=60 chars), csv (<=90,000 characters) }` returns `{proposalId, status:"pending", expiresAt}`. A larger file is **refused with an explicit error, never truncated** (the MCP request body limit is 128 KB; split or reduce the file).
- The backend validates it with the same `ingestCsv` rules as phone/laptop uploads, keeps it as a pending record (max 5 pending per person, 24 h), and stores nothing else.
- Phone routes (verified human session only; an assistant token is refused): `GET /api/mobile/v1/source-proposals`, `GET .../<sp_id>` (first 20 rows), `POST .../approve {sha256}`, `POST .../reject`. Approval re-checks owner, expiry and the fingerprint the person saw, then creates the source through `UserSources.create` (all source limits apply). Claude cannot approve or save.
- After approval Claude sees it through `user_source_list` (T2) and can propose a dashboard that uses its `u_...` id.
