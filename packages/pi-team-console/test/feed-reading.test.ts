import assert from "node:assert/strict";
import test from "node:test";

// @ts-expect-error Plain browser module.
import { captureReading, foldMessages, placeToolPanel, restorePanel } from "../web/feed-reading.js";

test("the full detail follows the last chip of the selected row, even when that row gains or loses chips", () => {
	const chips = [0, 30, 30, 60].map((offsetTop, i) => {
		const classes = new Set(["tool"]);
		return {
			offsetTop, classes, classList: { add: classes.add.bind(classes), remove: classes.delete.bind(classes), contains: classes.has.bind(classes) },
			get nextElementSibling(): unknown { return chips[i + 1] ?? { offsetTop: 90, classList: { contains: () => false } }; },
		};
	});
	const marked = () => chips.find((c) => c.classes.has("row-end"));
	const selected = Object.assign(chips[1]!, { parentElement: { querySelector: marked } });
	const feed = { querySelector: () => selected };
	placeToolPanel(feed);
	assert.equal(marked(), chips[2]);
	chips[3]!.offsetTop = 30;
	placeToolPanel(feed);
	assert.equal(marked(), undefined); // All remaining chips fit, so no break needed.
	chips[2]!.offsetTop = chips[3]!.offsetTop = 60;
	placeToolPanel(feed);
	assert.equal(marked(), selected);
});

function panel(id: string, top: number) {
	return { dataset: { detail: id }, scrollTop: 0, scrollLeft: 0, getBoundingClientRect: () => ({ top, bottom: top + 240 }) };
}

function feed(detail?: ReturnType<typeof panel>, latestTop = 150) {
	return {
		scrollTop: 600,
		getBoundingClientRect: () => ({ top: 100, bottom: 700 }),
		querySelector(selector: string) {
			if (selector === ".tdetail pre") return detail;
			assert.equal(selector, ".body[data-latest]");
			return { dataset: { latest: "reply" }, getBoundingClientRect: () => ({ top: latestTop }) };
		},
	};
}

function bubble(id: string, scrollHeight = 800) {
	const classes = new Set<string>();
	return {
		dataset: { id }, scrollHeight,
		classList: {
			remove: (name: string) => classes.delete(name),
			toggle: (name: string, on: boolean) => on ? classes.add(name) : classes.delete(name),
		},
		collapsed: () => classes.has("collapsed"),
		nextElementSibling: { classList: { contains: (name: string) => name === "more" }, hidden: false, textContent: "" },
	};
}

test("a scrolled chip keeps its place even when a new row of chips pushes the panel down", () => {
	const before = panel("tool", 125);
	before.scrollTop = 315;
	before.scrollLeft = 5;
	const saved = captureReading(feed(before));
	const after = panel("tool", 152);
	assert.equal(restorePanel(feed(after), saved.panel), 627);
	assert.deepEqual([after.scrollTop, after.scrollLeft], [315, 5]);
});

test("a different chip starts at the top, and an offscreen note does not pull the chat to it", () => {
	const before = panel("note", 800);
	before.scrollTop = 90;
	const saved = captureReading(feed(before));
	const other = panel("other", 110);
	assert.equal(restorePanel(feed(other), saved.panel), undefined);
	assert.equal(other.scrollTop, 0);
	assert.equal(restorePanel(feed(), saved.panel), undefined);
	const same = panel("note", 835);
	assert.equal(restorePanel(feed(same), saved.panel), undefined);
	assert.equal(same.scrollTop, 90);
});

test("the reply being read stays open when superseded, through redraws, until Show less", () => {
	const expanded = new Set(["manual"]);
	const reply = bubble("reply"), manual = bubble("manual"), older = bubble("older"), short = bubble("short", 100);
	const next = { querySelectorAll: () => [reply, manual, older, short] };
	foldMessages(next, expanded, captureReading(feed()).latest);
	assert.equal(reply.nextElementSibling.textContent, "Show less ▴");
	foldMessages(next, expanded);
	assert.equal(reply.collapsed(), false);
	assert.equal(manual.collapsed(), false);
	assert.equal(older.collapsed(), true);
	assert.equal(short.nextElementSibling.hidden, true);
	expanded.delete("reply");
	foldMessages(next, expanded);
	assert.equal(reply.collapsed(), true);
});

test("do not fold an answer above the reader, or auto-expand one still below the viewport", () => {
	assert.equal(captureReading(feed(undefined, -900)).latest, "reply");
	assert.equal(captureReading(feed(undefined, 710)).latest, undefined);
});
