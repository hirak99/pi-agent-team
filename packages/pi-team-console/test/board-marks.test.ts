import assert from "node:assert/strict";
import test from "node:test";

// @ts-expect-error The browser modules are plain JavaScript without type declarations.
import { boardAlert, boardMarks } from "../web/board-marks.js";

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

test("chat shortcuts count only open reviews and highlights for the viewer, not bookmarks", () => {
	assert.deepEqual(boardAlert(marks, "flags", "viewer"), { text: "⚑ 1", label: "Show 1 open review" });
	assert.deepEqual(boardAlert(marks, "highlights", "viewer"), { text: "★ 2", label: "Show 2 open highlights" });
	const quiet = marks.filter(m => m.kind === "bookmark" || m.state === "cleared" || m.id.endsWith("-other"));
	for (const tab of ["flags", "highlights"]) assert.equal(boardAlert(quiet, tab, "viewer"), null);
	const many = Array.from({ length: 101 }, (_, i) => mark(String(i), "flag", "set"));
	assert.deepEqual(boardAlert(many, "flags", "viewer"), { text: "⚑ 99+", label: "Show 101 open reviews" });
});

test("a mark the hub did not describe as for someone else counts as yours", () => {
	assert.deepEqual(boardMarks([mark("a", "highlight", "set")], "all", undefined).map((m: { id: string }) => m.id), ["a"]);
});
