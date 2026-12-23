import assert from "node:assert/strict";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";

import { ASK_SLOT_KEY, announceTerminalPrompt, askPerson, askSlot, useTimeout } from "../../pi-ask/src/ask.ts";
import { parseAccess } from "../src/access.ts";
import { ASK_DETAIL_MAX, cleanAsks } from "../src/asks.ts";
import { askRecord } from "../src/bridge/asks.ts";
import piTeamConsole from "../src/bridge/index.ts";
// @ts-expect-error plain browser module
import { countdown } from "../web/ask-time.js";
import type { HubToBridge, HubToBrowser } from "../src/protocol.ts";
import { KEY, agentOf, agentsMsg, fakeSubscription, fixture, login, openBridge, openBrowser, type Client } from "./helpers.ts";

type Asks = Extract<HubToBrowser, { type: "asks" }>;
const isAsks = (m: HubToBrowser): m is Asks => m.type === "asks";
const choices = [{ id: "approve", label: "Approve once", style: "approve" as const, record: "approved once" }, { id: "deny", label: "Deny", style: "deny" as const, reason: "Why (optional)", record: "denied" }];
const question = (id: string, detail = "sudo reboot") => ({ id, title: "Allow this command?", detail, source: "test", openedAt: 1, choices });
const errorOf = async (browser: Client<HubToBrowser>, message: unknown): Promise<string> => {
	const next = browser.next((m) => m.type === "error", "error");
	browser.send(message);
	return ((await next) as Extract<HubToBrowser, { type: "error" }>).message;
};

test("cleanAsks keeps valid questions and leaves the ones it cannot show in full to the terminal", () => {
	assert.deepEqual(cleanAsks("x"), []);
	assert.deepEqual(cleanAsks([null, {}, { id: "a b", title: "x" }, { id: "a", title: " " }]), []);
	const [ok, long, empty, extra] = cleanAsks([question("a"), question("a"), question("b", "x".repeat(ASK_DETAIL_MAX + 1)), { id: "c", title: "x" }, { ...question("d"), choices: [...choices, choices[0], { id: "z", label: "Z", style: "evil" }] }]);
	assert.deepEqual([ok!.id, ok!.choices.length, ok!.terminalOnly], ["a", 2, undefined]);
	assert.equal("record" in ok!.choices[0]!, false);
	assert.deepEqual([long!.terminalOnly, long!.choices], [true, []]);
	assert.match(long!.detail!, /too long to show in full\)$/);
	assert.deepEqual([empty!.id, empty!.terminalOnly], ["c", true]);
	assert.deepEqual(extra!.choices.map((choice) => [choice.id, choice.style]), [["approve", "approve"], ["deny", "deny"], ["z", undefined]]);
});

test("only people who may chat see and answer a question, and only with a valid choice", async () => {
	const fx = await fixture(undefined, undefined, { access: parseAccess({ users: { johnny: { agents: "view" } } }, ["arnab", "johnny"]) });
	try {
		const arnab = await openBrowser(fx, (await login(fx)).cookie!), johnny = await openBrowser(fx, (await login(fx, "johnny")).cookie!);
		const bridge = await openBridge(fx);
		for (const browser of [arnab, johnny]) {
			browser.send({ type: "open", agentKey: KEY });
			await browser.waitFor((m) => m.type === "history");
		}
		bridge.send({ type: "status", status: { busy: true, waitingForInput: true } });
		bridge.send({ type: "asks", asks: [{ ...question("q1"), expiresAt: Date.now() + 60_000 }, { ...question("q2"), terminalOnly: true }] });
		const shown = (await arnab.waitFor((m): m is Asks => isAsks(m) && m.asks.length === 2)).asks;
		assert.equal(shown[0]!.detail, "sudo reboot");
		assert.equal(shown[0]!.expiresAt, undefined, "the time left, not a clock time");
		assert.ok(shown[0]!.expiresIn! > 50_000 && shown[0]!.expiresIn! <= 60_000);
		assert.equal("expiresIn" in shown[1]!, false);
		await arnab.waitFor((m): m is never => agentsMsg(m) && agentOf(m)?.asks === 2);
		await johnny.waitFor((m): m is never => agentsMsg(m) && agentOf(m)?.waitingForInput === true);
		assert.equal(JSON.stringify(johnny.messages).includes("sudo reboot"), false, "a viewer gets no details");
		assert.ok(johnny.messages.filter(agentsMsg).every((m) => agentOf(m)?.asks === undefined));

		const answer = { type: "answerAsk", agentKey: KEY, askId: "q1", choice: "approve" };
		assert.match(await errorOf(johnny, answer), /read-only/);
		assert.match(await errorOf(arnab, { ...answer, askId: "gone" }), /already closed/);
		assert.match(await errorOf(arnab, { ...answer, choice: "always" }), /not one of the choices/);
		assert.match(await errorOf(arnab, { ...answer, askId: "q2" }), /only be answered in the terminal/);
		assert.match(await errorOf(arnab, { ...answer, choice: "deny", reason: "x".repeat(2001) }), /under 2000/);
		assert.match(await errorOf(arnab, { ...answer, agentKey: "nope" }), /Unknown agent/);
		assert.equal(bridge.messages.some((m) => m.type === "askAnswer"), false);

		// The name comes from the sign-in, never from the browser's message, and a reason only where one is asked for.
		arnab.send({ ...answer, reason: "ignored", name: "Someone Else" });
		arnab.send({ ...answer, choice: "deny", reason: " not now " });
		await bridge.waitFor((m): m is never => m.type === "askAnswer" && m.choice === "deny");
		assert.deepEqual(bridge.messages.filter((m) => m.type === "askAnswer"), [
			{ type: "askAnswer", id: "q1", choice: "approve", name: "Arnab" },
			{ type: "askAnswer", id: "q1", choice: "deny", reason: "not now", name: "Arnab" },
		] satisfies HubToBridge[]);

		// Nothing can be answered once the agent is gone.
		const cleared = arnab.next((m) => isAsks(m) && m.asks.length === 0);
		bridge.ws.close();
		await cleared;
		assert.match(await errorOf(arnab, answer), /not connected/);
	} finally {
		await fx.cleanup();
	}
});

test("a new question notifies people who may answer, once, without the command", async () => {
	const sent: Array<{ to: string; payload: any }> = [];
	const fx = await fixture(undefined, undefined, {
		access: parseAccess({ users: { johnny: { agents: "view" } } }, ["arnab", "johnny"]),
		pushSend: async (sub, payload) => void sent.push({ to: sub.endpoint.split("/").pop()!, payload: JSON.parse(payload) }),
	});
	try {
		const push = (fx.hub as any).push;
		await push.add("arnab", fakeSubscription("arnab-phone"));
		await push.add("johnny", fakeSubscription("johnny-phone"));
		const browser = await openBrowser(fx, (await login(fx)).cookie!);
		const bridge = await openBridge(fx);
		const settle = async (id: string): Promise<void> => {
			bridge.send({ type: "asks", asks: id ? [question(id)] : [] });
			await browser.next((m) => agentsMsg(m) && (agentOf(m)?.asks ?? 0) === (id ? 1 : 0));
			await new Promise((resolve) => setTimeout(resolve, 30));
		};
		await settle("q1");
		await settle("");
		await settle("q1");
		assert.deepEqual(sent.map((entry) => entry.to), ["arnab-phone"]);
		assert.match(sent[0]!.payload.title, /Needs your answer$/);
		assert.equal(JSON.stringify(sent).includes("reboot"), false);
		await push.setPrefs("arnab", { ask: false });
		await settle("");
		await settle("q2");
		assert.equal(sent.length, 1);
	} finally {
		await fx.cleanup();
	}
});

test("the bridge carries a question to the browser and the answer back, and records it in the chat", async () => {
	const fx = await fixture();
	await writeFile(join(fx.dir, "config.json"), "{}");
	const previous = process.env.PI_TEAM_CONSOLE_DIR;
	process.env.PI_TEAM_CONSOLE_DIR = fx.dir;
	const handlers = new Map<string, Array<(event: unknown, ctx: unknown) => unknown>>();
	const ctx = { mode: "rpc", hasUI: false, cwd: "/work/ml", isIdle: () => true, hasPendingMessages: () => false, sessionManager: { getSessionId: () => KEY } };
	piTeamConsole({
		on: (name: string, fn: never) => void handlers.set(name, [...(handlers.get(name) ?? []), fn]),
		events: { on: () => () => undefined, emit: () => undefined }, registerCommand: () => undefined, registerTool: () => undefined,
		getActiveTools: () => [], setActiveTools: () => undefined, getAllTools: () => [], getThinkingLevel: () => "high",
	} as never);
	const emit = async (name: string): Promise<void> => { for (const fn of handlers.get(name) ?? []) await fn({}, ctx); };
	try {
		assert.equal(await askPerson(question("x")), undefined, "nobody is connected yet");
		await emit("session_start");
		const browser = await openBrowser(fx, (await login(fx)).cookie!);
		await browser.waitFor((m): m is never => agentsMsg(m) && agentOf(m)?.connected === true);
		browser.send({ type: "open", agentKey: KEY });
		await browser.waitFor((m) => m.type === "history");
		while (askSlot().remotes.size === 0) await new Promise((resolve) => setTimeout(resolve, 10));
		const ran = async (text: string): Promise<string> => {
			const next = browser.next((m) => m.type === "message" && m.message.role === "note", "note");
			browser.send({ type: "send", agentKey: KEY, text });
			return ((await next) as Extract<HubToBrowser, { type: "message" }>).message.text;
		};
		assert.match(await ran("/ask-timeout 30m"), /does not ask for permission/);
		const typed: string[] = [];
		const release = useTimeout({ current: () => 1, apply: (text) => (typed.push(text), { ok: text !== "x", message: "Said so." }) });
		await browser.waitFor((m): m is never => agentsMsg(m) && agentOf(m)?.askTimeout === true);
		assert.deepEqual([await ran("/ask-timeout global 30m"), await ran("/ask-timeout x")], ["Said so.", "❌ Said so."]);
		assert.deepEqual(typed, ["global 30m", "x"]);
		const before = browser.messages.length;
		release();
		await browser.next((m) => agentsMsg(m) && agentOf(m)?.askTimeout === undefined);
		const answer = askPerson(question("x"));
		const { asks } = (await browser.waitFor((m): m is Asks => isAsks(m) && m.asks.length === 1));
		await browser.waitFor((m): m is never => agentsMsg(m) && agentOf(m)?.waitingForInput === true && agentOf(m)?.asks === 1);
		const close = announceTerminalPrompt({ title: "Allow read?", detail: "/srv/.env", source: "test" });
		const both = await browser.waitFor((m): m is Asks => isAsks(m) && m.asks.length === 2);
		assert.equal(both.asks[0]!.terminalOnly, true, "the prompt that has the terminal comes first");
		close("denied in the terminal");
		browser.send({ type: "answerAsk", agentKey: KEY, askId: asks[0]!.id, choice: "deny", reason: "later" });
		assert.deepEqual(await answer, { choice: "deny", reason: "later", by: { name: "Arnab", via: "console" } });
		await browser.next((m) => agentsMsg(m) && agentOf(m)?.waitingForInput === undefined);
		assert.deepEqual(browser.messages.slice(before).flatMap((m) => (m.type === "message" && m.message.role === "note" ? [m.message.text] : [])), [
			"⛔ Denied in the terminal: `/srv/.env`", "⛔ Arnab denied: `sudo reboot`\nlater",
		]);
		await emit("session_shutdown");
		assert.deepEqual([askSlot().remotes.size, askSlot().listeners.size], [0, 0]);
	} finally {
		Reflect.deleteProperty(globalThis, ASK_SLOT_KEY);
		if (previous === undefined) delete process.env.PI_TEAM_CONSOLE_DIR;
		else process.env.PI_TEAM_CONSOLE_DIR = previous;
		await fx.cleanup();
	}
});

test("counts down in minutes, then in seconds", () => {
	assert.deepEqual([5_400_000, 3_600_000, 900_000, 61_000, 60_000, 400, 0].map((left) => countdown(left, true).text), ["auto-deny in 1 h 30 min", "auto-deny in 1 h", "auto-deny in 15 min", "auto-deny in 2 min", "auto-deny in 60 s", "auto-deny in 1 s", "auto-deny now"]);
	assert.deepEqual([countdown(61_000, true).soon, countdown(60_000, true).soon], [false, true]);
	assert.equal(countdown(900_000, false).text, "closes in 15 min");
});

test("chat records name the person, hide secrets and stay short", () => {
	const ask = { ...question("a", "curl -H 'Authorization: Bearer abcdefghijklmnop' x`y‮"), answer: () => true };
	const by = { name: "Arnab", via: "console" as const };
	const approved = askRecord({ type: "closed", ask, answer: { choice: "approve", by } })!;
	assert.match(approved, /^✅ Arnab approved once: `curl/);
	assert.doesNotMatch(approved, /abcdefghijklmnop|‮|x`y/);
	assert.match(askRecord({ type: "closed", ask, answer: { choice: "approve", by: { name: "", via: "terminal" } } })!, /^✅ Someone in the terminal approved once/);
	assert.ok(askRecord({ type: "closed", ask: { ...ask, detail: "x".repeat(900) }, outcome: "cancelled" })!.length < 200);
	assert.equal(askRecord({ type: "closed", ask }), undefined);
	const list = { ...ask, detail: undefined as never, title: "Where to?", choices: [{ id: "s", label: "Staging" }, { id: "t", label: "Use terminal", record: "" }] };
	assert.equal(askRecord({ type: "closed", ask: list, answer: { choice: "s", by } }), "💬 Arnab chose “Staging”: `Where to?`");
	assert.equal(askRecord({ type: "closed", ask: list, answer: { choice: "t", by } }), undefined);
});
