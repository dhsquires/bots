import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { confineHooks } from "../src/house.ts";
import { grantFile, localFileGuide, localPaths, openGranted, ownerFiles, removeFiles } from "../src/local-files.ts";
import { callTools, makeHouse, openRuntime, persona } from "./helpers.ts";

function setup() {
	const house = makeHouse({ desk: persona("Desk."), news: persona("News.") });
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), "local-files-"));
	const own = path.join(dir, "notes.txt");
	const shared = path.join(dir, "shared.md");
	fs.writeFileSync(own, "desk only");
	fs.writeFileSync(shared, "everyone");
	return { house, dir, own, shared };
}

test("real file tools list and read exactly the caller's grants, without shell, and never write them", async () => {
	const { house, own, shared } = setup();
	assert.equal(localFileGuide(house, "desk"), undefined);
	grantFile(house, "desk", own);
	assert.match(localFileGuide(house, "desk")!, /list_files.*\/local.*read_file/);
	assert.equal(localFileGuide(house, "news"), undefined);
	grantFile(house, null, shared);
	const [key, all] = localPaths(house, "desk");
	assert.deepEqual(localPaths(house, undefined), [], "no grants for workers");
	assert.throws(() => openGranted(house, undefined, all), /No access/);
	const [list, read, write, edit, raw] = await callTools(house, "desk", [
		["list_files", { path: "/local" }], ["read_file", { path: key, from: 5 }],
		["write_file", { path: key, content: "oops" }], ["edit_file", { path: key, old: "desk", new: "news" }],
		["read_file", { path: own }],
	]);
	assert.equal(list.text, key + "\n" + all);
	assert.ok(!list.text.includes(path.dirname(own)));
	assert.equal(read.text, "only");
	assert.ok(write.isError && edit.isError && raw.isError);
	assert.equal(fs.readFileSync(own, "utf8"), "desk only");
	const news = await callTools(house, "news", [
		["list_files", { path: "/local/" }], ["read_file", { path: key }], ["read_file", { path: all }],
	]);
	assert.equal(news[0].text, all);
	assert.match(news[1].text, /No access/);
	assert.equal(news[2].text, "everyone");
	removeFiles(house, (g) => g.persona === null);
	assert.throws(() => openGranted(house, "desk", all), /No access/);
	assert.deepEqual(localPaths(house, "desk"), [key]);
	const { rt } = await openRuntime(house);
	assert.equal((await rt.deletePersona("desk", "desk")).status, 200);
	await rt.close();
	assert.deepEqual(ownerFiles(house), []);
});

test("a grant follows edits in place but never a replacement, a link or a traversal", () => {
	const { house, own, shared, dir } = setup();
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
	const { house, dir, own } = setup();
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
