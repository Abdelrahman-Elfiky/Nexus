# Public HTTPS hosting and the real Claude connector (Phase 3): status

**Nothing in this file has been run.** No public host exists, Claude has not been connected, and no claim of production readiness is made.

## Blockers in the code that a public host will hit (found by reading, not by running)
1. `src/app.mjs` `handle`: the Host check accepts only `localhost`, `127.0.0.1`, `[::1]` on the configured port. A public name needs `new URL(resource).host` allowed when `resource` is https and not loopback. 
2. Browser-only routes (consent, destinations) compare `Origin` with `http://${host}`: the web UI over https needs `origin` from `resource`. The phone and Claude do not use these routes.
3. `devLoopback` must stay off (it already refuses non-loopback).
4. The server listens on loopback only. A TLS terminator on the same machine (reverse proxy or a tunnel such as Cloudflare Tunnel) must forward to it; Node should not terminate TLS itself here.
5. `config.json` `resource` and the Clerk audience (`/api/mobile`, `/mcp`) must be the public https origin; Clerk OAuth apps and the mobile build must be re-pointed at it.
6. Release builds of the app have no INTERNET permission; it must be added together with a network security review.

## What I need from you before this can be built and tested
- A public https hostname you control and how it reaches this PC or a server (tunnel account or hosting account).
- Confirmation that exposing `/mcp` and `/api/mobile` publicly is acceptable after the security review in `SECURITY-ISOLATION.md`; egress stays off until you decide.
- For the real Claude test: a Claude account with custom-connector (remote MCP) access, added by you in Claude settings with the public `/mcp` URL (the OAuth consent for Claude is done by you in your browser).
