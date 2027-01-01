# P2 security: sources, queries and the Core's store

**Nexus is not fully secure and not production-ready.** It has had no independent security review. The P1S
limitations in [security-p1s.md](security-p1s.md) all still apply, including: nothing protects against
software running as your Windows user or as administrator; rollback of state cannot be fully detected; and
**two admin devices controlled by the same person do not give independent human approval** — the Core
separates identities, not people.

Claude task control and declared commands remain disabled by default.

## Implemented and tested on Windows

| Control | Test |
|---|---|
| Network guard (G8): every resolved address checked, connection pinned to it, link-local/metadata always refused, private only with `--allow-private`, plain http never to a public address, one origin, no redirects, size and time limits | `core.test.ts` |
| File guard: registered project only, traversal and secret-file names refused, re-checked on every read | `core.test.ts` |
| Credentials: DPAPI store, entered on this computer, sent only to the configured source, deleted when the source is re-configured or removed, stripped if the source echoes them | `core.test.ts`, `core-cli.test.ts` |
| Source errors carry fixed text, never response content | `core.test.ts` |
| Ordinary values are not pattern-redacted (G7); secret-named and owner-masked fields are masked before filtering and aggregation | `core.test.ts` |
| AI access levels in the Core: names only by default; aggregates hide groups under 5 and refuse min/max and single rows; hidden fields do not exist | `core.test.ts` |
| Queries are data only; unknown fields refused; prototype names neutralised | `core.test.ts` |
| Stored rows are authenticated; an edited database is refused | `core.test.ts` |
| Source changes need the passphrase and are audited | `core-cli.test.ts` |
| Running agent: names only by default; aggregate and row grants; revocation, disable and removal deny the same requests; re-enabling restores nothing | `e2e-core.test.ts` |
| IPv6, alternate IPv4 spellings, rebinding between requests, redirects | `core-net.test.ts` |

## Not tested

* A real MCP client or a paired device reading a source: neither interface exists yet (P3, P5). Tests use HTTP with a token.
* A real external API, HTTPS with a real certificate (tests use loopback http), IPv6 networking, a real DNS
  rebinding DNS server (a scripted resolver stands in for the system one), a corporate proxy.
* IPv6 beyond the `::1` loopback: no IPv6 network here. NAT64, 6to4, ISATAP and link-local routing are tested only
  as address classification. A real cloud metadata service: none is reachable from this machine.
* macOS and Linux. A second Windows user. Large-file performance.

## The intermittent junction failure in tests

One full run failed with `EPERM` creating a folder junction in test setup. **The cause is not identified.**
Over 9,000 junctions created in parallel here, including the exact test fixture, did not reproduce it. Defender
is not the active antivirus on this machine and logged nothing; **360 Total Security** is installed, and
security software refusing the operation is a likely explanation that has not been verified (its logs were not
examined). Test setup now retries in a new folder with longer pauses and checks that the link leads to its
target; if the link still cannot be made, the tests fail. Nothing is skipped. It may happen again.

## Known limitations

* Masking goes by field name and your list. A credential in an innocently named field is shown to the owner.
  It is pattern-redacted for AI access, which is a second line of defence, not a guarantee.
* A hard link inside a project to a file outside it is not detected (it needs write access as your user).
* An `--allow-private` source can reach any address and port its one configured host resolves to on your network.
* The older `connectors` path still redacts by pattern, so it can alter ids and hashes there.
* `node:sqlite` is experimental in Node 22.

## Aggregate disclosure

**Aggregate access is not anonymity. Treat an aggregate grant as able to reveal individual values.**

What is implemented: no single rows; no `min`/`max`; groups under 5 are left out; a value computed from fewer
than 5 non-empty cells is empty; the number of omitted groups is not reported.

What is **not** protected (the first is pinned by `core-limits.test.ts`):

* Differencing: `sum(all) − sum(all except X)` is X's value. Likewise with ranges and `gt`/`lt` filters.
* Whether a group of 5 or more exists for a filter value, and its group key, which is a real value.
* Repeated queries: there is no query budget, rate limit, noise or overlap detection.

Safeguards for you, today: grant aggregates only on data whose individual rows you would accept that client
learning; hide identifying fields (`source fields --hide-from-ai`), which also removes them from filters; keep
grants short (at most 24 h). Possible later work, **none implemented**: an owner-chosen list of filterable and
groupable fields, a query budget, noise.

## Rollback of stored data

What is implemented: each row of `core.db` is authenticated, so an edited or forged row is refused.

What is **not** detected (pinned by `core-limits.test.ts`): an older copy of `core.db`, or deleted rows. That can
bring back a removed source, an earlier configuration, an earlier enabled state, and **earlier field masks and
hidden fields**. Grants are in `state.json`, so a grant that is still live would then apply to the less
restricted policy. Credentials deleted on removal do not come back. Restoring `core.db`, `state.json` and its
anchor together also restores old grants and tokens, undetected.

Necessary safeguard today: after restoring a backup or suspecting tampering, run `state reset` (drops every
grant and token), then check `source list`. Possible later work, **none implemented**: recording a counter or
digest of `core.db` in the authenticated state would catch restoring `core.db` alone, but not restoring
everything; that needs something this Windows user cannot rewrite.
