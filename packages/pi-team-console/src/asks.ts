// Open questions from an agent's extensions, shown above the message box until a person answers. See the pi-ask package.

export interface AskChoiceView {
	id: string;
	label: string;
	style?: "approve" | "deny" | "link";
	/** Present when the person may add a text; the hint for the empty field. */
	reason?: string;
}

export interface AskView {
	id: string;
	title: string;
	detail?: string;
	note?: string;
	source?: string;
	openedAt: number;
	/** When it closes by itself, on the agent's clock. */
	expiresAt?: number;
	/** Milliseconds left when the hub sent it, because the browser's clock may be wrong. */
	expiresIn?: number;
	choices: AskChoiceView[];
	/** Only the terminal can answer. */
	terminalOnly?: true;
}

export const ASK_REASON_MAX = 2000;
export const ASK_DETAIL_MAX = 20_000;
const ASKS_MAX = 20;
const CHOICES_MAX = 12;
const STYLES = new Set<unknown>(["approve", "deny", "link"]);
const line = (value: unknown, max: number): string => (typeof value === "string" ? value.replace(/\s+/g, " ").trim().slice(0, max) : "");

/** Valid questions only. One that is too long to show in full is left for the terminal, so nobody approves what they cannot see. */
export function cleanAsks(raw: unknown): AskView[] {
	if (!Array.isArray(raw)) return [];
	const asks: AskView[] = [];
	const ids = new Set<string>();
	for (const entry of raw.slice(0, ASKS_MAX)) {
		if (!entry || typeof entry !== "object") continue;
		const { id, detail, note, openedAt, expiresAt, choices } = entry as Record<string, unknown>;
		const title = line((entry as { title?: unknown }).title, 200);
		if (typeof id !== "string" || !/^[\w-]{1,80}$/.test(id) || ids.has(id) || !title) continue;
		const text = typeof detail === "string" ? detail : "";
		const tooLong = text.length > ASK_DETAIL_MAX;
		const views: AskChoiceView[] = [];
		for (const choice of Array.isArray(choices) ? choices.slice(0, CHOICES_MAX) : []) {
			const label = line(choice?.label, 80);
			if (typeof choice?.id !== "string" || !/^[\w-]{1,40}$/.test(choice.id) || !label || views.some((view) => view.id === choice.id)) continue;
			views.push({ id: choice.id, label, ...(STYLES.has(choice.style) ? { style: choice.style } : {}), ...(typeof choice.reason === "string" ? { reason: line(choice.reason, 120) } : {}) });
		}
		const terminalOnly = tooLong || views.length === 0 || (entry as { terminalOnly?: unknown }).terminalOnly === true;
		const source = line((entry as { source?: unknown }).source, 60);
		ids.add(id);
		asks.push({
			id,
			title,
			...(text ? { detail: tooLong ? `${text.slice(0, ASK_DETAIL_MAX)}\n… (too long to show in full)` : text } : {}),
			...(typeof note === "string" && note.trim() ? { note: note.trim().slice(0, 1000) } : {}),
			...(source ? { source } : {}),
			openedAt: typeof openedAt === "number" && Number.isFinite(openedAt) ? openedAt : Date.now(),
			...(typeof expiresAt === "number" && Number.isFinite(expiresAt) ? { expiresAt } : {}),
			choices: terminalOnly ? [] : views,
			...(terminalOnly ? { terminalOnly: true as const } : {}),
		});
	}
	return asks;
}
