# Running Nexus from this PC (zero cost) — what can go wrong and what to do

Reality: a Cloudflare **Quick Tunnel** + this Windows PC. It has **no uptime guarantee** and is not production.

| Event | What happens | Recovery |
|---|---|---|
| Windows sleeps (this PC: sleep after 10 min, AC and battery) | Both processes freeze; the tunnel drops. After wake the tunnel usually reconnects to the SAME address, sometimes it does not. Phone and Claude fail meanwhile. | Wake the PC; run `node scripts/nexus-ctl.mjs status`. Proposed (needs your approval): `powercfg /change standby-timeout-ac 0` |
| PC restarts / user logs off | Both processes are gone. The old tunnel address is dead for good. | New tunnel => NEW address: see "New address" below. Data is untouched. |
| Network disconnects | cloudflared retries by itself; the address normally survives short drops. | Wait; `status` shows `public-unreachable` until it is back. |
| cloudflared exits | Address is gone; a new run gives a different one. | "New address" below. |
| Backend crashes | Phone/Claude get errors; tunnel stays up. | `node scripts/nexus-ctl.mjs start-backend --origin <current origin>` (refuses if a backend is already there; never touches data) |

## Check
`node scripts/nexus-ctl.mjs status [--app-origin <origin the phone build uses>] [--connector-origin <origin in Claude>]`
Exit 0 = healthy. Otherwise it names the failing part: `backend-down`, `tunnel-down`, `public-dns`, `public-unreachable`, `origin-mismatch-*`.
Also: `node scripts/check-connector-url.mjs <origin>` shows what Claude sees.

## New address (after any tunnel restart) — all four must agree
1. Start the tunnel: `tools\cloudflared\cloudflared.exe tunnel --no-autoupdate --url http://localhost:8787 > backend\.state\tunnel.log 2>&1`; read the new `https://….trycloudflare.com`.
2. Restart ONLY the backend with that origin (`NEXUS_PUBLIC_ORIGIN`). `data\` is kept.
3. Rebuild the phone app with `--dart-define=NEXUS_API_ORIGIN=<origin>` (and `NEXUS_OAUTH_AUDIENCE=<origin>/api/mobile`) and install over the old one (`adb install -r`, never uninstall).
4. In Claude: remove the connector, add `<origin>/mcp`, sign in, then press Allow in the Nexus app.
Nothing in this procedure resets customer data, workspaces, grants or backups.

## Not available at $0
A stable address, an always-on host and persistent storage together. See the zero-cost assessment.

## Backend-only restart that keeps the public address (prepared 2026-12-30)

Use this to load new backend code. It never touches the tunnel, `data/`, `config.json`, `secrets/`, Clerk or any grant.

1. **Gate (all must pass, otherwise stop):** `curl https://example-app-0000.clerk.accounts.dev/.well-known/openid-configuration` answers 200; `node scripts/nexus-ctl.mjs status --app-origin <current origin>` shows the tunnel process alive and no `public-unreachable`; the full backend suite passes.
2. **Current origin:** read it from the `listening` line of `backend\.state\backend.log`. It must equal the tunnel address in `backend\.state\tunnel.log`. Do not use any other value.
3. **Stop only the backend**, by its PID (the one `status` reports for node), never `taskkill /IM`. The tunnel (cloudflared) keeps running and keeps its address.
4. **Start it:** `node scripts/nexus-ctl.mjs start-backend --origin <current origin>`. It refuses if the port is busy and never starts a tunnel or changes the origin.
5. **Verify:** `node scripts/nexus-ctl.mjs status --app-origin <origin>` is ok; `node scripts/check-connector-url.mjs <origin>` is ok; the log shows `listening` with the same resource.
6. **Real Claude Desktop check (the only proof of reconnect):** on the EXISTING Nexus connector entry choose Disconnect, then Sign in (do not Remove/Add). Then ask Claude to run `nexus_status`. In `backend\.state\backend.log` look for a token-bearing `tool` line for the same user and org (success) or a `refused`/`denied` line with its reason (failure). A `denied ... membership could not be confirmed` now arrives at Claude as a retryable 503.

## After the PC restarts (happened 2026-12-30 12:30) and the only $0 way to stop the address changing

A restart ends the backend and the Quick Tunnel; a Quick Tunnel's address dies with it, so the phone app build and the Claude connector (both pinned to that address) stop working until they are pointed at the new one. `node scripts/nexus-up.mjs` prints the plan (read-only); `node scripts/nexus-up.mjs --go` starts what is missing (new tunnel, then the backend on its address) and prints the new connector URL and exactly what must be updated.

To stop the address from changing, Nexus needs a stable free hostname. Candidates that need only a free account (confirm current terms before relying on them): an ngrok account's free static domain, or Tailscale Funnel's free `*.ts.net` name. Either needs one person to create the account once. The server itself needs no code change: set `NEXUS_PUBLIC_ORIGIN` to that hostname. Until then, Nexus is available only while this PC is on, awake, online and the tunnel has not been restarted.

## Stable address (Tailscale Funnel) - current setup, replaces Quick Tunnel
- Public origin: https://your-node.your-tailnet.ts.net (connector: /mcp). Stored in `.state/public-origin.txt`; never changes across restarts.
- Tailscale runs as a Windows service (starts at boot). Funnel is set once with `tailscale funnel --bg 8787` (persists). First use needs "Funnel" enabled for the tailnet at https://login.tailscale.com/f/funnel?node=nQUvaKESm221CNTRL.
- Backend: scheduled task `NexusBackend` (registered by `scripts/install-startup.ps1`) runs `scripts/nexus-supervisor.mjs` at logon; it restarts the backend after crashes. Windows must be logged in (auto-login recommended); the PC must be awake and online.
- Check: `node scripts/nexus-ctl.mjs status --app-origin <origin>`. Do not start Quick Tunnels (`nexus-up.mjs` is obsolete).

## Reliability architecture (current; supersedes the logon-task text above)
- `scripts/nexus-supervisor.mjs` is the single host process. It starts the backend, restarts it after exit/kill/hang (3 missed health checks), keeps the Tailscale service and Funnel on, writes the rotated log (`backend/.state/backend.log`, 5 MB x 5), and logs connectivity changes (DNS/internet/tunnel). One instance only (lock file); it never kills a process it did not start.
- Boot start: run ONCE `powershell -ExecutionPolicy Bypass -File scripts\install-boot-service.ps1` (UAC + your Windows password, typed only into that window). It registers task `NexusBackend` at Windows startup, whether or not anyone is logged in. A password is required because the Clerk secret is DPAPI-protected for your Windows user.
- Why the earlier tasks died: the "at logon" task ran node in an interactive console; Windows ended it with exit code 0xC000013A (console Ctrl+C/close) when that console went away, and a logoff/restart ends any logon task. The boot task has no console and no login dependence.
- Auth vs outage: if Clerk cannot be reached, /mcp and /api/mobile now answer 503 temporarily_unavailable + Retry-After (never 401), so clients keep their sign-in and retry.
- Not possible on this PC: availability while it is off, asleep, offline or the sleep timer fires. Windows sleep (600 s) must be disabled for 24/7 use: `powercfg /change standby-timeout-ac 0` (not changed by me).

## Verified recovery under the registered task (2026-12-30)
Cold start (Stop/Start-ScheduledTask NexusBackend, Funnel off): local healthy in 22 s, public healthy in 29 s, supervisor re-enabled Funnel itself. Restart: create `.state/restart-backend` (the running supervisor restarts its backend; ~10 s). Sleep on AC disabled (standby/hibernate 0). Not testable without a reboot: the Windows boot trigger itself; not recoverable without admin: a Tailscale service that an administrator stopped by hand.

## Connecting Claude (2026-12-31)
Authorizing Claude through OAuth is the customer's decision to connect: the first verified OAuth call by a workspace OWNER turns on sharing for that workspace and allows the connection (audited like any grant). It happens once per person; anyone with earlier records was marked as already decided at migration; any later choice in the app is theirs. Dashboards still wait for approval on the phone. Pre-change copies of the live data: `data/backups/*.pre-connect-on-authorize.json`.

## Storage engine: JSON or SQLite (switch, verify, roll back)

The store (`data/store.json`) can live in SQLite (`data/store.sqlite`, WAL, `synchronous=FULL`, an owner index, `PRAGMA integrity_check` on every open — a damaged file is refused, never served). Which engine is used is decided by one small marker file, `data/store-backend.json`, that a *verified* migration writes **last**. No marker = JSON, exactly as before. The API, MCP tools and per-customer isolation are unchanged; only where the records live changes.

Check: `node scripts/store-migrate.mjs status` (engine) · `verify` (read-only integrity + digest + record counts).

Switch (the running server does it for you, at its next start, under its single-instance lock, so nothing writes during the switch):

```powershell
node scripts/store-migrate.mjs request-sqlite     # then restart the backend:  node scripts/nexus-ctl.mjs restart  (or touch .state/restart-backend)
node scripts/store-migrate.mjs verify
```

What the migration does, in order: copies `store.json` to `data/backups/store-pre-sqlite-<time>.json` and checks the copy is byte-identical → builds `store.sqlite.migrating` → reads it back and compares a canonical digest and every collection's record count with the original → only then renames it into place → writes the marker. A crash at any point leaves the marker unwritten, so the server stays on JSON; a leftover `*.migrating` file is discarded on the next try. `store.json` is **never** deleted or rewritten by the migration.

Roll back: `node scripts/store-migrate.mjs request-json` and restart. The SQLite contents are exported to `store.json` (the previous JSON is first copied to `data/backups/store-pre-rollback-<time>.json`), the export is compared with the database, then the marker returns to `json` and the database file is renamed `store.sqlite.rolledback-<time>` (kept). If a restart is impossible, the same operations are available directly as `migrate` / `rollback` when no server holds the data folder.

Backups note: `data/backups/store-before-provisioning-*.json` are still plain JSON exports under either engine. Backups sit on the same disk as the data: copy `data/` somewhere else on a schedule that suits you.
