// OBSOLETE. Nexus no longer uses Quick Tunnels. The backend is run by scripts/nexus-supervisor.mjs (boot task "NexusBackend", see RUNBOOK-RUNTIME.md)
// and reached through Tailscale Funnel on a fixed hostname. This stub only prints the current state.
console.log("Quick Tunnel startup was removed. Use: node scripts/nexus-ctl.mjs status --app-origin <stable origin>");
console.log("Backend + Funnel are kept up by the supervisor (scripts/nexus-supervisor.mjs). One-time boot install: scripts/install-boot-service.ps1");
