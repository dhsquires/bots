// bots_show reads OpenUI Lang. Only the report can enter the display header. Controls go through the same checks and
// delivery as the standalone surface tools, so the entire message succeeds or fails together.
import { defineTool } from "@earendil-works/pi-durable";
import { obj, opt, str } from "@earendil-works/pi-schema";
import { blockText, isBad, readOpenUI, signatures, type Bad, type Block } from "../block.ts";
import type { Owner } from "../owner.ts";
import { checkChoice, checkForm, checkSurfaceContext, type Spec } from "../surface.ts";
import { caller, personaOf, text, type ToolEnv } from "./common.ts";
import { sendMessage } from "./house.ts";
import { showSurface } from "./surface.ts";

export function readShow(source: unknown, words: unknown, owner: Owner): { block: Block; spec?: undefined } | { block?: Block; spec: Spec } | Bad {
	const result = readOpenUI(source, words);
	if (isBad(result)) return result;
	const { block, action } = result;
	if (!action) return { block };
	const spec = action.c === "Choice" ? checkChoice(action, owner) : checkForm(action, owner);
	if (isBad(spec)) return spec;
	const issue = block && checkSurfaceContext(blockText(block), owner);
	return issue ?? { block, spec };
}

export function showRefusal(issue: Bad): string {
	return `Not shown: VALIDATION_FAILED at ${issue.path}: ${issue.message}. Fix it and call again.`;
}

export function showTool(env: ToolEnv) {
	const o = env.house.owner;
	return defineTool({
		name: "bots_show",
		description:
			`Prefer OpenUI in ${o.name}'s chat for structured reports and input. Write name = Component(args) per line, root first, double-quoted strings, optional (?) arguments last. Tone: neutral/good/warn/bad. Step state: done/now/todo. No links or images. ` +
			`Use Card for 2+ items. Only when you need an answer, end it with one Choice (2–8 buttons, 80 characters each) or Form (1–12 Fields of type "text", "number", "date" or "choice", required true/false, options for choice). Either can be root alone. Never request secrets or permission. Wait for a ui-action from bots, which approves nothing.\n` +
			`${signatures()}\nExample:\nroot = Card("Routes", [times, pick])\ntimes = BarChart("Travel", [Bar("Train", 35), Bar("Bus", 50)], "min")\npick = Choice("Which route?", ["Train", "Bus"])`,
		parameters: obj({
			block: str({ description: "OpenUI Lang starting with root = Card(...), Choice(...) or Form(...)." }),
			text: opt(str({ description: "A sentence or two above a Card." })),
			thread: opt(str({ description: "The thread to show it in; your reply's thread by default." })),
		}),
		replay: "safe",
		execute: async (input, api, context) => {
			const c = await caller(api, context);
			if (!personaOf(c)) return text("Not shown: workers cannot show anything to anyone; write your report instead.");
			const result = readShow(input.block, input.text, o);
			if (isBad(result)) return text(showRefusal(result));
			const { block, spec } = result;
			if (spec) return text(await showSurface(env, api, context, spec, block, input.thread));
			const out = await sendMessage(env, api, context, { to: o.id, text: blockText(block), thread: input.thread, kind: "message", block });
			if (!out.startsWith("Sent")) return text(out.replace(/^Not sent: /, "Not shown: "));
			return text(out.replace(/^Sent /, "Shown as a block in ") + " End your turn unless you have more to do.");
		},
	});
}
