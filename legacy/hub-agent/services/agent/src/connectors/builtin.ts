import { readFileSync, statSync, unwatchFile, watchFile } from "node:fs";
import type { ConnectorSpec } from "../config.js";
import { guardedGet } from "../core/net.js";
import { isRole, type Role } from "../security/roles.js";
import { transform } from "./transform.js";
import { ConnectorError, type Connector, type ConnectorContext, type ConnectorFactory, type NdsDashboard } from "./types.js";

function opt<T>(spec: ConnectorSpec, key: string, check: (v: unknown) => v is T, fallback?: T): T {
  const v = spec.options?.[key];
  if (v === undefined && fallback !== undefined) return fallback;
  if (!check(v)) throw new Error(`connector ${spec.id}: option "${key}" is missing or invalid`);
  return v;
}
const isStr = (v: unknown): v is string => typeof v === "string" && v.length > 0;
const isNum = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);
const isBool = (v: unknown): v is boolean => typeof v === "boolean";

function readRoleOf(spec: ConnectorSpec, fallback: Role): Role {
  const r = spec.options?.readRole;
  return isRole(r) ? r : fallback;
}

function customDashboards(spec: ConnectorSpec, fallback: NdsDashboard[]): NdsDashboard[] {
  const d = spec.options?.dashboards;
  return Array.isArray(d) ? (d as NdsDashboard[]) : fallback;
}

/** Built-in: agent health (no hostname, no paths, no user names). */
const agentStatus: ConnectorFactory = {
  type: "agent-status",
  create(spec, ctx): Connector {
    return {
      id: spec.id, type: "agent-status", title: spec.title ?? "Agent", readRole: "viewer",
      dashboards: () => [{
        nds: 1, id: `${spec.id}.status`, title: spec.title ?? "Agent", refresh: { mode: "push" },
        widgets: [
          { id: "hub", type: "status", title: "Hub connection", bind: "$.hub" },
          { id: "uptime", type: "metric", title: "Uptime", bind: "$.uptimeSec", format: "duration" },
          { id: "devices", type: "metric", title: "Paired devices", bind: "$.devices" },
        ],
      }],
      read: async () => ctx.views.agent(),
      actions: [],
      subscribe(push) {
        return ctx.onCoreChange("agent", () => push(ctx.views.agent()));
      },
    };
  },
};

/**
 * Generic: a JSON file inside a registered project (e.g. a build report, metrics export).
 * options: { project, path, fields?: {name: "dotted.path"}, watch?: boolean, readRole?, dashboards? }
 */
const jsonFile: ConnectorFactory = {
  type: "json-file",
  create(spec, ctx): Connector {
    const project = opt(spec, "project", isStr);
    const path = opt(spec, "path", isStr);
    const watch = opt(spec, "watch", isBool, false);
    const fields = spec.options?.fields;
    const resolved = ctx.guard.resolve(project, path); // validates once at load (allowlist, traversal, links)
    const load = () => {
      const r = ctx.guard.resolve(project, path); // and again on every read (links may change)
      if (statSync(r.real).size > 256 * 1024) throw new ConnectorError("too_large", "source file is larger than 256 KiB");
      let parsed: unknown;
      try {
        parsed = JSON.parse(readFileSync(r.real, "utf8"));
      } catch {
        throw new ConnectorError("unavailable", "source file is not valid JSON");
      }
      return transform(parsed, fields);
    };
    return {
      id: spec.id, type: "json-file", title: spec.title ?? spec.id, readRole: readRoleOf(spec, "viewer"),
      description: `JSON data from project ${project}`,
      dashboards: () => customDashboards(spec, [{ nds: 1, id: `${spec.id}.data`, title: spec.title ?? spec.id, refresh: { mode: watch ? "push" : "poll", intervalSec: 60 }, widgets: [{ id: "data", type: "table", bind: "$" }] }]),
      read: async () => load(),
      actions: [],
      ...(watch ? {
        subscribe(push: (d: unknown) => void) {
          const onChange = () => { try { push(load()); } catch { /* invalid intermediate writes are ignored */ } };
          watchFile(resolved.real, { interval: 500 }, onChange);
          return () => unwatchFile(resolved.real, onChange);
        },
      } : {}),
    };
  },
};

/**
 * Generic: JSON over HTTP(S), fetched BY THE AGENT (third-party credentials stay on the agent).
 * options: { url, allowPrivate?, headerName?, headerSecretRef?, fields?, intervalSec?, timeoutMs?, readRole?, dashboards? }
 * Network access goes through the Core's guard: no redirects, no private addresses unless allowPrivate.
 */
const httpJson: ConnectorFactory = {
  type: "http-json",
  create(spec, ctx): Connector {
    const url = new URL(opt(spec, "url", isStr));
    if (url.protocol !== "https:" && url.protocol !== "http:") throw new Error(`connector ${spec.id}: only http(s) URLs`);
    if (url.username || url.password) throw new Error(`connector ${spec.id}: put credentials in headerSecretRef, not the URL`);
    const headerName = spec.options?.headerName;
    const headerSecretRef = spec.options?.headerSecretRef;
    const intervalSec = opt(spec, "intervalSec", isNum, 0);
    const timeoutMs = opt(spec, "timeoutMs", isNum, 10_000);
    const fields = spec.options?.fields;
    const allowPrivate = opt(spec, "allowPrivate", isBool, false);
    const fetchData = async () => {
      const headers: Record<string, string> = { accept: "application/json" };
      if (isStr(headerName) && isStr(headerSecretRef)) {
        const v = await ctx.secrets.get(headerSecretRef);
        if (!v) throw new ConnectorError("unavailable", "connector credential is not configured on the agent");
        headers[headerName] = v;
      }
      const res = await guardedGet({ url: url.href, allowPrivate, timeoutMs, maxBytes: 1024 * 1024 }, url.href, headers);
      if (res.status < 200 || res.status >= 300) throw new ConnectorError("unavailable", `source returned HTTP ${res.status}`);
      const text = res.body.toString("utf8");
      try {
        return transform(JSON.parse(text), fields);
      } catch {
        throw new ConnectorError("unavailable", "source did not return JSON");
      }
    };
    return {
      id: spec.id, type: "http-json", title: spec.title ?? spec.id, readRole: readRoleOf(spec, "viewer"),
      description: `HTTP JSON source (${url.host})`,
      dashboards: () => customDashboards(spec, [{ nds: 1, id: `${spec.id}.data`, title: spec.title ?? spec.id, refresh: { mode: "poll", intervalSec: intervalSec || 60 }, widgets: [{ id: "data", type: "table", bind: "$" }] }]),
      read: () => fetchData(),
      actions: [],
      ...(intervalSec > 0 ? {
        subscribe(push: (d: unknown) => void) {
          const t = setInterval(() => { fetchData().then(push, () => undefined); }, intervalSec * 1000);
          return () => clearInterval(t);
        },
      } : {}),
    };
  },
};

export function builtinFactories(): ConnectorFactory[] {
  return [agentStatus, jsonFile, httpJson];
}

