import assert from "node:assert/strict";
import { afterEach, test } from "node:test";

import { ASK_SLOT_KEY, askSlot, type AskTerminal, type OpenAsk } from "../src/ask/ask.ts";
import adapter, { DETAIL_MAX, LINK_NAME, questionFor, SETUP_HINT, terminalMustAnswer, TIMEOUT_ENTRY, unanswered, type Details } from "../src/ask/permission-adapter.ts";

const SERVICES = Symbol.for("@gotgenes/pi-permission-system:session-services");
const tick = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 5));
const head = (): OpenAsk => [...askSlot().asks.values()][0]!;
const bash = (value: string): Details => ({ toolCallId: "t1", command: value, payload: { kind: "bash", request: { surface: "bash", toolName: "bash", value, matchedPattern: "sudo *" } } });
const by = { name: "Arnab", via: "console" as const };

afterEach(() => {
	Reflect.deleteProperty(globalThis, ASK_SLOT_KEY);
	Reflect.deleteProperty(globalThis, SERVICES);
});

process.env.PI_ASK_CONFIG = "/nonexistent/pi-ask.json";

async function session(id: string, hasUI: boolean, entries: unknown[] = [], installed = true) {
	const handlers = new Map<string, Array<(event: any, ctx: any) => void>>();
	const bus = new Map<string, (event: unknown) => void>();
	const registered: Array<{ name: string; authorize: (details: Details) => Promise<{ kind: string; reason?: string }> }> = [];
	const services = (Reflect.get(globalThis, SERVICES) ?? new Map()) as Map<string, unknown>;
	Reflect.set(globalThis, SERVICES, services);
	if (installed) services.set(id, { registerAuthorizer: (name: string, authorize: never) => (registered.push({ name, authorize }), () => registered.splice(0)) });
	const stop = new AbortController();
	const never: AskTerminal = { select: (_t, _o, options) => new Promise((resolve) => options?.signal?.addEventListener("abort", () => resolve(undefined))), input: async () => undefined };
	const ctx = { hasUI, ui: never, signal: stop.signal, sessionManager: { getSessionId: () => id, getEntries: () => entries } };
	const commands = new Map<string, { handler: (args: string, ctx: any) => Promise<void> }>();
	adapter({ registerCommand: (name: string, spec: never) => void commands.set(name, spec), appendEntry: (customType: string, data: unknown) => void entries.push({ type: "custom", customType, data }), on: (name: string, fn: never) => void handlers.set(name, [...(handlers.get(name) ?? []), fn]), events: { on: (name: string, fn: never) => void bus.set(name, fn) } } as never);
	const emit = (name: string, event: unknown = {}): void => { for (const fn of handlers.get(name) ?? []) fn(event, ctx); };
	emit("session_start");
	return { commands, entries, registered, emit, bus: (name: string, event: unknown) => bus.get(name)!(event), stop, ask: (details: Details) => registered[0]!.authorize(details) };
}

test("registers once, only in its own session, and lets go on shutdown", async () => {
	const s = await session("s1", true);
	s.bus("permissions:ready", { sessionId: "s1" });
	s.bus("permissions:ready", { sessionId: "someone-else" });
	s.emit("before_agent_start");
	assert.deepEqual(s.registered.map((entry) => entry.name), [LINK_NAME]);
	s.emit("session_shutdown");
	assert.equal(s.registered.length, 0);
	assert.equal(askSlot().terminal, undefined);
});

test("approve, deny with a reason, use the terminal, and Stop", async () => {
	const s = await session("s1", true);
	askSlot().remotes.add({});
	s.emit("tool_execution_start", { toolCallId: "t1", args: { command: "cd /srv && sudo reboot" } });
	const cases = [
		["approve", undefined, { kind: "allow" }],
		["deny", "not today", { kind: "deny", reason: "Arnab denied this: not today" }],
		["deny", undefined, { kind: "deny", reason: "Arnab denied this" }],
		["terminal", undefined, { kind: "defer" }],
	] as const;
	for (const [choice, reason, expected] of cases) {
		const verdict = s.ask(bash("sudo reboot"));
		assert.equal(head().detail, "cd /srv && sudo reboot", "the whole command, not only the step");
		assert.match(head().note!, /Asking because of: sudo reboot\nRule: sudo \*/);
		head().answer({ choice, ...(reason ? { reason } : {}), by });
		assert.deepEqual(await verdict, expected);
	}
	const stopped = s.ask(bash("sudo reboot"));
	s.stop.abort();
	assert.equal((await stopped).kind, "deny", "stopping never approves");
	s.emit("session_shutdown");
});

test("denies when nobody answers in time, and tells the agent that the user is away", async () => {
	const s = await session("main", true), kid = await session("kid", false);
	askSlot().remotes.add({});
	assert.equal(askSlot().timeout!.current(), 15 * 60_000);
	const open = s.ask(bash("sudo reboot"));
	assert.ok(Math.abs(head().expiresAt! - Date.now() - 15 * 60_000) < 1000);
	head().answer({ choice: "approve", by });
	assert.deepEqual(await open, { kind: "allow" });

	const real = askSlot().timeout!;
	askSlot().timeout = { ...real, current: () => 20 };
	for (const asker of [s, kid]) assert.deepEqual(await asker.ask(bash("sudo reboot")), { kind: "deny", reason: unanswered(20) });
	assert.match(unanswered(15 * 60_000), /within 15 minutes.*denied automatically.*seems to be away.*Do not retry/);
	askSlot().timeout = real;

	const said: string[] = [];
	await s.commands.get("ask-timeout")!.handler("off", { ui: { notify: (text: string) => said.push(text) } });
	assert.match(said[0]!, /wait until somebody answers/);
	assert.deepEqual(s.entries, [{ type: "custom", customType: TIMEOUT_ENTRY, data: { timeout: null } }]);
	const waiting = kid.ask(bash("sudo reboot"));
	assert.equal(head().expiresAt, undefined, "a subagent follows the main session");
	head().answer({ choice: "deny", by });
	await waiting;
	s.emit("session_shutdown");
	assert.equal(askSlot().timeout, undefined);
	const again = await session("main", true, s.entries);
	assert.equal(askSlot().timeout!.current(), null, "kept after a restart");
	again.emit("session_shutdown");
});

test("without a Console the package asks in the terminal itself", async () => {
	const s = await session("s1", true);
	assert.deepEqual(await s.ask(bash("sudo reboot")), { kind: "defer" });
	assert.equal(askSlot().asks.size, 0);
});

test("never asks for an approval the package would ignore, or for a command too long to show", async () => {
	const s = await session("s1", true);
	askSlot().remotes.add({});
	const on = (surface: string, accessIntent?: Details["accessIntent"]): Details => ({ payload: { kind: "tool", request: { surface, value: "/x" } }, ...(accessIntent ? { accessIntent } : {}) });
	for (const surface of ["path", "path_read", "external_directory", "external_directory_write"]) assert.equal(terminalMustAnswer(on(surface)), true, surface);
	assert.equal(terminalMustAnswer(on("external_directory", { delegationLicense: "nothing-on-disk" })), false);
	assert.equal(terminalMustAnswer(on("bash", { selfProtection: "policy-file" })), true);
	assert.equal(terminalMustAnswer(on("bash")), false);
	assert.deepEqual(await s.ask(on("path_read")), { kind: "defer" });
	assert.deepEqual(await s.ask(bash("x".repeat(DETAIL_MAX + 1))), { kind: "defer" });
	assert.equal(askSlot().asks.size, 0);
});

test("a subagent asks through the same place, without a terminal choice", async () => {
	await session("main", true);
	const kid = await session("kid", false);
	const verdict = kid.ask(bash("sudo reboot"));
	assert.deepEqual(head().choices.map((choice) => choice.id), ["approve", "deny"]);
	assert.match(head().note!, /^From a subagent/);
	head().answer({ choice: "approve", by });
	assert.deepEqual(await verdict, { kind: "allow" });
	assert.equal((await kid.ask({ payload: { request: { surface: "path", value: "/x" } } })).kind, "deny");
});

test("shows the package's own terminal prompt until it is decided", async () => {
	const s = await session("s1", true);
	const outcomes: Array<string | undefined> = [];
	askSlot().listeners.add((event) => { if (event.type === "closed") outcomes.push(event.outcome); });
	const prompt = { requestId: "r1", request: { surface: "path_read", toolName: "read", value: "/srv/.env", matchedPattern: "*.env" } };
	s.bus("permissions:ui_prompt", prompt);
	s.bus("permissions:ui_prompt", prompt);
	assert.equal(askSlot().asks.size, 1);
	assert.deepEqual([head().terminalOnly, head().title, head().detail], [true, "Allow read?", "/srv/.env"]);
	s.bus("permissions:decision", { requestId: "other", result: "allow" });
	s.bus("permissions:decision", { requestId: "r1", result: "allow" });
	s.bus("permissions:ui_prompt", { ...prompt, requestId: "r3" });
	s.bus("permissions:decision", { requestId: "r3", result: "deny", resolution: "prompt_unanswered" });
	s.bus("permissions:ui_prompt", { ...prompt, requestId: "r2" });
	s.emit("session_shutdown");
	await tick();
	assert.deepEqual(outcomes, ["approved in the terminal", "denied automatically, because nobody answered in time", undefined]);
});

test("records blocks that nobody was asked about, once, and nothing else", async () => {
	const s = await session("s1", true);
	const events: Array<string | undefined> = [];
	askSlot().listeners.add((event) => events.push(event.type === "closed" ? `${event.ask.detail}: ${event.outcome}` : event.type));
	const decide = (requestId: string, result: string, resolution: string, matchedPattern: string | null = null): void =>
		s.bus("permissions:decision", { requestId, result, resolution, surface: "bash", value: "touch x", matchedPattern });
	decide("1", "deny", "policy_deny", "touch *");
	decide("2", "deny", "policy_deny");
	decide("3", "deny", "confirmation_unavailable");
	decide("4", "deny", "gate_error");
	assert.deepEqual(events.splice(0), [
		"touch x: blocked by the permission rule “touch *”", "touch x: blocked by the permission rules",
		"touch x: blocked, because nobody could be asked", "touch x: blocked, because the permission check failed",
	]);
	// A person decided these, or nothing was blocked.
	for (const resolution of ["policy_allow", "authorizer_allowed"]) decide("5", "allow", resolution);
	for (const resolution of ["authorizer_denied", "user_denied"]) decide("6", "deny", resolution);
	assert.deepEqual(events, []);
	assert.equal(askSlot().asks.size, 0);
	s.emit("session_shutdown");
});

test("words the question for tools and skills", () => {
	const tool = questionFor({ payload: { kind: "tool", request: { surface: "write", toolName: "write", value: "a.txt" }, evidence: [{ label: "Input", text: "hello" }] } });
	assert.deepEqual([tool.title, tool.detail], ["Allow write?", "a.txt\nInput: hello"]);
	assert.equal(questionFor({ payload: { kind: "skill", request: { surface: "skill", value: "deploy" } } }).title, "Allow this skill?");
});

test("without the permission package there is no timeout and no /ask-timeout", async () => {
	const s = await session("s1", true, [], false);
	s.emit("before_agent_start");
	assert.equal(s.commands.size, 0);
	assert.equal(askSlot().timeout, undefined);
	s.emit("session_shutdown");
});

test("a terminal prompt says how to answer here only when the package never asked us", async () => {
	const s = await session("s1", true);
	askSlot().remotes.add({});
	const prompt = (requestId: string): void => s.bus("permissions:ui_prompt", { requestId, request: { surface: "bash", value: "sudo reboot" } });
	const done = (requestId: string): void => s.bus("permissions:decision", { requestId, result: "allow" });
	prompt("unasked");
	assert.ok(head().note!.endsWith(SETUP_HINT));
	done("unasked");
	const verdict = s.ask({ ...bash("sudo reboot"), requestId: "asked" });
	head().answer({ choice: "terminal", by });
	assert.equal((await verdict).kind, "defer");
	prompt("asked");
	assert.ok(!head().note!.includes("authorizerChain"));
	done("asked");
	s.emit("session_shutdown");
});

test("a terminal prompt says why the Console may not answer it", async () => {
	const s = await session("s1", true);
	askSlot().remotes.add({});
	const cases: Array<[string, Details, RegExp]> = [
		["a", { ...bash("pi --no-extensions"), accessIntent: { selfProtection: "relaxed-launch" } }, /switch off the permission checks/],
		["b", { payload: { kind: "path", request: { surface: "path", value: "/srv/.env" } } }, /approve protected paths/],
		["c", { payload: { kind: "external_directory", request: { surface: "external_directory", value: "/etc" } } }, /approve files outside the project/],
	];
	for (const [requestId, details, expected] of cases) {
		assert.equal((await s.ask({ ...details, requestId })).kind, "defer");
		s.bus("permissions:ui_prompt", { requestId, request: details.payload!.request });
		assert.match(head().note!, expected);
		assert.ok(!head().note!.includes("authorizerChain"));
		s.bus("permissions:decision", { requestId, result: "allow" });
	}
	s.emit("session_shutdown");
});
