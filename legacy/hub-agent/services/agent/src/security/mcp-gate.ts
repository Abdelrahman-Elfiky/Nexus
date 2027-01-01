/**
 * The only door for MCP tool calls: permission, then input validation, then (in P2/P3) execution.
 * Nothing is executed yet, so an accepted call answers "not implemented".
 */
import { schemaViolation, validateDocument, type AiAccessLevel, type Contracts, type Schema } from "@nexus/protocol";
import type { PublicMcpToken } from "./mcp-tokens.js";

interface ToolSpec { name: string; inputSchema: Schema; permission: string; approval: boolean }

export type McpVerdict =
  | { ok: true; tool: string; input: Record<string, unknown>; approvalRequired: boolean }
  | { ok: false; status: number; error: "not_found" | "invalid" | "permission_required"; path?: string };

/** Parameter schema of a declared action, or undefined when there is no such action. */
export type ActionLookup = (sourceId: string, actionId: string) => Schema | undefined;

export type LevelLookup = (sourceId: string) => AiAccessLevel;

export function authorizeToolCall(token: PublicMcpToken, tool: unknown, inputJson: string, contracts: Contracts, actions: ActionLookup, level: LevelLookup): McpVerdict {
  const spec = (contracts.tools?.tools as ToolSpec[] | undefined)?.find((t) => t.name === tool);
  if (!spec) return { ok: false, status: 404, error: "not_found" };
  if (spec.permission !== "none" && !(token.permissions as string[]).includes(spec.permission)) {
    return { ok: false, status: 403, error: "permission_required" };
  }
  const v = validateDocument("tool", inputJson, contracts, { name: spec.name });
  if (!v.ok) return { ok: false, status: 400, error: "invalid", path: v.path };
  const source = v.value.sourceId as string | undefined;
  if (typeof source === "string") {
    const granted = level(source);
    // A hidden source looks exactly like one that does not exist.
    if (granted === "hidden") return { ok: false, status: 404, error: "not_found" };
    if (spec.name === "data_query") {
      const q = v.value.query as { aggregates?: unknown[] };
      const needsRows = !(q.aggregates && q.aggregates.length > 0);
      if (granted !== "rows" && (needsRows || granted !== "aggregates")) return { ok: false, status: 403, error: "permission_required" };
    }
  }
  if (spec.name === "action_request") {
    const schema = actions(v.value.sourceId as string, v.value.actionId as string);
    if (!schema) return { ok: false, status: 404, error: "not_found" };
    const bad = schemaViolation(v.value.params ?? {}, schema);
    if (bad) return { ok: false, status: 400, error: "invalid", path: bad.replace("$", "$.params") };
  }
  return { ok: true, tool: spec.name, input: v.value, approvalRequired: spec.approval };
}
