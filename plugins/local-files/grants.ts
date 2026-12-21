// The owner changes grants. A model can only use a key from its own list.
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { checkPath, expandHome, hasHidden, pathChecker, PERSONA, ulid, withPinnedPath, writeAtomic } from "../../src/plugin-util.ts";

export type Store = { root: string; dataDir: string };
type Kind = "file" | "folder" | "disk";
const validKind = (kind: unknown, input: string): kind is Kind =>
	input === "/" ? kind === "disk" : kind === "folder" || kind === "file";
type Mode = "names" | "read" | "readwrite";
const validMode = (m: unknown): m is Mode => m === "names" || m === "read" || m === "readwrite";
type Grant = { kind: Kind; mode: Mode | "off"; id: string; persona: string | null; bot?: string; path: string; identity: string };
const visible = ({ id, path, persona, kind, mode }: Grant) => ({ id, path, persona, kind, mode });
type Change = ReturnType<typeof visible> & { at: string; action: "grant" | "revoke" | "mode" };
type State = { grants: Grant[]; history: Change[] };
const file = (house: Store) => path.join(house.dataDir, "grants.json");
export const clean = (s: string) => !hasHidden(s) && !/[\t\r\n]/.test(s);

function load(house: Store): State {
	try {
		const data = JSON.parse(fs.readFileSync(file(house), "utf8"));
		if (!Array.isArray(data.history) || !Array.isArray(data.grants) || !data.grants.every((g: Grant) =>
			typeof g.id === "string" && typeof g.path === "string" && typeof g.identity === "string" &&
			(g.persona === null || (typeof g.persona === "string" && PERSONA.test(g.persona) && typeof g.bot === "string"))))
			throw new Error();
		// The original individual-file entries stay read only.
		for (const g of data.grants) {
			if (g.kind === undefined && g.mode === undefined) Object.assign(g, { kind: "file", mode: "read" });
			if (!validKind(g.kind, g.path) || (g.mode !== "off" && !validMode(g.mode))) throw new Error();
		}
		return data;
	} catch (err) {
		if ((err as NodeJS.ErrnoException).code === "ENOENT") return { grants: [], history: [] };
		throw new Error("Could not read the local file grants.");
	}
}

// Commit the change and its history together. The owner can inspect older entries on disk.
function save(house: Store, state: State, action: Change["action"], changes: Grant[]) {
	const at = new Date().toISOString();
	for (const g of changes) state.history.push({ ...visible(g), at, action });
	writeAtomic(file(house), JSON.stringify(state, null, 2), { mode: 0o600, fsync: true });
}

export function ownerFiles(house: Store) {
	const { grants, history } = load(house);
	return { grants: grants.map(visible), history: history.slice(-100).reverse() };
}

function identify(st: fs.BigIntStats) {
	if (st.isFile() && st.nlink !== 1n) throw new Error("Choose a file without hard links.");
	return [st.dev, st.ino, st.birthtimeNs].join(":");
}

// The plugin may have been off when a bot was deleted. A new bot with its old id gets no personal grant.
function botIdentity(house: Store, id: string) {
	if (!PERSONA.test(id)) throw new Error("Unknown bot.");
	return identify(fs.statSync(path.join(house.root, "personas", id), { bigint: true }));
}

const unavailable = "This local file is unavailable or has changed. Ask the owner to check the grant.";

/** No truncation on open. Verify the actual descriptor before any read or write, including after a name swap. */
function openFile(name: string, write: boolean, create: boolean, expected?: string) {
	const { O_NOFOLLOW, O_NONBLOCK, O_RDONLY, O_RDWR, O_CREAT, O_EXCL } = fs.constants;
	const st = fs.lstatSync(name, { throwIfNoEntry: false });
	if (st ? !st.isFile() : !create) throw new Error(unavailable);
	const flags = O_NOFOLLOW | O_NONBLOCK | (write ? O_RDWR : O_RDONLY) | (st ? 0 : O_CREAT | O_EXCL);
	const fd = fs.openSync(name, flags, 0o600);
	try {
		const actual = fs.fstatSync(fd, { bigint: true });
		if (!actual.isFile()) throw new Error(unavailable);
		const identity = identify(actual);
		if (expected && expected !== identity) throw new Error(unavailable);
		return { fd, st: fs.fstatSync(fd), identity };
	} catch (err) {
		fs.closeSync(fd);
		throw err;
	}
}

function rootIdentity(house: Store, real: string, kind: Kind, mode: Mode) {
	if (kind === "disk" && real === "/") return identify(fs.statSync("/", { bigint: true }));
	return withPinnedPath(house.root, real, { folder: kind === "folder" }, (name) => {
		if (kind === "folder") {
			fs.accessSync(".", fs.constants.R_OK | fs.constants.X_OK | (mode === "readwrite" ? fs.constants.W_OK : 0));
			return identify(fs.statSync(".", { bigint: true }));
		}
		if (mode === "names") {
			const st = fs.lstatSync(name, { bigint: true });
			if (!st.isFile()) throw new Error(unavailable);
			return identify(st);
		}
		const opened = openFile(name, mode === "readwrite", false);
		fs.closeSync(opened.fd);
		return opened.identity;
	});
}

function checkedGrant(house: Store, persona: string | null, input: string, kind: Kind, mode: Mode): Grant {
	if (kind === "disk") {
		if (input !== "/") throw new Error("Invalid disk root.");
		return { kind, mode, id: ulid(), persona, path: "/", identity: rootIdentity(house, "/", kind, mode), ...(persona ? { bot: botIdentity(house, persona) } : {}) };
	}
	const absolute = expandHome(input);
	if (!path.isAbsolute(absolute) || !clean(input) || input.split("/").includes(".."))
		throw new Error("Enter a full path starting with / or ~/. Leave out parent directory steps (..).");
	const { real, why } = checkPath(house.root, input);
	if (!real) throw new Error("This path " + why + ".");
	const st = fs.lstatSync(path.resolve(absolute));
	if (!clean(real) || (kind === "file" ? !st.isFile() : !st.isDirectory())) throw new Error("Choose an existing " + kind + " without a link.");
	if (devices.test(real) || /^\/System$/i.test(real)) throw new Error("Choose a location outside system devices.");
	const identity = rootIdentity(house, real, kind, mode);
	return { kind, mode, id: ulid(), persona, path: real, identity, ...(persona ? { bot: botIdentity(house, persona) } : {}) };
}

export function grantFile(house: Store, persona: string | null, input: string, kind: unknown = "file", mode: unknown = "read") {
	if ((kind !== "file" && kind !== "folder") || !validMode(mode)) throw new Error("Choose a file or folder and an access level.");
	const grant = checkedGrant(house, persona, input, kind, mode);
	const state = load(house);
	if (state.grants.some((g) => g.persona === persona && g.path === grant.path)) throw new Error("Already granted here. Revoke it first to grant a replacement.");
	if (state.grants.length >= 100) throw new Error("Revoke a grant before adding more than 100.");
	state.grants.push(grant);
	save(house, state, "grant", [grant]);
}

export function changeMode(house: Store, id: string, mode: unknown, confirmAll = false) {
	const state = load(house);
	const g = state.grants.find((x) => x.id === id);
	if (!g || !validMode(mode)) throw new Error("Choose an existing grant and an access level.");
	if (g.mode === mode) return;
	if (g.mode === "off") throw new Error("Enable access from the file browser.");
	if (mode === "readwrite" || (g.mode === "names" && mode === "read")) {
		if (g.persona === null && !confirmAll) throw new Error("Confirm access for every current and future bot.");
		if ((g.kind !== "disk" && checkPath(house.root, g.path).real !== g.path) || rootIdentity(house, g.path, g.kind, mode) !== g.identity) throw new Error(unavailable);
	}
	// Invalidate earlier keys, including those on approval cards, even if permission is later restored.
	g.id = ulid();
	g.mode = mode;
	save(house, state, "mode", [g]);
}

export function removeFiles(house: Store, match: (g: Grant) => boolean) {
	const state = load(house);
	const gone = state.grants.filter(match);
	if (!gone.length) return false;
	state.grants = state.grants.filter((g) => !gone.includes(g));
	save(house, state, "revoke", gone);
	return true;
}

const shown = (g: Grant) => `/local/${g.id}/${g.kind === "disk" ? "Computer" : path.basename(g.path)}`;
// Personal rules beat shared rules. Within one scope the nearest rule wins. Only a restriction
// may match a case or Unicode alias, so a comparison alone can never authorize another path.
const fold = (s: string) => s.normalize("NFD").toUpperCase();
function covers(g: Grant, target: string) {
	return g.kind === "disk" || target === g.path || ((g.kind === "folder" || g.mode === "off") && target.startsWith(g.path + "/"));
}

function scoped(house: Store, all: Grant[], persona: string | null) {
	const bot = persona && all.some((g) => g.persona === persona) ? botIdentity(house, persona) : undefined;
	return all.filter((g) => g.persona === null || (g.persona === persona && g.bot === bot));
}

function effective(rules: Grant[], target: string) {
	let best: Grant | undefined;
	for (const g of rules) {
		if (!covers(g, target)) continue;
		// A disk rule supplies the default only. Even a shared file exception beats a personal disk rule.
		if (best && best.kind !== "disk" && g.kind === "disk") continue;
		if (!best || (best.kind === "disk" && g.kind !== "disk") || (best.persona === null && g.persona !== null) ||
			(g.persona === best.persona && g.path.length > best.path.length)) best = g;
	}
	return best;
}

// Selecting Off removes the direct grant. When that would expose inherited access, keep a
// path exclusion instead. Check the displayed rule so a stale click cannot replace a newer one.
export function setAccess(house: Store, persona: string | null, input: string, kind: unknown, mode: unknown, previous: unknown, expected?: string) {
	if (!validKind(kind, input) || (mode !== "off" && !validMode(mode))) throw new Error("Choose a file or folder and an access level.");
	const state = load(house);
	const rules = scoped(house, state.grants, persona);
	const active = effective(rules, input);
	if ((active?.id ?? null) !== previous) throw new Error("Access changed. Check the current setting and try again.");
	const direct = active?.persona === persona && active.path === input ? active : undefined;
	if (expected && direct && direct.identity !== expected) throw new Error(unavailable);
	if (direct && mode !== "off" && direct.mode !== "off") return changeMode(house, direct.id, mode, persona === null);
	if (direct) state.grants = state.grants.filter((g) => g !== direct);
	if (mode === "off") {
		if (!active || active.mode === "off") throw new Error("Already off.");
		const fallback = effective(rules.filter((g) => g !== direct), input);
		if (direct && (!fallback || fallback.mode === "off")) return save(house, state, "revoke", [direct]);
	}
	if (state.grants.length >= 100) throw new Error("Remove a rule before adding more than 100.");
	const next = checkedGrant(house, persona, input, kind, mode === "off" ? "read" : mode);
	if ((expected && next.identity !== expected) || next.path !== input || state.grants.some((g) => g.persona === persona && g.path === input))
		throw new Error("The item changed. Check your saved rules.");
	next.mode = mode;
	state.grants.push(next);
	save(house, state, direct ? "mode" : "grant", [next]);
}

export function ownerAccess(house: Store, persona: string | null) {
	const rules = scoped(house, load(house).grants, persona);
	return (target: string) => {
		const rule = effective(rules, target);
		return rule ? visible(rule) : null;
	};
}

function allowed(house: Store, persona: string | undefined) {
	if (!persona) return [];
	const rules = scoped(house, load(house).grants, persona);
	return rules.filter((g) => g.mode === "off" || (effective(rules, g.path) === g && !restricted(rules, g, g.path, "names")));
}

export function granted(house: Store, id: string) {
	const grants = allowed(house, id);
	return grants.some((g) => g.mode === "readwrite") ? "write" : grants.some((g) => g.mode !== "off");
}

export const childName = (s: string) => !!s && !s.startsWith(".") && clean(s);

export function localPaths(house: Store, persona: string | undefined, label = false) {
	const grants = allowed(house, persona);
	return grants.filter((g) => g.mode !== "off").map((g) => {
		const mode = restricted(grants, g, g.path, "read") ? "[names only] " : restricted(grants, g, g.path, "readwrite") ? "" : "[read/write] ";
		return (label ? mode : "") + shown(g) + (g.kind !== "file" ? "/" : "");
	});
}

const level = { off: 0, names: 1, read: 2, readwrite: 3 };
function restricted(grants: Grant[], g: Grant, target: string, need: Mode) {
	const key = fold(target);
	return grants.some((other) => {
		if (level[other.mode] >= level[need]) return false;
		if (other.kind === "disk") return other.id === g.id;
		if (g.kind !== "disk" && g.persona !== null && other.persona === null) return false;
		const root = fold(other.path);
		if (key !== root && !key.startsWith(root + "/")) return false;
		return other.persona !== g.persona || root.length >= fold(g.path).length;
	});
}

function resolveKey(house: Store, persona: string | undefined, key: string, folder: boolean) {
	const grants = allowed(house, persona);
	const g = grants.find((x) => key === shown(x) || (x.kind !== "file" && key.startsWith(shown(x) + "/")));
	if (!g || g.mode === "off") throw new Error("No access to this file. Use local_list to see your grants.");
	const suffix = key.slice(shown(g).length);
	const parts = suffix ? suffix.slice(1).split("/") : [];
	if (folder && parts.at(-1) === "") parts.pop();
	if (!parts.every(childName) || (g.kind === "file" && folder) || (g.kind !== "file" && !folder && !parts.length))
		throw new Error("Invalid local path. Use a listed folder and visible names below it.");
	const target = path.join(g.path, ...parts);
	if (restricted(grants, g, target, "names")) throw new Error("No access to this path.");
	return { grants, g, target, parts };
}

// The disk key cannot be treated as an ordinary folder grant. Its tree contains
// protected locations. Recheck each target and filter each listing with the same policy.
export const devices = /^\/(dev|proc|sys|System\/Volumes)(\/|$)/i;
function diskPolicy(house: Store) {
	const check = pathChecker(house.root);
	return (target: string, folder: boolean, create = false): boolean => {
		if (devices.test(target)) return false;
		let p = target;
		for (;;) {
			const policy = check(p);
			if (policy.real === p) return true;
			if (policy.ancestor) return folder && p === target && fs.realpathSync.native(p) === p;
			// A new file may have missing parents. Require a permitted, existing
			// directory above them. Never create under a browse-only ancestor.
			if (!create || policy.why !== "does not exist" || p === "/" || fs.lstatSync(p, { throwIfNoEntry: false })) return false;
			p = path.dirname(p);
		}
	};
}

function access<T>(house: Store, persona: string | undefined, key: string, folder: boolean, write: boolean, use: (name: string, expected?: string, hidden?: (child: string) => boolean) => T, mkdir = false): T {
	const { grants, g, target, parts } = resolveKey(house, persona, key, folder);
	if (!folder && restricted(grants, g, target, "read")) throw new Error("Names only. Request access before reading or writing.");
	const hidden = (child: string) => restricted(grants, g, path.join(target, child), "names");
	if (write && (g.mode !== "readwrite" || restricted(grants, g, target, "readwrite"))) throw new Error("This local path is read only.");
	try {
		if (g.kind === "disk") {
			const permits = diskPolicy(house);
			if (rootIdentity(house, "/", "disk", "names") !== g.identity || !permits(target, folder, mkdir)) throw new Error(unavailable);
			const omit = (child: string) => hidden(child) || !permits(path.join(target, child), true);
			if (target === "/") return use("/", undefined, omit);
			return withPinnedPath(house.root, target, { folder, mkdir }, (name) => use(name, undefined, omit));
		}
		if (checkPath(house.root, g.path).real !== g.path) throw new Error(unavailable);
		return withPinnedPath(house.root, g.path, { folder: g.kind === "folder" }, (name) => {
			if (g.kind === "file") return use(name, g.identity);
			if (identify(fs.statSync(".", { bigint: true })) !== g.identity) throw new Error(unavailable);
			if (!parts.length) return use(".", undefined, hidden);
			return withPinnedPath(house.root, parts.join(path.sep), { folder, mkdir }, (child) => use(child, undefined, hidden));
		});
	} catch { throw new Error(unavailable); } // Never send a host path to the model.
}

// Requests name an existing, discoverable item. Inspect metadata only. Never accept a
// model-supplied host path or identity, and never echo the host path in the tool result.
export function reviewAccess(house: Store, persona: string, args: Record<string, unknown>) {
	const { path: key, mode, reason } = args;
	if (typeof key !== "string" || (mode !== "read" && mode !== "readwrite") ||
		typeof reason !== "string" || !clean(reason) || !reason.trim() || reason.length > 500) return undefined;
	const folder = key.endsWith("/");
	const { g, target } = resolveKey(house, persona, key, folder);
	if (g.kind === "disk" && (target === "/" || !diskPolicy(house)(target, folder))) return undefined;
	const rules = scoped(house, load(house).grants, persona);
	const current = effective(rules, target);
	if (!current || current.mode === "off" || level[current.mode] >= level[mode]) return undefined;
	// A personal folder grant takes priority over every shared rule below it. Do not let
	// a request override a narrower shared restriction, especially an invisible subtree.
	if (folder && rules.some((r) => r.persona === null && fold(r.path).startsWith(fold(target) + "/") && level[r.mode] < level[mode])) return undefined;
	if ((g.kind !== "disk" && checkPath(house.root, g.path).real !== g.path) || rootIdentity(house, g.path, g.kind, "names") !== g.identity) return undefined;
	const kind: Kind = folder ? "folder" : "file";
	const item = checkedGrant(house, persona, target, kind, "names");
	if (item.path !== target || (current.path === target && current.identity !== item.identity)) return undefined;
	const version = createHash("sha256").update(JSON.stringify([item.bot, g.id, current.id, item.identity, item.path, kind, mode])).digest("hex");
	const writes = mode === "readwrite";
	const summary = "Allow this bot to " + (writes ? "read and write" : "read") + " the " + kind + " " + JSON.stringify(target) + "? " +
		(folder ? "This includes visible subfolders and future files. " : "") + (writes ? "It can create or overwrite text. " : "") +
		"Access lasts until revoked and includes scheduled runs. The bot’s reason is " + JSON.stringify(reason.trim()) + ".";
	return { version, summary, confirm: writes ? "Grant read/write" : "Grant read access", target, kind, mode, previous: current.id, identity: item.identity };
}

export function approveAccess(house: Store, persona: string, args: Record<string, unknown>, version: string) {
	const request = reviewAccess(house, persona, args);
	if (!request || request.version !== version) throw new Error(unavailable);
	setAccess(house, persona, request.target, request.kind, request.mode, request.previous, request.identity);
}

export function openGranted(house: Store, persona: string | undefined, key: string) {
	return access(house, persona, key, false, false, (name, expected) => openFile(name, false, false, expected));
}

export function listGranted(house: Store, persona: string | undefined, key: string) {
	return access(house, persona, key, true, false, (base, _expected, hidden) => {
		const dir = fs.opendirSync(base);
		const items: string[] = [];
		try {
			for (let d; (d = dir.readSync());) {
				if ((!d.isDirectory() && !d.isFile()) || !childName(d.name) || hidden?.(d.name)) continue;
				if (d.isDirectory()) items.push(d.name + "/");
				else if (d.isFile() && fs.lstatSync(path.join(base, d.name), { throwIfNoEntry: false })?.nlink === 1) items.push(d.name);
				if (items.length === 500) break;
			}
			return items.sort();
		} finally {
			dir.closeSync();
		}
	});
}

/** Write through the verified descriptor so the file keeps its identity, mode and other grants. */
export function writeGranted(house: Store, persona: string | undefined, key: string, content: string, before?: string) {
	access(house, persona, key, false, true, (name, expected) => {
		const { fd, st } = openFile(name, true, !expected && before === undefined, expected);
		try {
			if (before !== undefined) {
				const buf = Buffer.alloc(Buffer.byteLength(before));
				if (st.size !== buf.length || fs.readSync(fd, buf, 0, buf.length, 0) !== buf.length || !buf.equals(Buffer.from(before))) throw new Error(unavailable);
			}
			fs.writeFileSync(fd, content);
			fs.ftruncateSync(fd, Buffer.byteLength(content));
		} finally {
			fs.closeSync(fd);
		}
	}, before === undefined);
}
