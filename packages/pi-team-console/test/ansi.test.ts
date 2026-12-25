import assert from "node:assert/strict";
import test from "node:test";

// @ts-expect-error plain browser module
import { ansiRuns, runCss } from "../web/ansi.js";

const styled = (text: string) => ansiRuns(text).map((run: { text: string; style: object }) => [run.text, run.style]);

test("colors and attributes become styled runs", () => {
	assert.deepEqual(styled("a\x1b[1;31mb\x1b[22mc\x1b[39md"), [["a", {}], ["b", { bold: true, fg: "#cc6666" }], ["c", { fg: "#cc6666" }], ["d", {}]]);
	assert.deepEqual(styled("\x1b[38;5;23;48;5;254mx\x1b[0;92;103my\x1b[my"), [["x", { fg: "#005f5f", bg: "#e4e4e4" }], ["y", { fg: "#b9ca4a", bg: "#e7c547" }], ["y", {}]]);
	assert.deepEqual(styled("\x1b[48;2;1;2;3m  \nnext"), [["  \nnext", { bg: "#010203" }]]);
});

test("every other sequence is dropped, leaving only the screen's text", () => {
	const text = "\x1b]8;;https://example.com\x1b\\link\x1b]8;;\x07\x1b[2J\x1b[?25l\x0e q\x0f\x1b(B<b>";
	assert.equal(ansiRuns(text).map((run: { text: string }) => run.text).join(""), "link q<b>");
});

test("inverse and dim use the terminal box's colors", () => {
	assert.deepEqual(runCss({ inverse: true }), { color: "var(--code)", background: "var(--text)" });
	assert.deepEqual(runCss({ dim: true, underline: true, strike: true }), { color: "color-mix(in srgb, var(--text) 60%, transparent)", textDecoration: "underline line-through" });
});
