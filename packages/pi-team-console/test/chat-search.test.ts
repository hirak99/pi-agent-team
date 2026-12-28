import assert from "node:assert/strict";
import test from "node:test";
import { parseAccess } from "../src/access.ts";
import { searchHistory, validSearch } from "../src/hub/chat-search.ts";
import type { ChatMessage, ChatSearch, HubToBrowser } from "../src/protocol.ts";
import { KEY, KEY2, fixture, login, openBrowser } from "./helpers.ts";

const req: ChatSearch = { type: "chatSearch", requestId: "q1", agentKey: KEY, firstSeq: 1, lastSeq: 500, query: "a.b", regex: false, direction: "older" };
const msg = (seq: number, text: string): ChatMessage => ({ id: `m${seq}`, role: "assistant", seq, text, ts: "2026-01-01T01:00:00Z" });
const search = (messages: ChatMessage[], options: Partial<ChatSearch> = {}) => searchHistory(messages, { ...req, ...options }, new AbortController().signal);

test("literal metacharacters, repeated occurrences, reversing and crossing worker pages", async () => {
	const messages = [msg(1, "A.B"), ...Array.from({ length: 259 }, (_, i) => msg(i + 2, "axb")), msg(261, "a.b A.B")];
	const last = (await search(messages)).hit!;
	assert.deepEqual(last, { messageId: "m261", seq: 261, field: "text", start: 4, length: 3 });
	const previous = (await search(messages, { cursor: last })).hit!;
	assert.equal(previous.start, 0);
	assert.equal((await search(messages, { cursor: previous })).hit?.seq, 1);
	assert.deepEqual((await search(messages, { direction: "newer", cursor: previous })).hit, last);
	assert.deepEqual(await search(messages, { direction: "newer", cursor: last }), {});
	assert.equal((await search(messages, { regex: true, query: "^AX[B]$" })).hit?.seq, 260);
});

test("the updated label precedes the arguments; notes are searchable but metadata and empty matches aren't", async () => {
	const tool: ChatMessage = { ...msg(3, "old"), role: "tool", tool: { name: "read", label: "a.b", detail: "A.B", callId: "private-id", state: "ok" } };
	const note: ChatMessage = { ...msg(4, "note"), role: "note", body: "see a.b" };
	const both = [tool, note];
	const first = (await search(both, { direction: "newer" })).hit!;
	assert.equal(first.field, "text");
	const second = (await search(both, { direction: "newer", cursor: first })).hit!;
	assert.equal(second.field, "detail");
	assert.deepEqual((await search(both, { cursor: second })).hit, first);
	assert.equal((await search(both, { direction: "newer", cursor: second })).hit?.field, "body");
	assert.deepEqual(await search(both, { query: "private-id|old|^", regex: true }), {});
	assert.match((await search(both, { query: "[", regex: true })).error!, /Invalid/);
});

test("validate bounds and stop runaway regex without blocking the hub", async () => {
	for (const change of [{ query: "" }, { query: "x".repeat(257) }, { regex: 1 }, { cursor: {} }, { direction: "both" }]) {
		assert.equal(validSearch({ ...req, ...change } as ChatSearch), false);
	}
	const slow = { ...req, regex: true, query: "^(a+)+$" };
	const blocked = searchHistory([msg(1, "a".repeat(10000) + "!")], slow, new AbortController().signal, 180);
	assert.match((await blocked).error!, /timed out/);
	assert.equal((await search([msg(2, "a.b")])).hit?.seq, 2);
});

test("viewers search only their open agent's retained history, receiving a window privately only when needed", async () => {
	const access = parseAccess({ users: { johnny: { agents: "view" } } }, ["arnab", "johnny"]);
	const fx = await fixture(undefined, undefined, { access });
	try {
		const target = await fx.hub.store.appendMessage(KEY, { role: "user", text: "old A.B" });
		for (let i = 0; i < 68; i++) await fx.hub.store.appendMessage(KEY, { role: "tool", text: `other ${i}` });
		const cookie = (await login(fx, "johnny")).cookie!;
		const viewer = await openBrowser(fx, cookie), other = await openBrowser(fx, cookie);
		const open = { type: "open", agentKey: KEY };
		for (const tab of [viewer, other]) {
			tab.send(open);
			const initial = await tab.waitFor(m => m.type === "history");
			assert.ok(initial.type === "history" && !initial.messages.some(m => m.id === target.id));
		}
		viewer.send({ ...req, agentKey: KEY2 });
		viewer.send({ ...req, firstSeq: 20 });
		const response = (m: HubToBrowser) => m.type === "chatSearchResult";
		const found = await viewer.waitFor(response);
		assert.ok(found.type === "chatSearchResult" && found.hit?.messageId === target.id);
		assert.equal(found.window?.messages[0]?.id, target.id);
		assert.equal(found.window?.hasNewer, true);
		viewer.send({ ...req, requestId: "q2" });
		const local = await viewer.waitFor(m => response(m) && m.requestId === "q2");
		assert.ok(local.type === "chatSearchResult" && local.hit && !local.window);
		assert.equal(other.messages.some(response), false);
		assert.equal(viewer.messages.filter(response).length, 2);
		// Hold an in-flight result across a revocation, then release it.
		let ready!: () => void, release!: () => void;
		const started = new Promise<void>(ok => { ready = ok; }), wait = new Promise<void>(ok => { release = ok; });
		fx.hub.store.search = async () => { ready(); await wait; return { hit: local.hit! }; };
		viewer.send({ ...req, requestId: "revoked" });
		await started;
		try {
			await fx.hub.reloadConfig({ ...fx.hub["options"].config, access: parseAccess({ users: { johnny: { agents: "none" } } }, ["arnab", "johnny"]) });
		} finally { release(); }
		viewer.send(open);
		await viewer.waitFor(m => m.type === "error");
		assert.equal(viewer.messages.filter(response).length, 2);
	} finally {
		await fx.cleanup();
	}
});
