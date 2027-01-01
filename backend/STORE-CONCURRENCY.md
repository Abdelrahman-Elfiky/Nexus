# Store concurrency (finding M7)

Repair of M7, "a disconnect can be lost when two processes write the store". Earlier reports are left as written; where
`SECURITY-ISOLATION.md` calls M7 open, this file is the later word.

## Cause
`store.json` was read, changed in memory and written back with no lock between processes, and every process used the same
temporary file. The server and `src/admin.mjs` are separate processes, so a disconnect or demotion could be overwritten, and
concurrent writes could leave a damaged file.

## Rules now
- Every change to `store.json`, `conversations.json` and the egress switch file holds that file's lock from read to write
  (`src/file-lock.mjs`). New writers of these files must go through it.
- A write a person asks for is decided again inside the store lock (`src/commit.mjs`): token expiry, disconnect or reconnect,
  current membership, current role, ownership.
- A file is replaced through its own temporary file and a rename, retried while Windows refuses it. The store and the switch
  file are flushed to disk first; conversations are not (as before), because a flush took tens of milliseconds per write.
- If the lock cannot be had, the check cannot be made or the write fails, nothing changes. The server answers 503 and
  `admin.mjs` prints `NOT APPLIED`. A damaged file is never reset or written over.

## Replies in progress and membership
- A consent grant belongs to one membership ID. A confirmed "not a member", or a different ID, ends it; adding the person
  again needs fresh consent. Without an ID, no grant can exist.
- Provider text and tool results are held until a lookup begun after they arrived confirms that ID, then written under the store
  lock (`src/turn.mjs`). The lookup is never made while a lock is held.
- A removal, failed lookup or timeout (3 s) stops the reply and discards what was held. Only the status of existing rows changes.
  After a failed lookup the grant stays, but that reply never resumes; only a new message from the person starts another.
- First text is released at once, later text at most once a second. A quiet reply is asked about every 2 s. The provider's gate
  refuses a confirmation older than 5 s.

Limits: revocation is not instantaneous (Clerk's own delay, then up to about 1 s while text flows or 2 s when quiet, plus the
lookup, at most 3 s). A request already sent cannot be taken back, only aborted. Signing out does not tell the server; the reply
runs until the 30 s page grace ends. Each active reply makes up to about 2 lookups a second at tool-free streaming, more with
tools, and Clerk's rate limits must be checked for the deployment; a refused lookup stops the reply. That Clerk issues a new
membership ID when a person is re-added is assumed from its API shape and has not been verified against a real account.

## Runtime
Node.js 22.14 or later (as in `package.json`). The lock uses `node:sqlite`, which needs no flag from 22.13 but is still marked
experimental in Node 22 and prints a warning. Its behavior was tested on Windows 11 with Node 22.14.0 (SQLite 3.47.2). Re-run
`npm test` after upgrading Node.

`<file>.lock` is left beside each file. It holds no data and needs no cleanup.

## Upgrading
Stop the server and any admin or test script first: a process running the old code ignores the lock.

## Limits
- Network and cloud-synced folders, edits by hand and power loss are not covered or tested.
- A missing store file still reads as empty, which forgets disconnects (finding L5, open).
- The provider budget file (`src/providers/budget.mjs`) is not safe for two processes, as its own header says. The server does
  not use it.
- A request holds the store lock while membership is confirmed (at most 3 s). Many writes at once queue, and one that cannot get
  its turn within 5 s is refused. The operator commands wait up to 30 s. SQLite does not guarantee fair turns.

## Tests
`test/store-race.test.mjs` (two processes; fails on the code before this repair) and `test/store-concurrency.test.mjs`
(rechecks, crashes, Windows rename refusal, fail closed, the real `admin.mjs`).
`test/membership.test.mjs` (replies in progress).
