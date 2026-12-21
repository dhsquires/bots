// The owner's other browsers, each with a token of its own (docs/running.md, Signing in). The token in ~/.config/bots/token stays this
// computer's: the CLI, Bots.app and a browser `bots open` signed in. Any other browser is let in from Settings, Devices: a link that works
// once, for two minutes, is traded for a token made for that browser alone, so one phone can be shut out without the others noticing.
// Only a hash of each token is kept (~/.config/bots/devices.json, 0600, beside the token and shared by every house of this user, as it is).
// The codes live in this process; nothing here is a setting, and no persona path reaches it.
import { createHash, randomBytes } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { writeAtomic } from "./fsx.ts";
import { ensureOwnDir, readOwnSecret } from "./secret-file.ts";
import { escapeControls, hasHidden } from "./text.ts";

export type Device = { id: string; name: string; /** sha256 of its token, hex. */ hash: string; added: string; /** The day it last asked for anything, YYYY-MM-DD (UTC). */ seen: string };
/** A device as the page lists it: never its hash. */
export type DeviceView = { id: string; name: string; added: string; seen: string };

export const MAX_DEVICES = 20;
export const MAX_LINKS = 5;
export const LINK_MS = 2 * 60_000;
const NAME_MAX = 40;
const ID = /^[a-f0-9]{12}$/;
const HASH = /^[a-f0-9]{64}$/;

export const devicesFile = (home: string) => path.join(home, ".config", "bots", "devices.json");
const hashOf = (token: string) => createHash("sha256").update(token).digest("hex");
const day = (ms: number) => new Date(ms).toISOString().slice(0, 10);

/** Why a name for a device is not taken, or undefined: one plain line. */
export function nameProblem(name: unknown): string | undefined {
	if (typeof name !== "string" || !name.trim()) return "Give the device a name, such as My phone.";
	if (name.trim().length > NAME_MAX || hasHidden(name) || /[\n\r\t]/.test(name)) return `A device's name is one plain line of at most ${NAME_MAX} characters.`;
	return undefined;
}

const isDevice = (d: unknown): d is Device => {
	const x = d as Partial<Device> | null;
	return !!x && typeof x.id === "string" && ID.test(x.id) && typeof x.name === "string" && typeof x.hash === "string" && HASH.test(x.hash) && typeof x.added === "string" && typeof x.seen === "string";
};

export class Devices {
	private readonly file: string;
	private readonly now: () => number;
	private readonly warn: (line: string) => void;
	private cache: { stamp: string; list: Device[] } | undefined;
	/** The links that wait, by code: the name the device gets and when the code stops working. */
	private readonly links = new Map<string, { name: string; until: number }>();

	constructor(home: string, opts: { now?: () => number; warn?: (line: string) => void } = {}) {
		this.file = devicesFile(home);
		this.now = opts.now ?? Date.now;
		this.warn = opts.warn ?? (() => {});
	}

	/** The devices on disk. Another bots of this user writes the same file, so it is read again whenever it changed. */
	private read(): Device[] {
		let stamp = "none";
		try {
			const st = fs.statSync(this.file);
			stamp = `${st.mtimeMs}:${st.size}:${st.ino}`;
		} catch {}
		if (this.cache?.stamp === stamp) return this.cache.list;
		let list: Device[] = [];
		if (stamp !== "none") {
			try {
				const v = JSON.parse(readOwnSecret(this.file, this.warn, 256 * 1024) ?? "{}") as { devices?: unknown };
				list = Array.isArray(v.devices) ? v.devices.filter(isDevice) : [];
			} catch (err) {
				// A file bots will not read lets no device in: the token file still does.
				this.warn(`WARN devices: ${this.file} is not read: ${String((err as Error).message ?? err).slice(0, 200)}`);
			}
		}
		this.cache = { stamp, list };
		return list;
	}

	private write(list: Device[]): void {
		ensureOwnDir(path.dirname(this.file), this.warn);
		writeAtomic(this.file, `${JSON.stringify({ devices: list })}\n`, { mode: 0o600 });
		this.cache = undefined;
	}

	/** The device a bearer token is, or undefined. Its day of last use is kept, written once a day. */
	find(token: string): Device | undefined {
		if (!/^[a-f0-9]{64}$/.test(token)) return undefined;
		const hash = hashOf(token);
		const list = this.read();
		const d = list.find((x) => x.hash === hash);
		if (!d) return undefined;
		const today = day(this.now());
		if (d.seen !== today) {
			try {
				this.write(list.map((x) => (x.id === d.id ? { ...x, seen: today } : x)));
			} catch (err) {
				this.warn(`WARN devices: the day ${d.id} was last used was not saved: ${String((err as Error).message ?? err).slice(0, 200)}`);
			}
		}
		return d;
	}

	list(): DeviceView[] {
		return this.read().map((d) => ({ id: d.id, name: escapeControls(d.name), added: d.added, seen: d.seen }));
	}

	/** A code for one new device of this name, good once for LINK_MS; or why none is made. */
	link(name: string): { code: string; expires_in: number } | { error: string; status: number } {
		const why = nameProblem(name);
		if (why) return { error: why, status: 400 };
		const now = this.now();
		for (const [c, l] of this.links) if (l.until <= now) this.links.delete(c);
		if (this.links.size >= MAX_LINKS) return { error: "Too many links are waiting. Use one, or wait two minutes.", status: 429 };
		if (this.read().length >= MAX_DEVICES) return { error: `${MAX_DEVICES} devices are let in already. Remove one first.`, status: 409 };
		const code = randomBytes(24).toString("base64url");
		this.links.set(code, { name: name.trim(), until: now + LINK_MS });
		return { code, expires_in: LINK_MS / 1000 };
	}

	/** Whether a link of that code waits. */
	waiting(code: string): boolean {
		const l = this.links.get(code);
		return l !== undefined && l.until > this.now();
	}

	/** Trades a code for a new device's token: the code is spent whether or not it was good. Undefined: used, unknown or too old. */
	trade(code: string): { token: string; device: DeviceView } | undefined {
		const l = this.links.get(code);
		this.links.delete(code);
		if (!l || l.until <= this.now()) return undefined;
		const list = this.read();
		if (list.length >= MAX_DEVICES) return undefined;
		const token = randomBytes(32).toString("hex");
		const today = day(this.now());
		const d: Device = { id: randomBytes(6).toString("hex"), name: l.name, hash: hashOf(token), added: new Date(this.now()).toISOString(), seen: today };
		this.write([...list, d]);
		return { token, device: { id: d.id, name: escapeControls(d.name), added: d.added, seen: d.seen } };
	}

	/** Shuts one device out, at its next request. False: there is none of that id. */
	revoke(id: string): boolean {
		const list = this.read();
		const rest = list.filter((d) => d.id !== id);
		if (rest.length === list.length) return false;
		this.write(rest);
		return true;
	}

	/** Shuts every device out and forgets the links that wait. */
	revokeAll(): number {
		const n = this.read().length;
		this.links.clear();
		if (n || fs.existsSync(this.file)) this.write([]);
		return n;
	}
}

/**
 * The addresses another device may open bots on, for a link: each `allowed_hosts` name that is not this computer's loopback (https for a name
 * with no port or :443, as Tailscale Serve gives it; http for another port), then the one the page asked on when it is none of them.
 */
export function linkOrigins(allowedHosts: readonly string[], port: number, asked: string | undefined): string[] {
	const loop = (h: string) => /^(127\.0\.0\.1|localhost|\[::1\])(:\d+)?$/.test(h);
	const named = allowedHosts.filter((h) => !loop(h)).map((h) => (/:\d+$/.test(h) && !h.endsWith(":443") ? `http://${h}` : `https://${h.replace(/:443$/, "")}`));
	const own = asked && loop(asked) ? [`http://127.0.0.1:${port}`] : [];
	return [...new Set([...named, ...own])];
}
