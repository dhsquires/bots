// Shared menu preferences. An older browser can seed each list once, even if another device signs in at the same time.
import type { Menu, MenuOrder } from "../../src/menu-order.ts";
import { api } from "../lib/net.ts";
export type { Menu, MenuOrder };

export const writeMenuOrder = (menu: Menu, ids: string[], initial = false): Promise<MenuOrder> =>
	api("/api/menu-order", { method: "POST", keepalive: true, body: JSON.stringify({ menu, ids, initial }) });

function legacy(menu: Menu): string[] {
	try {
		const ids = JSON.parse(localStorage.getItem("bots.order." + menu) || "[]");
		if (Array.isArray(ids) && ids.every((id) => typeof id === "string")) return [...new Set<string>(ids)];
	} catch { /* storage unavailable or malformed */ }
	return [];
}

export async function fetchMenuOrder(): Promise<MenuOrder> {
	let order: MenuOrder = await api("/api/menu-order");
	for (const menu of ["bots", "places"] as const) {
		const ids = legacy(menu);
		if (!ids.length) continue;
		if (!order[menu]) {
			try { order = await writeMenuOrder(menu, ids, true); }
			catch { continue; } // Keep the old preference for the next connection.
		}
		try { localStorage.removeItem("bots.order." + menu); } catch { /* the server guards against a second import */ }
	}
	return order;
}
