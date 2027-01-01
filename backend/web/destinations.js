// The destination library and Quick Open. This page lists and edits the registry; its Open action only navigates to the
// viewer route (#/v/<id>), which does the loading through the server-checked ticket flow. Nothing here loads a website itself. Every piece of text from the server goes into the page as text, never as markup.
import { h } from "./render.js";

const MODE_LABEL = { unknown: "Not set", frame: "Allows embedding (your note)", window: "Needs its own window (your note)" };
const host = (url) => { try { return new URL(url).host; } catch { return url; } };
/** The one place an Open link is made: only a well-formed id ever reaches the address. No address of a website is involved. */
export const openHref = (id) => (typeof id === "string" && /^[A-Za-z0-9_-]{1,64}$/.test(id) ? `#/v/${id}` : null);
const on = (node, handlers) => { node.on = handlers; return node; };
const fieldOf = (path) => ({ "$.name": "name", "$.url": "url", "$.description": "description", "$.mode": "mode", "$.groupIds": "g" })[path] ?? (path?.startsWith("$.aliases") ? "aliases" : null);

/** Words typed into search must all appear somewhere in the item. */
export const normalize = (s) => String(s).normalize("NFKC").toLocaleLowerCase("en").replace(/\s+/g, " ").trim();
export function rank(item, query) {
  const words = normalize(query).split(" ").filter(Boolean);
  if (!words.length) return 1;
  const names = [item.name, ...(item.aliases ?? [])].map(normalize);
  const all = [...names, normalize(item.host ?? ""), ...(item.groups ?? []).map(normalize), normalize(item.description ?? "")].join(" \n ");
  if (!words.every((w) => all.includes(w))) return 0;
  const q = words.join(" ");
  if (names.includes(q)) return 4;
  if (names.some((n) => n.startsWith(q))) return 3;
  return names.some((n) => words.every((w) => n.includes(w))) ? 2 : 1;
}

/**
 * Quick Open: a search box over the user's own destinations, dashboards and workspaces. It is search, not an assistant:
 * it matches text and jumps to a page, nothing is sent to any AI.
 */
export function quickOpen({ get, toDom }) {
  const dialog = document.createElement("dialog");
  dialog.className = "quick";
  dialog.setAttribute("aria-labelledby", "quick-title");
  document.body.appendChild(dialog);
  let items = [], status = "";

  const render = () => {
    const query = dialog.querySelector("input")?.value ?? "";
    const shown = items.map((i) => [rank(i, query), i]).filter(([r]) => r > 0).sort((a, b) => b[0] - a[0] || a[1].name.localeCompare(b[1].name)).slice(0, 12).map(([, i]) => i);
    const list = dialog.querySelector("ul");
    list.replaceChildren(...(shown.length ? shown.map((i) => toDom(h("li", {}, on(h("button", { type: "button", "data-href": i.href },
      h("span", { class: "q-name" }, i.name), h("span", { class: "q-kind" }, i.kind), h("span", { class: "q-sub" }, i.sub ?? "")), { click: () => go(i.href) }))))
      : [toDom(h("li", { class: "empty" }, status || (query ? "Nothing matches." : "Nothing to search yet.")))]));
  };
  const go = (href) => { dialog.close(); location.hash = href; };

  dialog.addEventListener("keydown", (e) => {
    const buttons = [...dialog.querySelectorAll("ul button")];
    const at = buttons.indexOf(document.activeElement);
    if (e.key === "ArrowDown") { e.preventDefault(); (buttons[at + 1] ?? buttons[0])?.focus(); }
    else if (e.key === "ArrowUp") { e.preventDefault(); if (at <= 0) dialog.querySelector("input").focus(); else buttons[at - 1].focus(); }
    else if (e.key === "Enter" && document.activeElement === dialog.querySelector("input")) { e.preventDefault(); buttons[0]?.click(); }
  });
  dialog.addEventListener("click", (e) => { if (e.target === dialog) dialog.close(); });

  async function open() {
    if (dialog.open) return;
    items = []; status = "Loading…";
    const input = on(h("input", { type: "search", "aria-label": "Search destinations, dashboards and workspaces", placeholder: "Search by name, alias or group", autocomplete: "off", spellcheck: "false" }), { input: render });
    dialog.replaceChildren(toDom(h("div", {},
      h("h2", { id: "quick-title" }, "Quick Open"),
      h("p", { class: "muted" }, "Search your destinations, dashboards and workspaces. This is search, not an AI assistant."),
      input, h("ul", { class: "quick-list" }), h("p", { class: "muted small" }, "Up and Down to move, Enter to open, Esc to close."))));
    dialog.showModal();
    render();
    const [dest, groups, boards, spaces] = await Promise.allSettled([get("/api/destinations"), get("/api/groups"), get("/api/dashboards"), get("/api/workspaces")]);
    const name = new Map((groups.value ?? []).map((g) => [g.id, g.name]));
    items = [
      ...(dest.value ?? []).map((d) => ({ name: d.name, aliases: d.aliases, host: host(d.url), description: d.description, groups: d.groupIds.map((g) => name.get(g)).filter(Boolean), kind: "Destination", sub: host(d.url), href: `#/destinations/${d.id}` })),
      ...(boards.value ?? []).map((d) => ({ name: d.title, kind: "Dashboard", sub: "Built-in", href: `#/d/${d.id}` })),
      ...(spaces.value ?? []).map((w) => ({ name: w.title, kind: "Workspace", sub: "Built-in", href: `#/w/${w.id}` })),
    ];
    status = [dest, boards, spaces].some((r) => r.status === "rejected") ? "Some results could not be loaded." : "";
    render();
  }
  return { open, destroy: () => dialog.remove() };
}

/** The Destinations page. It owns its own region of the page and redraws only when its own data changes. */
export function mountDestinations(container, { call, toDom, selected }) {
  const state = { destinations: [], groups: [], loading: true, error: "", editing: null, flash: "", selected };
  const groupName = (id) => state.groups.find((g) => g.id === id)?.name;
  const say = (text) => { state.flash = text; };
  const problem = (e) => e.detail?.message ?? (e.status === 401 ? "Please sign in again." : e.status === 403 ? "You are not allowed to do that." : "Could not reach Nexus. Nothing was changed.");

  // `keepError`: a failed action has just set state.error and the reload must not wipe it before anyone reads it.
  async function load(keepError = false) {
    try {
      [state.destinations, state.groups] = await Promise.all([call("/api/destinations"), call("/api/groups")]);
      if (!keepError) state.error = "";
    } catch (e) { state.error = problem(e); }
    state.loading = false;
    draw();
  }

  async function submitDestination(event) {
    event.preventDefault();
    const form = event.target, data = new FormData(form), existing = state.destinations.find((d) => d.id === state.editing);
    const body = { name: data.get("name"), url: data.get("url"), description: data.get("description"), mode: data.get("mode"), groupIds: data.getAll("g"),
      aliases: String(data.get("aliases")).split(/[,\n]/).map((a) => a.trim()).filter(Boolean) };
    const button = form.querySelector("button[type=submit]");
    button.disabled = true;
    try {
      await (existing ? call(`/api/destinations/${existing.id}`, "PUT", { ...body, revision: existing.revision }) : call("/api/destinations", "POST", body));
      say(existing ? `Saved “${body.name}”.` : `Added “${body.name}”.`);
      state.editing = null;
      await load();
    } catch (e) {
      button.disabled = false;
      const msg = form.querySelector(".form-error");
      msg.textContent = problem(e);
      const target = fieldOf(e.detail?.path);
      for (const i of form.querySelectorAll("[aria-invalid]")) i.removeAttribute("aria-invalid");
      const input = target && form.querySelector(`[name=${target}]`);
      if (input) { input.setAttribute("aria-invalid", "true"); input.focus(); }
    }
  }

  async function remove(d) {
    if (!confirm(`Delete “${d.name}”?\n\nThis removes the entry from Nexus only. The website itself is not touched.`)) return;
    let failed = false;
    try { await call(`/api/destinations/${d.id}`, "DELETE"); say(`Deleted “${d.name}”.`); state.selected = null; } catch (e) { state.error = problem(e); failed = true; }
    await load(failed);
  }

  const input = (name, label, attrs = {}, value = "") => h("label", { class: "control" }, h("span", {}, label), h("input", { name, value, ...attrs }));

  function form() {
    const d = state.destinations.find((x) => x.id === state.editing);
    return on(h("form", { class: "dest-form", "aria-label": d ? `Edit ${d.name}` : "Add destination" },
      h("h3", {}, d ? `Edit “${d.name}”` : "Add destination"),
      input("name", "Name", { required: true, maxlength: 60, autocomplete: "off" }, d?.name ?? ""),
      input("url", "Website address", { required: true, type: "url", placeholder: "https://dashboard.example.com", autocomplete: "off", spellcheck: "false" }, d?.url ?? ""),
      input("description", "Description (optional)", { maxlength: 200 }, d?.description ?? ""),
      input("aliases", "Aliases (separate with commas)", { placeholder: "nl, growth board", autocomplete: "off" }, d?.aliases.join(", ") ?? ""),
      h("label", { class: "control" }, h("span", {}, "How it should open (your note; Nexus does not check it yet)"),
        h("select", { name: "mode" }, Object.entries(MODE_LABEL).map(([v, t]) => h("option", { value: v, ...((d?.mode ?? "unknown") === v ? { selected: true } : {}) }, t)))),
      state.groups.length ? h("fieldset", {}, h("legend", {}, "Groups"), state.groups.map((g) => h("label", { class: "check" },
        h("input", { type: "checkbox", name: "g", value: g.id, ...(d?.groupIds.includes(g.id) ? { checked: true } : {}) }), g.name))) : null,
      h("p", { class: "form-error error", role: "alert" }),
      h("div", { class: "actions" }, h("button", { type: "submit" }, d ? "Save" : "Add"), on(h("button", { type: "button" }, "Cancel"), { click: () => { state.editing = null; draw(); } }))),
      { submit: submitDestination });
  }

  function table() {
    if (!state.destinations.length) return h("div", { class: "empty-state" }, h("h3", {}, "No destinations yet"),
      h("p", { class: "muted" }, "Add the websites and dashboards you use. They stay where they are; Nexus only remembers the address."));
    return h("div", { class: "scroll" }, h("table", { class: "dest-table" },
      h("thead", {}, h("tr", {}, ["Name", "Address", "Aliases", "Groups", "Opens", ""].map((t) => h("th", { scope: "col" }, t)))),
      h("tbody", {}, state.destinations.map((d) => h("tr", { id: `d-${d.id}`, ...(state.selected === d.id ? { class: "selected", "aria-current": "true" } : {}) },
        h("td", {}, h("strong", {}, d.name), d.description ? h("div", { class: "muted small" }, d.description) : null),
        h("td", {}, host(d.url)),
        h("td", {}, d.aliases.join(", ") || "—"),
        h("td", {}, d.groupIds.map((g) => groupName(g)).filter(Boolean).map((g) => h("span", { class: "badge" }, g)), d.groupIds.length ? null : "—"),
        h("td", {}, MODE_LABEL[d.mode]),
        h("td", { class: "row-actions" },
          h("a", { class: "button-link", href: openHref(d.id) ?? "#/destinations", "aria-label": `Open ${d.name}` }, "Open"),
          on(h("button", { type: "button", "aria-label": `Edit ${d.name}` }, "Edit"), { click: () => { state.editing = d.id; state.selected = d.id; draw(); } }),
          on(h("button", { type: "button", "aria-label": `Delete ${d.name}` }, "Delete"), { click: () => remove(d) })))))));
  }

  function groups() {
    const act = async (fn, ok) => { let failed = false; try { await fn(); say(ok); } catch (e) { state.error = problem(e); failed = true; } await load(failed); };
    return h("section", { "aria-labelledby": "groups-h" }, h("h2", { id: "groups-h" }, "Groups"),
      h("p", { class: "muted" }, "Labels for organizing destinations. Deleting a group never deletes a destination."),
      state.groups.map((g) => on(h("form", { class: "group-row", "aria-label": `Group ${g.name}` },
        h("input", { name: "name", value: g.name, maxlength: 40, "aria-label": `Name of group ${g.name}`, required: true }),
        h("button", { type: "submit" }, "Rename"),
        on(h("button", { type: "button", "aria-label": `Delete group ${g.name}` }, "Delete"), { click: () => { if (confirm(`Delete the group “${g.name}”? Its destinations stay.`)) act(() => call(`/api/groups/${g.id}`, "DELETE"), `Deleted the group “${g.name}”.`); } })),
        { submit: (e) => { e.preventDefault(); act(() => call(`/api/groups/${g.id}`, "PUT", { name: new FormData(e.target).get("name"), revision: g.revision }), "Renamed the group."); } })),
      on(h("form", { class: "group-row", "aria-label": "New group" },
        h("input", { name: "name", placeholder: "New group", maxlength: 40, "aria-label": "New group name", required: true }), h("button", { type: "submit" }, "Add group")),
        { submit: (e) => { e.preventDefault(); act(() => call("/api/groups", "POST", { name: new FormData(e.target).get("name") }), "Added the group."); } }));
  }

  function view() {
    return h("div", { class: "destinations" },
      h("h1", {}, "Destinations"),
      h("p", { class: "muted" }, "The websites and dashboards you use. You add and change them here; Claude cannot. Open shows a destination inside Nexus."),
      state.flash ? h("p", { class: "flash", role: "status" }, state.flash) : null,
      state.error ? h("p", { class: "error", role: "alert" }, state.error) : null,
      state.loading ? h("p", { class: "muted" }, "Loading…")
        : [state.editing === null ? on(h("button", { type: "button" }, "Add destination"), { click: () => { state.editing = "new"; state.flash = ""; draw(); } }) : form(), table(), groups()]);
  }

  function draw() {
    container.replaceChildren(toDom(view()));
    const first = container.querySelector(".dest-form input[name=name]");
    if (first) first.focus();
    if (state.selected) container.querySelector(`#d-${CSS.escape(state.selected)}`)?.scrollIntoView({ block: "nearest" });
    state.flash = "";
  }

  load();
  return { select(id) { if (id !== state.selected) { state.selected = id; if (state.editing === null && !state.loading) draw(); } } };
}
