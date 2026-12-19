// The hosted providers bots knows by name, from pi-ai's own catalogs: their models (id, context, reply, thinking, pictures) and the provider that
// streams to them and resolves their auth. A model entry whose provider plugin names a `catalog` (plugins/anthropic, plugins/chatgpt) is one of
// these: the core takes the model from the catalog, not from the entry, and sends the request through pi-ai's provider for it.
import type { Api, Model, Provider } from "@earendil-works/pi-ai";
import { anthropicProvider } from "@earendil-works/pi-ai/providers/anthropic";
import { ANTHROPIC_MODELS } from "@earendil-works/pi-ai/providers/anthropic.models";
import { openaiProvider } from "@earendil-works/pi-ai/providers/openai";
import { OPENAI_MODELS } from "@earendil-works/pi-ai/providers/openai.models";

export type CatalogId = "anthropic" | "openai";

const CATALOGS: Record<CatalogId, { models: () => Model<Api>[]; provider: () => Provider<Api> }> = {
	anthropic: { models: () => Object.values(ANTHROPIC_MODELS) as Model<Api>[], provider: () => anthropicProvider() as unknown as Provider<Api> },
	openai: { models: () => Object.values(OPENAI_MODELS) as Model<Api>[], provider: () => openaiProvider() as unknown as Provider<Api> },
};

/** The catalog's chat models that a persona can work with: they call tools and have room for its prompt. Sorted by id. */
export function catalogModels(id: CatalogId, minWindow = 98_304): Model<Api>[] {
	return CATALOGS[id]
		.models()
		.filter((m) => (m as { type?: string }).type === undefined || (m as { type?: string }).type === "chat")
		.filter((m) => m.contextWindow >= minWindow)
		.sort((a, b) => a.id.localeCompare(b.id));
}

/** One model of the catalog, or undefined. */
export function catalogModel(id: CatalogId, model: string): Model<Api> | undefined {
	return catalogModels(id).find((m) => m.id === model);
}

/**
 * Models a catalog no longer lists, each with the one that takes its place: an entry that still names one runs on the successor, and the log says
 * so at each start, so a pi-ai update that drops a model never leaves a house that cannot start. Only a successor at the same price goes here.
 */
const RETIRED: Record<CatalogId, Readonly<Record<string, string>>> = {
	anthropic: { "claude-sonnet-4-5": "claude-sonnet-4-6", "claude-sonnet-4-5-20250929": "claude-sonnet-4-6" },
	openai: {},
};

/** The model that takes the place of `model`, when the catalog no longer lists it and names a successor it does list; else undefined. */
export function retiredModel(id: CatalogId, model: string): string | undefined {
	if (catalogModel(id, model)) return undefined;
	const next = Object.hasOwn(RETIRED[id], model) ? RETIRED[id][model] : undefined;
	return next && catalogModel(id, next) ? next : undefined;
}

/** pi-ai's provider for the catalog, which owns its API and its auth. */
export function catalogProvider(id: CatalogId): Provider<Api> {
	return CATALOGS[id].provider();
}
