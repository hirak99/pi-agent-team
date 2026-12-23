import assert from "node:assert/strict";
import test from "node:test";
import { agentOf, agentsMsg, fixture, KEY, login, openBrowser, openBridge } from "./helpers.ts";

// @ts-expect-error The browser modules are plain JavaScript without type declarations.
import { needsCoreNote } from "../web/core-note.js";

const session = (connected: boolean, teamTools?: boolean) => ({ connected, teamTools });

test("the note needs connected sessions that all say they lack the team tools", () => {
	assert.equal(needsCoreNote([]), false);
	assert.equal(needsCoreNote([session(false, false)]), false);
	assert.equal(needsCoreNote([session(true, false), session(false, true)]), true);
	assert.equal(needsCoreNote([session(true, false), session(true, true)]), false);
	// An older bridge does not say, so nothing is claimed about it.
	assert.equal(needsCoreNote([session(true, false), session(true, undefined)]), false);
});

test("the hub passes on what a bridge says about the team tools", async () => {
	const fx = await fixture();
	try {
		const browser = await openBrowser(fx, (await login(fx)).cookie!);
		const bridge = await openBridge(fx, KEY, { busy: false }, { teamTools: false });
		const seen = await browser.waitFor((m) => agentsMsg(m) && agentOf(m, KEY)?.connected === true);
		assert.ok(agentsMsg(seen));
		assert.equal(agentOf(seen, KEY)?.teamTools, false);
		bridge.ws.close();
	} finally {
		await fx.cleanup();
	}
});
