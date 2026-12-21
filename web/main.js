// Email-code sign-in with ClerkJS (no Clerk UI package). Clerk keeps the session; this page stores nothing
// and prints nothing. The server verifies every request itself: being signed in here proves nothing to it.
import { start, toDom } from "./app.js";
import { h } from "./render.js";

const root = document.getElementById("app");
const clerk = /** @type {any} */ (window).Clerk;
const show = (...nodes) => root.replaceChildren(toDom(h("div", { class: "signin" }, h("h1", {}, "Nexus"), ...nodes)));
const problem = (e) => e?.errors?.[0]?.longMessage ?? e?.errors?.[0]?.message ?? "Something went wrong. Try again.";

function ask(label, attrs, button, submit, error) {
  const input = h("input", { required: true, ...attrs });
  const form = h("form", {}, h("label", { class: "control" }, h("span", {}, label), input), h("button", { type: "submit" }, button), error ? h("p", { class: "error" }, error) : null);
  form.on = { submit: async (event) => {
    event.preventDefault();
    const value = event.target.querySelector("input").value.trim();
    event.target.querySelector("button").disabled = true;
    try { await submit(value); } catch (e) { ask(label, attrs, button, submit, problem(e)); }
  } };
  show(form);
}

async function finish(attempt) {
  if (attempt.status !== "complete") throw { errors: [{ message: `Sign-in needs a step this page does not support (${attempt.status}).` }] };
  await clerk.setActive({ session: attempt.createdSessionId });
  await enter();
}

const emailFactor = (factors) => factors?.find((f) => f.strategy === "email_code");

async function sendCode(email) {
  const signIn = await clerk.client.signIn.create({ identifier: email });
  const factor = emailFactor(signIn.supportedFirstFactors);
  if (!factor) throw { errors: [{ message: "Email code is not available for this account." }] };
  await signIn.prepareFirstFactor({ strategy: "email_code", emailAddressId: factor.emailAddressId });
  ask("Code from the email", { inputmode: "numeric", autocomplete: "one-time-code" }, "Sign in", async (code) => {
    const attempt = await signIn.attemptFirstFactor({ strategy: "email_code", code });
    // A new browser may require a second email code.
    const second = ["needs_second_factor", "needs_client_trust"].includes(attempt.status) && emailFactor(attempt.supportedSecondFactors);
    if (!second) return finish(attempt);
    await attempt.prepareSecondFactor({ strategy: "email_code", emailAddressId: second.emailAddressId });
    ask("Second code from the email", { inputmode: "numeric", autocomplete: "one-time-code" }, "Confirm", async (again) => finish(await attempt.attemptSecondFactor({ strategy: "email_code", code: again })));
  });
}

async function signOut() {
  // Without redirectUrl Clerk sends the browser to "/", which this server does not serve.
  await clerk.signOut({ redirectUrl: "/app/" });
}

async function enter() {
  if (!clerk.user) return ask("Email", { type: "email", autocomplete: "email" }, "Send code", sendCode);
  // Nexus scopes everything to an organization, so one of the user's own must be active.
  if (!clerk.organization) {
    const first = clerk.user.organizationMemberships?.[0]?.organization.id;
    if (first) await clerk.setActive({ organization: first });
  }
  const stop = start({ getToken: () => clerk.session.getToken(), onSignOut: () => { stop(); signOut(); } });
}

try {
  await clerk.load({ telemetry: false });
  await enter();
} catch {
  show(h("p", { class: "error" }, "Sign-in could not be loaded."));
}
