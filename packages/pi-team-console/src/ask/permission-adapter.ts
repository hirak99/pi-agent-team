// Sends pi-permission-system's questions through ask.ts, so they can be answered in the Team Console.
// Everything specific to that package is in this file. It has no effect until the package's config names
// the link: "authorizerChain": ["ask-person"].

import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";

import { announceTerminalPrompt, askPerson, askSlot, recordOutcome, useTerminal, useTimeout, type AskRequest } from "./ask.ts";
import { configPath, formatTimeout, timeoutControl, type Choice } from "./timeout.ts";

export const LINK_NAME = "ask-person";
const SOURCE = "pi-permission-system";
/** Session entry with this session's timeout: `{timeout: 900000}`, `{timeout: null}` (wait forever) or `{timeout: "default"}`. */
export const TIMEOUT_ENTRY = "pi-ask:timeout";
const SERVICES_KEY = Symbol.for("@gotgenes/pi-permission-system:session-services");
/** Shown when the package opens its own prompt without having asked us, which means its config does not name the link. */
export const SETUP_HINT = `To answer here, add "authorizerChain": ["${LINK_NAME}"] to the pi-permission-system config, then /reload.`;
/** Longer than this does not fit a card, and nobody should approve what they cannot see in full. */
export const DETAIL_MAX = 20_000;

// The parts of the package's types this reads (57.0.0).
interface Facts {
	surface?: string;
	toolName?: string | null;
	value?: string;
	matchedPattern?: string | null;
	executedUnit?: string | null;
	requester?: { agentName?: string | null; forwarded?: boolean };
}
export interface Details {
	requestId?: string;
	toolCallId?: string;
	command?: string;
	payload?: { kind?: string; request?: Facts; evidence?: ReadonlyArray<{ label: string; text: string; detail?: string | null }> };
	accessIntent?: { selfProtection?: string; delegationLicense?: string };
}
type Verdict = { kind: "allow" } | { kind: "deny"; reason?: string } | { kind: "defer" };
interface Service {
	registerAuthorizer(name: string, authorize: (details: Details) => Promise<Verdict>): () => void;
}

/** The package ignores another extension's approval for these, so asking would only waste the person's answer. */
export function terminalMustAnswer(details: Details): boolean {
	return whyTerminal(details) !== undefined;
}

/** The line the card shows for such a question, or undefined if the Console may answer it. */
export function whyTerminal(details: Details): string | undefined {
	const why = "Why only the terminal:";
	if (details.accessIntent?.selfProtection) return `${why} this could change or switch off the permission checks.`;
	const surface = /^(path|external_directory)(_|$)/.exec(details.payload?.request?.surface ?? "")?.[1];
	if (!surface || details.accessIntent?.delegationLicense) return undefined;
	return `${why} the permission system doesn't let the Console approve ${surface === "path" ? "protected paths" : "files outside the project"}.`;
}

/** The latest choice saved in this session. */
export function savedTimeout(entries: ReadonlyArray<{ type?: string; customType?: string; data?: unknown }>): Choice {
	const saved = entries.filter((entry) => entry.type === "custom" && entry.customType === TIMEOUT_ENTRY).at(-1)?.data as { timeout?: unknown } | undefined;
	return saved?.timeout === null || (typeof saved?.timeout === "number" && saved.timeout > 0) ? (saved.timeout as Choice) : undefined;
}

/** What the agent reads when the time ran out. */
export const unanswered = (ms: number): string =>
	`Nobody answered within ${formatTimeout(ms)}, so this was denied automatically. The user seems to be away. Do not retry it or work around it for now. Continue with other work, and ask again when the user is back`;

/** `fullCommand` is the whole command the agent ran; the package names only the step that needs approval. */
export function questionFor(details: Details, fullCommand?: string): Omit<AskRequest, "choices"> {
	const { kind, request: facts = {}, evidence = [] } = details.payload ?? {};
	const value = facts.value ?? "";
	const agent = facts.requester?.agentName;
	const notes = [facts.matchedPattern ? `Rule: ${facts.matchedPattern}` : "", agent ? `Agent: ${agent}` : ""];
	if (facts.surface === "bash" || kind === "bash") {
		const command = fullCommand ?? details.command ?? value;
		// Name the step that needs approval when it is only part of the command.
		if (value && value.trim() !== command.trim()) notes.unshift(`Asking because of: ${value}`);
		if (facts.executedUnit && facts.executedUnit !== value) notes.unshift(`Runs: ${facts.executedUnit}`);
		return { title: "Allow this command?", detail: command, note: notes.filter(Boolean).join("\n"), source: SOURCE };
	}
	const title = kind === "skill" || kind === "skill_read" ? "Allow this skill?" : `Allow ${facts.toolName ?? "this action"}?`;
	const detail = [value, ...evidence.map((item) => `${item.label}: ${item.text}${item.detail ? ` (${item.detail})` : ""}`)].filter(Boolean).join("\n");
	return { title, detail, note: notes.filter(Boolean).join("\n"), source: SOURCE };
}

/** How the chat words a block that no person decided, or undefined if somebody was asked. */
export function blockedWithoutAsking(resolution: string | undefined, rule?: string | null): string | undefined {
	if (resolution === "policy_deny") return rule ? `blocked by the permission rule “${rule}”` : "blocked by the permission rules";
	if (resolution === "confirmation_unavailable") return "blocked, because nobody could be asked";
	if (resolution === "gate_error") return "blocked, because the permission check failed";
	return undefined;
}

export default function permissionAdapter(pi: ExtensionAPI): void {
	let ctx: ExtensionContext | undefined;
	let sessionId: string | undefined;
	let dispose: (() => void) | undefined;
	let releaseTerminal: (() => void) | undefined;
	let releaseTimeout: (() => void) | undefined;
	let ended = new AbortController();
	/** Prompts the package is showing in the terminal, by its request id. */
	const prompts = new Map<string, (outcome?: string) => void>();
	/** Requests the package has asked us about, each with why only the terminal can answer it, if so. */
	const consulted = new Map<string, string | undefined>();
	/** The whole command of each running shell call. */
	const commands = new Map<string, string>();

	async function authorize(details: Details): Promise<Verdict> {
		if (details.requestId) consulted.set(details.requestId, whyTerminal(details));
		const hasTerminal = ctx?.hasUI === true;
		if (terminalMustAnswer(details)) {
			if (hasTerminal) return { kind: "defer" };
			// A subagent has no terminal: say what helps instead of "no UI available".
			recordOutcome(questionFor(details), "blocked, because a subagent cannot ask for this");
			return { kind: "deny", reason: "A subagent cannot get approval for this. The main agent can ask for it" };
		}
		// With no Console, the package's own prompt is the better one.
		if (hasTerminal && askSlot().remotes.size === 0) return { kind: "defer" };
		const question = questionFor(details, commands.get(details.toolCallId ?? ""));
		if ((question.detail?.length ?? 0) > DETAIL_MAX) return { kind: "defer" };
		const signal = ctx?.signal ? AbortSignal.any([ctx.signal, ended.signal]) : ended.signal;
		const timeoutMs = askSlot().timeout?.current() ?? undefined;
		let expired = false;
		const answer = await askPerson(
			{
				...question,
				...(hasTerminal ? {} : { note: ["From a subagent", question.note].filter(Boolean).join("\n") }),
				choices: [
					{ id: "approve", label: "Approve once", style: "approve", record: "approved once" },
					{ id: "deny", label: "Deny", style: "deny", reason: "Tell the agent why (optional)", record: "denied" },
					...(hasTerminal ? [{ id: "terminal", label: "Use terminal", style: "link" as const, record: "" }] : []),
				],
			},
			{ signal, timeoutMs, onTimeout: () => void (expired = true) },
		);
		if (expired) return { kind: "deny", reason: unanswered(timeoutMs!) };
		if (!answer) return signal.aborted ? { kind: "deny", reason: "The question was cancelled" } : { kind: "defer" };
		if (answer.choice === "approve") return { kind: "allow" };
		if (answer.choice === "terminal") return { kind: "defer" };
		return { kind: "deny", reason: `${answer.by.name || "A person"} denied this${answer.reason ? `: ${answer.reason}` : ""}` };
	}

	function register(): void {
		// Repeats, and may reach a subagent's session too: only ever register in our own.
		if (dispose || !sessionId) return;
		const service = (Reflect.get(globalThis, SERVICES_KEY) as Map<string, Service> | undefined)?.get(sessionId);
		if (!service || !ctx) return;
		dispose = service.registerAuthorizer(LINK_NAME, authorize);
		// Permission questions are the only ones that use the timeout, so it and its command exist only where the
		// permission package does. Remove this condition once we have an ask system of our own that uses it.
		releaseTimeout = useTimeout(
			timeoutControl({
				path: configPath(),
				choice: savedTimeout(ctx.sessionManager.getEntries()),
				save: (choice) => pi.appendEntry(TIMEOUT_ENTRY, { timeout: choice === undefined ? "default" : choice }),
				warn: (problem) => ctx?.hasUI && ctx.ui.notify(problem, "warning"),
			}),
		);
		addCommand();
	}

	function addCommand(): void {
		pi.registerCommand("ask-timeout", {
			description: "How long permission questions wait before they are denied: 30m, off (wait forever), default, or global 30m; no argument shows it",
			getArgumentCompletions: (prefix) => ["15m", "30m", "1h", "off", "default", "global"].filter((value) => value.startsWith(prefix.trim().toLowerCase())).map((value) => ({ value, label: value })),
			handler: async (args, context) => {
				const result = askSlot().timeout?.apply(args) ?? { ok: false, message: "Not ready yet. Try again in a moment." };
				context.ui.notify(result.message, result.ok ? "info" : "warning");
			},
		});
	}

	pi.on("session_start", (_event, context) => {
		ctx = context;
		sessionId = context.sessionManager.getSessionId();
		ended = new AbortController();
		if (context.hasUI) releaseTerminal = useTerminal(context.ui);
		register();
	});
	pi.on("before_agent_start", (_event, context) => {
		ctx = context;
		register();
	});

	// Pi emits this before the permission check. The end event also follows a blocked call.
	pi.on("tool_execution_start", (event) => {
		const command = (event.args as { command?: unknown } | undefined)?.command;
		if (typeof command === "string") commands.set(event.toolCallId, command);
	});
	pi.on("tool_execution_end", (event) => {
		commands.delete(event.toolCallId);
	});

	pi.events.on("permissions:ready", (event) => {
		if (sessionId && (event as { sessionId?: unknown }).sessionId === sessionId) register();
	});
	// Its own prompt is about to open in the terminal: show in the Console that somebody has to go there.
	pi.events.on("permissions:ui_prompt", (event) => {
		const { requestId, request } = event as { requestId?: unknown; request?: Facts };
		if (typeof requestId !== "string" || prompts.has(requestId) || !ctx?.hasUI) return;
		const facts = request ?? {};
		const kind = facts.surface === "bash" ? "bash" : "tool";
		const question = questionFor({ payload: { kind, request: facts } });
		const extra = consulted.has(requestId) ? consulted.get(requestId) : SETUP_HINT;
		question.note = [question.note, extra].filter(Boolean).join("\n");
		prompts.set(requestId, announceTerminalPrompt(question));
	});
	pi.events.on("permissions:decision", (event) => {
		const { requestId, result, resolution, ...facts } = event as Facts & { requestId?: unknown; result?: unknown; resolution?: string };
		if (typeof requestId !== "string") return;
		// Nobody saw a question for these, so the chat would not show why the agent was stopped.
		const blocked = result === "deny" ? blockedWithoutAsking(resolution, facts.matchedPattern) : undefined;
		if (blocked && !prompts.has(requestId)) recordOutcome(questionFor({ payload: { request: facts } }), blocked);
		const outcome = resolution === "prompt_unanswered" ? "denied automatically, because nobody answered in time" : result === "allow" ? "approved in the terminal" : "denied in the terminal";
		prompts.get(requestId)?.(outcome);
		prompts.delete(requestId);
		consulted.delete(requestId);
	});

	pi.on("session_shutdown", () => {
		ended.abort();
		for (const close of prompts.values()) close();
		prompts.clear();
		consulted.clear();
		commands.clear();
		dispose?.();
		dispose = undefined;
		releaseTerminal?.();
		releaseTerminal = undefined;
		releaseTimeout?.();
		releaseTimeout = undefined;
		ctx = undefined;
		sessionId = undefined;
	});
}
