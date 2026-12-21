// The owner changes grants. A model can only use a key from its own list.
import fs from "node:fs";
import path from "node:path";
import { checkPath, expandHome, hasHidden, PERSONA, ulid, withPinnedPath, writeAtomic } from "../../src/plugin-util.ts";

export type Store = { root: string; dataDir: string };
type Kind = "file" | "folder";
type Mode = "read" | "readwrite";
const validMode = (m: unknown): m is Mode => m === "read" || m === "readwrite";
type Grant = { kind: Kind; mode: Mode; id: string; persona: string | null; bot?: string; path: string; identity: string };
const visible = ({ id, path, persona, kind, mode }: Grant) => ({ id, path, persona, kind, mode });
type Change = ReturnType<typeof visible> & { at: string; action: "grant" | "revoke" | "mode" };
type State = { grants: Grant[]; history: Change[] };
const file = (house: Store) => path.join(house.dataDir, "grants.json");
const clean = (s: string) => !hasHidden(s) && !/[\t\r\n]/.test(s);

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
			if ((g.kind !== "file" && g.kind !== "folder") || !validMode(g.mode)) throw new Error();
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
	return withPinnedPath(house.root, real, { folder: kind === "folder" }, (name) => {
		if (kind === "folder") {
			fs.accessSync(".", fs.constants.R_OK | fs.constants.X_OK | (mode === "readwrite" ? fs.constants.W_OK : 0));
			return identify(fs.statSync(".", { bigint: true }));
		}
		const opened = openFile(name, mode === "readwrite", false);
		fs.closeSync(opened.fd);
		return opened.identity;
	});
}

export function grantFile(house: Store, persona: string | null, input: string, kind: unknown = "file", mode: unknown = "read") {
	if ((kind !== "file" && kind !== "folder") || !validMode(mode)) throw new Error("Choose a file or folder and an access level.");
	const absolute = expandHome(input);
	if (!path.isAbsolute(absolute) || !clean(input) || input.split("/").includes(".."))
		throw new Error("Enter a full path starting with / or ~/. Leave out parent directory steps (..).");
	const { real, why } = checkPath(house.root, input);
	if (!real) throw new Error("This path " + why + ".");
	const st = fs.lstatSync(path.resolve(absolute));
	if (!clean(real) || (kind === "file" ? !st.isFile() : !st.isDirectory())) throw new Error("Choose an existing " + kind + " without a link.");
	if (/^\/(dev|proc|sys)(\/|$)/.test(real)) throw new Error("Choose a location outside system devices.");
	const identity = rootIdentity(house, real, kind, mode);
	const state = load(house);
	if (state.grants.some((g) => g.persona === persona && g.path === real)) throw new Error("Already granted here. Revoke it first to grant a replacement.");
	if (state.grants.length >= 100) throw new Error("Revoke a grant before adding more than 100.");
	const grant: Grant = { kind, mode, id: ulid(), persona, path: real, identity, ...(persona ? { bot: botIdentity(house, persona) } : {}) };
	state.grants.push(grant);
	save(house, state, "grant", [grant]);
}

export function changeMode(house: Store, id: string, mode: unknown, confirmAll = false) {
	const state = load(house);
	const g = state.grants.find((x) => x.id === id);
	if (!g || !validMode(mode)) throw new Error("Choose an existing grant and an access level.");
	if (g.mode === mode) return;
	if (mode === "readwrite") {
		if (g.persona === null && !confirmAll) throw new Error("Confirm write access for every current and future bot.");
		if (checkPath(house.root, g.path).real !== g.path || rootIdentity(house, g.path, g.kind, mode) !== g.identity) throw new Error(unavailable);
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

const shown = (g: Grant) => `/local/${g.id}/${path.basename(g.path)}`;
function allowed(house: Store, persona: string | undefined) {
	if (!persona) return [];
	const all = load(house).grants;
	const own = all.filter((g) => g.persona === persona && g.bot === botIdentity(house, persona));
	return all.filter((g) => own.includes(g) || (g.persona === null && !own.some((p) => p.path === g.path)));
}

export function granted(house: Store, id: string) {
	const grants = allowed(house, id);
	return grants.some((g) => g.mode === "readwrite") ? "write" : grants.length > 0;
}

const childName = (s: string) => !!s && !s.startsWith(".") && clean(s);

export function localPaths(house: Store, persona: string | undefined, label = false) {
	const grants = allowed(house, persona);
	return grants.map((g) => (label && writable(grants, g, g.path) ? "[read/write] " : "") + shown(g) + (g.kind === "folder" ? "/" : ""));
}

// A read-only exception must also hold through a broader writable key. Compare conservatively for case-folding volumes.
// This check can only remove access. The chosen key must itself be writable and pass the pinned walk below.
function writable(grants: Grant[], g: Grant, target: string) {
	if (g.mode !== "readwrite") return false;
	const fold = (s: string) => s.normalize("NFD").toUpperCase();
	const key = fold(target);
	return !grants.some((other) => {
		if (other.mode !== "read" || (g.persona !== null && other.persona === null)) return false;
		const root = fold(other.path);
		if (key !== root && !(other.kind === "folder" && key.startsWith(root + "/"))) return false;
		return other.persona !== g.persona || root.length >= fold(g.path).length;
	});
}

function access<T>(house: Store, persona: string | undefined, key: string, folder: boolean, write: boolean, use: (name: string, expected?: string) => T, mkdir = false): T {
	const grants = allowed(house, persona);
	const g = grants.find((x) => key === shown(x) || (x.kind === "folder" && key.startsWith(shown(x) + "/")));
	if (!g) throw new Error("No access to this file. Use local_list to see your grants.");
	const suffix = key.slice(shown(g).length);
	const parts = suffix ? suffix.slice(1).split("/") : [];
	if (folder && parts.at(-1) === "") parts.pop();
	if (!parts.every(childName) || (g.kind === "file" && folder) || (g.kind === "folder" && !folder && !parts.length))
		throw new Error("Invalid local path. Use a listed folder and visible names below it.");
	if (write && !writable(grants, g, path.join(g.path, ...parts))) throw new Error("This local path is read only.");
	try {
		if (checkPath(house.root, g.path).real !== g.path) throw new Error(unavailable);
		return withPinnedPath(house.root, g.path, { folder: g.kind === "folder" }, (name) => {
			if (g.kind === "file") return use(name, g.identity);
			if (identify(fs.statSync(".", { bigint: true })) !== g.identity) throw new Error(unavailable);
			if (!parts.length) return use(".");
			return withPinnedPath(house.root, parts.join(path.sep), { folder, mkdir }, use);
		});
	} catch { throw new Error(unavailable); } // Never send a host path to the model.
}

export function openGranted(house: Store, persona: string | undefined, key: string) {
	return access(house, persona, key, false, false, (name, expected) => openFile(name, false, false, expected));
}

export function listGranted(house: Store, persona: string | undefined, key: string) {
	return access(house, persona, key, true, false, () => {
		const dir = fs.opendirSync(".");
		const items: string[] = [];
		try {
			for (let d; (d = dir.readSync());) {
				if (!childName(d.name)) continue;
				if (d.isDirectory()) items.push(d.name + "/");
				else if (d.isFile() && fs.lstatSync(d.name, { throwIfNoEntry: false })?.nlink === 1) items.push(d.name);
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
