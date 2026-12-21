import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { confineHooks } from "../src/house.ts";
import { readCard, readPendingCards } from "../src/approval.ts";
import { browse } from "../plugins/local-files/browse.ts";
import { setAccess, changeMode, listGranted, writeGranted, grantFile, localPaths, openGranted, ownerFiles, removeFiles } from "../plugins/local-files/grants.ts";
import { callTools, makeHouse, openRuntime, persona, until } from "./helpers.ts";

const plugin = path.resolve(import.meta.dirname, "../plugins/local-files");
function setup() {
	const house = makeHouse({ desk: persona("Desk.", "  session: fresh\n"), news: persona("News."), admin: persona("Admin.") },
		`plugins: [${JSON.stringify(plugin)}, ${JSON.stringify(path.join(plugin, "../moon"))}]\n`);
	const store = { root: house.root, dataDir: path.join(house.runsDir(), "local-files") };
	fs.mkdirSync(store.dataDir, { recursive: true });
	const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "local-files-")));
	const own = path.join(dir, "notes.txt");
	const shared = path.join(dir, "shared.md");
	fs.writeFileSync(own, "desk only");
	fs.writeFileSync(shared, "everyone");
	return { store, house, dir, own, shared };
}

test("only the caller's grants appear, reads taint and the core file tools stay confined", async () => {
	const { house, store, own, shared } = setup();
	grantFile(store, "desk", own);
	grantFile(store, null, shared);
	const [key, all] = localPaths(store, "desk");
	assert.deepEqual(localPaths(store, undefined), []);
	assert.throws(() => openGranted(store, undefined, all), /No access/);
	const logs: string[] = [];
	const [list, read, write, raw] = await callTools(house, "desk", [
		["local_list", {}], ["local_read", { path: key, from: 5 }],
		["write_file", { path: key, content: "oops" }], ["local_read", { path: own }],
	], house.owner.id, { log: (s) => logs.push(s) });
	assert.equal(list.text, key + "\n" + all);
	assert.ok(!list.text.includes(path.dirname(own)));
	assert.equal(read.text, "only");
	assert.ok(write.isError && raw.isError);
	assert.ok(logs.some((s) => /local-files\/local_read .*read taints/.test(s)));
	const news = await callTools(house, "news", [
		["local_list", {}], ["local_read", { path: key }], ["local_read", { path: all }],
	]);
	assert.equal(news[0].text, all);
	assert.ok(news[1].isError);
	assert.equal(news[2].text, "everyone");
	removeFiles(store, (g) => g.persona === null);
	assert.throws(() => openGranted(store, "desk", all), /No access/);
	const { rt } = await openRuntime(house);
	try { assert.equal((await rt.deletePersona("desk", "desk")).status, 200); }
	finally { await rt.close(); }
	assert.deepEqual(ownerFiles(store).grants, []);
	assert.deepEqual(ownerFiles(store).history.map((g) => g.action), ["revoke", "revoke", "grant", "grant"]);
});

test("a house grant reaches Admin and future bots without giving Admin unrelated tools", async () => {
	const { house, store, own, shared } = setup();
	grantFile(store, "desk", own);
	grantFile(store, null, shared);
	const [key] = localPaths(store, "admin");
	const [list, read, moon] = await callTools(house, "admin", [
		["local_list", {}], ["local_read", { path: key }], ["moon_phase", {}],
	]);
	assert.equal(list.text, key);
	assert.equal(read.text, "everyone");
	assert.ok(moon.isError);
	fs.mkdirSync(house.personaDir("later"));
	fs.writeFileSync(path.join(house.personaDir("later"), "persona.md"), persona("Later."));
	const [later] = await callTools(house, "later", [["local_read", { path: key }]]);
	assert.equal(later.text, "everyone");
});

test("a bot recreated under a deleted id inherits no private grant even if the plugin was off", () => {
	const { house, store, own } = setup();
	grantFile(store, "desk", own);
	fs.renameSync(house.personaDir("desk"), house.personaDir("old"));
	fs.mkdirSync(house.personaDir("desk"));
	assert.deepEqual(localPaths(store, "desk"), []);
});

test("a grant follows edits in place but never a replacement, a link or a traversal", () => {
	const { store: house, own, shared, dir } = setup();
	for (const p of [dir, "notes.txt", path.join(house.root, "bots.yaml"), dir + "/../other", own + "\n"]) {
		assert.throws(() => grantFile(house, null, p), p);
	}
	grantFile(house, "desk", own);
	const [key] = localPaths(house, "desk");
	assert.throws(() => openGranted(house, "desk", key + "/../shared.md"), /No access/);
	fs.writeFileSync(own, "updated");
	const { fd } = openGranted(house, "desk", key);
	try { assert.equal(fs.readFileSync(fd, "utf8"), "updated"); } finally { fs.closeSync(fd); }
	fs.renameSync(own, own + ".bak");
	fs.symlinkSync(shared, own);
	assert.throws(() => grantFile(house, null, own), /link/);
	assert.throws(() => openGranted(house, "desk", key), /unavailable/);
	fs.unlinkSync(own);
	fs.renameSync(shared, own);
	assert.throws(() => openGranted(house, "desk", key), /unavailable/);
	fs.linkSync(own, shared);
	assert.throws(() => grantFile(house, null, shared), /hard links/);
});

test("a parent swapped between validation and open cannot redirect a granted read", (t) => {
	const { store: house, dir, own } = setup();
	grantFile(house, "desk", own);
	const [key] = localPaths(house, "desk");
	const other = fs.mkdtempSync(path.join(os.tmpdir(), "other-files-"));
	fs.writeFileSync(path.join(other, "notes.txt"), "other file");
	let swapped = false;
	t.after(() => { delete confineHooks.hook; });
	confineHooks.hook = (stage, name) => {
		if (stage !== "walk" || name !== path.basename(dir)) return;
		fs.renameSync(dir, dir + "-before");
		fs.symlinkSync(other, dir);
		swapped = true;
	};
	assert.throws(() => openGranted(house, "desk", key), /unavailable/);
	assert.ok(swapped);
});

test("a folder grant refuses traversal, hidden names, links, swapped roots and writes outside its root", () => {
	const { store: house, dir, shared } = setup();
	const sub = path.join(dir, "inside");
	fs.mkdirSync(sub);
	fs.symlinkSync(dir, path.join(sub, "escape"));
	fs.symlinkSync(shared, path.join(sub, "link"));
	fs.linkSync(shared, path.join(sub, "hard"));
	grantFile(house, null, sub, "folder", "readwrite");
	const [root] = localPaths(house, "news");
	for (const path of ["../shared.md", ".git/config", "a//file", "a/../b", "escape/shared.md", "link", "hard"]) {
		assert.throws(() => writeGranted(house, "news", root + path, "no"));
		assert.throws(() => openGranted(house, "news", root + path));
	}
	assert.deepEqual(listGranted(house, "news", root), []);
	assert.throws(() => listGranted(house, "news", root + "escape/"));
	assert.equal(fs.readFileSync(shared, "utf8"), "everyone");
	fs.renameSync(sub, sub + "-old");
	fs.mkdirSync(sub);
	assert.throws(() => writeGranted(house, "news", root + "new.txt", "no"), /unavailable/);
	assert.deepEqual(fs.readdirSync(sub), []);
	assert.throws(() => grantFile(house, null, house.root, "folder", "readwrite"));
});

test("a writable folder will not follow a child swapped for a link during the walk", (t) => {
	const { store: house, dir, shared } = setup();
	const root = path.join(dir, "inside");
	const child = path.join(root, "reports");
	fs.mkdirSync(child, { recursive: true });
	grantFile(house, null, root, "folder", "readwrite");
	const [key] = localPaths(house, "desk");
	t.after(() => { delete confineHooks.hook; });
	confineHooks.hook = (stage, name) => {
		if (stage !== "walk" || name !== "reports") return;
		fs.renameSync(child, child + "-old");
		fs.symlinkSync(dir, child);
	};
	assert.throws(() => writeGranted(house, "desk", key + "reports/shared.md", "no"), /unavailable/);
	assert.ok(fs.lstatSync(child).isSymbolicLink());
	assert.equal(fs.readFileSync(shared, "utf8"), "everyone");
});

test("a personal grant can narrow or widen a shared folder, including through broader keys", async () => {
	const { house, store, own, dir } = setup();
	const reports = path.join(dir, "reports");
	fs.mkdirSync(reports);
	fs.writeFileSync(path.join(reports, "today.txt"), "draft");
	grantFile(store, null, dir, "folder");
	const [all] = localPaths(store, "news");
	const [list, read, denied] = await callTools(house, "news", [
		["local_list", { path: all }], ["local_read", { path: all + "reports/today.txt" }],
		["local_write", { path: all + "new.txt", content: "no" }],
	]);
	assert.match(list.text, /reports\//);
	assert.equal(read.text, "draft");
	assert.ok(denied.isError);
	assert.deepEqual(readPendingCards(house), []);
	grantFile(store, "desk", dir, "folder", "readwrite");
	const [desk] = localPaths(store, "desk");
	const [created] = await callTools(house, "desk", [["local_write", { path: desk + "reports/new/a.txt", content: "π" }]]);
	assert.equal(created.text, "Saved.");
	assert.equal(fs.readFileSync(path.join(reports, "new/a.txt"), "utf8"), "π");
	assert.throws(() => writeGranted(store, "news", desk + "notes.txt", "no"), /No access/);
	const [shared, personal] = ownerFiles(store).grants;
	changeMode(store, shared.id, "readwrite", true);
	changeMode(store, personal.id, "read");
	const [broad] = localPaths(store, "news");
	const [narrow] = localPaths(store, "desk");
	assert.throws(() => writeGranted(store, "desk", broad + "notes.txt", "no"), /No access/);
	assert.throws(() => writeGranted(store, "desk", narrow + "notes.txt", "no"), /read only/);
	writeGranted(store, "news", broad + "notes.txt", "updated");
	assert.equal(fs.readFileSync(own, "utf8"), "updated");
	removeFiles(store, (g) => g.persona === "desk");
	grantFile(store, "desk", reports, "folder", "read");
	for (const rel of ["reports/today.txt", "REPORTS/new.txt"]) assert.throws(() => writeGranted(store, "desk", broad + rel, "no"), /read only/);
	assert.throws(() => writeGranted(store, undefined, broad + "new.txt", "no"), /No access/);
	grantFile(store, "desk", own);
	assert.throws(() => writeGranted(store, "desk", broad + "notes.txt", "no"), /read only/);
});

test("a read taints a fresh run, so a write waits for one approval and a note waits for Keep", async () => {
	const { house, store, own } = setup();
	grantFile(store, "desk", own, "file", "readwrite");
	const [key] = localPaths(store, "desk");
	const before = fs.statSync(own);
	const [read, write, note] = await callTools(house, "desk", [
		["local_read", { path: key }],
		["local_write", { path: key, content: "π", before: "desk only" }],
		["bots_remember", { note: "a fact" }],
	]);
	assert.equal(read.text, "desk only");
	assert.match(write.text, /needs .*approval/);
	assert.match(note.text, /Held for/);
	const [card] = readPendingCards(house);
	assert.equal(card.persona, "desk");
	assert.equal(card.tool, "local_write");
	assert.equal(fs.readFileSync(own, "utf8"), "desk only");
	const { rt } = await openRuntime(house);
	try {
		assert.equal((await rt.answerApproval(card.id, { decision: "once", hash: card.hash })).status, 202);
		await until(() => readCard(house, card.id)?.done === true, 8000, "the file approval");
		assert.equal(fs.readFileSync(own, "utf8"), "π");
		assert.equal(fs.statSync(own).ino, before.ino);
		assert.throws(() => writeGranted(store, "desk", key, "oops", "stale"));
		assert.equal(fs.readFileSync(own, "utf8"), "π");
	} finally { await rt.close(); }
});

test("an Admin write waits in a continuous session and cannot run after a downgrade", async () => {
	const { house, store, own } = setup();
	grantFile(store, null, own, "file", "readwrite");
	const [key] = localPaths(store, "admin");
	const [list, write, work] = await callTools(house, "admin", [
		["local_list", {}], ["local_write", { path: key, content: "oops" }], ["write_file", { path: "work/no.txt", content: "no" }],
	]);
	assert.match(list.text, /read\/write/);
	assert.match(write.text, /approval/);
	assert.ok(work.isError);
	const [card] = readPendingCards(house);
	const { rt } = await openRuntime(house);
	try {
		changeMode(store, ownerFiles(store).grants[0].id, "read");
		assert.equal((await rt.answerApproval(card.id, { decision: "once", hash: card.hash })).status, 409);
		assert.equal(fs.readFileSync(own, "utf8"), "desk only");
	} finally { await rt.close(); }
});

test("writable keys never follow file replacements or regain validity after reauthorization", () => {
	const { store, own, shared } = setup();
	grantFile(store, "desk", own, "file", "readwrite");
	const [key] = localPaths(store, "desk");
	assert.throws(() => writeGranted(store, "desk", key + "/child", "no"));
	changeMode(store, ownerFiles(store).grants[0].id, "read");
	changeMode(store, ownerFiles(store).grants[0].id, "readwrite");
	assert.throws(() => writeGranted(store, "desk", key, "no"));
	const [current] = localPaths(store, "desk");
	fs.renameSync(shared, own);
	assert.throws(() => writeGranted(store, "desk", current, "no"), /unavailable/);
	changeMode(store, ownerFiles(store).grants[0].id, "read");
	assert.throws(() => changeMode(store, ownerFiles(store).grants[0].id, "readwrite"), /unavailable/);
	assert.equal(fs.readFileSync(own, "utf8"), "everyone");
});

test("old grants stay read only and corrupt modes fail closed", () => {
	const { store, own } = setup();
	grantFile(store, null, own);
	const file = path.join(store.dataDir, "grants.json");
	const data = JSON.parse(fs.readFileSync(file, "utf8"));
	delete data.grants[0].kind;
	delete data.grants[0].mode;
	fs.writeFileSync(file, JSON.stringify(data));
	const [key] = localPaths(store, "desk");
	assert.equal(ownerFiles(store).grants[0].mode, "read");
	assert.throws(() => writeGranted(store, "desk", key, "no"), /read only/);
	data.grants[0].mode = "unknown";
	fs.writeFileSync(file, JSON.stringify(data));
	assert.throws(() => openGranted(store, "desk", key));
});

test("approval rechecks the exact key even when a second write grant keeps the tool available", async () => {
	const { house, store, own, shared } = setup();
	grantFile(store, "desk", own, "file", "readwrite");
	grantFile(store, "desk", shared, "file", "readwrite");
	const [key] = localPaths(store, "desk");
	const [, write] = await callTools(house, "desk", [
		["local_list", {}], ["local_write", { path: key, content: "never" }],
	]);
	assert.match(write.text, /approval/);
	const [card] = readPendingCards(house);
	removeFiles(store, (g) => g.path === own);
	grantFile(store, "desk", own, "file", "readwrite");
	const { rt } = await openRuntime(house);
	try {
		assert.equal((await rt.answerApproval(card.id, { decision: "once", hash: card.hash })).status, 202);
		await until(() => readCard(house, card.id)?.done === true, 8000, "the rejected write");
		assert.equal(fs.readFileSync(own, "utf8"), "desk only");
		assert.equal(fs.readFileSync(shared, "utf8"), "everyone");
	} finally { await rt.close(); }
});

test("an owner can walk visible folders and filter and page without granting access", () => {
	const { store, dir, own } = setup();
	const folder = path.join(dir, "Reports");
	fs.mkdirSync(folder);
	fs.symlinkSync(dir, path.join(dir, "shortcut"));
	fs.writeFileSync(path.join(dir, ".secret"), "");
	fs.linkSync(own, path.join(dir, "alias"));
	for (let i = 0; i < 64; i++) fs.writeFileSync(path.join(folder, i + ".txt"), "");
	const first = browse(store, "desk", { path: dir });
	assert.deepEqual(first.items.map((x) => path.basename(x.path)), ["Reports", "shared.md"]);
	const next = browse(store, "desk", { path: first.items[0].path });
	assert.equal(next.items.length, 60);
	assert.equal(browse(store, "desk", { path: folder, offset: String(next.next) }).items.length, 4);
	assert.equal(browse(store, "desk", { path: folder, filter: "63.TXT" }).items.length, 1);
	for (const p of [store.root, path.join(dir, "shortcut"), dir + "/..", "/dev", "/proc", "/sys"]) assert.throws(() => browse(store, null, { path: p }));
	assert.deepEqual(ownerFiles(store), { grants: [], history: [] });
});

test("switching off inherited access hides names and blocks broader keys, without changing another bot", () => {
	const { store, dir, own } = setup();
	setAccess(store, null, dir, "folder", "readwrite", null);
	const [key] = localPaths(store, "desk");
	const shared = browse(store, "desk", { path: dir }).current!.rule!;
	setAccess(store, "desk", own, "file", "off", shared.id);
	const off = browse(store, "desk", { path: dir }).items.find((x) => x.path === own)!.rule!;
	assert.equal(off.mode, "off");
	assert.equal(off.persona, "desk");
	assert.deepEqual(listGranted(store, "desk", key), ["shared.md"]);
	assert.deepEqual(listGranted(store, "news", key), ["notes.txt", "shared.md"]);
	for (const n of ["notes.txt", "NOTES.txt"]) {
		assert.throws(() => openGranted(store, "desk", key + n), /No access/);
		assert.throws(() => writeGranted(store, "desk", key + n, "no"), /No access/);
	}
	assert.throws(() => setAccess(store, "desk", own, "file", "readwrite", shared.id), /Access changed/);
	setAccess(store, "desk", own, "file", "read", off.id);
	assert.throws(() => writeGranted(store, "desk", key + "notes.txt", "no"), /read only/);
	const personal = ownerFiles(store).grants.find((x) => x.persona === "desk")!;
	setAccess(store, "desk", own, "file", "off", personal.id);
	assert.throws(() => openGranted(store, "desk", key + "notes.txt"), /No access/);
	setAccess(store, "desk", dir, "folder", "off", shared.id);
	assert.deepEqual(localPaths(store, "desk"), []);
	assert.deepEqual(localPaths(store, "admin"), [key]);
	assert.throws(() => listGranted(store, "desk", key), /No access/);
});

test("a shared folder exclusion blocks nested access and creation until it is reset", () => {
	const { store, dir } = setup();
	const child = path.join(dir, "reports");
	fs.mkdirSync(child);
	grantFile(store, null, dir, "folder", "readwrite");
	const [root] = localPaths(store, "admin");
	const [parent] = ownerFiles(store).grants;
	setAccess(store, null, child, "folder", "off", parent.id);
	assert.throws(() => listGranted(store, "news", root + "reports/"), /No access/);
	assert.throws(() => writeGranted(store, "admin", root + "reports/new/x", "no"), /No access/);
	assert.deepEqual(fs.readdirSync(child), []);
	removeFiles(store, (g) => g.mode === "off");
	writeGranted(store, "admin", root + "reports/new/x", "ok");
	setAccess(store, null, dir, "folder", "off", parent.id);
	assert.deepEqual(ownerFiles(store).grants, []);
});

const request = (path: string, mode = "read") => ({ path, mode, reason: "Check the report for the weekly summary" });

test("names-only lists visible files but cannot read or write even through a broader key", async () => {
	const { house, store, dir, own } = setup();
	grantFile(store, null, dir, "folder", "readwrite");
	grantFile(store, "desk", own, "file", "names");
	const [root, narrow] = localPaths(store, "desk");
	assert.match(localPaths(store, "desk", true)[1], /^\[names only\]/);
	assert.ok(listGranted(store, "desk", root).includes("notes.txt"));
	for (const key of [root + "notes.txt", root + "NOTES.txt", narrow]) {
		assert.throws(() => openGranted(store, "desk", key), /Names only/);
		assert.throws(() => writeGranted(store, "desk", key, "no"), /Names only/);
	}
	const [list, failed] = await callTools(house, "desk", [["local_list", {}], ["local_read", { path: narrow }]]);
	assert.match(list.text, /names only/);
	assert.ok(failed.isError && !failed.text.includes("desk only"));
	writeGranted(store, "news", root + "notes.txt", "changed");
	assert.equal(fs.readFileSync(own, "utf8"), "changed");
});

test("a bot requests a discovered file, approval gives just that bot read access and a separate card can add writes", async () => {
	const { house, store, dir, own } = setup();
	grantFile(store, null, dir, "folder", "names");
	const [root] = localPaths(store, "desk");
	const args = request(root + "notes.txt");
	const [asked] = await callTools(house, "desk", [["local_request_access", args]]);
	assert.match(asked.text, /needs .*approval/);
	assert.ok(!asked.text.includes(dir));
	assert.throws(() => openGranted(store, "desk", args.path), /Names only/);
	assert.throws(() => writeGranted(store, "desk", root + "new", "no"), /Names only/);
	const [card] = readPendingCards(house);
	assert.ok(card.request?.includes(own) && card.request.includes(args.reason));
	assert.equal(card.review?.confirm, "Grant read access");
	const { rt } = await openRuntime(house);
	try {
		assert.equal((await rt.answerApproval(card.id, { decision: "once", hash: "wrong" }, true)).status, 409);
		assert.equal((await rt.answerApproval(card.id, { decision: "once", hash: card.hash }, true)).status, 202);
		await until(() => readCard(house, card.id)?.done === true, 8000, "read approval");
	} finally { await rt.close(); }
	const [, key] = localPaths(store, "desk");
	const opened = openGranted(store, "desk", key);
	try { assert.equal(fs.readFileSync(opened.fd, "utf8"), "desk only"); } finally { fs.closeSync(opened.fd); }
	assert.throws(() => writeGranted(store, "desk", key, "no"), /read only/);
	assert.throws(() => openGranted(store, "admin", root + "notes.txt"), /Names only/);
	assert.deepEqual(localPaths(store, "news"), [root]);
	assert.equal(ownerFiles(store).grants[1].mode, "read");
	await callTools(house, "desk", [["local_request_access", request(key, "readwrite")]]);
	const [upgrade] = readPendingCards(house);
	assert.equal(upgrade.review?.confirm, "Grant read/write");
	const again = await openRuntime(house);
	try {
		assert.equal((await again.rt.answerApproval(upgrade.id, { decision: "once", hash: upgrade.hash }, true)).status, 202);
		await until(() => readCard(house, upgrade.id)?.done === true, 8000, "write upgrade");
	} finally { await again.rt.close(); }
	const [, writable] = localPaths(store, "desk");
	assert.notEqual(writable, key);
	writeGranted(store, "desk", writable, "approved");
	assert.equal(fs.readFileSync(own, "utf8"), "approved");
	assert.equal(ownerFiles(store).history[0].mode, "readwrite");
});

test("Admin can request a discovered folder but a refusal and a changed target never give access", async () => {
	const { house, store, dir, own, shared } = setup();
	grantFile(store, null, dir, "folder", "names");
	const [key] = localPaths(store, "admin");
	const [list, asked] = await callTools(house, "admin", [["local_list", { path: key }], ["local_request_access", request(key, "readwrite")]]);
	assert.match(list.text, /notes.txt/);
	assert.match(asked.text, /approval/);
	const [card] = readPendingCards(house);
	assert.match(card.request!, /subfolders/);
	const { rt } = await openRuntime(house);
	try { assert.equal((await rt.answerApproval(card.id, { decision: "reject" }, true)).status, 200); }
	finally { await rt.close(); }
	assert.deepEqual(ownerFiles(store).grants.map(g => g.mode), ["names"]);
	await callTools(house, "desk", [["local_request_access", request(key + "notes.txt")]]);
	const [pending] = readPendingCards(house);
	fs.renameSync(shared, own);
	const again = await openRuntime(house);
	try { assert.equal((await again.rt.answerApproval(pending.id, { decision: "once", hash: pending.hash }, true)).status, 409); }
	finally { await again.rt.close(); }
	assert.equal(ownerFiles(store).grants.length, 1);
});

test("requests cannot reach unlisted paths, hidden names, links or disabled descendants", async () => {
	const { house, store, dir, own } = setup();
	grantFile(store, null, dir, "folder", "names");
	const [key] = localPaths(store, "desk");
	fs.symlinkSync(own, path.join(dir, "link"));
	fs.writeFileSync(path.join(dir, ".hidden"), "private");
	setAccess(store, null, own, "file", "off", ownerFiles(store).grants[0].id);
	for (const path of [own, key + "link", key + ".hidden", key + "../notes.txt", key + "notes.txt", key]) {
		const [r] = await callTools(house, "desk", [["local_request_access", request(path)]]);
		assert.match(r.text, /Cannot request/);
	}
	assert.deepEqual(readPendingCards(house), []);
});

test("a folder card upgrades only that bot and honors its existing Off exception", async () => {
	const { house, store, dir, own } = setup();
	grantFile(store, null, dir, "folder", "names");
	const [key] = localPaths(store, "desk");
	setAccess(store, "desk", own, "file", "off", ownerFiles(store).grants[0].id);
	await callTools(house, "desk", [["local_request_access", request(key, "readwrite")]]);
	const [card] = readPendingCards(house);
	const { rt } = await openRuntime(house);
	try {
		assert.equal((await rt.answerApproval(card.id, { decision: "once", hash: card.hash }, true)).status, 202);
		await until(() => readCard(house, card.id)?.done === true, 8000, "folder approval");
	} finally { await rt.close(); }
	const [folder] = localPaths(store, "desk");
	assert.notEqual(folder, key);
	assert.deepEqual(listGranted(store, "desk", folder), ["shared.md"]);
	assert.throws(() => openGranted(store, "desk", folder + "notes.txt"), /No access/);
	writeGranted(store, "desk", folder + "report.txt", "done");
	assert.ok(listGranted(store, "news", key).includes("report.txt"));
	assert.throws(() => openGranted(store, "news", key + "report.txt"), /Names only/);
});

test("disk discovery lists visible names, allows an item request and never a disk request", async () => {
	const { house, store, dir, own } = setup();
	setAccess(store, null, "/", "disk", "names", null);
	const [key] = localPaths(store, "desk");
	assert.match(key, /\/Computer\/$/);
	assert.equal(localPaths(store, "news")[0], key);
	assert.ok(!listGranted(store, "desk", key).includes("dev/"));
	const names = listGranted(store, "desk", key + dir.slice(1) + "/");
	assert.deepEqual(names, ["notes.txt", "shared.md"]);
	const file = key + own.slice(1);
	assert.throws(() => openGranted(store, "desk", file), /Names only/);
	assert.throws(() => writeGranted(store, "desk", file, "no"), /Names only/);
	const [bad, good] = await callTools(house, "desk", [["local_request_access", request(key)], ["local_request_access", request(file)]]);
	assert.match(bad.text, /Cannot request/);
	assert.match(good.text, /approval/);
	const [card] = readPendingCards(house);
	assert.ok(card.request?.includes(own));
	const { rt } = await openRuntime(house);
	try {
		assert.equal((await rt.answerApproval(card.id, { decision: "once", hash: card.hash }, true)).status, 202);
		await until(() => readCard(house, card.id)?.done === true, 8000, "file approval");
	} finally { await rt.close(); }
	const [, personal] = localPaths(store, "desk");
	const opened = openGranted(store, "desk", personal);
	try { assert.equal(fs.readFileSync(opened.fd, "utf8"), "desk only"); } finally { fs.closeSync(opened.fd); }
	assert.throws(() => openGranted(store, "news", file), /Names only/);
});

test("disk defaults keep specific rules and cannot enter the house, hidden paths or links", () => {
	const { house, store, dir, own, shared } = setup();
	setAccess(store, null, "/", "disk", "read", null);
	const [all] = ownerFiles(store).grants;
	const [key] = localPaths(store, "desk");
	setAccess(store, null, own, "file", "off", all.id);
	setAccess(store, "desk", "/", "disk", "readwrite", all.id);
	const [disk] = localPaths(store, "desk");
	assert.notEqual(key, disk);
	const prefix = disk + dir.slice(1) + "/";
	fs.symlinkSync(shared, path.join(dir, "link"));
	fs.writeFileSync(path.join(dir, ".hidden"), "private");
	assert.deepEqual(listGranted(store, "desk", prefix), ["shared.md"]);
	const root = fs.realpathSync(house.root).slice(1);
	assert.ok(!listGranted(store, "desk", disk + path.dirname(root) + "/").includes(path.basename(root) + "/"));
	assert.throws(() => listGranted(store, "desk", disk + root + "/"));
	for (const target of [disk + root + "/bots.yaml", disk + root + "/created", prefix + "notes.txt", prefix + "link", prefix + ".hidden", prefix + "../shared.md"]) {
		assert.throws(() => openGranted(store, "desk", target));
		assert.throws(() => writeGranted(store, "desk", target, "no"));
	}
	assert.throws(() => writeGranted(store, "news", key + shared.slice(1), "no"), /read only/);
	writeGranted(store, "desk", prefix + "new/report.txt", "ok");
	assert.equal(fs.readFileSync(path.join(dir, "new/report.txt"), "utf8"), "ok");
	const direct = ownerFiles(store).grants.find(g => g.persona === "desk")!;
	setAccess(store, "desk", "/", "disk", "off", direct.id);
	assert.deepEqual(localPaths(store, "desk"), []);
	assert.throws(() => writeGranted(store, "desk", prefix + "shared.md", "no"));
	assert.deepEqual(localPaths(store, "news"), [key]);
	assert.equal(fs.readFileSync(shared, "utf8"), "everyone");
});
