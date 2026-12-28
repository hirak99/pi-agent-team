import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { readdir } from "node:fs/promises";
import test from "node:test";

import { parseAccess } from "../src/access.ts";
import { consolePaths } from "../src/config.ts";
import { ImageTransfer, imageParts, type PromptImage } from "../src/prompt-images.ts";
import type { HubToBrowser } from "../src/protocol.ts";
import { KEY, KEY2, PNG, fixture, login, openBridge, openBrowser, type Client } from "./helpers.ts";

const request = () => `${Date.now()}-${randomBytes(16).toString("hex")}`;
const image = (bytes = PNG): PromptImage => ({ type: "image", mimeType: "image/png", data: bytes.toString("base64") });
const padded = (size: number) => image(Buffer.concat([PNG.subarray(0, -12), Buffer.alloc(size - PNG.length), PNG.subarray(-12)]));

test("ordered transfers are bounded, bound to a session and request, and consumed once", () => {
	const batch = new ImageTransfer();
	const images = [image(), padded(1024 * 1024)];
	const parts = [...imageParts(KEY, "one", images)];
	assert.ok(parts.length > 2);
	assert.ok(parts.every((m) => JSON.stringify(m).length < 256 * 1024));
	const upload = () => parts.forEach((part) => batch.append(part));
	upload();
	assert.equal(batch.take(KEY2, "one", 2), undefined);
	upload();
	assert.equal(batch.take(KEY, "two", 2), undefined);
	upload();
	assert.equal(batch.take(KEY, "one", 1), undefined);
	upload();
	assert.deepEqual(batch.take(KEY, "one", 2), images);
	assert.equal(batch.take(KEY, "one", 2), undefined);
	parts.filter((_, i) => i !== 2).forEach((part) => batch.append(part));
	assert.equal(batch.take(KEY, "one", 2), undefined);
});

test("reject oversized dimensions, invalid types, corrupt base64, excessive count and bytes", () => {
	const huge = Buffer.from(PNG);
	huge.writeUInt32BE(2049, 16);
	for (const images of [[image(huge)], [image(Buffer.from("<svg/>"))], [image(PNG.subarray(0, 22))],
		[{ ...image(), data: image().data + "==" }], Array<PromptImage>(5).fill(image()), [padded(1024 * 1024 + 1)]]) {
		const batch = new ImageTransfer();
		for (const part of imageParts(KEY, "test", images)) batch.append(part);
		assert.equal(batch.take(KEY, "test", images.length), undefined);
	}
});

async function submit(tab: Client<HubToBrowser>, requestId: string, images: PromptImage[], text = "Compare", imageCount = images.length) {
	const waiting = tab.next((m) => m.type === "sendResult" && m.requestId === requestId);
	for (const part of imageParts(KEY, requestId, images)) tab.send(part);
	tab.send({ type: "sendImages", agentKey: KEY, text, imageCount, requestId });
	const result = await waiting;
	assert.equal(result.type, "sendResult");
	return result;
}

test("one save and forward across retries; authenticated viewer reads files, not the inline bytes; trimming cleans up", async () => {
	const access = parseAccess({ default: { agents: "view" }, users: { arnab: { agents: "chat" } } }, ["arnab", "johnny"]);
	const fx = await fixture(undefined, undefined, { access });
	try {
		const bridge = await openBridge(fx, KEY, { imageInput: true });
		const { cookie = "" } = await login(fx);
		const view = (await login(fx, "johnny")).cookie ?? "";
		const tab = await openBrowser(fx, cookie);
		const viewer = await openBrowser(fx, view);
		const id = request();
		const images = [image(), padded(320_000)];
		assert.notEqual((await submit(viewer, request(), images)).status, "saved");
		assert.equal((await submit(tab, id, images)).status, "saved");
		assert.equal((await submit(await openBrowser(fx, cookie), id, images)).status, "saved");
		await bridge.waitFor((m) => m.type === "prompt");
		assert.equal(bridge.messages.filter((m) => m.type === "prompt").length, 1);
		const { messages } = await fx.hub.store.tail(KEY);
		assert.equal(messages.length, 1);
		assert.equal(messages[0]?.role, "user");
		assert.ok(!JSON.stringify(messages).includes(image().data));
		const refs = messages[0]?.attachments ?? [];
		assert.equal(refs.length, 2);
		const files = () => readdir(consolePaths(fx.dir).images);
		assert.equal((await files()).length, 4);
		for (const [i, ref] of refs.entries()) {
			const url = `${fx.base}/api/image/${ref.id}`;
			assert.equal((await fetch(url)).status, 401);
			const response = await fetch(url, { headers: { cookie: view } });
			assert.equal(response.status, 200);
			assert.equal(Buffer.from(await response.arrayBuffer()).toString("base64"), images[i]?.data);
			assert.equal((await fx.hub.store.readImage(ref.id))?.agentKey, KEY);
		}
		fx.hub.store.setMaxMessages(2);
		for (let i = 0; i < 5; i++) await fx.hub.store.appendMessage(KEY, { role: "assistant", text: "next" });
		assert.deepEqual(await files(), []);
		assert.equal((await submit(tab, id, images)).status, "saved");
		assert.deepEqual(await files(), []);
	} finally { await fx.cleanup(); }
});

test("an unsupported model, old bridge, slash command or partial upload never forwards just text", async () => {
	const fx = await fixture();
	try {
		const bridge = await openBridge(fx);
		const tab = await openBrowser(fx, (await login(fx)).cookie ?? "");
		assert.equal((await submit(tab, request(), [image()])).status, "rejected");
		bridge.send({ type: "status", status: { imageInput: false } });
		await tab.waitFor((m) => m.type === "agents" && m.agents.some((a) => a.key === KEY && a.imageInput === false));
		assert.equal((await submit(tab, request(), [image()])).status, "rejected");
		bridge.send({ type: "status", status: { imageInput: true } });
		await tab.waitFor((m) => m.type === "agents" && m.agents.some((a) => a.key === KEY && a.imageInput));
		assert.equal((await submit(tab, request(), [image()], "/reload")).status, "rejected");
		assert.equal((await submit(tab, request(), [image()], "check", 2)).status, "rejected");
		assert.equal(bridge.messages.filter((m) => m.type === "prompt").length, 0);
		assert.deepEqual((await fx.hub.store.tail(KEY)).messages, []);
		assert.deepEqual(await readdir(consolePaths(fx.dir).images), []);
	} finally { await fx.cleanup(); }
});

test("access loss during save cleans uncommitted files; agent pruning deletes all committed attachments", async () => {
	const fx = await fixture();
	try {
		const store = fx.hub.store;
		let allowed = true;
		const save = store.saveImage.bind(store);
		store.saveImage = async (...args) => { allowed = false; return save(...args); };
		const append = () => store.appendWebMessageOnce(KEY, "test", { role: "user", text: "" }, () => allowed, Date.now(), [image(), image()]);
		assert.equal(await append(), undefined);
		assert.deepEqual(await readdir(consolePaths(fx.dir).images), []);
		store.saveImage = save;
		allowed = true;
		await append();
		assert.equal((await readdir(consolePaths(fx.dir).images)).length, 4);
		await store.pruneAgent(KEY);
		assert.deepEqual(await readdir(consolePaths(fx.dir).images), []);
	} finally { await fx.cleanup(); }
});
