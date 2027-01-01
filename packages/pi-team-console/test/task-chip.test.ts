import assert from "node:assert/strict";
import test from "node:test";
import { taskChip, taskLabel } from "../src/task-chip.ts";
import { lookupToolOutput } from "../src/tool-output.ts";
import { fixture, KEY, login, openBridge, openBrowser } from "./helpers.ts";

function call(name: string, args: object) {
	return { type: "message", message: { role: "assistant", content: [{ type: "toolCall", id: "t", name, arguments: args }] } };
}
function result(toolName: string, details: object, text: string, isError = false) {
	return { type: "message", message: { role: "toolResult", toolCallId: "t", toolName, isError, details, content: [{ type: "text", text }] } };
}

test("only small, relevant fields go into task labels", () => {
	const snapshot = { id: 12, taskSnapshot: { status: "completed", subject: "Test\nrelease", description: "private brief" } };
	const compact = taskChip("TaskUpdate", snapshot)!;
	assert.deepEqual(compact, { id: 12, subject: "Test\nrelease", status: "completed" });
	assert.equal(taskLabel("TaskUpdate", compact), "📋 Completed #12 · Test release");
	assert.equal(taskLabel("TaskCreate", compact), "📋 Created #12 · Test release");
	assert.equal(taskLabel("TaskUpdate", { id: 12, status: "in_progress" }), "📋 Updated #12 · In progress");
	assert.equal(taskLabel("TaskGet", compact), "📋 Viewed #12");
	assert.deepEqual(taskChip("TaskGet", { ...snapshot, subject: "another agent" }), { id: 12 });
	assert.deepEqual(taskChip("TaskList", { tasks: [snapshot] }), { count: 1 });
	assert.equal(taskLabel("TaskList", { count: 1 }), "📋 Listed 1 task");
	assert.equal(taskLabel("bash", compact), undefined);
	assert.equal(taskLabel("TaskUpdate", { id: -1 }), undefined);
});

test("a chip shows only the reminder its call set", () => {
	const label = (name: string, snapshot: Record<string, unknown>) =>
		taskLabel(name, taskChip(name, { id: 3, taskSnapshot: { subject: "Check", status: "pending", ...snapshot } })!);
	assert.equal(label("TaskCreate", { timer: "2h" }), "📋 Created #3 · ⏰ 2h · Check");
	assert.equal(label("TaskCreate", { timer: null }), "📋 Created #3 · Check");
	assert.equal(label("TaskUpdate", {}), "📋 Updated #3 · Check");
	assert.equal(label("TaskUpdate", { timer: "1d", previousTimer: "2h" }), "📋 Updated #3 · ⏰ 2h → 1d · Check");
	assert.equal(label("TaskUpdate", { timer: null, previousTimer: "2h" }), "📋 Updated #3 · ⏰ 2h → off · Check");
	assert.equal(label("TaskUpdate", { timer: "2h" }), "📋 Updated #3 · ⏰ 2h · Check");
	assert.equal(label("TaskUpdate", { timer: "<b>" }), "📋 Updated #3 · Check");
});

test("old calls show only original inputs, not invented statuses; long descriptions and results are bounded and scrubbed", () => {
	const name = "TaskCreate";
	const args = { subject: "Ship tests", description: "line one\nAPI_KEY=maskme\n" + "x".repeat(60000), blockedBy: [2, "T#3"] };
	const output = lookupToolOutput([call(name, args), result(name, { id: 4 }, "Created T#4.")], "t", name, true)!;
	assert.ok(output.task && output.truncated);
	assert.equal(Buffer.byteLength(output.text), 51200);
	assert.match(output.text, /Blocked by: #2, #3\n\nDescription\nline one\nAPI_KEY=\*\*\*/);
	const update = call("TaskUpdate", { taskId: "T#4", description: "rewrite", result: "all done", status: "completed" });
	const receipt = result("TaskUpdate", { id: 4 }, "Updated T#4.");
	const old = lookupToolOutput([update, receipt], "t", "TaskUpdate", true)!;
	assert.match(old.text, /Status: Completed\n\nDescription\nrewrite\n\nResult\nall done/);
	assert.doesNotMatch(old.text, /→/);
	for (const entries of [[receipt], [receipt, update], [update, update, receipt], [call("TaskUpdate", { taskId: 5 }), receipt]]) {
		assert.deepEqual(lookupToolOutput(entries, "t", "TaskUpdate", true), { text: "Updated T#4." });
	}
	assert.deepEqual(lookupToolOutput([update, receipt], "t", "TaskUpdate"), { text: "Updated T#4." });
	assert.deepEqual(lookupToolOutput([update, result("TaskUpdate", { id: 4 }, "Denied", true)], "t", "TaskUpdate", true), { text: "Denied" });
});

test("Get and List retain the returned history, dependencies and paging, never data from hidden metadata", () => {
	const task = { id: "T#42", subject: "Test", status: "pending", assignee: { name: "Reviewer" }, description: "Check it", blockedBy: ["T#2"], history: [{ kind: "created" }] };
	const output = lookupToolOutput([result("TaskGet", { id: 42, description: "unreturned" }, JSON.stringify(task))], "t", "TaskGet")!;
	assert.ok(output.task);
	assert.match(output.text, /Assignee: Reviewer\nBlocked by: #2/);
	assert.match(output.text, /Description\nCheck it\n\nHistory\n.*created/);
	assert.doesNotMatch(output.text, /unreturned/);
	const list = result("TaskList", { tasks: [{ id: 42 }] }, 'T#42 in_progress [Owner]: Testing (blocked by T#2)\nNext cursor: "abc"');
	assert.deepEqual(lookupToolOutput([list], "t", "TaskList"), { task: true, text: '#42 · In progress [Owner]: Testing (blocked by T#2)\nNext cursor: "abc"' });
	assert.deepEqual(lookupToolOutput([result("TaskGet", { id: 42 }, "Legacy result")], "t", "TaskGet"), { text: "Legacy result" });
});

test("disabled arguments never request a mutation snapshot or save a richer completion label", async () => {
	const fx = await fixture(undefined, undefined, { toolDetails: false, toolOutputs: true });
	try {
		const bridge = await openBridge(fx, KEY, {}, { toolOutputs: true });
		const browser = await openBrowser(fx, (await login(fx)).cookie!);
		browser.send({ type: "open", agentKey: KEY });
		await browser.waitFor(m => m.type === "history");
		bridge.send({ type: "tool", label: "📋 Update task", toolName: "TaskUpdate", toolCallId: "a", detail: "taskId: 2" });
		bridge.send({ type: "toolEnd", toolCallId: "a", task: { id: 2, subject: "not recorded" } });
		const done = await browser.waitFor(m => m.type === "toolUpdate");
		assert.ok(done.type === "toolUpdate" && !done.tool.label && !done.tool.detail);
		browser.send({ type: "toolOutput", requestId: "q", agentKey: KEY, messageId: done.messageId });
		const req = await bridge.waitFor(m => m.type === "toolOutput");
		assert.ok(req.type === "toolOutput" && !req.taskInputs);
		bridge.send({ type: "toolOutputResult", requestId: req.requestId, output: { text: "not allowed", task: true } });
		const reply = await browser.waitFor(m => m.type === "toolOutputResult");
		assert.ok(reply.type === "toolOutputResult" && !reply.output);
		assert.ok(!JSON.stringify(await fx.hub.store.tail(KEY)).includes("not recorded"));
	} finally { await fx.cleanup(); }
});
