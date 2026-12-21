// The owner's follow-up preferences, shared by every device. An absent override follows the house default.
import path from "node:path";
import { quarantine, readJson, writeAtomic } from "./fsx.ts";
import { PERSONA, type House } from "./house.ts";
import { isObj } from "./text.ts";

export type MessageMode = "queue" | "steer";
export type MessageModes = { default: MessageMode; overrides: Record<string, MessageMode> };
export const isMessageMode = (v: unknown): v is MessageMode => v === "steer" || v === "queue";
const file = (house: House) => path.join(house.runsDir(), "message-modes.json");

export function messageModes(house: House): MessageModes {
	const v = readJson(file(house));
	if (isObj(v) && isMessageMode(v.default) && isObj(v.overrides) && Object.entries(v.overrides).every(([id, mode]) => PERSONA.test(id) && isMessageMode(mode))) {
		return { default: v.default, overrides: v.overrides as Record<string, MessageMode> };
	}
	if (v !== undefined) quarantine(file(house), "Invalid message modes");
	return { default: "steer", overrides: {} };
}

export function setMessageMode(house: House, persona: string | undefined, mode: MessageMode | null): MessageModes {
	const modes = messageModes(house);
	if (persona === undefined) {
		if (!mode) throw new Error("A house default is required");
		modes.default = mode;
	} else if (mode) modes.overrides[persona] = mode;
	else delete modes.overrides[persona];
	writeAtomic(file(house), JSON.stringify(modes, null, 2) + "\n");
	return modes;
}
