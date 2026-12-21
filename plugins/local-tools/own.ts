// What the six tools would otherwise import from bots and its packages, kept here so the folder loads from anywhere: a copy of it in a
// house's plugins/ folder has no node_modules and no src/ beside it, and Node resolves an import from the importing file. Every import of
// the packages below is a type, erased before the file runs. The builders write the same JSON Schema as pi-schema's, and the hidden set is
// the core's (src/text.ts); test/local-tools.test.ts holds both to the originals.
import type * as Durable from "@earendil-works/pi-durable";
import type * as Schema from "@earendil-works/pi-schema";

type Options = Record<string, unknown>;

class Optional {
	readonly schema: unknown;
	constructor(schema: unknown) {
		this.schema = schema;
	}
}

export const defineTool = ((tool: unknown) => tool) as typeof Durable.defineTool;
export const str = ((options: Options = {}) => ({ type: "string", ...options })) as typeof Schema.str;
export const num = ((options: Options = {}) => ({ type: "number", ...options })) as typeof Schema.num;
export const bool = ((options: Options = {}) => ({ type: "boolean", ...options })) as typeof Schema.bool;
export const oneOf = ((values: unknown, options: Options = {}) => ({ enum: values, ...options })) as typeof Schema.oneOf;
export const arr = ((items: unknown, options: Options = {}) => ({ type: "array", items, ...options })) as typeof Schema.arr;
export const opt = ((schema: unknown) => new Optional(schema)) as unknown as typeof Schema.opt;
/** A closed object: the given properties, required unless opt(), and no others. */
export const obj = ((properties: Record<string, unknown>) => {
	const props: Record<string, unknown> = {};
	const required: string[] = [];
	for (const [name, property] of Object.entries(properties)) {
		if (property instanceof Optional) props[name] = property.schema;
		else {
			props[name] = property;
			required.push(name);
		}
	}
	return { type: "object", properties: props, ...(required.length > 0 ? { required } : {}), additionalProperties: false };
}) as unknown as typeof Schema.obj;

const SET =
	"\\u0000-\\u0008\\u000b-\\u001f\\u007f-\\u009f\\u034f\\u061c\\u115f\\u1160\\u180e\\u200b-\\u200f\\u2028-\\u202e\\u2060-\\u2064\\u2066-\\u2069\\u3164\\ufeff\\uffa0\\u{e0000}-\\u{e007f}\\u{e0100}-\\u{e01ef}";
/** Control, bidi and zero-width characters, which can disguise what a line says. */
export const HIDDEN = new RegExp(`[${SET}]`, "u");
const HIDDEN_ALL = new RegExp(`[${SET}]`, "gu");

/** Every hidden character written as `\u{XXXX}`. */
export function escapeControls(s: string): string {
	return s.replace(HIDDEN_ALL, (c) => `\\u{${c.codePointAt(0)!.toString(16).toUpperCase().padStart(4, "0")}}`);
}
