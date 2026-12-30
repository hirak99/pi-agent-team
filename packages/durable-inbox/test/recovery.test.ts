import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdir, mkdtemp, open, readdir, readFile, rm, stat, writeFile, type FileHandle } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { InboxDelivery, MessageStore } from "../src/index.ts";

async function fixture(t: test.TestContext) {
	const root = await mkdtemp(join(tmpdir(), "inbox-recovery-"));
	t.after(() => rm(root, { recursive: true, force: true }));
	const store = new MessageStore(root);
	const dir = join(root, "inboxes", "recipient");
	const send = (body: string) => store.sendDirect({ from: "sender", to: "recipient", body });
	return { store, dir, send };
}

test("reserved deliveries are exclusive, survive retries and never give a local UUID remote read authority", async (t) => {
	const { store } = await fixture(t);
	const from = randomUUID(), to = randomUUID(), id = randomUUID();
	const metadata = { id, to, from, created_at: new Date().toISOString(), reply_to: null, channel: null,
		origin: { machine: "other", name: "Ops/Agent", peer: "fixture" } };
	await Promise.all(Array.from({ length: 8 }, () => store.receiveDirect(metadata, "hello")));
	const [saved] = await store.readInbox(to);
	assert.deepEqual(saved!.metadata, metadata);
	const inode = (await stat(saved!.path)).ino;
	const receipt = await store.markRead(to, id);
	await store.receiveDirect(metadata, "hello");
	await assert.rejects(store.receiveDirect(metadata, "something else"), /Conflicting/);
	await assert.rejects(store.receiveDirect({ ...metadata, id: "../bad" }, "hello"), /Invalid/);
	await assert.rejects(store.getMessageStatus(from, id), /only the sender/);
	assert.equal((await stat(saved!.path)).ino, inode);
	assert.equal((await store.readInbox(to))[0]!.read_at, receipt.read_at);
	await rm(saved!.path);
	await assert.rejects(store.receiveDirect(metadata, "hello"), /unreadable message/);
	await assert.rejects(stat(saved!.path), { code: "ENOENT" });
});

test("a damaged pair and unknown receipts neither block nor falsely acknowledge the healthy backlog", async (t) => {
	const { store, send } = await fixture(t);
	const good = await send("healthy");
	const read = await send("already read");
	await store.markRead("recipient", read.metadata.id);
	const broken = await send("lost");
	await writeFile(broken.path, "");
	await writeFile(`${broken.path}.read.json`, "");
	const badReceipt = await send("do not replay");
	const sidecar = `${badReceipt.path}.read.json`;
	await writeFile(sidecar, "");
	const initial = await Promise.all([broken.path, `${broken.path}.read.json`, sidecar].map((path) => stat(path)));
	const errors: string[] = [], delivered: string[] = [];
	const hooks = {
		async resolveSender() { return { name: "Sender" }; },
		formatInline(_sender: unknown, message: { body: string }) { return message.body.trim(); },
		formatReference() { return "reference"; },
	};
	const delivery = new InboxDelivery(store, hooks, (text) => { delivered.push(text); }, (e) => errors.push(e.message));
	t.after(() => delivery.stop());
	await delivery.start("recipient");
	await delivery.flush();
	assert.deepEqual(delivered, ["healthy"]);
	assert.deepEqual(delivery.snapshotDelivered(), new Set([good.metadata.id]));
	assert.equal(errors.length, 1);
	assert.match(errors[0]!, /Skipped 2/);
	assert.ok(errors[0]!.includes(broken.metadata.id) && errors[0]!.includes(badReceipt.metadata.id));
	await assert.rejects(store.markRead("recipient", broken.metadata.id), /unreadable message/);
	await assert.rejects(store.markRead("recipient", badReceipt.metadata.id), /unreadable receipt/);
	await assert.rejects(store.getMessageStatus("sender", badReceipt.metadata.id), /read status unknown/);
	await assert.rejects(store.getMessageStatus("stranger", badReceipt.metadata.id), /only the sender/);
	const next = await send("later");
	delivery.enqueue(next.metadata.id);
	await delivery.flush();
	await delivery.stop();
	assert.deepEqual(delivered, ["healthy", "later"]);
	for (const [index, path] of [broken.path, `${broken.path}.read.json`, sidecar].entries()) {
		const after = await stat(path);
		assert.equal(after.ino, initial[index]!.ino);
		assert.equal(after.size, 0);
	}
	// A repaired entry remains eligible. The scan never marked it delivered.
	await rm(sidecar);
	await delivery.start("recipient", [good.metadata.id, next.metadata.id]);
	await delivery.flush();
	assert.deepEqual(delivered, ["healthy", "later", "do not replay"]);
});

test("only an absent receipt is unread; mismatched or malformed receipts are preserved and not exposed", async (t) => {
	const { store, send } = await fixture(t);
	const { metadata: { id }, path } = await send("private body");
	const valid = { agent_id: "recipient", message_id: id, read_at: new Date().toISOString() };
	for (const raw of ["private diagnostic", "null", "{}", JSON.stringify({ ...valid, agent_id: "someone" }),
		JSON.stringify({ ...valid, message_id: randomUUID() }), JSON.stringify({ ...valid, read_at: true }),
		JSON.stringify({ ...valid, read_at: "yesterday" })]) {
		await writeFile(`${path}.read.json`, raw);
		const errors: Error[] = [];
		assert.deepEqual(await store.readInbox("recipient", { onIssue: (error) => errors.push(error) }), []);
		assert.equal(errors.length, 1);
		assert.doesNotMatch(errors[0]!.message, /private|diagnostic/);
		await assert.rejects(store.readInbox("recipient", { messageId: id }), /unreadable receipt/);
		await assert.rejects(store.markRead("recipient", id), /unreadable receipt/);
		await assert.rejects(store.getMessageStatus("sender", id), /unreadable receipt/);
		assert.equal(await readFile(`${path}.read.json`, "utf8"), raw);
	}
});

test("malformed envelopes cannot redirect receipts or spoil ordering; directory failures remain errors", async (t) => {
	const { dir, store, send } = await fixture(t);
	await mkdir(join(store.root, "inboxes"));
	await writeFile(dir, "not a directory");
	await assert.rejects(store.readInbox("recipient"), { code: "ENOTDIR" });
	await rm(dir);
	const good = await send("good");
	const msg = await send("private body");
	const raw = await readFile(msg.path, "utf8");
	for (const corrupt of [raw.replace(msg.metadata.id, good.metadata.id), raw.replace('to: "recipient"', 'to: "other"'),
		raw.replace(/created_at: .+/, "created_at: 42"), raw.replace(/delivery: .+/, "delivery: null"),
		raw.replace(/from: .+/, "from: private diagnostic"), raw.replace("private body", "")]) {
		await writeFile(msg.path, corrupt);
		const issues: string[] = [];
		const result = await store.readInbox("recipient", { limit: 1, onIssue: (e) => issues.push(e.message) });
		assert.deepEqual(result, [good]);
		assert.equal(issues.length, 1);
		assert.doesNotMatch(issues[0]!, /private|diagnostic/);
		await assert.rejects(store.markRead("recipient", msg.metadata.id), /unreadable message/);
	}
	assert.deepEqual((await readdir(dir)).sort(), [good.metadata.id + ".md", msg.metadata.id + ".md"].sort());
});

test("orphan receipts and empty messages are reported once with bounded diagnostics", async (t) => {
	const { dir, store, send } = await fixture(t);
	const good = await send("kept");
	for (let i = 0; i < 12; i++) await writeFile(join(dir, `${randomUUID()}.md${i % 2 ? ".read.json" : ""}`), "");
	const warnings: Error[] = [];
	assert.deepEqual(await store.readInbox("recipient", { onIssue: (error) => warnings.push(error) }), [good]);
	assert.equal(warnings.length, 1);
	assert.match(warnings[0]!.message, /Skipped 12 inbox records/);
	assert.ok(warnings[0]!.message.length < 400);
	await assert.rejects(store.markRead("recipient", ""), /must not be empty/);
	assert.equal((await store.getMessageStatus("sender", good.metadata.id)).read, false);
});

test("concurrent readers agree on the first durable receipt", async (t) => {
	const { store, send } = await fixture(t);
	const { metadata: { id } } = await send("race");
	const receipts = await Promise.all(Array.from({ length: 12 }, () => store.markRead("recipient", id)));
	for (const receipt of receipts) assert.deepEqual(receipt, receipts[0]);
	assert.equal((await store.getMessageStatus("sender", id)).read_at, receipts[0]?.read_at);
});

test("file sync precedes publication and directory sync precedes success, including receipt retries", async (t) => {
	const { store, dir, send } = await fixture(t);
	await mkdir(dir, { recursive: true });
	const handle = await open(dir, "r");
	const proto = Object.getPrototypeOf(handle) as FileHandle;
	await handle.close();
	const sync = proto.sync;
	const order: string[] = [];
	let fail = "file";
	t.mock.method(proto, "sync", async function (this: FileHandle) {
		const kind = (await this.stat()).isDirectory() ? "directory" : "file";
		const published = (await readdir(dir)).filter((f) => !f.startsWith(".")).length;
		order.push(`${kind}:${published}`);
		if (kind === fail) throw new Error("simulated sync failure");
		await sync.call(this);
	});
	await assert.rejects(send("first"), /sync failure/);
	assert.deepEqual(await readdir(dir), []);
	fail = "directory";
	await assert.rejects(send("second"), /sync failure/);
	assert.deepEqual(order.splice(0), ["file:0", "file:0", "directory:1"]);
	const [message] = await store.readInbox("recipient");
	const mark = () => store.markRead("recipient", message!.metadata.id);
	fail = "file";
	await assert.rejects(mark(), /sync failure/);
	assert.equal((await readdir(dir)).length, 1);
	fail = "directory";
	await assert.rejects(mark(), /sync failure/);
	await assert.rejects(mark(), /sync failure/);
	fail = "";
	assert.ok((await mark()).read_at);
	assert.deepEqual(order, ["file:1", "file:1", "directory:2", "directory:2", "directory:2"]);
});
