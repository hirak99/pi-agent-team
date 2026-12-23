import assert from "node:assert/strict";
import test from "node:test";

// @ts-expect-error The browser modules are plain JavaScript without type declarations.
import { needsYou, sidebarSections } from "../web/sidebar-layout.js";
// @ts-expect-error
import { attentionOf } from "../web/view-switcher.js";

test("a terminal prompt needs you unless you can only watch, and waiting on subagents does not", () => {
	assert.equal(needsYou({ waitingForInput: true, access: "chat" }), true);
	assert.equal(needsYou({ waitingForInput: true, access: "view" }), false);
	assert.equal(needsYou({ state: "waiting", subagents: 2, access: "chat" }), false);
	assert.equal(attentionOf([{ waitingForInput: true, access: "chat" }]).count, 1);
});

test("a folded team counts members stuck at a terminal, once each", () => {
	const member = (key: string, extra: object) => ({ key, access: "chat", ...extra });
	const agents = [member("lead", {}), member("a", { waitingForInput: true }), member("b", { waitingForInput: true, asks: 1 })];
	const { groups } = sidebarSections(agents, [{ id: "g", label: "G", leadKey: "lead", memberKeys: ["lead", "a", "b"] }], agents, null);
	assert.equal(groups[0].blocked, 1);
	assert.equal(groups[0].asks, 1);
});
