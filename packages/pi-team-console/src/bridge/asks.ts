// Connects the process-wide question slot of the optional pi-ask package to the hub. Like the other optional
// packages, it is not imported: only the shape of the slot is shared.

import { scrubSecrets } from "../hub/scrub.ts";
import type { AskView } from "../asks.ts";

interface Choice {
	id: string;
	label: string;
	record?: string;
}
interface Answer {
	choice: string;
	reason?: string;
	by: { name: string; via: "console" | "terminal" };
}
interface Ask extends AskView {
	choices: Array<AskView["choices"][number] & Choice>;
	answer(answer: Answer): boolean;
}
type Event = { type: "opened"; ask: Ask } | { type: "closed"; ask: Ask; answer?: Answer; outcome?: string } | { type: "settings" };
interface Slot {
	asks: Map<string, Ask>;
	listeners: Set<(event: Event) => void>;
	remotes: Set<object>;
	/** How long permission questions wait. Present when the agent has them. */
	timeout?: { apply(text: string): { ok: boolean; message: string } };
}

const ASK_SLOT_KEY = Symbol.for("pi-ask:v1");

function slot(): Slot {
	const found = Reflect.get(globalThis, ASK_SLOT_KEY) as Slot | undefined;
	if (found) return found;
	const created: Slot = { asks: new Map(), listeners: new Set(), remotes: new Set() };
	Reflect.set(globalThis, ASK_SLOT_KEY, created);
	return created;
}

/** One chat line for a closed question, or undefined when there is nothing to record. */
export function askRecord({ ask, answer, outcome }: Extract<Event, { type: "closed" }>): string | undefined {
	const choice = answer && ask.choices.find((entry) => entry.id === answer.choice);
	if (!choice && !outcome) return undefined;
	const what = choice ? (choice.record ?? `chose “${choice.label}”`) : outcome;
	if (!what) return undefined;
	const icon = choice?.style === "approve" || outcome?.startsWith("approved") ? "✅" : choice?.style === "deny" || outcome ? "⛔" : "💬";
	const who = answer?.by.name || (choice ? "Someone in the terminal" : "");
	const subject = scrubSecrets(ask.detail ?? ask.title).replace(/\p{Cf}/gu, "").replace(/\s+/g, " ").replaceAll("`", "'").trim();
	const text = [who, what].filter(Boolean).join(" ");
	const reason = answer?.reason ? `\n${scrubSecrets(answer.reason).slice(0, 500)}` : "";
	return `${icon} ${text.charAt(0).toUpperCase()}${text.slice(1)}: \`${subject.length > 160 ? `${subject.slice(0, 159)}…` : subject}\`${reason}`;
}

export class AskBridge {
	readonly #remote = {};
	readonly #changed: () => void;
	readonly #record: (text: string) => void;
	#started = false;

	constructor(changed: () => void, record: (text: string) => void) {
		this.#changed = changed;
		this.#record = record;
	}

	readonly #listen = (event: Event): void => {
		if (event.type === "closed") {
			const text = askRecord(event);
			if (text) this.#record(text);
		}
		this.#changed();
	};

	start(): void {
		if (this.#started) return;
		this.#started = true;
		slot().listeners.add(this.#listen);
	}

	stop(): void {
		if (!this.#started) return;
		this.#started = false;
		this.connected(false);
		slot().listeners.delete(this.#listen);
	}

	/** Whether people can answer here right now. Questions stay open while the hub reconnects. */
	connected(value: boolean): void {
		if (value) slot().remotes.add(this.#remote);
		else slot().remotes.delete(this.#remote);
	}

	get count(): number {
		return this.#started ? slot().asks.size : 0;
	}

	get hasTimeout(): boolean {
		return this.#started && slot().timeout !== undefined;
	}

	/** Runs `/ask-timeout`; undefined when this agent has no permission questions. */
	timeout(text: string): { ok: boolean; message: string } | undefined {
		return slot().timeout?.apply(text);
	}

	/** The question to deal with first is first: a prompt that already has the terminal blocks the others there. */
	list(): AskView[] {
		if (!this.#started) return [];
		return [...slot().asks.values()]
			.sort((a, b) => Number(b.terminalOnly === true) - Number(a.terminalOnly === true) || a.openedAt - b.openedAt)
			.map(({ id, title, detail, note, source, openedAt, expiresAt, choices, terminalOnly }) => ({
				id, title, openedAt, ...(expiresAt ? { expiresAt } : {}),
				...(detail ? { detail } : {}), ...(note ? { note } : {}), ...(source ? { source } : {}), ...(terminalOnly ? { terminalOnly } : {}),
				choices: choices.map(({ id, label, style, reason }) => ({ id, label, ...(style ? { style } : {}), ...(reason !== undefined ? { reason } : {}) })),
			}));
	}

	answer(id: string, choice: string, reason: string | undefined, name: string): boolean {
		return slot().asks.get(id)?.answer({ choice, ...(reason ? { reason } : {}), by: { name, via: "console" } }) === true;
	}
}
