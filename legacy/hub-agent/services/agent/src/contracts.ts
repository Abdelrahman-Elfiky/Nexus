/** Loads the normative contract files from protocol/contracts/v1. */
import { readFileSync } from "node:fs";
import type { Contracts, Schema } from "@nexus/protocol";

const load = <T>(name: string): T => JSON.parse(readFileSync(new URL(`../../../protocol/contracts/v1/${name}`, import.meta.url), "utf8")) as T;

export function loadContracts(): Contracts {
  const schemas = ["dashboard", "workspace", "command", "hub-enrolment", "query"].map((n) => load<Schema>(`${n}.schema.json`));
  return {
    schemas: Object.fromEntries(schemas.map((s) => [s.$id as string, s])),
    catalogue: load<Contracts["catalogue"]>("app-methods.json"),
    tools: load<NonNullable<Contracts["tools"]>>("mcp-tools.json"),
  };
}
