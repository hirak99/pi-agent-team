import assert from "node:assert/strict";
import { afterEach, test } from "node:test";

import { ASK_SLOT_KEY, announceTerminalPrompt, askPerson, askSlot, useTerminal, type AskRequest, type AskTerminal, type OpenAsk } from "../src/ask/ask.ts";

const request = (detail: string): AskRequest => ({
	title: "Allow this command?", detail, source: "test",
	choices: [{ id: "approve", label: "Approve once", style: "approve" }, { id: "deny", label: "Deny", style: "deny", reason: "Why" }],
});
const tick = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 5));
const head = (): OpenAsk => [...askSlot().asks.values()][0]!;
const console_ = (choice: string) => ({ choice, by: { name: "Arnab", via: "console" as const } });

/** Prompts stay open until the test answers them or their signal dismisses them. */
function terminal() {
	const open: Array<{ title: string; answer: (value: string | undefined) => void }> = [];
	const prompt = (title: string, signal?: AbortSignal): Promise<string | undefined> =>
		new Promise((resolve) => {
			const entry = { title, answer: (value: string | undefined) => { open.splice(open.indexOf(entry), 1); resolve(value); } };
			open.push(entry);
			signal?.addEventListener("abort", () => entry.answer(undefined));
		});
	const ui: AskTerminal = { select: (title, _options, options) => prompt(title, options?.signal), input: (title, _hint, options) => prompt(title, options?.signal) };
	return { ui, open };
}

afterEach(() => {
	assert.equal(askSlot().asks.size, 0, "no question left open");
	Reflect.deleteProperty(globalThis, ASK_SLOT_KEY);
});

test("nobody can answer: returns at once", async () => {
	assert.equal(await askPerson(request("a")), undefined);
});

test("the first answer wins, and closes the question in the terminal", async () => {
	const { ui, open } = terminal();
	useTerminal(ui);
	const answer = askPerson(request("a"));
	await tick();
	assert.match(open[0]!.title, /Allow this command\?\n\na/);
	const ask = head();
	assert.equal(ask.answer(console_("nonsense")), false);
	assert.equal(ask.answer(console_("approve")), true);
	assert.equal(ask.answer(console_("deny")), false, "a second answer changes nothing");
	assert.deepEqual(await answer, console_("approve"));
	assert.equal(open.length, 0);
});

test("the terminal can answer, with a reason; Esc denies and never approves", async () => {
	const { ui, open } = terminal();
	useTerminal(ui);
	let answer = askPerson(request("a"));
	await tick();
	open[0]!.answer("Deny");
	await tick();
	open[0]!.answer(" not now ");
	assert.deepEqual(await answer, { choice: "deny", reason: "not now", by: { name: "", via: "terminal" } });
	answer = askPerson(request("b"));
	await tick();
	open[0]!.answer(undefined);
	assert.equal((await answer)?.choice, "deny");
});

test("the terminal shows one question at a time; the Console can answer any of them", async () => {
	const { ui, open } = terminal();
	useTerminal(ui);
	const answers = ["a", "b", "c"].map((detail) => askPerson(request(detail)));
	await tick();
	assert.deepEqual(open.map((entry) => entry.title.at(-1)), ["a"]);
	[...askSlot().asks.values()][1]!.answer(console_("deny"));
	head().answer(console_("approve"));
	await tick();
	assert.deepEqual(open.map((entry) => entry.title.at(-1)), ["c"]);
	head().answer(console_("approve"));
	assert.deepEqual((await Promise.all(answers)).map((answer) => answer?.choice), ["approve", "deny", "approve"]);
});

test("steps aside while another prompt has the terminal, then comes back", async () => {
	const { ui, open } = terminal();
	useTerminal(ui);
	const answer = askPerson(request("a"));
	await tick();
	const close = announceTerminalPrompt({ title: "Theirs", source: "other" });
	await tick();
	assert.equal(open.length, 0);
	assert.equal([...askSlot().asks.values()].find((ask) => ask.terminalOnly)!.answer(console_("approve")), false);
	close();
	await tick();
	assert.equal(open.length, 1);
	open[0]!.answer("Approve once");
	assert.equal((await answer)?.choice, "approve");
});

test("cancelling closes the question everywhere", async () => {
	const { ui, open } = terminal();
	useTerminal(ui);
	const stop = new AbortController();
	const answer = askPerson(request("a"), { signal: stop.signal });
	await tick();
	stop.abort();
	assert.equal(await answer, undefined);
	assert.equal(open.length, 0);
	assert.equal(await askPerson(request("b"), { signal: stop.signal }), undefined);
});

test("closes by itself when the time runs out, also in the terminal, and not after an answer", async () => {
	const { ui, open } = terminal();
	useTerminal(ui);
	const events: string[] = [];
	askSlot().listeners.add((event) => { if (event.type === "closed") events.push(event.outcome ?? event.answer!.choice); });
	let expired = 0;
	const options = { timeoutMs: 40, onTimeout: () => void expired++ };
	const late = askPerson(request("a"), options);
	await tick();
	const ask = head();
	assert.ok(ask.expiresAt! > ask.openedAt);
	assert.match(open[0]!.title, /Denied automatically if nobody answers in/);
	assert.equal(await late, undefined);
	assert.equal(open.length, 0);
	assert.equal(ask.answer(console_("approve")), false, "too late to approve");
	const answered = askPerson(request("b"), options);
	head().answer(console_("approve"));
	assert.equal((await answered)?.choice, "approve");
	await new Promise((resolve) => setTimeout(resolve, 60));
	assert.equal(expired, 1);
	assert.deepEqual(events, ["denied automatically, because nobody answered in less than a minute", "approve"]);
	const list = askPerson({ title: "Where?", source: "test", choices: [{ id: "a", label: "A" }] }, { timeoutMs: 10 });
	await list;
	assert.match(events.at(-1)!, /^closed automatically/);
});

test("a listener that throws does not affect the question; the first session keeps the terminal", async () => {
	askSlot().listeners.add(() => { throw new Error("broken"); });
	const first = terminal(), second = terminal();
	const release = useTerminal(first.ui);
	useTerminal(second.ui)();
	const answer = askPerson(request("a"));
	await tick();
	assert.equal(first.open.length, 1);
	head().answer(console_("approve"));
	assert.equal((await answer)?.choice, "approve");
	release();
	assert.equal(askSlot().terminal, undefined);
});
