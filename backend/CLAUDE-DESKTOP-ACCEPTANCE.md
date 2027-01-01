# Claude Desktop acceptance test (about 10 minutes)

You need: Claude Desktop on a paid plan, the Nexus phone app, and a SECOND Nexus sign-in whose e-mail differs from the Claude e-mail. Reply with one PASS/FAIL per step, plus what you saw in step 2.

1. **Add.** Open https://your-node.your-tailnet.ts.net/connect and click "Add Nexus to Claude". PASS: Claude opens Add custom connector with name "Nexus" and a URL ending `/mcp`. Confirm.
2. **Recognizable.** Open Customize > Connectors. PASS: "Nexus" is listed. Write down exactly how it looks: label (custom?), icon (none / letter / the blue "N").
3. **Authenticate independently.** Click Connect. PASS: a Nexus sign-in (Clerk) opens; sign in with the second Nexus e-mail (not your Claude e-mail); Claude shows connected.
4. **Tools in a chat.** New chat, "+" > Connectors, turn Nexus on. PASS: these six tools are listed and allowed: Connection status, Get the dashboard format, List destinations, List my data sources, Propose a dashboard for approval, Propose a data source for approval.
5. **Propose, approve on the phone.** Attach a small CSV; ask "Create a dashboard from this". PASS: Claude says the proposal is pending; it appears in the Nexus app signed in as the second account; approve it there. Claude cannot approve it.
6. **Isolation.** Sign your own main Nexus account in on another phone. PASS: it does not see the second account's proposal or dashboard.
