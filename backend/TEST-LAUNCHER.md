# Test launcher (not started yet)

`scripts/test-launcher.mjs` runs the real Nexus server with a **test-only** conversation provider. The provider is not Claude and not an AI: it understands only `list destinations`, `open <name>` and `status`, makes no network call, and labels everything `TEST PROVIDER — NOT CLAUDE`.

Start (PowerShell, from `D:\nexus-poc`, with no AI-provider credential variable set):

    $env:NEXUS_TEST_LAUNCHER = "1"; node scripts\test-launcher.mjs

- Page: `http://localhost:8795/app/` (listens on 127.0.0.1:8795 only). The normal server on 8787 is never touched.
- Data: `.state-test-launcher\` only. `data\` is never read or written; register destinations again in this environment.
- Sign-in: the existing Clerk flow, unchanged. Nothing opens a browser or signs in for you.
- Stops on Ctrl+C or after two hours. It refuses to start in production, without `NEXUS_TEST_LAUNCHER=1`, with any argument, or when an AI credential variable (for example `ANTHROPIC_API_KEY`) is set.
