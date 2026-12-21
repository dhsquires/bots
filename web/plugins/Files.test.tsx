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
		const query = new URL(c.path, "http://localhost").searchParams;
		const path = query.get("path") || "/home";
		const other = { kind: "folder", path: "/home/Photos", rule: null };
		const nested = { ...folder, path: "/home/Docs/Work", rule: shared };
		const offset = Number(query.get("offset"));
		const items = path === "/home" ? [{ ...folder, rule: shared }, other]
			: path === folder.path ? offset ? [{ ...file, path: "/home/Docs/extra.txt", rule: shared }] : [nested, { ...file, rule: shared }]
			: [{ kind: "file", path: path + "/child.txt", rule: null }];
		return { home: "/home", path, items, next: path === folder.path && !offset ? 2 : null };
	});
	s.on("POST", "/api/plugins/local-files/grants", () => ({}));
	const click = async (label: string) => {
		await act(async () => { s.root.querySelector<HTMLElement>('[aria-label="' + label + '"]')!.click(); });
		await settle(6);
	};
	const choose = async (label: string, value: string) => {
		const select = s.root.querySelector<HTMLSelectElement>('[aria-label="' + label + '"]')!;
		await act(async () => {
			select.value = value;
			select.dispatchEvent(new Event("change", { bubbles: true }));
		});
		await settle(6);
	};
	return { ...s, click, choose, posts: () => s.calls.filter((x) => x.method === "POST" && x.path.endsWith("/grants")) };
}

test("Setup browses without sharing and switches off inherited access for the selected bot alone", async () => {
	const s = await page();
	await s.go("#/p/ops/setup/plugin/local-files/files");
	await settle(10);
	expect(s.text()).toContain("Access for Ops");
	await s.click("Open Docs");
	expect(s.posts()).toHaveLength(0);
	expect(s.calls.some((x) => x.path.includes("browse?path=%2Fhome%2FDocs&persona=ops"))).toBe(true);
	await s.choose("Access level for notes.txt", "off");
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
		expect(s.root.querySelector(".lf-page [role=switch]")).toBeNull();
		expect(!!s.root.querySelector(".lf-disk select")).toBe(local);
		expect(s.posts()).toHaveLength(0);
	}
});

for (const route of ["#/settings/plugin/local-files/access", "#/p/ops/setup/plugin/local-files/files"]) {
	test("separate branches, extra pages and scroll survive a permission change and refresh at " + route, async () => {
		const s = await page();
		await s.go(route);
		await settle(10);
		const find = (label: string) => s.root.querySelector<HTMLElement>('[aria-label="' + label + '"]');
		expect(s.calls.filter(x => x.path.includes("/browse?"))).toHaveLength(1);
		await s.click("Open Docs");
		await s.click("Open Work");
		await s.click("Open Photos");
		await s.click("Show more in Docs");
		const list = find("Contents of Home")!;
		list.scrollTop = 135;
		expect(find("Contents of Work")).toBeTruthy();
		expect(find("Contents of Photos")).toBeTruthy();
		expect(s.posts()).toHaveLength(0);
		const select = find("Access level for extra.txt")!;
		await s.choose("Access level for extra.txt", "off");
		expect(s.posts()[0].body.path).toBe("/home/Docs/extra.txt");
		expect(find("Access level for extra.txt")).toBe(select);
		expect(find("Contents of Home")).toBe(list);
		expect(list.scrollTop).toBe(135);
		for (const name of ["Docs", "Work", "Photos"]) expect(find("Collapse " + name)?.getAttribute("aria-expanded")).toBe("true");
		await s.click("Collapse Docs");
		expect(find("Contents of Work")).toBeNull();
		expect(find("Contents of Photos")).toBeTruthy();
		await s.click("Open Docs");
		expect(find("Contents of Work")).toBeTruthy();
		const collapse = [...s.root.querySelectorAll("button")].find(b => b.textContent === "Collapse all")!;
		await act(async () => collapse.click());
		await settle(6);
		expect(find("Contents of Docs")).toBeNull();
		expect(find("Contents of Photos")).toBeNull();
		expect(s.posts()).toHaveLength(1);
	});
}

for (const all of [false, true]) {
	test("the dropdown grants names only " + (all ? "after confirming All bots" : "directly for a bot"), async () => {
		const s = await page();
		await s.go(all ? "#/settings/plugin/local-files/access" : "#/p/ops/setup/plugin/local-files/files");
		await settle(10);
		const select = s.root.querySelector<HTMLSelectElement>('[aria-label="Access level for Photos"]')!;
		expect(select.value).toBe("off");
		expect(Array.from(select.options, o => o.textContent)).toEqual(["Off", "Names only", "Read only", "Read/write"]);
		await s.choose("Access level for Photos", "names");
		if (all) {
			expect(s.posts()).toHaveLength(0);
			expect(s.text()).toContain("Every current and future bot");
			const share = [...s.root.querySelectorAll("button")].find(b => b.textContent === "Share with all bots")!;
			await act(async () => share.click());
			await settle(6);
		}
		expect(s.posts().map(x => x.body)).toEqual([{ path: "/home/Photos", kind: "folder", mode: "names", persona: all ? null : "ops", previous: null, action: "set", confirmAll: all }]);
	});
}

for (const all of [false, true]) {
	test("full disk starts off and requires explicit confirmation for " + (all ? "all bots" : "one bot"), async () => {
		const s = await page();
		await s.go(all ? "#/settings/plugin/local-files/access" : "#/p/ops/setup/plugin/local-files/files");
		await settle(10);
		expect(s.root.querySelector<HTMLSelectElement>(".lf-disk select")?.value).toBe("off");
		await s.choose("Full disk access", "readwrite");
		expect(s.posts()).toHaveLength(0);
		expect(s.text()).toContain("including mounted volumes");
		const allow = [...s.root.querySelectorAll("button")].find(b => b.textContent === "Allow read/write")!;
		await act(async () => allow.click());
		await settle(6);
		expect(s.posts().map(x => x.body)).toEqual([{ path: "/", kind: "disk", mode: "readwrite", persona: all ? null : "ops", previous: null, action: "set", confirmAll: all, confirmDisk: true }]);
	});
}
