# Remaining owner-only actions (consolidated)

The portal (https://claude.ai/directory/manage -> Submit new -> MCP connector, signed in as you) was populated on 2027-01-01 through step 7 with everything in `SUBMISSION-READY-CONTENT.md`. Its review page blocks submission on exactly three items, all yours:

1. **Support** (listing step): an e-mail address or support URL. Required by the portal.
2. **Personal health data** (data-handling step): health data CAN be uploaded and is stored unencrypted, so "No" is not defensible; choose "Other / depends on configuration" or "Yes". Reasoning and safeguards: `HEALTH-DATA-ASSESSMENT.md`. The declaration is yours.
3. **Policy acknowledgements** (compliance step): read and tick all seven yourself. The tool descriptions have been rewritten to be factual (no instructions to the model, no other tool named) and a test enforces it, so that acknowledgement can be read against the current text.

Also, before pressing Submit:
- Primary contact: the portal prefilled the contact from your Claude account; enter the full name you want shown. Privacy and support e-mail are yours.
- `legal/privacy-policy.md`: replace every `[OWNER ...]` marker. `/privacy` then goes live by itself; the portal's privacy URL (`.../privacy`) is already entered and returns 404 until then.
- "Tested with MCP Inspector" is unticked (it is an attestation of yours; the Claude Desktop test in `CLAUDE-DESKTOP-ACCEPTANCE.md` covers it).
- The earlier portal draft was kept only in the Chrome tab I used; that tab is gone from my session and the portal stores no draft on its side (it lists "0 submissions"). After the refresh above, re-entering takes about 5 minutes from `SUBMISSION-READY-CONTENT.md`, which now follows the portal's own field order and labels.
- **Refresh the cached tool list (one step):** in Claude open Customize > Connectors > Nexus, choose Disconnect and then Connect again (this keeps the connector, it does not delete it or anyone's data; the docs do not state that reconnecting refreshes tools, so verify in the portal). If the portal still shows old text, remove and re-add the connector using the install link on `/connect`. Claude in Chrome cannot open those pages. Only then start the portal form; it captures the tool list when you pick the connector.

- Policy markers still open in `legal/privacy-policy.md`: date, your name, e-mail, country (Egypt provisional), legal rights text, minimum age, how changes are announced. Retention of conversations and security records is now stated as current behavior (no automatic expiry), not as a promise.

## Nexus panel in Claude (MCP Apps): real-account test needed

Run the steps in `CLAUDE-APPS-ACCEPTANCE.md` with a second, independent person. Until steps 6 and 7 (side panel, Pin to sidebar) pass on a real account, nothing may claim those features. Customers who already granted only T1 must re-allow T2 on the phone before `dashboard_overview` works for them.
