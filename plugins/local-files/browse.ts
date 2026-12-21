// Only an owner device can browse. No file contents or model tools here.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { expandHome, pathChecker, withPinnedPath } from "../../src/plugin-util.ts";
import { childName, clean, ownerAccess, type Store } from "./grants.ts";

const pageSize = 60;
const devices = /^\/(dev|proc|sys)(\/|$)/i;
const order = new Intl.Collator(undefined, { numeric: true, sensitivity: "base" });

export function browse(house: Store, persona: string | null, query: Readonly<Record<string, string>>) {
	const home = fs.realpathSync.native(os.homedir());
	const input = query.path || home;
	const dir = path.resolve(expandHome(input));
	const check = pathChecker(house.root);
	const refused = "Cannot open this folder. Choose a visible folder outside protected locations.";
	if (!path.isAbsolute(expandHome(input)) || !clean(input) || input.split("/").includes("..") ||
		dir.split("/").some((x) => x.startsWith(".")) || devices.test(dir)) throw new Error(refused);
	const policy = check(dir);
	if ((!policy.real && !policy.ancestor) || fs.realpathSync.native(dir) !== dir) throw new Error(refused);
	const access = ownerAccess(house, persona);
	const filter = (query.filter || "").normalize().toLowerCase();
	const offset = Math.max(0, Math.trunc(Number(query.offset) || 0));
	const read = () => {
		const entries = fs.readdirSync(dir === "/" ? "/" : ".", { withFileTypes: true })
			.filter((d) => (d.isDirectory() || d.isFile()) && childName(d.name) && d.name.normalize().toLowerCase().includes(filter))
			.sort((a, b) => Number(b.isDirectory()) - Number(a.isDirectory()) || order.compare(a.name, b.name));
		const items = [];
		let i = offset;
		while (i < entries.length && items.length < pageSize) {
			const d = entries[i++];
			const target = path.join(dir, d.name);
			if (devices.test(target)) continue;
			const { real, ancestor } = check(target);
			if (real !== target && !(ancestor && d.isDirectory())) continue;
			if (d.isFile() && fs.lstatSync(dir === "/" ? target : d.name, { throwIfNoEntry: false })?.nlink !== 1) continue;
			items.push({ path: target, kind: d.isDirectory() ? "folder" : "file", locked: !!ancestor, rule: access(target) });
		}
		return { home, path: dir, current: policy.real ? { path: dir, kind: "folder", rule: access(dir) } : null,
			items, next: i < entries.length ? i : null };
	};
	try {
		return dir === "/" ? read() : withPinnedPath(house.root, dir, { folder: true }, read);
	} catch { throw new Error(refused); }
}
