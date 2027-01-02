import assert from "node:assert/strict";
import test from "node:test";

// @ts-expect-error The browser modules are plain JavaScript without type declarations.
import { alertChats, boardAlert, boardMarks } from "../web/board-marks.js";

const mark = (id: string, kind: string, state: string, extra: Record<string, unknown> = {}) => ({ id, kind, state, ...extra });
const marks = [
	mark("flag-me", "flag", "set", { forYou: true }),
	mark("flag-other", "flag", "set", { forYou: false }),
	mark("star-all", "highlight", "set", { forYou: true }),
	mark("star-other", "highlight", "set", { forYou: false }),
	mark("star-unaddressed", "highlight", "set"),
	mark("my-bookmark", "bookmark", "set", { owner: "arnab" }),
	mark("their-bookmark", "bookmark", "set", { owner: "johnny" }),
	mark("cleared-me", "flag", "cleared", { forYou: true }),
	mark("cleared-other", "flag", "cleared", { forYou: false }),
	mark("cleared-bookmark-mine", "bookmark", "cleared", { owner: "arnab" }),
	mark("cleared-bookmark-theirs", "bookmark", "cleared", { owner: "johnny" }),
];
const ids = (tab: string) => boardMarks(marks, tab, "arnab").map((m: { id: string }) => m.id);

test("the board lists only what is for you or for everyone, on every tab", () => {
	assert.deepEqual(ids("all"), ["flag-me", "star-all", "star-unaddressed", "my-bookmark"]);
	assert.deepEqual(ids("flags"), ["flag-me"]);
	assert.deepEqual(ids("highlights"), ["star-all", "star-unaddressed"]);
	assert.deepEqual(ids("mine"), ["my-bookmark"]);
	assert.deepEqual(ids("cleared"), ["cleared-me", "cleared-bookmark-mine"]);
});

const agents = [
	{ key: "a", name: "Alpha", flags: 1, highlights: 0 },
	{ key: "b", name: "Bravo", alias: "Lead", flags: 2, highlights: 0 },
	{ key: "c", name: "Charlie", flags: 0, highlights: 3 },
	{ key: "d", name: "Delta", flags: 0, highlights: 0 },
];

test("header shortcuts total every chat, with the open one first and counted from its own marks", () => {
	const flags = alertChats(agents, "flags", "a", undefined);
	assert.deepEqual(flags, [{ key: "a", name: "Alpha", count: 1 }, { key: "b", name: "Lead", count: 2 }]);
	assert.deepEqual(boardAlert(flags, "flags", "a"), { text: "⚑ 3", label: "Show 3 open reviews in 2 chats", elsewhere: true });
	// The open chat's loaded marks win over its summary, even at zero.
	assert.deepEqual(alertChats(agents, "flags", "a", 0).map((chat: { key: string }) => chat.key), ["b"]);
	assert.deepEqual(boardAlert(alertChats(agents, "highlights", "c", 1), "highlights", "c"), { text: "★ 1", label: "Show 1 open highlight", elsewhere: false });
	assert.deepEqual(boardAlert(alertChats(agents, "highlights", "a", 0), "highlights", "a"), { text: "★ 3", label: "Show 3 open highlights in 1 chat", elsewhere: true });
	assert.equal(boardAlert(alertChats([agents[3]], "flags", "d", 0), "flags", "d"), null);
	assert.equal(boardAlert([{ key: "a", count: 101 }], "flags", "a")!.text, "⚑ 99+");
});

test("a mark the hub did not describe as for someone else counts as yours", () => {
	assert.deepEqual(boardMarks([mark("a", "highlight", "set")], "all", undefined).map((m: { id: string }) => m.id), ["a"]);
});
