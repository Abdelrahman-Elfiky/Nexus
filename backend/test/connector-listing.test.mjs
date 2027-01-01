// What Claude's connector UI and review see: the server's name, title, description and icon, and every tool's title and hints. Static facts, no customer data.
import { test } from "node:test";
import assert from "node:assert/strict";
import { CONNECTOR, ICON_SVG, installLink, serverIcons, toolAnnotations, toolTitle } from "../src/connector-meta.mjs";
import { TOOL_REGISTRY } from "../src/tool-registry.mjs";

test("every registered tool has a human title and annotations that match what it can do", () => {
  for (const e of TOOL_REGISTRY) {
    const a = toolAnnotations(e.name, e.access);
    assert.ok(a.title && !a.title.includes("_") && a.title.length <= 60, e.name);
    assert.equal(a.openWorldHint, false);
    if (e.access === "read") assert.equal(a.readOnlyHint, true, e.name);
    else assert.equal(a.readOnlyHint, false, e.name);
    if (e.access === "write") assert.equal(a.destructiveHint, true, e.name);
    if (e.access === "propose") assert.equal(a.destructiveHint, false, `${e.name}: a proposal publishes nothing`);
    assert.ok(e.name.length <= 64);
  }
  assert.equal(toolTitle("some_new_tool"), "Some new tool");
});

test("the install link opens Claude's add-connector dialog for the public address and nothing else", () => {
  const u = new URL(installLink("https://nexus.example.test"));
  assert.equal(u.origin + u.pathname, "https://claude.ai/customize/connectors");
  assert.deepEqual([...u.searchParams.keys()].sort(), ["connectorName", "connectorUrl", "modal"]);
  assert.equal(u.searchParams.get("modal"), "add-custom-connector"); assert.equal(u.searchParams.get("connectorName"), "Nexus");
  assert.equal(u.searchParams.get("connectorUrl"), "https://nexus.example.test/mcp");
  assert.equal(serverIcons(undefined), undefined);
  assert.deepEqual(serverIcons("https://nexus.example.test"), [{ src: "https://nexus.example.test/brand/nexus-icon.svg", mimeType: "image/svg+xml", sizes: ["any"] }]);
  assert.ok(CONNECTOR.description.includes("approve") && ICON_SVG.startsWith("<svg"));
});

test("the descriptions Claude reads are factual: no instructions to the model, no orders about what to tell the user, no other tool named", () => {
  const offered = TOOL_REGISTRY.filter((e) => e.surfaces.includes("mcp"));
  assert.equal(offered.length, 7);
  const others = TOOL_REGISTRY.map((e) => e.name);
  for (const e of offered) {
    const d = e.description;
    assert.ok(!/\b(you|your)\b/i.test(d), `${e.name}: addresses the model ("you")`);
    assert.ok(!/\b(tell the user|you must|you should|make sure|never (shorten|summari[sz]e)|do not|don't|always|call [a-z]+_[a-z_]+|use an id|use the id)\b/i.test(d), `${e.name}: contains an instruction`);
    assert.ok(!/[A-Z]{4,} /.test(d.replace(/\b(CSV|JSON|PROPOSE)\b/g, "")), `${e.name}: shouting`);
    for (const other of others) if (other !== e.name) assert.ok(!d.includes(other), `${e.name} names another tool (${other})`);
    assert.ok(!/ignore|previous instructions|system prompt|<|>/.test(d), `${e.name}: hidden-instruction pattern`);
  }
  // the security model stays in the text of every tool that proposes
  for (const n of ["propose_dashboard", "propose_source"]) assert.match(offered.find((e) => e.name === n).description, /approv\w+ .*Nexus mobile app|Nexus mobile app/);
  assert.match(offered.find((e) => e.name === "nexus_status").description, /never in Claude/);
});
