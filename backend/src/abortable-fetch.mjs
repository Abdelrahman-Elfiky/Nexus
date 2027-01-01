// Lets one caller cancel the network request made on its behalf by a library that takes no abort signal (the Clerk SDK).
// The SDK keeps the `fetch` that existed when it was loaded, so this module must be imported BEFORE "@clerk/backend".
// Outside withAbort() the replacement changes nothing.
import { AsyncLocalStorage } from "node:async_hooks";

const current = new AsyncLocalStorage();
const underlying = globalThis.fetch;

globalThis.fetch = function fetch(input, init) {
  const signal = current.getStore();
  if (!signal) return underlying(input, init);
  return underlying(input, { ...init, signal: init?.signal ? AbortSignal.any([init.signal, signal]) : signal });
};

/** Runs `fn`; every request it starts, and the reading of its response, is cancelled when `signal` aborts. */
export const withAbort = (signal, fn) => (signal ? current.run(signal, fn) : fn());
