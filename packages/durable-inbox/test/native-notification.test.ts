import assert from "node:assert/strict";
import test from "node:test";

import { createNativeNotifier } from "../src/native-notification.ts";

function fakePi() {
	const handlers = new Map<string, ((event: any, ctx: any) => void)[]>();
	const calls: { message: any; options: any }[] = [];
	const pi = {
		sendMessage: (message: any, options: any) => { calls.push({ message, options }); },
		on: (event: string, handler: (event: any, ctx: any) => void) => { handlers.set(event, [...(handlers.get(event) ?? []), handler]); },
	};
	const emit = (event: string, data: any = {}, ctx: any = {}) => { for (const handler of handlers.get(event) ?? []) handler(data, ctx); };
	/** Sent since the last call, as [content, starts a turn]. */
	const sent = () => calls.splice(0).map(({ message, options }) => [message.content, options.triggerTurn]);
	return { pi, emit, calls, sent, notify: createNativeNotifier(pi) };
}
const note = (content: string) => ({ customType: "note", content });
const delivered = (content: string) => ({ message: { role: "custom", ...note(content) } });

test("notifications are visible, steer a busy agent and start a turn when idle", () => {
	const { calls, notify } = fakePi();
	notify({ customType: "team-message-notification", content: "steer now", details: { messageId: "message-1" } });
	assert.deepEqual(calls, [{
		message: {
			customType: "team-message-notification",
			content: "steer now",
			display: true,
			details: { messageId: "message-1" },
		},
		options: { deliverAs: "steer", triggerTurn: true },
	}]);
});

test("a delivered notification is not sent again, also when two have the same text", () => {
	const { emit, sent, notify } = fakePi();
	emit("agent_start");
	notify(note("same"));
	notify(note("same"));
	emit("message_end", delivered("same"));
	emit("message_end", { message: { role: "user", content: "same" } });
	emit("message_end", delivered("same"));
	sent();
	emit("agent_end");
	emit("agent_settled", { aborted: true });
	assert.deepEqual(sent(), []);
});

test("notifications queued when the user stops the agent are saved once, without starting a turn", () => {
	const { emit, sent, notify } = fakePi();
	const saved: string[] = [];
	emit("agent_start");
	notify(note("read"), () => saved.push("read"));
	notify(note("queued"), () => saved.push("queued"));
	emit("message_end", delivered("read"));
	sent();
	emit("agent_end");
	emit("agent_settled", { aborted: true });
	assert.deepEqual(sent(), [["queued", false]]);
	assert.deepEqual(saved, ["queued"]);
	emit("agent_start");
	emit("agent_end");
	emit("agent_settled", { aborted: true });
	assert.deepEqual(sent(), []);
});

test("a notification arriving while the agent is stopping waits until it has stopped", () => {
	const { emit, sent, notify } = fakePi();
	const abort = new AbortController();
	emit("agent_start", {}, { signal: abort.signal });
	abort.abort();
	notify(note("late"));
	assert.deepEqual(sent(), []);
	emit("agent_end");
	emit("agent_settled", { aborted: true });
	assert.deepEqual(sent(), [["late", false]]);
	notify(note("afterwards"));
	assert.deepEqual(sent(), [["afterwards", true]]);
});

test("a queue emptied without a stop is sent again; one sent as the run settles is not", () => {
	const { emit, sent, notify } = fakePi();
	emit("agent_start");
	notify(note("dequeued"));
	emit("agent_end");
	// Pi delivers this one itself once every settled handler has finished.
	notify(note("settling"));
	sent();
	emit("agent_settled", { aborted: false });
	assert.deepEqual(sent(), [["dequeued", true]]);
	emit("message_end", delivered("settling"));
	emit("message_end", delivered("dequeued"));
	emit("agent_end");
	emit("agent_settled", { aborted: false });
	assert.deepEqual(sent(), []);
});
