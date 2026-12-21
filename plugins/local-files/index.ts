// Local files. The owner opts in from Settings or Setup. No edits to persona.md and no shell access.
import type { HouseEnv, Plugin, PluginReply, PluginRequest } from "../../src/plugin-api.ts";
import { changeMode, granted, grantFile, ownerFiles, removeFiles, setAccess, type Store } from "./grants.ts";
import { browse } from "./browse.ts";
import { fileTools } from "./tools.ts";
import path from "node:path";

const houses = new Map<string, HouseEnv & Store>();
function store(work: string) {
	const h = houses.get(work);
	if (!h) throw new Error("Local files could not start.");
	return h;
}

export function route(house: HouseEnv & Store, req: PluginRequest): PluginReply {
	const fail = (status: number, error: string) => ({ status, body: { error } });
	const bots = house.personas().filter((p) => !p.broken).map(({ id, name }) => ({ id, name }));
	try {
		if (req.path === "browse") {
			if (!req.local) return fail(403, "Browse on an owner device.");
			if (req.method !== "GET") return fail(405, "Use GET.");
			const persona = req.query.persona || null;
			if (persona && !bots.some((p) => p.id === persona)) return fail(404, "Unknown bot.");
			return { body: browse(house, persona, req.query) };
		}
		if (req.path !== "grants") return fail(404, "No such route.");
		if (req.method === "POST") {
			if (!req.local) return fail(403, "Change grants on an owner device.");
			const b = (req.body ?? {}) as Record<string, unknown>;
			if ((b.action === "grant" || b.action === "set") && typeof b.path === "string" && (b.persona === null || typeof b.persona === "string")) {
				if (b.persona === null && b.confirmAll !== true) return fail(400, "Confirm access for every current and future bot.");
				if (b.persona !== null && !bots.some((p) => p.id === b.persona)) return fail(404, "Unknown bot.");
				if (b.kind === "disk" && b.mode !== "off" && b.confirmDisk !== true) return fail(400, "Confirm full disk access.");
				if (b.action === "set") setAccess(house, b.persona, b.path, b.kind, b.mode, b.previous);
				else grantFile(house, b.persona, b.path, b.kind, b.mode);
			} else if (b.action === "mode" && typeof b.id === "string") {
				if (ownerFiles(house).grants.some(g => g.id === b.id && g.kind === "disk")) return fail(400, "Use the full disk control.");
				changeMode(house, b.id, b.mode, b.confirmAll === true);
			} else if (b.action === "revoke" && typeof b.id === "string") {
				const rule = ownerFiles(house).grants.find((g) => g.id === b.id);
				if (rule?.kind === "disk" && b.confirmDisk !== true) return fail(400, "Confirm removing the disk rule.");
				if (rule?.persona === null && (rule.mode === "off" || rule.mode === "names") && b.confirmAll !== true)
					return fail(400, "Confirm restoring inherited access for every current and future bot.");
				if (!removeFiles(house, (g) => g.id === b.id)) return fail(404, "Grant no longer exists.");
			} else return fail(400, "Choose an item and who can use it, or a grant to revoke.");
			house.emit("changed");
		}
		return { body: { ...ownerFiles(house), bots, local: req.local } };
	} catch (err) {
		return fail(400, (err as Error).message);
	}
}

const plugin: Plugin = {
	name: "local-files",
	api: 21,
	description: "Share selected local files and folders with one bot or every bot.",
	tools: (env) => fileTools(env, () => store(env.work)),
	optIns: [{
		name: "local_files", label: "Local files", line: "Uses files and folders shared in Local files",
		guide: "local_files: use only keys from local_list. Ask for missing access with local_request_access.",
		tools: ["local_list", "local_read", "local_write", "local_request_access"],
		granted: (env, id) => granted(store(env.work), id),
	}],
	house(env) {
		const house = { ...env, root: path.dirname(env.work) };
		houses.set(env.work, house);
		return { forget(id) { if (removeFiles(house, (g) => g.persona === id)) env.emit("changed"); } };
	},
	start: (env) => ({ route: (req) => route(store(env.work), req) }),
	ui: "ui",
	pages: [
		{ id: "access", label: "Local files", module: "files.js", styles: ["files.css"], place: "settings" },
		{ id: "files", label: "Local files", module: "files.js", styles: ["files.css"], place: "setup" },
	],
};
export default plugin;
