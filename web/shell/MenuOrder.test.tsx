// Both menus in the real shell, including the Bots list a phone shows instead of the pane.
import { act } from "react";
import { fireEvent } from "@testing-library/dom";
import { expect, test, vi } from "vitest";
import { persona, shellPage, settle } from "../test/page.ts";

const pane = ".pane .who a", phone = ".bots .bot-row", rail = ".rail-nav a";
const links = (selector: string) => [...document.querySelectorAll<HTMLAnchorElement>(selector)].map((a) => a.hash);
const bot = (id: string) => persona({ id, name: id.toUpperCase() });

async function drag(from: string, to: string) {
	const source = document.querySelector(from)!, target = document.querySelector(to)!;
	const dataTransfer = { setData: vi.fn() };
	await act(() => {
		fireEvent.dragStart(source, { dataTransfer });
		fireEvent.dragOver(target, { dataTransfer });
		fireEvent.drop(target, { dataTransfer });
		fireEvent.dragEnd(source, { dataTransfer });
	});
}

test("dragging a bot updates both lists, survives a rename and keeps the server order and selection intact", async () => {
	const s = await shellPage();
	s.S.personas = [bot("ops"), bot("sales")];
	s.S.errors = { broken: "invalid", ops: "warning" };
	s.at("#/bots");
	await s.draw();
	await drag(pane + ":last-child", pane + ":first-of-type");
	const expected = ["#/p/broken", "#/p/ops", "#/p/sales"];
	expect(links(pane)).toEqual(expected);
	expect(links(phone)).toEqual(expected);
	expect(links(rail + ".on")).toEqual(["#/bots"]);
	expect(s.S.personas.map((p: { id: string }) => p.id)).toEqual(["ops", "sales"]);
	expect(s.calls.find((c) => c.path === "/api/menu-order" && c.method === "POST")?.body).toMatchObject({ menu: "bots", ids: ["broken", "ops", "sales"] });
	s.S.personas = [bot("new"), persona({ id: "sales", name: "Renamed" }), bot("broken")];
	s.S.errors = {};
	s.at("#/p/sales");
	await s.draw();
	expect(links(pane)).toEqual(["#/p/broken", "#/p/sales", "#/p/new"]);
	expect(links(pane + ".on")).toEqual(["#/p/sales"]);
	expect(document.querySelector(pane + ".on .name")?.textContent).toBe("Renamed");
});

test("sidebar order uses plugin identity, keeps badges and allows Settings to move", async () => {
	const s = await shellPage();
	const board = { plugin: "tasks", id: "board", label: "Board", module: "board.js", alias: "board", badge: 3 };
	s.S.pages = [board];
	s.at("#/bots");
	await s.draw();
	await drag(rail + '[href="#/board"]', rail + ":first-of-type");
	await drag(rail + '[href="#/settings"]', rail + '[href="#/bots"]');
	expect(links(rail)).toEqual(["#/board", "#/", "#/approvals", "#/settings", "#/bots", "#/feed", "#/search"]);
	expect(document.querySelector(rail + ":first-of-type .n")?.textContent).toBe("3");
	expect(s.calls.filter((c) => c.path === "/api/menu-order" && c.method === "POST").map((c) => c.body.menu)).toEqual(["places", "places"]);
	s.S.pages = [];
	await s.draw();
	expect(links(rail)[0]).toBe("#/");
	s.S.pages = [{ ...board, alias: "kanban" }];
	await s.draw();
	expect(links(rail)[0]).toBe("#/kanban");
});

test("a bad preference is harmless, and arrows and reset work even when storage refuses writes", async () => {
	const s = await shellPage();
	// jsdom has no native modal implementation.
	Object.defineProperty(HTMLDialogElement.prototype, "showModal", { configurable: true, value(this: HTMLDialogElement) { this.open = true; } });
	try {
		const { load } = await s.mod("data");
		localStorage.setItem("bots.order.bots", "{");
		localStorage.setItem("bots.order.places", '["bots","tasks/board","bots","home"]');
		s.on("GET", "/api/menu-order", () => ({}));
		s.on("POST", "/api/menu-order", ({ body }) => ({ [body.menu]: body.ids }));
		await act(async () => { await load(new Set(["menuOrder"])); });
		expect(s.calls.find((c) => c.path === "/api/menu-order" && c.method === "POST")?.body).toEqual({ menu: "places", ids: ["bots", "tasks/board", "home"], initial: true });
		vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => { throw new Error("storage disabled"); });
		s.S.personas = [bot("ops"), bot("sales")];
		s.at("#/bots");
		await s.draw();
		expect(links(rail).slice(0, 3)).toEqual(["#/bots", "#/", "#/approvals"]);
		expect(links(phone)).toEqual(["#/p/ops", "#/p/sales"]);
		await act(() => { fireEvent.click(document.querySelector(".bar .reorder")!); });
		const up = document.querySelector<HTMLButtonElement>('dialog [aria-label="Move SALES up"]')!;
		await act(() => { up.click(); });
		expect(links(phone)).toEqual(["#/p/sales", "#/p/ops"]);
		expect(document.activeElement).toBe(up);
		expect(up.getAttribute("aria-disabled")).toBe("true");
		await act(() => { fireEvent.click(document.querySelector("dialog .actions button")!); });
		expect(links(phone)).toEqual(["#/p/ops", "#/p/sales"]);
		expect(links(rail)[0]).toBe("#/bots");
	} finally {
		Reflect.deleteProperty(HTMLDialogElement.prototype, "showModal");
	}
});

test("another device's changes update both lists, and a reset wins over an old browser order", async () => {
	const s = await shellPage();
	s.S.personas = [bot("ops"), bot("sales")];
	s.at("#/bots");
	await s.draw();
	const { onEvent } = await s.mod("events");
	localStorage.setItem("bots.order.places", '["settings","home"]');
	s.on("GET", "/api/menu-order", () => ({ bots: ["sales", "ops"], places: [] }));
	await act(async () => {
		onEvent({ source: "bots", type: "menu-order.changed" });
		await new Promise((resolve) => setTimeout(resolve, 450));
	});
	expect(links(pane)).toEqual(["#/p/sales", "#/p/ops"]);
	expect(links(phone)).toEqual(links(pane));
	expect(links(rail)[0]).toBe("#/");
	expect(s.calls.filter((c) => c.path === "/api/menu-order" && c.method === "POST")).toHaveLength(0);
});

test("a slow save cannot overtake a later drag, and a refused save restores the last shared order", async () => {
	const s = await shellPage();
	let finish!: () => void;
	const writes: string[][] = [];
	s.on("POST", "/api/menu-order", async ({ body }) => {
		writes.push(body.ids);
		if (writes.length === 1) await new Promise<void>((resolve) => { finish = resolve; });
		if (writes.length === 3) return { status: 500, json: { error: "disk full" } };
		return { places: body.ids };
	});
	await drag(rail + '[href="#/settings"]', rail + ":first-of-type");
	await drag(rail + '[href="#/bots"]', rail + ":first-of-type");
	expect(links(rail)[0]).toBe("#/bots");
	expect(writes).toHaveLength(1);
	await act(async () => { finish(); });
	await settle();
	expect(writes.map((ids) => ids[0])).toEqual(["settings", "bots"]);
	await drag(rail + '[href="#/search"]', rail + ":first-of-type");
	await settle();
	expect(links(rail)[0]).toBe("#/bots");
	expect(document.querySelector(".order-error")?.textContent).toContain("Could not save");
});
