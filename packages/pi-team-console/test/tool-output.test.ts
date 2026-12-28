import assert from "node:assert/strict";
import test from "node:test";

import { parseAccess } from "../src/access.ts";
import { cleanToolOutput, lookupToolOutput } from "../src/tool-output.ts";
import { KEY, KEY2, agentsMsg, agentOf, fixture, login, openBridge, openBrowser } from "./helpers.ts";
// @ts-expect-error Plain browser module.
import { createToolOutput } from "../web/tool-output.js";

function result(name: string, text: string, details = {}, isError = false) {
	return { type: "message", message: { role: "toolResult", toolName: name, toolCallId: "call", content: [{ type: "text", text }], details, isError } };
}

test("only the exact, unambiguous tool result is eligible; use Pi's display diff, not its patch or arguments", () => {
	const details = { diff: "-  1 before\n+  1 after", patch: "never send" };
	const ok = result("edit", "done", details);
	assert.deepEqual(lookupToolOutput([ok, { type: "compaction" }], "call", "edit"), { text: details.diff, diff: true });
	assert.deepEqual(lookupToolOutput([result("edit", "failed", details, true)], "call", "edit"), { text: "failed" });
	assert.equal(lookupToolOutput([ok], "call", "read"), undefined);
	assert.equal(lookupToolOutput([ok], "other", "edit"), undefined);
	assert.equal(lookupToolOutput([ok, ok], "call", "edit"), undefined);
	assert.equal(lookupToolOutput([{ type: "message", message: { ...ok.message, role: "user" } }], "call", "edit"), undefined);
});

function writeCall(content: unknown, id = "call", name = "write") {
	return { type: "toolCall", name, id, arguments: { path: "example.txt", content } };
}

const assistant = (...content: unknown[]) => ({ type: "message", message: { role: "assistant", content } });

test("successful writes show only the matching historical input, including empty files; both boundaries scrub and limit it", () => {
	const receipt = result("write", "Successfully wrote to example.txt");
	const original = "API_KEY=hidden\n" + "x".repeat(60000);
	const turn = assistant(writeCall("unrelated", "other"), writeCall(original));
	const output = lookupToolOutput([turn, receipt, assistant(writeCall("later", "later"))], "call", "write");
	assert.ok(output?.written && output.truncated);
	assert.equal(output.text, "API_KEY=***\n".padEnd(51200, "x"));
	assert.deepEqual(cleanToolOutput(output, "write"), output);
	assert.equal(cleanToolOutput(output, "read")?.written, undefined);
	assert.deepEqual(lookupToolOutput([assistant(writeCall("")), receipt], "call", "write"), { text: "", written: true });
});

test("failed, missing, reordered or ambiguous writes never disclose an input", () => {
	const call = assistant(writeCall("sensitive"));
	const receipt = result("write", "receipt");
	const failed = result("write", "error", {}, true);
	assert.equal(lookupToolOutput([call], "call", "write"), undefined);
	assert.deepEqual(lookupToolOutput([call, failed], "call", "write"), { text: "error" });
	for (const branch of [
		[receipt], [receipt, call], [call, call, receipt], [call, receipt, call],
		[assistant(writeCall("wrong tool", "call", "edit")), receipt], [assistant(writeCall({})), receipt],
		[{ ...call, message: { ...call.message, role: "user" } }, receipt],
		[call, { ...receipt, message: { ...receipt.message, isError: undefined } }],
	]) assert.deepEqual(lookupToolOutput(branch, "call", "write"), { text: "receipt" });
});

test("only text blocks leave the bridge; scrub, omit images, keep Pi truncation and never read output paths", () => {
	const r = result("read", "API_TOKEN=example", { truncation: { truncated: true }, fullOutputPath: "/never", diff: "internal" });
	const content = [...r.message.content, { type: "image", data: "private" }, { type: "text", text: "\x1b[31mred\x1b[0m" }];
	assert.deepEqual(lookupToolOutput([{ type: "message", message: { ...r.message, content } }], "call", "read"),
		{ text: "API_TOKEN=***\nred", imagesOmitted: true, piTruncated: true });
	assert.doesNotMatch(cleanToolOutput({ text: '{"apiKey":"hidden-value", "token":"hidden-value"}' }, "read")!.text, /hidden-value/);
	assert.equal(cleanToolOutput({ text: 42 }, "bash"), undefined);
	assert.deepEqual(cleanToolOutput({ text: "", token: true, diff: true }, "read"), { text: "" });
});

test("limit text by bytes and lines, keeping the tail for bash and the head otherwise", () => {
	const lines = Array.from({ length: 2001 }, (_, i) => String(i));
	for (const name of ["bash", "read"]) {
		const tail = name === "bash";
		const text = lines.join("\n");
		assert.deepEqual(lookupToolOutput([result(name, text)], "call", name), { text: (tail ? lines.slice(1) : lines.slice(0, -1)).join("\n"), truncated: true });
		const long = "a" + "🦊".repeat(30000) + "b";
		const clipped = lookupToolOutput([result(name, long)], "call", name);
		assert.ok(clipped?.truncated);
		assert.ok(Buffer.byteLength(clipped.text) <= 50 * 1024);
		assert.doesNotMatch(clipped.text, /�/);
		assert.ok(tail ? clipped.text.endsWith("b") : clipped.text.startsWith("a"));
	}
	const exact = "-".repeat(51200);
	assert.deepEqual(cleanToolOutput({ text: exact }, "read"), { text: exact });
	assert.equal(cleanToolOutput({ text: "---api-key=redact" }, "read")?.text, "---api-key=***");
});

const request = { type: "toolOutput", agentKey: KEY, requestId: "tab-1" };
const limited = parseAccess({ users: { johnny: { agents: "view" } } }, ["arnab", "johnny"]);

test("default off; enabled output is requested by retained chip, bound to one tab, session and connection, never saved", async () => {
	const fx = await fixture(undefined, undefined, { access: limited });
	try {
		const bridge = await openBridge(fx, KEY, {}, { toolOutputs: true });
		const other = await openBridge(fx, KEY2, {}, { toolOutputs: true });
		const chip = await fx.hub.store.appendMessage(KEY, { role: "tool", text: "read", tool: { callId: "only-this", name: "read", state: "ok" } });
		const ask = { ...request, messageId: chip.id, callId: "forged", name: "edit" };
		const cookie = (await login(fx)).cookie!;
		const browser = await openBrowser(fx, cookie);
		const tab = await openBrowser(fx, cookie);
		const viewer = await openBrowser(fx, (await login(fx, "johnny")).cookie!);
		const open = { type: "open", agentKey: KEY };
		for (const page of [browser, tab, viewer]) {
			page.send(open);
			await page.waitFor(m => m.type === "history");
			assert.equal(agentOf(await page.waitFor(agentsMsg))?.toolOutputs, undefined);
		}
		browser.send(ask);
		const barrier = browser.next(m => m.type === "history");
		browser.send(open);
		await barrier;
		assert.equal(bridge.messages.some(m => m.type === "toolOutput"), false);
		const config = fx.hub["options"].config;
		await fx.hub.reloadConfig({ ...config, toolOutputs: true });
		await browser.waitFor(m => agentsMsg(m) && agentOf(m)?.toolOutputs === "ready");
		viewer.send(ask);
		browser.send({ ...ask, agentKey: KEY2 });
		browser.send({ ...ask, messageId: "only-this" });
		const missing = await browser.waitFor(m => m.type === "toolOutputResult");
		assert.ok(missing.type === "toolOutputResult" && !missing.output);
		browser.send(ask);
		const forwarded = await bridge.waitFor(m => m.type === "toolOutput");
		assert.ok(forwarded.type === "toolOutput");
		assert.notEqual(forwarded.requestId, request.requestId);
		assert.deepEqual(forwarded, { type: "toolOutput", requestId: forwarded.requestId, callId: "only-this", name: "read" });
		const response = { type: "toolOutputResult", requestId: forwarded.requestId, output: { text: "example result\nAPI_KEY=test-value", diff: true, extra: "never" } };
		other.send({ ...response, output: { text: "wrong session" } });
		bridge.send(response);
		const answer = await browser.waitFor(m => m.type === "toolOutputResult" && !!m.output);
		assert.deepEqual(answer, { type: "toolOutputResult", requestId: ask.requestId, messageId: chip.id, agentKey: KEY, output: { text: "example result\nAPI_KEY=***" } });
		assert.equal(bridge.messages.filter(m => m.type === "toolOutput").length, 1);
		assert.equal(other.messages.some(m => m.type === "toolOutput"), false);
		assert.ok(!JSON.stringify([...viewer.messages, ...tab.messages, await fx.hub.store.tail(KEY)]).includes("example result"));
		assert.ok(!viewer.messages.some(m => agentsMsg(m) && agentOf(m)?.toolOutputs));
		const pending = bridge.next(m => m.type === "toolOutput");
		browser.send(ask);
		const late = await pending;
		assert.ok(late.type === "toolOutput");
		await fx.hub.reloadConfig({ ...config, toolOutputs: true, access: parseAccess({ users: { arnab: { agents: "view" } } }, ["arnab", "johnny"]) });
		bridge.send({ ...response, requestId: late.requestId, output: { text: "too late" } });
		bridge.send({ type: "message", role: "assistant", text: "barrier" });
		await browser.waitFor(m => m.type === "message" && m.message.text === "barrier");
		assert.ok(!JSON.stringify(browser.messages).includes("too late"));
	} finally {
		await fx.cleanup();
	}
});

test("the write chip distinguishes empty files, original input and a receipt from an older bridge", () => {
	const agent = { key: KEY, access: "chat", toolOutputs: "ready" };
	const chip = { id: "example", tool: { state: "ok", name: "write" } };
	function display(output: unknown) {
		let request = {};
		const panel = createToolOutput((r: object) => (request = r), () => {});
		panel.sync(agent, chip);
		panel.receive({ ...request, output });
		return panel.html(chip, (s: string) => s.replaceAll("<", "&lt;"));
	}
	assert.match(display({ written: true, text: "" }), /Written content.*Empty file/);
	assert.match(display({ written: true, text: "<html>" }), /Written content.*&lt;html>/);
	assert.match(display({ text: "receipt" }), /Output.*receipt/);
});

test("a browser keeps only the open result, ignores late replies and escapes diff text", () => {
	const requests: Record<string, string>[] = [];
	const panel = createToolOutput((r: Record<string, string>) => requests.push(r), () => {});
	const agent = { key: KEY, access: "chat", toolOutputs: "ready" };
	const chip = { id: "chip", tool: { state: "ok", name: "edit" } };
	const html = () => panel.html(chip, (text: string) => text.replaceAll("<", "&lt;"));
	panel.sync({ ...agent, access: "view" }, chip);
	panel.sync(agent, { ...chip, tool: { state: "running" } });
	assert.equal(requests.length, 0);
	panel.sync(agent, chip);
	panel.sync(agent, chip);
	assert.equal(requests.length, 1);
	panel.sync(agent, null);
	panel.sync(agent, chip);
	panel.receive({ ...requests[0], output: { text: "stale" } });
	assert.doesNotMatch(html(), /stale/);
	panel.receive({ ...requests[1], output: { text: "- old\n+ <script>", diff: true } });
	assert.match(html(), /removed.*old\S*\n.*added.*&lt;script>/);
	assert.doesNotMatch(html(), /<script>/);
	panel.sync({ ...agent, toolOutputs: "offline" }, chip);
	assert.match(html(), /connected/);
	panel.sync({ ...agent, access: "view" }, chip);
	assert.equal(html(), "");
});
