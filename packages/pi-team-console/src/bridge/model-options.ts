import { getSupportedThinkingLevels } from "@earendil-works/pi-ai";
import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import { isThinkingLevel, parseModelPreset, type ModelOption, type ModelPreset } from "../model-picker.ts";

type CatalogContext = Pick<ExtensionContext, "modelRegistry" | "scopedModels">;

export function modelRef(model: { provider: string; id: string }): string {
	return `${model.provider}/${model.id}`;
}

export function currentPreset(model: ExtensionContext["model"], thinking: unknown): ModelPreset | undefined {
	return model && parseModelPreset({ ref: modelRef(model), ...(isThinkingLevel(thinking) ? { thinking } : {}) });
}

/** Every usable model, those in the session's scope first so a size cap cannot drop them. */
export function pickerModels(ctx: CatalogContext) {
	const scoped = new Set((ctx.scopedModels ?? []).map(({ model }) => modelRef(model)));
	return ctx.modelRegistry.getAvailable()
		.map((model) => ({ model, outOfScope: scoped.size > 0 && !scoped.has(modelRef(model)) }))
		.sort((a, b) => Number(a.outOfScope) - Number(b.outOfScope));
}

export function thinkingLevels(model: NonNullable<ExtensionContext["model"]>): ModelOption["thinkingLevels"] {
	return getSupportedThinkingLevels(model).filter(isThinkingLevel);
}

export function modelOption(model: NonNullable<ExtensionContext["model"]>): ModelOption | undefined {
	const ref = modelRef(model);
	if (!parseModelPreset({ ref })) return;
	return { ref, provider: model.provider, id: model.id, ...(model.name ? { name: model.name.slice(0, 120) } : {}), thinkingLevels: thinkingLevels(model) };
}
