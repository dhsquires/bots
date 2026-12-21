// Local files in a bot's Setup and in Settings, through the same SDK module and the actual router.
import path from "node:path";
import { act } from "react";
import { expect, test } from "vitest";
import { settle, shellPage } from "../test/page.ts";

const file = { kind: "file", path: "/home/Docs/notes.txt" };
const folder = { kind: "folder", path: "/home/Docs" };
const shared = { ...folder, mode: "read", persona: null, id: "shared" };

async function page(local = true) {
	const s = await shellPage();
	const module = await import(/* @vite-ignore */ path.resolve(import.meta.dirname, "../../plugins/local-files/ui/files.js"));
	(await import("./host.ts")).setImporter(async () => module);
	const common = { plugin: "local-files", label: "Local files", module: "files.js", styles: [] };
	s.S.pages = [{ ...common, id: "access", place: "settings" }, { ...common, id: "files", place: "setup" }];
	s.on("GET", "/api/personas/ops/setup", () => ({ jobs: [], skills: [], mcp: [], connections: [] }));
	s.on("GET", "/api/plugins/local-files/grants", () => ({ local, grants: [shared], history: [], bots: [{ id: "ops", name: "Ops" }] }));
	s.on("GET", /^\/api\/plugins\/local-files\/browse/, (c) => {
		const path = new URL(c.path, "http://localhost").searchParams.get("path") || "/home";
		const item = path === "/home" ? folder : file;
		return { home: "/home", path, items: [{ ...item, rule: shared }], next: null };
	});
	s.on("POST", "/api/plugins/local-files/grants", () => ({}));
	const click = async (label: string) => {
		await act(async () => { s.root.querySelector<HTMLElement>('[aria-label="' + label + '"]')!.click(); });
		await settle(6);
	};
	return { ...s, click, posts: () => s.calls.filter((x) => x.method === "POST" && x.path.endsWith("/grants")) };
}

test("Setup browses without sharing and switches off inherited access for the selected bot alone", async () => {
	const s = await page();
	await s.go("#/p/ops/setup/plugin/local-files/files");
	await settle(10);
	expect(s.text()).toContain("Access for Ops");
	await s.click("Open Docs");
	expect(s.posts()).toHaveLength(0);
	expect(s.calls.some((x) => x.path.includes("browse?path=%2Fhome%2FDocs&persona=ops"))).toBe(true);
	await s.click("Access to notes.txt");
	expect(s.posts().map((x) => x.body)).toEqual([{ ...file, action: "set", persona: "ops", mode: "off", previous: "shared", confirmAll: false }]);
});

test("Settings starts on All bots and a remote browser gets only the saved rules", async () => {
	for (const local of [true, false]) {
		const s = await page(local);
		await s.go("#/settings/plugin/local-files/access");
		await settle(10);
		expect(s.text()).toContain("/home/Docs");
		expect(s.root.querySelector<HTMLSelectElement>(".lf-scope select")?.value).toBe(local ? "" : undefined);
		expect(s.calls.some((x) => x.path.includes("/browse?"))).toBe(local);
		expect(!!s.root.querySelector(".lf-page [role=switch]")).toBe(local);
		expect(s.posts()).toHaveLength(0);
	}
});
