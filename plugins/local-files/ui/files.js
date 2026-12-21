import { confirm, h, useApi, useCall, useState } from "/ui/app/sdk-v1.js";

export const sdk = 1;

export default function LocalFiles() {
  const read = useApi("grants");
  const call = useCall();
  const [scope, setScope] = useState("");
  const [path, setPath] = useState("");
  const [kind, setKind] = useState("file");
  const [mode, setMode] = useState("read");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  if (read.error || !read.data) return h("p", { className: "muted" }, read.error || "Loading local files…");
  const { bots, grants, history, local } = read.data;
  const who = id => id === null ? "All bots" : bots.find(b => b.id === id)?.name || id;
  async function change(body) {
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      await call("grants", { body });
      if (body.action === "grant") { setPath(""); setMode("read"); }
    } catch (e) { setError(e.message); }
    finally { setBusy(false); }
  }

  const label = g => (g.kind === "folder" ? "Folder" : "File") + " · " + (g.mode === "readwrite" ? "Read/write" : "Read only");
  function save(action, item) {
    const all = item.persona === null;
    const writes = item.mode === "readwrite";
    const run = () => change({ action, ...item, confirmAll: all });
    if (!writes && (!all || action === "mode")) return run();
    const target = all ? "Every current and future bot, including Admin," : who(item.persona);
    const permission = writes ? "can create or overwrite text" : "can read text";
    const location = (item.kind === "folder" ? " in this folder and its subfolders" : " in this file");
    confirm({
      id: "local-grant", title: writes ? "Allow writes?" : "Share with all bots?",
      body: target + " " + permission + location + " (" + item.path + ")." +
        (writes ? " A fresh run you start alone can write immediately until it reads outside text." : ""),
      confirm: writes ? "Allow writes" : "Share with all bots", cancel: "Cancel", danger: writes, run,
    });
  }

  function revoke(g) {
    const run = () => change({ action: "revoke", id: g.id });
    const wider = grants.some(other => other.mode === "readwrite" && (other.persona === null || other.persona === g.persona) &&
      (other.path === g.path || (other.kind === "folder" && g.path.startsWith(other.path + "/"))));
    if (g.mode === "readwrite" || !wider) return run();
    confirm({ id: "local-revoke", title: "Remove the read-only rule?",
      body: "Removing this rule may restore write access for " + who(g.persona) + " to " + g.path + ".",
      confirm: "Remove rule", cancel: "Cancel", danger: true, run });
  }

  function row(g) {
    const writes = g.mode === "readwrite";
    const shared = g.persona !== null && grants.find(other => other.persona === null && other.path === g.path);
    return h("li", { className: "lf-row", key: g.id },
      h("div", null, h("strong", null, who(g.persona)), " · ", label(g),
        shared && h("span", { className: "muted" }, " · Overrides shared access"), h("code", null, g.path)),
      local && h("button", { className: "btn", disabled: busy, onClick: () => save("mode", { ...g, mode: writes ? "read" : "readwrite" }) }, writes ? "Make read only" : "Enable writes"),
      local && h("button", { className: "btn", disabled: busy, onClick: () => revoke(g) }, shared ? "Restore shared access" : "Revoke"));
  }

  return h("div", { className: "lf-page" },
    h("p", null, "Share a file or a folder and its subfolders. Bots can read during scheduled runs too. Hidden entries inside folders and links are excluded. Helpers get no access."),
    h("p", { className: "muted" }, "Some editors replace a file when saving. If access stops, revoke the old grant and grant the saved file again."),
    h("p", { className: "muted" }, "To change shared access for one bot, grant that bot the same path with its own access level. After a bot lists or reads files, writes wait for your approval."),
    local ? h("div", { className: "lf-form" },
      h("label", null, "Share with", h("select", { value: scope, onChange: e => setScope(e.target.value) },
        h("option", { value: "" }, "Choose a bot…"),
        ...bots.map(b => h("option", { key: b.id, value: b.id }, b.name === b.id ? b.id : b.name + " (" + b.id + ")")),
        h("option", { value: "*" }, "All current and future bots"))),
      h("label", null, "Item", h("select", { value: kind, onChange: e => setKind(e.target.value) },
        h("option", { value: "file" }, "File"), h("option", { value: "folder" }, "Folder"))),
      h("label", null, "Access", h("select", { value: mode, onChange: e => setMode(e.target.value) },
        h("option", { value: "read" }, "Read only"), h("option", { value: "readwrite" }, "Read/write"))),
      h("label", { className: "lf-path" }, kind === "file" ? "File path" : "Folder path", h("input", { value: path, placeholder: kind === "file" ? "~/Documents/notes.txt" : "~/Documents/Reports", autoComplete: "off", spellCheck: false, onChange: e => setPath(e.target.value) })),
      h("button", { className: "btn primary", disabled: busy || !scope || !path.trim(), onClick: () => save("grant", { persona: scope === "*" ? null : scope, kind, mode, path }) }, "Grant access"))
      : h("p", { className: "muted" }, "View only. Change access on an owner device."),
    error && h("p", { role: "alert" }, error),
    h("h3", { className: "about-h" }, "Current access"),
    grants.length ? h("ul", null, ...grants.map(row)) : h("p", { className: "muted" }, "No files shared yet."),
    history.length > 0 && h("details", null, h("summary", null, "Recent changes"),
      h("ol", null, ...history.map((g, i) => h("li", { key: i },
        new Date(g.at).toLocaleString(), " · ", g.action === "mode" ? "Changed" : g.action === "grant" ? "Granted" : "Revoked", " · ", who(g.persona), " · ", label(g), h("code", null, g.path))))));
}
