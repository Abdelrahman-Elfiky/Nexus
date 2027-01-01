// Safe labels for ordinary logs and dry-run records (B-5.2.2). Pure: no I/O, no state.
//   clientLabel(id): a short, deterministic SHA-256 label of a verified MCP client id, never the raw id (a client id can be a
//                    metadata URL with a query string). A pseudonym, not a secret: a known id can be hashed and matched.
//   toolLabel(name): the name only if it is a tool Nexus registers (the fixed classification table), else "unknown".
import { createHash } from "node:crypto";
import { classify, isClientId } from "./egress-policy.mjs";

export const clientLabel = (clientId) => (isClientId(clientId) ? `c_${createHash("sha256").update(`nexus-egress-dryrun|${clientId}`).digest("hex").slice(0, 16)}` : null);
export const toolLabel = (name) => (classify(name) !== undefined ? /** @type {string} */ (name) : "unknown");
