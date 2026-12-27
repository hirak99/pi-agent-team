import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import test from "node:test";

import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { createNativeNotifier } from "pi-durable-inbox";
import { createNoticeDelivery, LOCAL_NOTICE_TYPE } from "../src/local-notices/delivery.ts";
import { NoticeStore } from "../src/local-notices/store.js";

const AGENT = "11111111-1111-4111-8111-111111111111";
const POLL = 5;

async function fixture(t: test.TestContext) {
	const root = await mkdtemp(join(tmpdir(), "notice-delivery-"));
	const store = NoticeStore.open(root);
	const stops: (() => void)[] = [];
	t.after(async () => { for (const stop of stops) stop(); store.close(); await rm(root, { recursive: true, force: true }); });
	/** What the session file holds; it outlives a session's process. */
	const entries: any[] = [];

	function session({ current = true, file }: { current?: boolean; file?: string } = {}) {
		const handlers = new Map<string, ((event: any, ctx: any) => unknown)[]>();
		const queued: { message: any; options: any }[] = [];
		const errors: string[] = [];
		const state = { current };
		const pi = {
			on(event: string, handler: (event: any, ctx: any) => unknown) { handlers.set(event, [...(handlers.get(event) ?? []), handler]); },
			sendMessage(message: any, options: any) { queued.push({ message, options }); },
		} as unknown as ExtensionAPI;
		const ctx = {
			hasUI: true, ui: { notify: (text: string) => errors.push(text) },
			sessionManager: { getEntries: () => entries, getSessionFile: () => file },
		} as unknown as ExtensionContext;
		const emit = (event: string, data: any = {}) => { for (const handler of handlers.get(event) ?? []) void handler(data, ctx); };
		const delivery = createNoticeDelivery(pi, root, createNativeNotifier(pi), POLL);
		delivery.start(ctx, AGENT, async () => state.current);
		stops.push(delivery.stop);
		return {
			queued, errors, emit, state, stop: delivery.stop,
			/** Pi reads the message from its queue, tells extensions, then saves it. */
			read: () => emit("message_end", { message: { ...queued[0]!.message, role: "custom" } }),
			save: () => entries.push({ type: "custom_message", ...queued[0]!.message }),
		};
	}
	const waiting = () => Number((store as any).db.prepare("SELECT count(*) AS n FROM notices").get().n);
	const skipGap = () => (store as any).db.exec("DELETE FROM deliveries");
	return { root, store, entries, session, waiting, skipGap };
}
const polls = () => delay(POLL * 10);

test("a notice is removed only once its delivery is saved, and the next waits for that", async (t) => {
	const { store, session, waiting, skipGap } = await fixture(t);
	const live = session();
	store.add(AGENT, "github-check", "one");
	await polls();
	assert.equal(live.queued.length, 1);
	assert.deepEqual(live.queued[0]!.options, { deliverAs: "steer", triggerTurn: true });
	assert.equal(live.queued[0]!.message.customType, LOCAL_NOTICE_TYPE);
	assert.equal(live.queued[0]!.message.details.senderName, "1 from github-check");
	store.add(AGENT, "github-check", "two");
	skipGap();
	await polls();
	live.read();
	await polls();
	assert.deepEqual([live.queued.length, waiting()], [1, 2], "read but not saved");
	live.save();
	await polls();
	assert.deepEqual([live.queued.length, waiting()], [2, 1]);
	assert.match(live.queued[1]!.message.content, /"two"/);
	assert.doesNotMatch(live.queued[1]!.message.content, /"one"/);
	assert.deepEqual(live.errors, []);
});

test("a session file that does not exist yet does not count as saved", async (t) => {
	const { root, store, session, waiting } = await fixture(t);
	const live = session({ file: join(root, "none.jsonl") });
	store.add(AGENT, "a", "one");
	await polls();
	live.read();
	live.save();
	await polls();
	assert.equal(waiting(), 1);
});

test("a delivery queued when the agent is stopped is saved and settled without a turn", async (t) => {
	const { store, session, waiting } = await fixture(t);
	const live = session();
	live.emit("agent_start");
	store.add(AGENT, "a", "one");
	await polls();
	live.emit("agent_end");
	live.save();
	live.emit("agent_settled", { aborted: true });
	assert.equal(live.queued.at(-1)!.options.triggerTurn, false);
	await polls();
	assert.deepEqual([live.queued.length, waiting()], [2, 0]);
});

test("after a crash, a saved delivery is not repeated and an unsaved one is", async (t) => {
	const { store, entries, session, waiting, skipGap } = await fixture(t);
	store.add(AGENT, "a", "one");
	const lost = store.claim(AGENT)!;
	const second = session();
	await polls();
	assert.equal(second.queued.length, 0, "the gap still applies");
	skipGap();
	await polls();
	assert.match(second.queued[0]!.message.content, /"one"/);
	assert.notEqual(second.queued[0]!.message.details.deliveryId, lost.id);

	// This session dies after the save but before the cleanup.
	second.save();
	second.state.current = false;
	skipGap();
	const third = session();
	await polls();
	assert.deepEqual([third.queued.length, waiting(), entries.length], [0, 0, 1]);
});

test("closing or reloading the session settles its delivery", async (t) => {
	const { store, session, waiting, skipGap } = await fixture(t);
	const first = session();
	store.add(AGENT, "a", "one");
	await polls();
	first.stop();
	assert.deepEqual(store.unfinished(AGENT), []);
	assert.equal(waiting(), 1);
	skipGap();
	const second = session();
	await polls();
	second.save();
	second.stop();
	assert.equal(waiting(), 0);
});

test("only the agent's current session delivers", async (t) => {
	const { store, session } = await fixture(t);
	const replaced = session(), current = session();
	replaced.state.current = false;
	store.add(AGENT, "a", "one");
	store.add("22222222-2222-4222-8222-222222222222", "a", "someone else's");
	await polls();
	assert.equal(replaced.queued.length, 0);
	assert.equal(current.queued.length, 1);
	assert.doesNotMatch(current.queued[0]!.message.content, /someone/);
});
