/**
 * The only way a source connector reaches the network (architecture-v2 §4, gap G8).
 *
 * A fetcher is bound to ONE configured URL's origin. Every address the host resolves to is checked,
 * and the connection is pinned to a checked address, so a name cannot be re-pointed between the check
 * and the connection. Redirects are never followed and no proxy variables are honoured.
 */
import { lookup as dnsLookup } from "node:dns/promises";
import { request as httpRequest } from "node:http";
import { request as httpsRequest } from "node:https";
import { BlockList, isIP, type LookupFunction } from "node:net";
import { ConnectorError } from "../connectors/types.js";

export type AddressClass = "public" | "private" | "forbidden";

export interface Resolved {
  address: string;
  family: number;
}
export type Resolver = (host: string) => Promise<Resolved[]>;

const list = (type: "ipv4" | "ipv6", subnets: [string, number][]) => {
  const b = new BlockList();
  for (const [net, bits] of subnets) b.addSubnet(net, bits, type);
  return b;
};
// Never reachable, even for a source the owner marked as being on the private network.
const NEVER4 = list("ipv4", [["0.0.0.0", 8], ["169.254.0.0", 16], ["224.0.0.0", 4], ["240.0.0.0", 4], ["192.0.0.0", 24], ["192.0.2.0", 24],
  ["198.18.0.0", 15], ["198.51.100.0", 24], ["203.0.113.0", 24], ["168.63.129.16", 32], ["100.100.100.200", 32]]);
const PRIVATE4 = list("ipv4", [["10.0.0.0", 8], ["127.0.0.0", 8], ["172.16.0.0", 12], ["192.168.0.0", 16], ["100.64.0.0", 10]]);
// IPv6 is allow-listed: global unicast is public, unique-local and loopback are private, all else is refused.
const GLOBAL6 = list("ipv6", [["2000::", 3]]);
const SPECIAL6 = list("ipv6", [["2001::", 32], ["2001:db8::", 32], ["2002::", 16]]); // tunnels and documentation
const PRIVATE6 = list("ipv6", [["fc00::", 7], ["::1", 128]]);
const METADATA6 = list("ipv6", [["fd00:ec2::254", 128], ["fd20:ce::254", 128]]);

export function classifyAddress(address: string): AddressClass {
  const family = isIP(address);
  if (family === 4) return NEVER4.check(address) ? "forbidden" : PRIVATE4.check(address) ? "private" : "public";
  if (family !== 6) return "forbidden";
  if (METADATA6.check(address, "ipv6")) return "forbidden";
  if (PRIVATE6.check(address, "ipv6")) return "private";
  return GLOBAL6.check(address, "ipv6") && !SPECIAL6.check(address, "ipv6") ? "public" : "forbidden";
}

export interface FetchPolicy {
  /** The configured URL. Requests to any other origin are refused. */
  url: string;
  /** Set by the owner for a source on this machine or the local network. */
  allowPrivate: boolean;
  timeoutMs: number;
  maxBytes: number;
  resolve?: Resolver;
}

const systemResolve: Resolver = (host) => dnsLookup(host, { all: true, verbatim: true });

/** Static checks, used when a source is configured. */
export function checkSourceUrl(raw: string, allowPrivate: boolean): URL {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new ConnectorError("invalid", "not a URL");
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") throw new ConnectorError("invalid", "only http(s) URLs");
  if (url.username || url.password) throw new ConnectorError("invalid", "credentials do not belong in the URL; store them as a secret");
  if (url.protocol === "http:" && !allowPrivate) throw new ConnectorError("invalid", "plain http is only for sources on the private network (--allow-private)");
  return url;
}

export async function guardedGet(policy: FetchPolicy, target: string, headers: Record<string, string> = {}): Promise<{ status: number; body: Buffer }> {
  const base = checkSourceUrl(policy.url, policy.allowPrivate);
  const url = checkSourceUrl(target, policy.allowPrivate);
  if (url.origin !== base.origin) throw new ConnectorError("forbidden", "request outside the configured host");
  const host = url.hostname.replace(/^\[|\]$/g, "");
  let addresses: Resolved[];
  if (isIP(host)) addresses = [{ address: host, family: isIP(host) }];
  else {
    try {
      addresses = await (policy.resolve ?? systemResolve)(host);
    } catch {
      throw new ConnectorError("unavailable", "source host name does not resolve");
    }
  }
  if (addresses.length === 0) throw new ConnectorError("unavailable", "source host name does not resolve");
  for (const a of addresses) {
    const cls = classifyAddress(a.address);
    if (cls === "forbidden") throw new ConnectorError("forbidden", "source address is not allowed");
    if (cls === "private" && !policy.allowPrivate) throw new ConnectorError("forbidden", "source resolves to a private address (not allowed for this source)");
    // Plain http must stay on the private network, whatever the name says.
    if (cls === "public" && url.protocol === "http:") throw new ConnectorError("forbidden", "plain http to a public address is not allowed");
  }
  const pinned = addresses[0]!;
  const lookup: LookupFunction = (_h, options, cb) => {
    if ((options as { all?: boolean }).all) (cb as unknown as (e: null, a: Resolved[]) => void)(null, [pinned]);
    else cb(null, pinned.address, pinned.family);
  };
  const send = url.protocol === "https:" ? httpsRequest : httpRequest;
  return new Promise((resolve, reject) => {
    const fail = (e: ConnectorError) => { req.destroy(); clearTimeout(timer); reject(e); };
    const req = send(url, { method: "GET", headers: { ...headers, "accept-encoding": "identity" }, lookup, agent: false }, (res) => {
      const status = res.statusCode ?? 0;
      if (status >= 300 && status < 400) return fail(new ConnectorError("unavailable", "source redirected; redirects are not followed"));
      if (res.headers["content-encoding"] && res.headers["content-encoding"] !== "identity") return fail(new ConnectorError("unavailable", "source sent a compressed response"));
      const chunks: Buffer[] = [];
      let size = 0;
      res.on("data", (c: Buffer) => {
        size += c.length;
        if (size > policy.maxBytes) fail(new ConnectorError("too_large", `source response larger than ${policy.maxBytes} bytes`));
        else chunks.push(c);
      });
      res.on("end", () => { clearTimeout(timer); resolve({ status, body: Buffer.concat(chunks) }); });
      res.on("error", () => fail(new ConnectorError("unavailable", "source connection failed")));
    });
    const timer = setTimeout(() => fail(new ConnectorError("unavailable", "source timed out")), policy.timeoutMs);
    req.on("error", (e: NodeJS.ErrnoException) => fail(new ConnectorError("unavailable", `source unreachable (${e.code ?? e.name})`)));
    req.end();
  });
}
