import { modelLabel } from "./model-label.js";

/** Keep chips compact; if two providers share a short name, disambiguate them. */
export function modelListText(models) {
	const ids = [...new Set(models?.filter((id) => typeof id === "string" && id.trim()) ?? [])];
	const names = ids.map((id) => modelLabel(id) || id);
	const shown = ids.slice(0, 2).map((id, i) => names.indexOf(names[i]) === names.lastIndexOf(names[i]) ? names[i] : id);
	return shown.join(", ") + (ids.length > shown.length ? ` +${ids.length - shown.length}` : "");
}

/** Add the known models without implying that unreported models all match. */
export function subagentCountText(agent) {
	const count = agent.subagents;
	const base = `${count} subagent${count === 1 ? "" : "s"}`;
	const known = (agent.subagentItems ?? []).map((item) => item.model).filter(Boolean);
	const models = modelListText(known);
	return models ? `${base} · ${models}${known.length < count ? ", …" : ""}` : base;
}

/** Older bridges recorded the generic gear. Keep the original searchable tool name. */
export function toolChipLabel(message) {
	const label = message.tool?.label ?? message.text;
	return label.replace(/^⚙️? (?=Task(?:Create|Update|Get|List)$)/u, "📋 ");
}

export function toolChipText(message) {
	const base = toolChipLabel(message);
	const models = modelListText(message.tool?.subagentModels);
	return models ? `${base} · ${models}` : base;
}
