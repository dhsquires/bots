// An opt-in the owner manages through the plugin's page. The gate and the list of offered tools see the same current grants.
import type { ToolCatalog } from "./plugin.ts";

export function grantedTools(catalog: ToolCatalog | undefined, id: string) {
	const tools: string[] = [];
	for (const group of catalog?.values() ?? []) {
		const access = group.granted?.(id);
		if (!access) continue;
		for (const name of group.gives ?? []) {
			const tool = catalog?.get(name);
			if (access === "write" || tool?.effect === "read" || tool?.ask?.review) tools.push(name);
		}
	}
	return tools;
}

export function hasManagedWrite(catalog: ToolCatalog | undefined, id: string) {
	for (const group of catalog?.values() ?? [])
		if (group.effect === "write" && group.granted?.(id) === "write") return true;
	return false;
}

export function holdsPluginWrite(catalog: ToolCatalog | undefined, persona: { id: string; tools: readonly string[] }) {
	return persona.tools.some((t) => catalog?.get(t)?.effect === "write") || hasManagedWrite(catalog, persona.id);
}
