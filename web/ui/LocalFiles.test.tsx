// Local file grants take effect directly, without staging a settings change or starting the restart timer.
import { expect, test } from "vitest";
import { within } from "@testing-library/dom";
import { fire } from "../test/legacy-dom.ts";
import { startPage } from "../test/page.ts";

test("System grants to every bot and revokes the selected grant", async () => {
	const s = await startPage();
	const endpoint = "/api/local-files";
	s.on("GET", "/api/settings", () => ({ computer: { house: "/house", secrets: { kind: "keychain" } }, plugins: { items: [], missing: [] }, model: {} }));
	s.on("GET", endpoint, () => ({ grants: [] }));
	s.on("POST", endpoint, ({ body }) => ({ grants: body.action === "grant" ? [{ id: "one", path: body.path, persona: null }] : [] }));
	await s.go("#/settings/system");
	const page = within(s.root);
	await fire(await page.findByLabelText("Local file path"), "input", { target: { value: "/docs/menu.txt" } });
	await fire(page.getByText("Grant to all bots"), "click");
	expect(page.getByText("/docs/menu.txt")).toBeTruthy();
	await fire(page.getByText("Revoke"), "click");
	expect(page.queryByText("/docs/menu.txt")).toBeNull();
	expect(s.calls.filter((c) => c.method === "POST" && c.path === endpoint).map((c) => c.body)).toEqual([
		{ action: "grant", path: "/docs/menu.txt", persona: null },
		{ action: "revoke", id: "one" },
	]);
});
