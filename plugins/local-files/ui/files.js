// The owner walks one directory at a time. Only an explicit switch or mode change can grant access.
import { confirm, h, Icon, useApi, useCall, useEffect, usePage, useRef, useState } from "/ui/app/sdk-v1.js";

export const sdk = 1;
const nameOf = path => path.split("/").pop() || "Computer";
const parentOf = path => path.slice(0, path.lastIndexOf("/")) || "/";
const modeLabel = { off: "Off", read: "Read only", readwrite: "Read/write" };
const button = (text, onClick, props = {}) => h("button", { type: "button", className: "link", onClick, ...props }, text);

function symbol(folder) {
  return h("svg", { width: 20, height: 20, viewBox: "0 0 24 24", fill: "none", stroke: "currentColor", strokeWidth: 1.7,
    strokeLinejoin: "round", "aria-hidden": true },
    h("path", { d: folder ? "M2 6Q2 4 4 4H10L12 7H20Q22 7 22 9V18Q22 20 20 20H4Q2 20 2 18Z" : "M5 3H14L19 8V21H5ZM14 3V8H19M8 12H16M8 16H14" }));
}

function Browser({ persona, path, initialFilter, go, busy, save, grants }) {
  const [search, setSearch] = useState(initialFilter);
  const [filter, setFilter] = useState(initialFilter);
  const [pages, setPages] = useState([0]);
  useEffect(() => {
    if (filter === search) return;
    const timer = setTimeout(() => { setFilter(search); setPages([0]); }, 180);
    return () => clearTimeout(timer);
  }, [search, filter]);
  const query = new URLSearchParams({ path, persona: persona || "", filter, offset: pages.at(-1) });
  const { data, error, reload } = useApi("browse?" + query);
  const home = data?.home;
  const here = data?.path || path;
  const underHome = home && (here === home || here.startsWith(home + "/"));
  const parts = (underHome ? here.slice(home.length) : here).split("/").filter(Boolean);
  const crumbs = parts.map((name, i) => {
    const target = (underHome ? home : "") + "/" + parts.slice(0, i + 1).join("/");
    return h("span", { key: target }, " / ", target === here ? h("bdi", null, name) : button(name, () => go(target)));
  });
  function row(item, current = false) {
    const { path, kind, locked, rule } = item;
    const folder = kind === "folder";
    const name = nameOf(path);
    const label = current ? "This folder" : name;
    const mode = rule?.mode || "off";
    const on = mode !== "off";
    const source = rule && (rule.persona !== persona ? "All bots" : rule.path !== path ? "From " + nameOf(rule.path) : persona ? "This bot" : "");
    const inside = folder && grants.filter(g => g.persona === persona && g.path.startsWith(path + "/") && g.mode !== "off").length;
    const hint = [locked ? "Browse only" : source, rule && !on ? "Off" : "", inside ? inside + " shared inside" : ""].filter(Boolean).join(" · ");
    const title = h("span", { className: "lf-title" }, h("bdi", null, label), hint && h("small", null, hint));
    return h("li", { key: path, className: "lf-row" + (current ? " lf-current" : "") },
      folder && !current ? button(h("span", { className: "lf-open" }, symbol(true), title, h("span", { "aria-hidden": true }, "›")), () => go(path),
        { className: "lf-name lf-folder", "aria-label": "Open " + name })
        : h("div", { className: "lf-name" }, symbol(folder), title),
      !locked && on && h("select", { value: mode, "aria-label": "Access level for " + label, disabled: busy,
        onChange: e => save(item, e.target.value) }, h("option", { value: "read" }, "Read only"), h("option", { value: "readwrite" }, "Read/write")),
      !locked && h("input", { className: "lf-switch", type: "checkbox", role: "switch", checked: on, disabled: busy,
        "aria-label": "Access to " + label, onChange: () => save(item, on ? "off" : "read") }));
  }

  return h("section", { "aria-label": "File browser", className: "lf-browser" },
    h("div", { className: "lf-bar" },
      h("nav", { "aria-label": "Folder path" },
        button(h(Icon, { name: "home", size: 18 }), () => go(""), { title: "Home", "aria-label": "Home folder" }),
        underHome ? button("Home", () => go("")) : button("Computer", () => go("/")), ...crumbs),
      h("div", { className: "lf-actions" }, underHome && button("Computer", () => go("/")),
      button("Refresh", () => reload()))),
    h("div", { className: "lf-filter" }, h(Icon, { name: "search", size: 17 }),
      h("input", { type: "search", value: search, placeholder: "Filter this folder", "aria-label": "Filter this folder", onChange: e => setSearch(e.target.value) })),
    error ? h("div", { className: "lf-empty", role: "alert" }, error, " ", button("Go up", () => go(parentOf(here))), " · ", button("Try again", () => reload()))
      : !data ? h("div", { className: "lf-empty", role: "status" }, "Loading folder…")
      : h("div", null,
        data.current && h("ul", null, row(data.current, true)),
        data.items.length ? h("ul", { className: "lf-list", key: filter + pages.at(-1), "aria-label": "Files and folders" }, ...data.items.map(x => row(x)))
          : h("div", { className: "lf-empty" }, filter ? "No matching items." : "No visible files or folders."),
        (pages.length > 1 || data.next !== null) && h("div", { className: "lf-bar" },
          button("Previous", () => setPages(pages.slice(0, -1)), { disabled: pages.length === 1 }),
          "Page " + pages.length, button("Next", () => setPages([...pages, data.next]), { disabled: data.next === null }))));
}

export default function LocalFiles() {
  const { persona: fixed } = usePage();
  const read = useApi("grants");
  const call = useCall();
  const [scope, setScope] = useState("");
  const [{ path, initialFilter }, setFolder] = useState({ path: "", initialFilter: "" });
  const saved = useRef(null);
  const top = useRef(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const persona = fixed || scope || null;
  if (read.error || !read.data) return h("p", { className: "muted" }, read.error || "Loading local files…");
  const { bots, grants, history, local } = read.data;
  const who = id => id === null ? "All bots" : bots.find(b => b.id === id)?.name || id;
  const relevant = g => !fixed || g.persona === null || g.persona === fixed;
  const rules = grants.filter(relevant);
  const events = history.filter(relevant);
  function go(path, initialFilter = "") {
    setFolder({ path, initialFilter });
    setError("");
    if (top.current?.getBoundingClientRect().top < 0) top.current.scrollIntoView({ block: "start" });
  }
  function show(g) {
    if (!fixed) setScope(g.persona || "");
    go(parentOf(g.path), nameOf(g.path));
  }
  async function change(body) {
    if (busy) return;
    setBusy(true);
    setError("");
    try { await call("grants", { body }); }
    catch (e) { setError(e.message); }
    finally { setBusy(false); }
  }

  function save({ kind, path, rule }, mode) {
    const all = persona === null;
    const writes = mode === "readwrite";
    const run = () => change({ action: "set", persona, path, kind, mode, previous: rule?.id ?? null, confirmAll: all });
    if (mode === "off" || (!writes && !all)) return run();
    const target = all ? "Every current and future bot, including Admin," : who(persona);
    const permission = writes ? " can create or overwrite text" : " can read text";
    confirm({
      id: "local-grant", title: writes ? "Allow writes?" : "Share with all bots?",
      body: target + permission + (kind === "folder" ? " in this folder and its subfolders" : " in this file") + " (" + path + ")." +
        (writes ? " A fresh run you start alone can write immediately until it reads outside text." : ""),
      confirm: writes ? "Allow writes" : "Share with all bots", cancel: "Cancel", danger: writes, run,
    });
  }

  function reset(g) {
    const all = g.persona === null;
    confirm({ id: "local-reset", title: "Remove this rule?",
      body: "Removing the rule for " + g.path + " may restore inherited access, including writes, for " +
        (all ? "every current and future bot, including Admin" : who(g.persona)) + ".",
      confirm: "Remove rule", cancel: "Cancel", danger: true, run: () => change({ action: "revoke", id: g.id, confirmAll: all }) });
  }
  const label = g => who(g.persona) + " · " + (g.kind === "folder" ? "Folder" : "File") + " · " + modeLabel[g.mode];
  return h("div", { className: "lf-page", ref: top },
    h("div", { className: "lf-scope" },
      fixed || !local ? h("strong", null, fixed ? "Access for " + who(fixed) : "Access for all bots")
        : h("label", null, "Access for ", h("select", { value: scope, disabled: busy, onChange: e => { setScope(e.target.value); setError(""); } },
          h("option", { value: "" }, "All bots"), ...bots.map(b => h("option", { key: b.id, value: b.id }, b.name === b.id ? b.id : b.name + " (" + b.id + ")")))),
      local && rules.length > 0 && button("Saved rules (" + rules.length + ")", () => {
        saved.current.open = true;
        saved.current.scrollIntoView({ block: "nearest" });
      })),
    local ? h("p", { className: "muted" }, "Open a folder to browse. Access starts read only. ",
      persona ? "This bot’s rules override All bots." : "All bots includes Admin and future bots. Personal rules still apply.")
      : h("p", { className: "muted" }, "View only. Browse and change access on an owner device."),
    error && h("p", { className: "error-line", role: "alert" }, error),
    local && h(Browser, { key: JSON.stringify([path, persona, initialFilter]), persona, path, initialFilter, go, busy, save, grants }),
    local && h("p", { className: "muted lf-note" }, "Folders include subfolders and future files. Separate rules stay in effect. Hidden entries and links are excluded."),
    h("details", { className: "lf-saved", ref: saved, open: local ? undefined : true },
      h("summary", null, "Saved rules (" + rules.length + ")"),
      !rules.length && h("p", { className: "muted" }, "No files shared yet."),
      h("ul", null, ...rules.map(g => h("li", { className: "lf-row", key: g.id },
        h("div", { className: "lf-title" }, label(g), h("code", null, g.path)),
        local && button("Show", () => show(g)),
        local && (!fixed || fixed === g.persona) && button("Remove rule", () => reset(g)))))),
    events.length > 0 && h("details", null, h("summary", null, "Recent changes"),
      h("ol", null, ...events.map((g, i) => h("li", { key: i },
        new Date(g.at).toLocaleString(), " · ", g.action === "revoke" ? "Removed" : "Set", " · ", label(g), h("code", null, g.path))))),
    h("details", null, h("summary", null, "How access works"),
      h("p", null, "Choose Read/write to let bots create or overwrite text. Bots can read during scheduled runs. Helpers get no access. After listing or reading, writes wait for approval. Switching off access cannot recall earlier copies."),
      h("p", null, "Remove a saved rule to use the parent folder or All bots setting again. Some editors replace files when saving. If access stops, remove the old rule and share the saved file again.")));
}
