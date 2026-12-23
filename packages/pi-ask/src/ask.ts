// Ask a person a question. It shows in the Team Console (when connected) and in the terminal; the first answer wins.
//
// Pi loads every extension in isolation and runs subagents in the same process, so open questions live in one
// process-wide slot. The Console bridge reads that slot without importing this package. Keep its shape compatible,
// or change the version in the key.

import { randomUUID } from "node:crypto";

import { formatTimeout, type TimeoutControl } from "./timeout.ts";

export interface AskChoice {
	id: string;
	label: string;
	style?: "approve" | "deny" | "link";
	/** Lets the person add an optional text; this is the hint shown in the empty field. */
	reason?: string;
	/** How the chat records this choice, as in "Arnab approved once: …". An empty string records nothing. */
	record?: string;
}

export interface AskRequest {
	title: string;
	/** Exactly what is being decided, for example a command. Shown word for word. */
	detail?: string;
	/** A short line of context, for example the rule that matched. */
	note?: string;
	/** The extension that asks. */
	source: string;
	choices: AskChoice[];
	/** Only the terminal can answer; the Console says so. */
	terminalOnly?: true;
}

export interface AskAnswer {
	choice: string;
	reason?: string;
	by: { name: string; via: "console" | "terminal" };
}

export interface OpenAsk extends AskRequest {
	id: string;
	openedAt: number;
	/** When it closes by itself if nobody answers. */
	expiresAt?: number;
	/** False when the question is already closed or has no such choice. */
	answer(answer: AskAnswer): boolean;
}

export type AskEvent = { type: "opened"; ask: OpenAsk } | { type: "closed"; ask: OpenAsk; answer?: AskAnswer; outcome?: string } | { type: "settings" };

/** The parts of Pi's `ctx.ui` this uses. */
export interface AskTerminal {
	select(title: string, options: string[], options2?: { signal?: AbortSignal }): Promise<string | undefined>;
	input(title: string, placeholder?: string, options?: { signal?: AbortSignal }): Promise<string | undefined>;
}

export interface AskSlot {
	/** Open questions, oldest first. */
	asks: Map<string, OpenAsk>;
	listeners: Set<(event: AskEvent) => void>;
	/** Places other than the terminal that can answer right now, such as a connected Console. */
	remotes: Set<object>;
	/** The main session's terminal. Subagents have none of their own. */
	terminal?: AskTerminal;
	/** How long permission questions wait, for the main session and its subagents. The Console can change it. */
	timeout?: TimeoutControl;
	/** Resolves when the terminal has finished with every earlier question. */
	turn: Promise<void>;
}

export const ASK_SLOT_KEY = Symbol.for("pi-ask:v1");

export function askSlot(): AskSlot {
	const found = Reflect.get(globalThis, ASK_SLOT_KEY) as AskSlot | undefined;
	if (found) {
		// The Console may have created it with only its own fields.
		found.turn ??= Promise.resolve();
		return found;
	}
	const slot: AskSlot = { asks: new Map(), listeners: new Set(), remotes: new Set(), turn: Promise.resolve() };
	Reflect.set(globalThis, ASK_SLOT_KEY, slot);
	return slot;
}

function emit(slot: AskSlot, event: AskEvent): void {
	for (const listener of [...slot.listeners]) {
		try {
			listener(event);
		} catch {
			// A broken display must not decide or block a question.
		}
	}
}

interface Opened {
	ask: OpenAsk;
	/** Aborts when the question closes, whoever closed it. */
	closed: AbortSignal;
	answered: Promise<AskAnswer | undefined>;
	close(outcome?: string): void;
}

function open(slot: AskSlot, request: AskRequest, timeoutMs?: number): Opened {
	const closed = new AbortController();
	let resolve: (answer: AskAnswer | undefined) => void = () => undefined;
	const answered = new Promise<AskAnswer | undefined>((done) => (resolve = done));
	const finish = (answer?: AskAnswer, outcome?: string): boolean => {
		if (!slot.asks.delete(ask.id)) return false;
		closed.abort();
		resolve(answer);
		emit(slot, { type: "closed", ask, ...(answer ? { answer } : {}), ...(outcome ? { outcome } : {}) });
		return true;
	};
	const ask: OpenAsk = {
		...request,
		id: randomUUID(),
		openedAt: Date.now(),
		...(timeoutMs ? { expiresAt: Date.now() + timeoutMs } : {}),
		answer: (answer) => !request.terminalOnly && request.choices.some((choice) => choice.id === answer.choice) && finish(answer),
	};
	slot.asks.set(ask.id, ask);
	emit(slot, { type: "opened", ask });
	return { ask, closed: closed.signal, answered, close: (outcome) => void finish(undefined, outcome) };
}

/** Another prompt owns the terminal, so ours must stay out of its way. */
const terminalTaken = (slot: AskSlot): boolean => [...slot.asks.values()].some((ask) => ask.terminalOnly);

/** Resolves on the next opened or closed question. */
function nextChange(slot: AskSlot): Promise<void> {
	return new Promise((resolve) => {
		const listener = (): void => {
			slot.listeners.delete(listener);
			resolve();
		};
		slot.listeners.add(listener);
	});
}

const refusal = (ask: AskRequest): AskChoice | undefined => ask.choices.find((choice) => choice.style === "deny");

async function showInTerminal(slot: AskSlot, { ask, closed }: Opened): Promise<void> {
	while (!closed.aborted) {
		const terminal = slot.terminal;
		if (!terminal) return;
		if (terminalTaken(slot)) {
			await nextChange(slot);
			continue;
		}
		// Step aside when another prompt takes the terminal, and come back afterwards.
		const interrupted = new AbortController();
		const watch = (): void => {
			if (terminalTaken(slot)) interrupted.abort();
		};
		slot.listeners.add(watch);
		const signal = AbortSignal.any([closed, interrupted.signal]);
		try {
			const left = ask.expiresAt === undefined ? "" : `${refusal(ask) ? "Denied" : "Closed"} automatically if nobody answers in ${formatTimeout(ask.expiresAt - Date.now())}.`;
			const title = [ask.title, ask.detail, ask.note, left].filter(Boolean).join("\n\n");
			const label = await terminal.select(title, ask.choices.map((choice) => choice.label), { signal });
			if (signal.aborted) continue;
			// Esc refuses, if refusing is possible. It never approves.
			const choice = label === undefined ? refusal(ask) : ask.choices.find((entry) => entry.label === label);
			if (!choice) return;
			let reason: string | undefined;
			if (choice.reason !== undefined && label !== undefined) {
				reason = await terminal.input(choice.label, choice.reason, { signal });
				if (signal.aborted) continue;
			}
			ask.answer({ choice: choice.id, ...(reason?.trim() ? { reason: reason.trim() } : {}), by: { name: "", via: "terminal" } });
			return;
		} catch {
			return; // The Console can still answer.
		} finally {
			slot.listeners.delete(watch);
		}
	}
}

/** Whether anyone could answer a question right now. */
export function canAsk(slot = askSlot()): boolean {
	return slot.remotes.size > 0 || slot.terminal !== undefined;
}

export interface AskOptions {
	/** Cancels the question. */
	signal?: AbortSignal | undefined;
	/** Closes the question when nobody has answered by then. Without it, the question waits for as long as it takes. */
	timeoutMs?: number | undefined;
	/** Called before the question closes because of `timeoutMs`. */
	onTimeout?: () => void;
}

/** Asks and waits. Undefined means no answer: nobody can answer, `signal` cancelled the question, or the time ran out. */
export async function askPerson(request: AskRequest, options: AskOptions = {}): Promise<AskAnswer | undefined> {
	const slot = askSlot();
	if (options.signal?.aborted || !canAsk(slot)) return undefined;
	const { timeoutMs } = options;
	const opened = open(slot, request, timeoutMs);
	const cancel = (): void => opened.close("cancelled");
	options.signal?.addEventListener("abort", cancel, { once: true });
	const expire = (): void => {
		options.onTimeout?.();
		opened.close(`${refusal(request) ? "denied" : "closed"} automatically, because nobody answered in ${formatTimeout(timeoutMs!)}`);
	};
	const timer = timeoutMs ? setTimeout(expire, timeoutMs) : undefined;
	// One at a time in the terminal, in the order they were asked.
	slot.turn = slot.turn.then(() => showInTerminal(slot, opened)).then(() => opened.answered).then(() => undefined);
	try {
		return await opened.answered;
	} finally {
		clearTimeout(timer);
		options.signal?.removeEventListener("abort", cancel);
	}
}

/** Shows a question that another extension is asking in the terminal itself. Returns how to close it. */
export function announceTerminalPrompt(request: Omit<AskRequest, "choices" | "terminalOnly">): (outcome?: string) => void {
	return open(askSlot(), { ...request, choices: [], terminalOnly: true }).close;
}

/** Records in the chat something that was decided without asking anyone. Nothing opens, so nobody is notified. */
export function recordOutcome(request: Omit<AskRequest, "choices" | "terminalOnly">, outcome: string): void {
	const ask: OpenAsk = { ...request, choices: [], id: randomUUID(), openedAt: Date.now(), answer: () => false };
	emit(askSlot(), { type: "closed", ask, outcome });
}

/** Offers this session's timeout setting to its subagents and the Console. The first session wins, as with the terminal. */
export function useTimeout(control: TimeoutControl): () => void {
	const slot = askSlot();
	slot.timeout ??= control;
	emit(slot, { type: "settings" });
	return () => {
		if (slot.timeout !== control) return;
		delete slot.timeout;
		emit(slot, { type: "settings" });
	};
}

/** Lets questions use this session's terminal. The first session wins: it is the one a person sees. */
export function useTerminal(terminal: AskTerminal): () => void {
	const slot = askSlot();
	slot.terminal ??= terminal;
	return () => {
		if (slot.terminal === terminal) delete slot.terminal;
	};
}
