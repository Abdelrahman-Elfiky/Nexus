# Nexus Core: data sources (phase P2)

A **source** is data the Core can read. Release 1 has two types: `file` (JSON or CSV inside a registered
project) and `http-json` (a JSON API, read with GET). Devices and Claude cannot see sources yet: app methods
arrive in P5 and the MCP server in P3. Today you use them from the command line, and, if you turn it on,
a program holding an MCP token can read them over the local API.

States: `configured → tested → active ⇄ degraded → disabled → removed`. (`proposed`, for a connection
suggested by an AI client, comes with P3.)

## Commands (PowerShell)

Stop the agent first. Every change asks for the admin passphrase.

```powershell
nexus-agent project add data C:\path\to\folder
```
```powershell
nexus-agent source add sales --type file --project data --path sales.csv
```
```powershell
nexus-agent source add metrics --type http-json --url http://127.0.0.1:9000/metrics --records items --header-name x-api-key --allow-private
```
```powershell
nexus-agent source set-secret metrics
```
```powershell
nexus-agent source test sales
```
```powershell
nexus-agent source enable sales
```
```powershell
nexus-agent source query sales --file query.json
```
```powershell
nexus-agent source fields sales --mask email --hide-from-ai customer
```
```powershell
nexus-agent source list
```

`query.json`: `{"dataset":"data","select":["month","total"],"sort":[{"field":"month","dir":"asc"}],"limit":50}`.
The full query shape is `protocol/contracts/v1/query.schema.json`.

`--allow-private` is needed for a source on this computer or your network, and is the only way to use plain
`http`. Changing what Claude may see of a source is `nexus-agent grant` (agent running).

`nexus-agent run` no longer waits for the Hub: the Core serves the local API while the Hub is unreachable and
keeps reconnecting. If the Hub refuses the connection, the error is logged instead of ending the process.

## Reading with an MCP token (off by default)

`nexus-agent ai-access enable` (agent stopped, passphrase) lets `source_list`, `source_describe` and
`data_query` on `POST /mcp/call` (127.0.0.1 only) return results. Off, they answer 501. This is not an MCP
server: that is P3. A token reads values only if created with `--values` AND granted on that source.

Grants are changed while the agent runs (`nexus-agent grant <tokenId> <sourceId> schema` revokes) and apply to
the next request, and to one still reading its source. Disabling, re-configuring or removing a source drops
its grants (a `hidden` restriction is kept on disable). Enabling again restores nothing.

## Behaviour and limits

* One dataset per source, named `data`. Nested objects become `parent.child` columns (one level); arrays are skipped.
* Files and responses up to 5 MiB, 50,000 rows, 100 columns, 2,000 characters per text value.
* Results: 100 rows by default, at most 1,000 and 256 KiB; `truncated` says when rows were left out. No paging.
* Time ranges are `24h`, `7d`, `30d`, `90d`, `1y` or `all`, ending now. `contains` is case-sensitive.
* After a failure the source is not contacted for 2 s, doubling up to 60 s. No scheduled refresh yet (P5).
* No redirects, no compressed responses, no HTTP proxy.
* Fields named like credentials (`password`, `token`, `api_key`, …) are masked unless you `--show` them.

## Adding a connector type

Implement `SourceType` (`services/agent/src/core/connectors.ts`): a closed configuration schema, secret slot
names, and `open()` returning tables. It gets only `secret`, `fetch` and `readFile`, bound to its
configuration. Types are built in; third-party code is not loaded. `test/core.test.ts` adds a fake type with
no change to the query engine, contracts or MCP code.

## Dashboards and workspaces

The Core stores validated, revisioned definitions (`agent.documents`); a write with a stale revision is
refused. Nothing can create them yet except code and tests (MCP tools: P3; app: P5).

## The older connectors

`connectors` in `agent.json` (`agent-status`, `json-file`, `http-json`) still work as in Phase 1 over
`connector.*`. One change: their `http-json` now uses the same network guard, so a local or private URL needs
`"allowPrivate": true` in its options.
