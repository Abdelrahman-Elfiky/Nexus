/** P2 verification: IPv6, alternate address spellings, DNS rebinding and redirects against the guard. */
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { classifyAddress, guardedGet, type Resolver } from "../src/core/net.js";

let v4: Server;
let v6: Server | undefined;
let p4 = 0;
let p6 = 0;
let other: Server;
let otherPort = 0;
let hits4 = 0;
let hits6 = 0;
let otherHits = 0;
let redirect: { status: number; to: string } | undefined;

const listen = (s: Server, host: string) => new Promise<number>((res, rej) => {
  s.once("error", rej);
  s.listen(0, host, () => res((s.address() as AddressInfo).port));
});

beforeAll(async () => {
  v4 = createServer((_q, r) => {
    hits4++;
    if (redirect) return void r.writeHead(redirect.status, { location: redirect.to }).end();
    r.end("[]");
  });
  p4 = await listen(v4, "127.0.0.1");
  other = createServer((_q, r) => { otherHits++; r.end("[]"); });
  otherPort = await listen(other, "127.0.0.1");
  v6 = createServer((_q, r) => { hits6++; r.end("[]"); });
  p6 = await listen(v6, "::1").catch(() => { v6 = undefined; return 0; });
});
afterEach(() => { hits4 = hits6 = otherHits = 0; redirect = undefined; });
afterAll(() => { v4.close(); other.close(); v6?.close(); });

const answers = (...a: string[]): Resolver => async () => a.map((address) => ({ address, family: address.includes(":") ? 6 : 4 }));
const get = (url: string, allowPrivate: boolean, resolve?: Resolver) =>
  guardedGet({ url, allowPrivate, timeoutMs: 1000, maxBytes: 1024, ...(resolve ? { resolve } : {}) }, url);
const refused = async (url: string, allowPrivate: boolean, resolve?: Resolver) =>
  expect(get(url, allowPrivate, resolve), url).rejects.toMatchObject({ code: expect.stringMatching(/forbidden|invalid/) });

describe("IPv6", () => {
  it("reaches ::1 only for a source the owner marked private", async () => {
    expect(v6, "this machine has no IPv6 loopback").toBeDefined();
    expect((await get(`http://[::1]:${p6}/`, true)).status).toBe(200);
    expect(hits6).toBe(1);
    for (const host of ["[::1]", "[0:0:0:0:0:0:0:1]", "[0000::0001]"]) await refused(`https://${host}:${p6}/`, false);
    expect(hits6).toBe(1);
  });

  it("refuses every IPv6 way of naming metadata or an embedded IPv4 address, private source or not", async () => {
    const hosts = ["[fe80::1]", "[::ffff:127.0.0.1]", "[::ffff:7f00:1]", "[::ffff:169.254.169.254]", "[::ffff:a9fe:a9fe]", "[::169.254.169.254]",
      "[64:ff9b::a9fe:a9fe]", "[64:ff9b:1::a9fe:a9fe]", "[2002:a9fe:a9fe::1]", "[2001:0:a9fe:a9fe::1]", "[fd00:ec2::254]", "[fd20:ce::254]", "[ff02::1]", "[::]"];
    for (const host of hosts) {
      await refused(`https://${host}/`, false);
      await refused(`http://${host}/`, true);
      await refused("https://name.example.test/", true, answers(host.slice(1, -1)));
    }
    expect(classifyAddress("fe80::1%12")).toBe("forbidden");
  });

  it("refuses unique-local answers unless the source is private, and any bad address in the answer", async () => {
    await refused("https://name.example.test/", false, answers("fd12:3456::1"));
    await refused("https://name.example.test/", false, answers("2606:4700::1111", "::1"));
    await refused("https://name.example.test/", true, answers("127.0.0.1", "fe80::1"));
  });
});

describe("alternate spellings of loopback and metadata", () => {
  it("IPv4 in decimal, hex, octal, short, trailing-dot and full-width forms", async () => {
    const metadata = ["169.254.169.254", "2852039166", "0xa9fea9fe", "0251.0376.0251.0376", "169.254.43518", "169.16689662", "169.254.169.254.", "①⑥⑨.②⑤④.①⑥⑨.②⑤④", "%31%36%39.254.169.254"];
    for (const h of metadata) {
      await refused(`https://${h}/`, false);
      await refused(`http://${h}/`, true);
    }
    for (const h of ["127.1", "017700000001", "0x7f000001", "127.0.0.1.", "0", "0.0.0.0"]) await refused(`https://${h}:${p4}/`, false);
    expect(hits4).toBe(0);
  });

  it("the real resolver's answer for localhost is checked too", async () => {
    await refused(`https://localhost:${p4}/`, false);
    expect(hits4).toBe(0);
  });
});

describe("DNS rebinding", () => {
  it("every request re-checks, so a name that moves to metadata or to this machine is refused", async () => {
    for (const second of ["169.254.169.254", "fd00:ec2::254"]) {
      let calls = 0;
      const moving: Resolver = async () => answers(calls++ === 0 ? "127.0.0.1" : second)("x");
      const url = `http://moving.example.test:${p4}/`;
      expect((await get(url, true, moving)).status).toBe(200);
      await refused(url, true, moving);
    }
    expect(hits4).toBe(2);
    // a public source whose name is re-pointed inward
    await refused("https://public.example.test/", false, answers("127.0.0.1"));
  });
});

describe("redirects", () => {
  it("are never followed, whatever the status or target", async () => {
    const targets = () => [`http://127.0.0.1:${otherPort}/`, "http://169.254.169.254/latest/meta-data", "http://[::1]/", "//169.254.169.254/", "/same-host"];
    let tried = 0;
    for (const status of [301, 302, 303, 307, 308]) {
      for (const to of targets()) {
        redirect = { status, to };
        await expect(get(`http://127.0.0.1:${p4}/`, true)).rejects.toThrow(/redirect/);
        tried++;
      }
    }
    expect(hits4).toBe(tried); // one request each: "/same-host" was not followed either
    expect(otherHits).toBe(0);
  });
});
