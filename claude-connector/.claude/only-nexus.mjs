// PreToolUse hook: in this folder only Nexus MCP tools (and ToolSearch, which loads them) may run.
// Exit code 2 blocks the call. Anything unreadable is blocked too.
let input = "";
process.stdin.on("data", (chunk) => (input += chunk));
process.stdin.on("end", () => {
  let name = "";
  try { name = String(JSON.parse(input).tool_name); } catch { /* stays blocked */ }
  if (name === "ToolSearch" || name.startsWith("mcp__nexus-poc__")) process.exit(0);
  process.stderr.write("Blocked: this workspace only allows Nexus MCP tools.\n");
  process.exit(2);
});
