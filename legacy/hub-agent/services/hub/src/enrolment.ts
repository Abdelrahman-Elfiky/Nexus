/**
 * One-time enrolment codes (architecture-v2 §10c). Only the Hub operator can create them (CLI on the
 * Hub machine); there is no network path that does.
 */
import { b64u, randomBytes, sha256, utf8 } from "@nexus/protocol";
import { LIMITS } from "./limits.js";
import type { Store } from "./store.js";

export const enrolmentHash = (code: string): string => b64u(sha256(utf8(code)));

export function createEnrolmentCode(store: Store, now: number, ttlSec: number = LIMITS.enrolmentTtlSec): string {
  const code = b64u(randomBytes(32));
  store.createEnrolment(enrolmentHash(code), now + Math.min(Math.max(ttlSec, 30), 3600));
  return code;
}
