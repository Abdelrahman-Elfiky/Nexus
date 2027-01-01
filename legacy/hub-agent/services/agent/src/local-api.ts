import { timingSafeEqual } from "node:crypto";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import type { Agent } from "./agent.js";
import { AdminError } from "./security/admin.js";
import { isRole } from "./security/roles.js";
import { ConnectorError } from "./connectors/types.js";

/**
 * Local control API — 127.0.0.1 only, for the CLI and the Claude Code hook relay on this machine.
 *
 *  * The control token (a user-only file) can READ. Every change (pairing, revocation, approvals, MCP
 *    tokens, shutdown) additionally needs the admin passphrase, which no file holds.
 *  * The hook token can only post hook events. MCP tokens work only under /mcp/.
 *  * DNS-rebinding / browser protection: the Host header must be the loopback address and any request
 *    carrying an Origin header is refused (browsers always send it on cross-site requests).
 *  * Bodies are capped at 64 KiB.
 */

export interface LocalApiOptions {
  agent: Agent;
  port: number;
  controlToken: string;
  hookToken: string;
}

const MAX_BODY = 64 * 1024;

function tokenOk(header: string | undefined, expected: string): boolean {
  if (!header?.startsWith("Bearer ")) return false;
  const a = Buffer.from(header.slice(7));
  const b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
}

function readBody(req: IncomingMessage): Promise<unknown> {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks: Buffer[] = [];
    req.on("data", (c: Buffer) => {
      size += c.length;
      if (size > MAX_BODY) {
        reject(new Error("body too large"));
        req.destroy();
        return;
      }
      chunks.push(c);
    });
    req.on("end", () => {
      if (chunks.length === 0) return resolve({});
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString("utf8")));
      } catch {
        reject(new Error("invalid JSON"));
      }
    });
    req.on("error", reject);
  });
}

function send(res: ServerResponse, status: number, body: unknown): void {
  const s = JSON.stringify(body);
  res.writeHead(status, { "content-type": "application/json", "cache-control": "no-store" });
  res.end(s);
}

export class LocalApi {
  private server: Server | undefined;
  port = 0;

  constructor(private readonly o: LocalApiOptions) {}

  async start(): Promise<number> {
    this.server = createServer((req, res) => {
      this.handle(req, res).catch((e: Error) => send(res, 400, { error: e.message }));
    });
    await new Promise<void>((resolve, reject) => {
      this.server!.once("error", reject);
      this.server!.listen(this.o.port, "127.0.0.1", () => resolve());
    });
    this.port = (this.server.address() as AddressInfo).port;
    return this.port;
  }

  async stop(): Promise<void> {
    await new Promise<void>((resolve) => (this.server ? this.server.close(() => resolve()) : resolve()));
    this.server?.closeAllConnections?.();
  }

  private async checkAdmin(passphrase: unknown, route: string): Promise<{ status: number; error: string } | undefined> {
    const a = this.o.agent;
    const deny = (status: number, error: string) => {
      a.audit.append({ action: "admin.denied", outcome: "denied", detail: { route: route.slice(0, 40), status } });
      return { status, error };
    };
    if (typeof passphrase !== "string" || passphrase.length === 0) return deny(401, "the admin passphrase is required");
    try {
      return (await a.admin.verify(passphrase)) ? undefined : deny(401, "wrong passphrase");
    } catch (e) {
      if (e instanceof AdminError) return deny(e.code === "locked" ? 429 : 403, e.message);
      throw e;
    }
  }

  private async handleMcp(req: IncomingMessage, res: ServerResponse, path: string): Promise<void> {
    const a = this.o.agent;
    const token = a.mcpTokens.authenticate(req.headers.authorization!.slice(7));
    if (!token) return send(res, 401, { error: "unauthorized" });
    if (req.method === "GET" && path === "/mcp/whoami") return send(res, 200, token);
    if (req.method !== "POST") return send(res, 404, { error: "not found" });
    const body = (await readBody(req)) as { tool?: unknown; input?: unknown } | null;
    const v = a.authorizeMcp(token, body?.tool, JSON.stringify(body?.input ?? {}));
    if (!v.ok) return send(res, v.status, { error: v.error, ...(v.path ? { path: v.path } : {}) });
    if (v.tool === "action_request") {
      try {
        return send(res, 202, { error: "approval_pending", ...a.requestMcpAction(token, v.input) });
      } catch {
        return send(res, 429, { error: "too many pending approvals" });
      }
    }
    if (a.config.aiRead && ["source_list", "source_describe", "data_query"].includes(v.tool)) {
      try {
        return send(res, 200, await a.readForMcp(token, v.tool, v.input));
      } catch (e) {
        if (!(e instanceof ConnectorError)) throw e;
        const status = { not_found: 404, invalid: 400, forbidden: 403, unavailable: 503, too_large: 413 }[e.code];
        return send(res, status, { error: e.code === "forbidden" ? "permission_required" : e.code });
      }
    }
    return send(res, 501, { error: "unavailable", approvalRequired: v.approvalRequired });
  }

  private async handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const host = req.headers.host ?? "";
    if (host !== `127.0.0.1:${this.port}` && host !== `localhost:${this.port}`) return send(res, 421, { error: "bad host" });
    if (req.headers.origin !== undefined) return send(res, 403, { error: "browser requests are not accepted" });
    const url = new URL(req.url ?? "/", "http://127.0.0.1");
    const a = this.o.agent;

    if (url.pathname === "/hook" && req.method === "POST") {
      if (!tokenOk(req.headers.authorization, this.o.hookToken)) return send(res, 401, { error: "unauthorized" });
      if (!a.activity) return send(res, 404, { error: "not found" });
      return send(res, 200, a.activity.hooks.ingest(await readBody(req)));
    }

    if ((url.pathname === "/mcp/call" || url.pathname === "/mcp/whoami") && req.headers.authorization?.startsWith("Bearer nxm_")) return this.handleMcp(req, res, url.pathname);

    if (!tokenOk(req.headers.authorization, this.o.controlToken)) return send(res, 401, { error: "unauthorized" });
    let body: Record<string, unknown> = {};
    if (req.method === "POST") {
      const { passphrase, ...rest } = ((await readBody(req)) ?? {}) as Record<string, unknown>;
      body = rest;
      // Fail closed: every POST changes something, so every POST needs the passphrase.
      const denied = await this.checkAdmin(passphrase, url.pathname);
      if (denied) return send(res, denied.status, { error: denied.error });
    }
    switch (`${req.method} ${url.pathname}`) {
      case "GET /mcp/tokens":
        return send(res, 200, a.mcpTokens.list());
      case "POST /mcp/tokens": {
        const created = a.mcpTokens.create({ name: body.name, role: body.role, values: body.values, ttlSec: body.ttlSec });
        a.audit.append({ action: "mcp.token.create", outcome: "ok", detail: { token: created.record.id, role: created.record.role, permissions: created.record.permissions.join(",") } });
        return send(res, 200, created);
      }
      case "POST /mcp/tokens/revoke": {
        const revoked = a.revokeMcpToken(String(body.id));
        a.audit.append({ action: "mcp.token.revoke", outcome: "ok", detail: { token: String(body.id).slice(0, 32), revoked } });
        return send(res, 200, { revoked });
      }
      case "GET /grants":
        return send(res, 200, a.grants.list());
      case "POST /auth/check": // the passphrase was already verified above; nothing changes
        return send(res, 200, { ok: true });
      case "POST /grants":
        return send(res, 200, a.setGrant({ principal: body.principal, source: body.source, level: body.level, expiresInSec: body.expiresInSec }, "admin"));
      case "GET /status":
        return send(res, 200, { id: a.id, ...a.status() });
      case "POST /pair": {
        const role = body.role ?? a.config.policy.defaultRole;
        if (!isRole(role)) return send(res, 400, { error: "role must be viewer, operator or admin" });
        const ttl = typeof body.ttlSec === "number" ? body.ttlSec : 300;
        return send(res, 200, await a.link.createOffer(role, ttl));
      }
      case "GET /pair/pending":
        return send(res, 200, a.link.pendingPairings());
      case "POST /pair/confirm": {
        const d = await a.link.confirmPairing(String(body.id), body.accept === true);
        return send(res, 200, d ? { paired: d.id, role: d.role, name: d.name } : { paired: null });
      }
      case "GET /devices":
        return send(res, 200, a.devices().map(({ spk: _s, kpk: _k, ...d }) => d));
      case "POST /devices/revoke":
        return send(res, 200, { revoked: await a.revokeDevice(String(body.id)) });
      case "GET /approvals":
        return send(res, 200, a.approvals.list());
      case "POST /approvals/decide":
        return send(res, 200, a.approvals.decide(String(body.id), body.approve === true));
      case "POST /shutdown":
        send(res, 200, { shuttingDown: true });
        setTimeout(() => void a.shutdown("local request"), 20);
        return;
      case "POST /retire":
        send(res, 200, { retiring: true });
        setTimeout(() => void a.retire(), 20);
        return;
      default:
        return send(res, 404, { error: "not found" });
    }
  }
}
