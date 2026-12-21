// The owner's two navigation lists, shared by all devices. Only IDs are stored, never labels, links or permissions.
import path from "node:path";
import { quarantine, readJson, writeAtomic } from "./fsx.ts";
import { PERSONA, type House } from "./house.ts";
import { isObj } from "./text.ts";

export type Menu = "bots" | "places";
export type MenuOrder = Partial<Record<Menu, string[]>>;
const file = (house: House) => path.join(house.runsDir(), "menu-order.json");
const place = /^(?:home|approvals|bots|feed|search|settings|[a-z][a-z0-9-]{0,31}\/[a-z][a-z0-9-]{0,31})$/;

export function validOrder(menu: Menu, ids: unknown): ids is string[] {
	const pattern = menu === "bots" ? PERSONA : place;
	return Array.isArray(ids) && ids.every((id) => typeof id === "string" && pattern.test(id)) && new Set(ids).size === ids.length;
}

export function menuOrder(house: House): MenuOrder {
	const v = readJson(file(house));
	if (isObj(v) && Object.entries(v).every(([key, ids]) => (key === "bots" || key === "places") && validOrder(key, ids))) return v;
	if (v !== undefined) quarantine(file(house), "Invalid menu order");
	return {};
}

/** An older browser may seed a missing list once. An explicit reset ([]) counts as a saved choice. */
export function setMenuOrder(house: House, menu: Menu, ids: string[], initial: boolean) {
	const order = menuOrder(house);
	if (initial && order[menu] !== undefined) return { order, changed: false };
	order[menu] = ids;
	writeAtomic(file(house), JSON.stringify(order) + "\n", { mode: 0o600 });
	return { order, changed: true };
}
