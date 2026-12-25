import assert from "node:assert/strict";
import test from "node:test";

import { parseAccess } from "../src/access.ts";
import { DEFAULT_SESSION_CONTROLS } from "../src/config.ts";
import type { RegistryAgent } from "../src/hub/registry.ts";
import type { HubToBridge, HubToBrowser } from "../src/protocol.ts";
// @ts-expect-error plain browser module
import { matchCommands } from "../web/command-menu.js";
// @ts-expect-error plain browser module
import { quitText } from "../web/quit-text.js";
import { agentOf, agentsMsg, fixture, KEY, KEY2, login, openBrowser, openBridge } from "./helpers.ts";

type Result = Extract<HubToBrowser, { type: "sessionControlResult" }>;
type Close = Extract<HubToBridge, { type: "sessionClose" }>;
const reply = (requestId: string) => (m: HubToBrowser): m is Result => m.type === "sessionControlResult" && m.requestId === requestId;
const asked = (m: HubToBridge): m is Close => m.type === "sessionClose";
const quittable = (key: string, value: true | undefined) => (m: HubToBrowser): m is Extract<HubToBrowser, { type: "agents" }> => agentsMsg(m) && agentOf(m, key)?.connected === true && agentOf(m, key)?.canQuit === value;
const agent: RegistryAgent = { sessionId: KEY, registryId: "r1", name: "Bot", teams: [], cwd: "/work/ml", status: "active" };
const busy = { busy: true, jobs: 2, subagents: 1, sessionQuit: true };
const access = parseAccess({ users: { arnab: { agents: "chat", ephemeral: "chat" }, johnny: { agents: "view", ephemeral: "view" } } }, ["arnab", "johnny"]);

test("a busy team agent and another session can be quit by those allowed, without a close's checks", async () => {
	const fx = await fixture(undefined, { agents: [agent] }, { access });
	try {
		const chat = await openBrowser(fx, (await login(fx)).cookie!);
		const view = await openBrowser(fx, (await login(fx, "johnny")).cookie!);
		const team = await openBridge(fx, KEY, busy);
		const other = await openBridge(fx, KEY2, busy, { ephemeral: true });
		await chat.waitFor(quittable(KEY, true));
		await chat.waitFor(quittable(KEY2, true));
		await view.waitFor(quittable(KEY, undefined));
		view.send({ type: "quitSession", requestId: "view", agentKey: KEY });
		assert.equal((await view.waitFor(reply("view"))).ok, false);
		for (const [key, bridge, id] of [[KEY, team, "team"], [KEY2, other, "other"]] as const) {
			chat.send({ type: "quitSession", requestId: id, agentKey: key });
			const request = await bridge.waitFor(asked);
			assert.equal(request.quit, true);
			bridge.send({ type: "sessionCloseResult", requestId: request.requestId, ok: true });
			const result = await chat.waitFor(reply(id));
			assert.deepEqual([result.action, result.ok], ["quit", true]);
		}
	} finally {
		await fx.cleanup();
	}
});

test("quit is not offered for an older bridge or with session controls off", async () => {
	const fx = await fixture(undefined, { agents: [agent] }, { access });
	try {
		const chat = await openBrowser(fx, (await login(fx)).cookie!);
		await openBridge(fx, KEY, { busy: false });
		await chat.waitFor(quittable(KEY, undefined));
		chat.send({ type: "quitSession", requestId: "old", agentKey: KEY });
		assert.equal((await chat.waitFor(reply("old"))).ok, false);
	} finally {
		await fx.cleanup();
	}
	const off = await fixture(undefined, { agents: [agent] }, { access, sessionControls: { ...DEFAULT_SESSION_CONTROLS, enabled: false } });
	try {
		const chat = await openBrowser(off, (await login(off)).cookie!);
		await openBridge(off, KEY, busy);
		await openBridge(off, KEY2, busy, { ephemeral: true });
		for (const key of [KEY, KEY2]) {
			await chat.waitFor(quittable(key, undefined));
			chat.send({ type: "quitSession", requestId: `off-${key.slice(0, 4)}`, agentKey: key });
			assert.equal((await chat.waitFor(reply(`off-${key.slice(0, 4)}`))).ok, false);
		}
	} finally {
		await off.cleanup();
	}
});

test("the confirmation says what is lost and whether the session can be started again", () => {
	assert.deepEqual(quitText({ state: "idle", jobs: 0 }, "Bot"), { title: "Quit Bot?", body: "Its Pi session ends. Bring it back with ▶ Start; the conversation is kept.", warnings: [] });
	const text = quitText({ ephemeral: true, state: "busy", jobs: 1, subagents: 2 }, "Scratch");
	assert.match(text.body, /cannot be started again/);
	assert.deepEqual(text.warnings, ["It is working now, and that work will be interrupted.", "1 background job will be stopped.", "2 subagents will be stopped."]);
	assert.match(quitText({ state: "busy", waitingForInput: true }, "Bot").warnings.join(), /waiting for an answer/);
});

test("/quit is listed only where it can be used", () => {
	assert.deepEqual(matchCommands("quit", {}).map((c: { name: string }) => c.name), []);
	assert.deepEqual(matchCommands("quit", { canQuit: true }).map((c: { name: string }) => c.name), ["/quit"]);
});
