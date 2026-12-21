// The owner's expandable file tree. Browsing never changes a grant.
import { confirm, Fragment, h, Icon, useApi, useCall, useEffect, useLayoutEffect, usePage, useRef, useState } from "/ui/app/sdk-v1.js";

export const sdk = 1;
const nameOf = path => path.split("/").pop() || "Computer";
const parentOf = path => path.slice(0, path.lastIndexOf("/")) || "/";
const modeLabel = { off: "Off", names: "Names only", read: "Read only", readwrite: "Read/write" };
const button = (text, onClick, props = {}) => h("button", { type: "button", className: "link", onClick, ...props }, text);

function symbol(folder) {
  return h("svg", { width: 20, height: 20, viewBox: "0 0 24 24", fill: "none", stroke: "currentColor", strokeWidth: 1.7,
    strokeLinejoin: "round", "aria-hidden": true },
    h("path", { d: folder ? "M2 6Q2 4 4 4H10L12 7H20Q22 7 22 9V18Q22 20 20 20H4Q2 20 2 18Z" : "M5 3H14L19 8V21H5ZM14 3V8H19M8 12H16M8 16H14" }));
}

function level(name, mode, busy, change, ref) {
  return h("select", { ref, value: mode, "aria-label": name, "aria-disabled": busy,
    onChange: e => { if (!busy) change(e.target.value); } },
    ...Object.entries(modeLabel).map(([value, label]) => h("option", { key: value, value }, label)));
}

// Keep the dropdown anchored if the new permission changes row heights (especially on phones).
function Entry({ item, tree }) {
  const { path, kind, locked, rule } = item;
  const { persona, grants, busy, expanded, toggle, save } = tree;
  const folder = kind === "folder";
  const name = nameOf(path);
  const open = folder && expanded.has(path);
  const mode = rule?.mode || "off";
  const on = mode !== "off";
  const source = rule && (rule.persona !== persona ? "All bots" : rule.kind === "disk" ? "Full disk" : rule.path !== path ? "From " + nameOf(rule.path) : persona ? "This bot" : "");
  const inside = folder && grants.filter(g => g.persona === persona && g.path.startsWith(path + "/") && g.mode !== "off").length;
  const hint = [locked ? "Browse only" : source, rule && !on ? "Off" : "", inside ? inside + " shared inside" : ""].filter(Boolean).join(" · ");
  const title = h("span", { className: "lf-title" }, h("bdi", null, name), hint && h("small", null, hint));
  const [filtering, setFiltering] = useState(false);
  const control = useRef(null);
  const anchor = useRef(null);
  function change(next) {
    if (busy) return;
    save(item, next, () => { anchor.current = control.current?.getBoundingClientRect().top; });
  }
  useLayoutEffect(() => {
    if (busy || !control.current || anchor.current == null) return;
    const list = control.current.closest(".lf-list");
    list.scrollTop += control.current.getBoundingClientRect().top - anchor.current;
    anchor.current = null;
  }, [busy]);
  return h("li", { className: "lf-entry" },
    h("div", { className: "lf-row", title: path },
      folder ? button(h(Fragment, null, h(Icon, { name: "chev", size: 15 }), symbol(true), title), () => toggle(path),
        { className: "lf-name lf-folder", "aria-label": (open ? "Collapse " : "Open ") + name, "aria-expanded": open })
        : h("div", { className: "lf-name lf-file" }, symbol(false), title),
      open && button(h(Icon, { name: "search", size: 16 }), () => setFiltering(!filtering),
        { className: "lf-find", title: "Filter " + name, "aria-label": "Filter " + name, "aria-pressed": filtering }),
      !locked && level("Access level for " + name, mode, busy, change, control)),
    open && h(Directory, { path, tree, filtering }));
}

// Each loaded page stays mounted when another page is added or permissions are refreshed.
function Entries({ path, tree, filter, offset = 0 }) {
  const query = new URLSearchParams({ path, persona: tree.persona || "", filter, offset });
  const { data, error, reload } = useApi("browse?" + query);
  const [more, setMore] = useState(false);
  const revision = useRef(tree.refresh);
  useEffect(() => {
    if (revision.current === tree.refresh) return;
    revision.current = tree.refresh;
    reload();
  }, [tree.refresh]);
  const notice = (...children) => h("li", { className: "lf-empty", role: "status" }, ...children);
  if (error) return notice(error, " ", button("Try again", () => reload()));
  if (!data) return notice("Loading folder…");
  if (!data.items.length) return notice(offset ? "No more items." : filter ? "No matching items." : "No visible files or folders.");
  return h(Fragment, null,
    ...data.items.map(item => h(Entry, { key: item.path, item, tree })),
    data.next != null && (more ? h(Entries, { path, tree, filter, offset: data.next })
      : h("li", { className: "lf-more" }, button("Show more", () => setMore(true), { "aria-label": "Show more in " + (path ? nameOf(path) : "Home") }))));
}

function Directory({ tree, path, filtering, root = false, initialFilter = "" }) {
  const [search, setSearch] = useState(initialFilter);
  const [filter, setFilter] = useState(initialFilter);
  useEffect(() => {
    if (!filtering) { setSearch(""); setFilter(""); return; }
    if (filter === search) return;
    const timer = setTimeout(() => setFilter(search), 180);
    return () => clearTimeout(timer);
  }, [search, filter, filtering]);
  const label = path ? nameOf(path) : "Home";
  return h("div", { className: root ? "lf-root" : "lf-children" },
    filtering && h("div", { className: "lf-filter" }, h(Icon, { name: "search", size: 17 }),
      h("input", { type: "search", value: search, autoFocus: !root, placeholder: "Filter " + label, "aria-label": "Filter files in " + label,
        onChange: e => setSearch(e.target.value) })),
    h("ul", { className: root ? "lf-list" : "lf-branch", "aria-label": "Contents of " + label },
      h(Entries, { key: filter, path, tree, filter })));
}

function Browser({ persona, busy, save, grants, focus, back }) {
  const [root, setRoot] = useState("");
  const [expanded, setExpanded] = useState(new Set());
  const [refresh, setRefresh] = useState(0);
  function toggle(path) {
    setExpanded(previous => {
      const next = new Set(previous);
      if (next.has(path)) next.delete(path);
      else next.add(path);
      return next;
    });
  }
  const tree = { persona, busy, save, grants, expanded, toggle, refresh };
  return h("section", { "aria-label": "File browser", className: "lf-browser" },
    h("div", { className: "lf-bar" },
      focus ? button("‹ Back to tree", back) : h("nav", { "aria-label": "Tree location" },
        button("Home", () => setRoot(""), { "aria-pressed": !root }),
        button("Computer", () => setRoot("/"), { "aria-pressed": !!root })),
      h("div", { className: "lf-actions" },
        button("Collapse all", () => setExpanded(new Set()), { disabled: !expanded.size }),
        button("Refresh", () => setRefresh(n => n + 1)))),
    focus && h("div", null, h("code", { className: "lf-path" }, parentOf(focus.path)),
      h(Directory, { key: focus.path, tree, path: parentOf(focus.path), root: true, filtering: true, initialFilter: nameOf(focus.path) })),
    h("div", { hidden: !!focus }, h(Directory, { key: root, tree, path: root, root: true, filtering: true })));
}

export default function LocalFiles() {
  const { persona: fixed } = usePage();
  const read = useApi("grants");
  const call = useCall();
  const [scope, setScope] = useState("");
  const [focus, setFocus] = useState(null);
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
  const disk = grants.find(g => g.kind === "disk" && g.persona === persona) || grants.find(g => g.kind === "disk" && g.persona === null);
  const events = history.filter(relevant);
  function go(target) {
    setFocus(target);
    setError("");
    if (top.current?.getBoundingClientRect().top < 0) top.current.scrollIntoView({ block: "start" });
  }
  function show(g) {
    if (!fixed) setScope(g.persona || "");
    go(g);
  }
  async function change(body) {
    if (busy) return;
    setBusy(true);
    setError("");
    try { await call("grants", { body }); }
    catch (e) { setError(e.message); }
    finally { setBusy(false); }
  }

  function save({ kind, path, rule }, mode, remember = () => {}) {
    const all = persona === null;
    const writes = mode === "readwrite";
    const run = () => {
      remember();
      return change({ action: "set", persona, path, kind, mode, previous: rule?.id ?? null, confirmAll: all, ...(kind === "disk" && { confirmDisk: true }) });
    };
    if (mode === "off" || (kind !== "disk" && !writes && !all)) return run();
    const target = all ? "Every current and future bot, including Admin," : who(persona);
    if (kind === "disk") {
      const action = writes ? "read, create and overwrite text" : mode === "read" ? "read file contents" : "see file and folder names and request access";
      return confirm({ id: "local-disk", title: "Full disk access · " + modeLabel[mode],
        body: target + " can " + action + " across this computer, including mounted volumes and future files. This applies to scheduled runs until changed. File and folder rules still apply. Hidden and protected locations and links stay excluded.",
        confirm: "Allow " + modeLabel[mode].toLowerCase(), cancel: "Cancel", danger: writes, run });
    }
    const permission = writes ? " can create or overwrite text" : " can read text";
    const discovery = mode === "names";
    confirm({
      id: "local-grant", title: writes ? "Allow writes?" : "Share with all bots?",
      body: discovery ? target + " can see " + (kind === "folder" ? "names in this folder and its subfolders" : "this file’s name") +
        " and request access (" + path + "). This does not grant access to file contents." : target + permission + (kind === "folder" ? " in this folder and its subfolders" : " in this file") + " (" + path + ")." +
        (writes ? " A fresh run you start alone can write immediately until it reads outside text." : ""),
      confirm: writes ? "Allow writes" : "Share with all bots", cancel: "Cancel", danger: writes, run,
    });
  }

  function reset(g) {
    const all = g.persona === null;
    confirm({ id: "local-reset", title: "Remove this rule?",
      body: "Removing the rule for " + g.path + " may restore inherited access, including writes, for " +
        (all ? "every current and future bot, including Admin" : who(g.persona)) + ".",
      confirm: "Remove rule", cancel: "Cancel", danger: true, run: () => change({ action: "revoke", id: g.id, confirmAll: all, ...(g.kind === "disk" && { confirmDisk: true }) }) });
  }
  const label = g => who(g.persona) + " · " + (g.kind === "disk" ? "Full disk" : g.kind === "folder" ? "Folder" : "File") + " · " + modeLabel[g.mode];
  return h("div", { className: "lf-page", ref: top },
    h("div", { className: "lf-scope" },
      fixed || !local ? h("strong", null, fixed ? "Access for " + who(fixed) : "Access for all bots")
        : h("label", null, "Access for ", h("select", { value: scope, disabled: busy, onChange: e => { setScope(e.target.value); setError(""); } },
          h("option", { value: "" }, "All bots"), ...bots.map(b => h("option", { key: b.id, value: b.id }, b.name === b.id ? b.id : b.name + " (" + b.id + ")")))),
      local && rules.length > 0 && button("Saved rules (" + rules.length + ")", () => {
        saved.current.open = true;
        saved.current.scrollIntoView({ block: "nearest" });
      })),
    local ? h("p", { className: "muted" }, "Choose Names only to let bots find files and request access through Approvals. ",
      persona ? "This bot’s rules override All bots." : "All bots includes Admin and future bots. Personal rules still apply.")
      : h("p", { className: "muted" }, "View only. Browse and change access on an owner device."),
    error && h("p", { className: "error-line", role: "alert" }, error),
    local && h("div", { className: "lf-row lf-disk" },
      h("div", { className: "lf-title" }, "Full disk access",
        h("small", null, disk && disk.persona !== persona ? "From All bots · File and folder rules take priority" : "Default for all visible files and folders")),
      level("Full disk access", disk?.mode || "off", busy, mode => save({ kind: "disk", path: "/", rule: disk }, mode))),
    local && h(Browser, { persona, busy, save, grants, focus, back: () => go(null) }),
    local && h("p", { className: "muted lf-note" }, "Folders include subfolders and future files. Separate rules stay in effect. Hidden and protected locations and links are excluded. System permissions still apply."),
    h("details", { className: "lf-saved", ref: saved, open: local ? undefined : true },
      h("summary", null, "Saved rules (" + rules.length + ")"),
      !rules.length && h("p", { className: "muted" }, "No files shared yet."),
      h("ul", null, ...rules.map(g => h("li", { className: "lf-row", key: g.id },
        h("div", { className: "lf-title" }, label(g), h("code", null, g.path)),
        local && g.kind !== "disk" && button("Show", () => show(g)),
        local && (!fixed || fixed === g.persona) && button("Remove rule", () => reset(g)))))),
    events.length > 0 && h("details", null, h("summary", null, "Recent changes"),
      h("ol", null, ...events.map((g, i) => h("li", { key: i },
        new Date(g.at).toLocaleString(), " · ", g.action === "revoke" ? "Removed" : "Set", " · ", label(g), h("code", null, g.path))))),
    h("details", null, h("summary", null, "How access works"),
      h("p", null, "Names only reveals file and folder names. Approvals grant the requesting bot access until you revoke it. Read/write lets bots create or overwrite text. Bots can read during scheduled runs. Helpers get no access. After listing or reading, writes wait for approval. Switching off access cannot recall earlier copies."),
      h("p", null, "Remove a saved rule to use the parent folder or All bots setting again. Some editors replace files when saving. If access stops, remove the old rule and share the saved file again.")));
}
