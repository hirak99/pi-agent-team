import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import test from "node:test";

import { BACKLOG_LIMIT, backlogNote, InboxDelivery } from "../src/inbox-delivery.ts";
import { TeamStore } from "../src/store.ts";

async function fixture(t: test.TestContext, unread: number) {
	const root = await mkdtemp(join(tmpdir(), "pi-team-backlog-"));
	t.after(() => rm(root, { recursive: true, force: true }));
	const store = new TeamStore(root);
	const input = { duties: "Test agent", sessionId: "test-session", cwd: root, pid: process.pid, transport: { type: "none" as const } };
	const sender = await store.register({ ...input, name: "Sender" });
	const recipient = await store.register({ ...input, name: "Recipient" });
	const send = (body: string) => store.sendDirect({ from: sender.agent_id, to: recipient.agent_id, body, delivery: "inline" });
	for (let i = 1; i <= unread; i++) {
		await send(`message ${i}.`);
		await delay(2);
	}
	return { store, recipient: recipient.agent_id, send };
}

test("a start delivers only the newest unread messages, after a note, and the rest stay unread", async (t) => {
	const { store, recipient, send } = await fixture(t, BACKLOG_LIMIT + 3);
	const got: string[] = [];
	const delivery = new InboxDelivery(store, (prompt) => { got.push(prompt); }, assert.ifError, (note) => got.push(note));
	t.after(() => delivery.stop());
	await delivery.start(recipient);
	await delivery.flush();
	assert.equal(got.length, BACKLOG_LIMIT + 1);
	assert.match(got[0]!, /^3 older unread team messages are not shown\./);
	assert.match(got[1]!, /message 4\.$/);
	assert.match(got.at(-1)!, new RegExp(`message ${BACKLOG_LIMIT + 3}\\.$`));
	assert.equal((await store.readInbox(recipient, { limit: 200 })).filter((message) => message.read_at === null).length, BACKLOG_LIMIT + 3);

	// A reload must not deliver the skipped ones; new mail still arrives.
	const handed = delivery.snapshotDelivered();
	await delivery.stop();
	got.length = 0;
	await delivery.start(recipient, handed);
	await delivery.flush();
	assert.deepEqual(got, []);
	await send("fresh");
	for (let i = 0; i < 200 && !got.length; i++) await delay(10);
	assert.match(got[0]!, /fresh$/);
});

test("a few recent messages arrive without a note", async (t) => {
	const { store, recipient } = await fixture(t, 2);
	const got: string[] = [];
	const delivery = new InboxDelivery(store, (prompt) => { got.push(prompt); }, assert.ifError, (note) => got.push(note));
	t.after(() => delivery.stop());
	await delivery.start(recipient);
	await delivery.flush();
	assert.equal(got.length, 2);
});

test("old messages are flagged as possibly stale", () => {
	const now = Date.parse("2027-01-02T12:00:00.000Z");
	assert.equal(backlogNote({ skipped: 0, oldest: "2027-01-02T11:30:00.000Z" }, now), undefined);
	assert.match(backlogNote({ skipped: 0, oldest: "2026-12-30T14:02:11.000Z" }, now)!, /waited since 2026-12-30 14:02 UTC\. Check/);
	assert.match(backlogNote({ skipped: 1, oldest: "2027-01-02T11:59:00.000Z" }, now)!, /^1 older unread team message is not shown\. To read it,/);
});
