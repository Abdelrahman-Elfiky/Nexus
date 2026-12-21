# Cleanup and revocation (in this order)

1. `powershell -ExecutionPolicy Bypass -File D:\nexus-poc\scripts\claude.ps1 mcp logout nexus-poc`
2. If you signed in to Claude: start `claude.ps1` once more and type `/logout`.
3. The test script revokes its own refresh tokens when it finishes. If it was killed, treat those tokens as live
   until the Clerk application is deleted (their behaviour after deletion is measured by the `deletion` test).
4. Stop the server (Ctrl+C) and close the private browser windows.
5. In Clerk: delete both users, both organizations, the OAuth application(s), then the whole application.
6. Delete local state and the folder (asks you to type DELETE):
   `powershell -ExecutionPolicy Bypass -File D:\nexus-poc\scripts\cleanup.ps1`
7. Verify: `Test-Path D:\nexus-poc` prints `False`.
8. Clear the clipboard and clipboard history.

**Not guaranteed:** that revoking or deleting in Clerk invalidates an access token already issued. A JWT access token
can stay valid for up to 1 day. This server is its only audience, so stopping the server ends its use. Deleting
files does not securely erase an SSD.
