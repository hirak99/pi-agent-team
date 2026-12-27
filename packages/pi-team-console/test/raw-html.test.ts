import assert from "node:assert/strict";
import test from "node:test";

// @ts-expect-error plain browser module
import { rawHtml } from "../web/raw-html.js";

test("anything that looks like a tag is shown as typed", () => {
	assert.equal(rawHtml({ text: "<b and b>" }), "&lt;b and b&gt;");
	assert.equal(rawHtml({ text: "<T>" }), "&lt;T&gt;");
	assert.equal(rawHtml({ text: '<img src=x onerror="y">' }), "&lt;img src=x onerror=&quot;y&quot;&gt;");
	assert.equal(rawHtml({ text: "<div>\nx\n</div>\n", block: true }), "<p>&lt;div&gt;<br>x<br>&lt;/div&gt;</p>");
});

test("a few formatting tags without attributes still work", () => {
	assert.equal(rawHtml({ text: "<br/>" }), "<br>");
	assert.equal(rawHtml({ text: "</summary>" }), "</summary>");
	assert.equal(rawHtml({ text: "<kbd>" }), "&lt;kbd&gt;");
	assert.equal(rawHtml({ text: "<details>\n<summary>more</summary>\n", block: true }), "<details>\n<summary>more</summary>\n");
	assert.equal(rawHtml({ text: "<details open>" }), "&lt;details open&gt;");
});
