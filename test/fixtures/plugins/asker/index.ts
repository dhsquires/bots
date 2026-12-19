// Acts outside the house, brings nothing in, and asks: a call the core would refuse goes on a card, and the card's approval runs it through ask.run.
// What ask.run was given is kept on globalThis.askerRuns for the test.
import { definePlugin } from "../../../../src/plugin-api.ts";
import { echo } from "../tool.ts";

const runs = ((globalThis as { askerRuns?: unknown[] }).askerRuns ??= []);

export default definePlugin({
	name: "asker",
	api: 17,
	tools: () => [
		echo("asker_tool", {
			effect: "write",
			taints: false,
			ask: {
				show: (args) => `Writes “${String(args.note)}” to the test's list`,
				run: async (args) => {
					runs.push(args);
					return args.note === "fail" ? { text: "it broke", isError: true } : { text: `asker ran with ${String(args.note)}` };
				},
			},
		}),
	],
});
