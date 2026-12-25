import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import test from "node:test";

import { parseAccess } from "../src/access.ts";
import { DEFAULT_SESSION_CONTROLS } from "../src/config.ts";
import { agentProcessRunning } from "../src/hub/agent-process.ts";
import type { RegistryAgent } from "../src/hub/registry.ts";
import type { HubToBrowser } from "../src/protocol.ts";
import { agentOf, agentsMsg, fixture, KEY, KEY2, login, openBrowser, openBridge } from "./helpers.ts";

type Result = Extract<HubToBrowser, { type: "sessionControlResult" }>;
const reply = (requestId: string) => (m: HubToBrowser): m is Result => m.type === "sessionControlResult" && m.requestId === requestId;
const state = (start: string | undefined, key = KEY) => (m: HubToBrowser): m is Extract<HubToBrowser, { type: "agents" }> => agentsMsg(m) && agentOf(m, key)?.start === start;
const agent = (sessionId: string, extra: Partial<RegistryAgent> = {}): RegistryAgent => ({ sessionId, registryId: `r-${sessionId}`, name: sessionId.slice(0, 4), teams: [], cwd: process.cwd(), status: "inactive", ...extra });

test("a process counts as the agent only while it runs in the agent's directory", async () => {
	assert.equal(agentProcessRunning(undefined, process.cwd()), false);
	assert.equal(agentProcessRunning(process.pid, process.cwd()), true);
	assert.equal(agentProcessRunning(process.pid, "/"), false);
	const child = spawn(process.execPath, ["-e", ""]);
	await new Promise((resolve) => child.once("exit", resolve));
	assert.equal(agentProcessRunning(child.pid, process.cwd()), false);
});

test("an offline agent can be started by those who may chat with it", async () => {
	const launches: unknown[] = [];
	const access = parseAccess({ users: { arnab: { agents: "chat" }, johnny: { agents: "view" } } }, ["arnab", "johnny"]);
	const fx = await fixture(undefined, { agents: [agent(KEY)] }, {
		access, sessionLaunch: async ({ key, profile, resume }) => { launches.push({ key, profile, resume }); },
	});
	try {
		const chat = await openBrowser(fx, (await login(fx)).cookie!);
		const view = await openBrowser(fx, (await login(fx, "johnny")).cookie!);
		assert.equal(agentOf(await view.waitFor(agentsMsg))?.start, undefined);
		view.send({ type: "startAgent", requestId: "view", agentKey: KEY });
		assert.equal((await view.waitFor(reply("view"))).ok, false);
		await chat.waitFor(state("ready"));
		chat.send({ type: "startAgent", requestId: "go", agentKey: KEY });
		await chat.waitFor(state("starting"));
		assert.equal((await chat.waitFor(reply("go"))).ok, true);
		assert.deepEqual(launches, [{ key: KEY, profile: { id: "agent", label: "Agent", cwd: process.cwd() }, resume: true }]);
		chat.send({ type: "startAgent", requestId: "again", agentKey: KEY });
		assert.match((await chat.waitFor(reply("again"))).error!, /already starting/);
		assert.equal(launches.length, 1);
		const bridge = await openBridge(fx, KEY);
		await chat.waitFor((m): m is never => agentsMsg(m) && agentOf(m)?.connected === true && agentOf(m)?.start === undefined);
		bridge.ws.close();
		await chat.waitFor(state("ready"));
	} finally {
		await fx.cleanup();
	}
});

test("an agent whose process is still there is not started, and one that exits becomes startable", async () => {
	const child = spawn("sleep", ["30"]);
	const launches: string[] = [];
	const fx = await fixture(undefined, { agents: [agent(KEY, { pid: child.pid!, status: "active" })] }, {
		registryPollMs: 50, sessionLaunch: async ({ key }) => { launches.push(key); },
	});
	try {
		const browser = await openBrowser(fx, (await login(fx)).cookie!);
		await browser.waitFor(state("running"));
		browser.send({ type: "startAgent", requestId: "busy", agentKey: KEY });
		assert.match((await browser.waitFor(reply("busy"))).error!, /still running/);
		assert.deepEqual(launches, []);
		child.kill();
		await browser.waitFor(state("ready"));
	} finally {
		child.kill();
		await fx.cleanup();
	}
});

test("a start that never connects is reported and can be retried; session controls off hides it", async () => {
	const fx = await fixture(undefined, { agents: [agent(KEY), agent(KEY2)] }, { agentStartTimeoutMs: 50, sessionLaunch: async () => {} });
	try {
		const browser = await openBrowser(fx, (await login(fx)).cookie!);
		await browser.waitFor(state("ready"));
		browser.send({ type: "startAgent", requestId: "one", agentKey: KEY });
		await browser.waitFor(state("failed"));
		browser.send({ type: "startAgent", requestId: "two", agentKey: KEY });
		assert.equal((await browser.waitFor(reply("two"))).ok, true);
		browser.send({ type: "startAgent", requestId: "unknown", agentKey: "99999999-1111-7111-8111-111111111111" });
		assert.equal((await browser.waitFor(reply("unknown"))).ok, false);
	} finally {
		await fx.cleanup();
	}
	const off = await fixture(undefined, { agents: [agent(KEY)] }, { sessionControls: { ...DEFAULT_SESSION_CONTROLS, enabled: false } });
	try {
		const browser = await openBrowser(off, (await login(off)).cookie!);
		assert.equal(agentOf(await browser.waitFor(agentsMsg))?.start, undefined);
	} finally {
		await off.cleanup();
	}
});
