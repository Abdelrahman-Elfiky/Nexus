# Proposed documentation updates (not applied)

Draft text for review. Apply after the architecture is approved. Nothing else in these files changes until the phase that
changes the behaviour. Design: [`architecture-v2.md`](architecture-v2.md).

## `README.md` — replace the introduction and status block

> # Nexus
> A universal, MCP-powered dashboard platform. Connect your sources, ask Claude to build dashboards from them, and view
> one or many at once in the Nexus app. Values go from your sources to your screen; by default Claude sees only names and
> field types.
>
> **Status: architecture v2.** The protocol libraries, the Hub and an earlier task-control agent exist and are tested on
> Windows with a mocked Claude SDK. The MCP server, dashboards and app **are not built yet**. Known security gaps in the
> existing code are listed in [`docs/architecture-v2.md`](docs/architecture-v2.md) §11; **do not expose the Hub publicly.**

## `PROJECT_PLAN.md`

1. Replace the header status with:
   > Status: architecture v2 approved; next: P1 (contracts), P1S (security fixes) · Product and roadmap:
   > [`docs/architecture-v2.md`](docs/architecture-v2.md). Sections marked *historical* describe the earlier product.
2. Replace §2 (architecture), §4 (protocols preview) and §6 (phases) with one line each pointing to architecture-v2
   §2–§7 and §13.
3. Mark §12, §13 and earlier §9 entries *historical*; keep them unchanged as the record.
4. In §8 add: D2 (API keys, Claude Code hooks) applies only to the frozen task module; add the four decisions of
   architecture-v2 §15.

## `docs/agent.md` — add at the top, leave the rest as the record of the existing code

> **Scope change (2026-12-16).** This describes the existing agent. Its identity, pairing, permissions, secrets and audit
> parts become Nexus Core services. Task control, Claude profiles, hooks and declared commands become a **frozen, optional
> module, disabled by default** (the disabling itself is not implemented yet).
> **Known gaps, not yet fixed:** commands sent while the agent is offline can run up to 7 days later (§5 below describes
> this as a feature); the local control token can approve actions and is readable by any program of your user; the Hub
> accepts any key. See architecture-v2 §10a–10c.
