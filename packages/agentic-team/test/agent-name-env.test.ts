import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import teamExtension from "../src/index.ts";
import { NoticeStore } from "../src/local-notices/store.js";

const SESSION = "agent-name-env";

/** Pi, background jobs and watches all start children from process.env. Check the actual shell values. */
function assertIdentity(name = "<unset>", id = "<unset>") {
	const output = execFileSync("/bin/bash", ["-c", 'printf "%s\\0%s" "${PI_TEAM_AGENT-<unset>}" "${PI_TEAM_AGENT_ID-<unset>}"']);
	assert.deepEqual(output.toString().split("\0"), [name, id]);
}

function createHarness(root: string, entries: unknown[]) {
	const handlers = new Map<string, (event: any, ctx: ExtensionContext) => unknown>();
	const tools = new Map<string, { execute: (id: string, params: any, signal: unknown, update: unknown, ctx: ExtensionContext) => Promise<unknown> }>();
	const ctx = {
		cwd: root,
		hasUI: false,
		ui: { notify() {} },
		sessionManager: { getSessionId: () => SESSION, getBranch: () => entries },
	} as unknown as ExtensionContext;
	const pi = {
		registerMessageRenderer() {},
		registerCommand() {},
		registerTool(tool: any) {
			tools.set(tool.name, tool);
		},
		appendEntry(customType: string, data: unknown) {
			entries.push({ type: "custom", customType, data });
		},
		on(event: string, handler: (event: any, ctx: ExtensionContext) => unknown) {
			handlers.set(event, handler);
		},
		sendMessage() {},
	} as unknown as ExtensionAPI;
	teamExtension(pi);
	return {
		async start(reason: string): Promise<void> {
			await handlers.get("session_start")?.({ reason }, ctx);
		},
		async shutdown(reason: string): Promise<void> {
			await handlers.get("session_shutdown")?.({ reason }, ctx);
		},
		tool: (name: string, params: unknown) => tools.get(name)!.execute("call", params, undefined, undefined, ctx),
	};
}

async function fixture(t: test.TestContext) {
	const root = await mkdtemp(join(tmpdir(), "pi-team-name-env-"));
	const keys = ["PI_TEAM_DIR", "PI_TEAM_AGENT", "PI_TEAM_AGENT_ID"];
	const saved = new Map(keys.map((key) => [key, process.env[key]]));
	process.env.PI_TEAM_DIR = root;
	process.env.PI_TEAM_AGENT = "left over";
	process.env.PI_TEAM_AGENT_ID = "11111111-1111-4111-8111-111111111111";
	const open: Array<ReturnType<typeof createHarness>> = [];
	t.after(async () => {
		for (const harness of open) await harness.shutdown("quit").catch(() => undefined);
		Reflect.deleteProperty(globalThis, Symbol.for("pi-agentic-team.reload-bridge"));
		Reflect.deleteProperty(globalThis, Symbol.for("pi-agentic-team.name-owner"));
		for (const [key, value] of saved) {
			if (value === undefined) delete process.env[key];
			else process.env[key] = value;
		}
		await rm(root, { recursive: true, force: true });
	});

	const entries: unknown[] = [];
	const first = createHarness(root, entries);
	open.push(first);
	await first.start("startup");
	assertIdentity(); // The unregistered session discarded both inherited values.
	const registered = await first.tool("team_register", { duties: "Testing", name: "Build Lead" }) as { details: { agent_id: string } };
	const id = registered.details.agent_id;
	assert.ok(id);
	assertIdentity("Build Lead", id);
	return { root, entries, first, open, id };
}

test("shell commands see the registered name and stable agent UUID through rename, reload and resume", async (t) => {
	const { root, entries, first, open, id } = await fixture(t);
	await first.tool("team_update", { duties: "Other duties only" });
	assertIdentity("Build Lead", id);
	await first.tool("team_update", { name: "  Release Lead  " });
	assertIdentity("Release Lead", id);

	// /reload: gone while the extension is down, back as soon as it restarts, with no re-registration.
	await first.shutdown("reload");
	assertIdentity();
	const reloaded = createHarness(root, entries);
	open.push(reloaded);
	await reloaded.start("reload");
	assertIdentity("Release Lead", id);

	// The first /reload after upgrading hands over what the OLD extension wrote, which has no name.
	await reloaded.shutdown("reload");
	const bridgeKey = Symbol.for("pi-agentic-team.reload-bridge");
	const handoff = { ...(Reflect.get(globalThis, bridgeKey) as Record<string, unknown>) };
	delete handoff.name;
	Reflect.set(globalThis, bridgeKey, handoff);
	const upgraded = createHarness(root, entries);
	open.push(upgraded);
	await upgraded.start("reload");
	assertIdentity("Release Lead", id);

	// Quit and resume the same session later: the saved registration brings the name back.
	await upgraded.shutdown("quit");
	assertIdentity();
	const resumed = createHarness(root, entries);
	open.push(resumed);
	await resumed.start("resume");
	assertIdentity("Release Lead", id);

	// A new session in the same process has no registration and must not inherit the old name.
	await resumed.shutdown("new");
	const fresh = createHarness(root, []);
	open.push(fresh);
	await fresh.start("new");
	assertIdentity();
});

test("starting and stopping an in-process subagent leaves the parent's identity alone", async (t) => {
	const { root, open, id } = await fixture(t);
	const subagent = createHarness(root, []);
	open.push(subagent);
	await subagent.start("startup");
	assertIdentity("Build Lead", id);
	await subagent.shutdown("quit");
	assertIdentity("Build Lead", id);
});

test("deleting the agent's own registration removes both variables", async (t) => {
	const { first, id } = await fixture(t);
	await first.tool("team_delete_member", { agent_id: id, confirm: true });
	assertIdentity();
});

test("a script can notify its launching agent using only the inherited UUID", async (t) => {
	const { root, id } = await fixture(t);
	const cli = fileURLToPath(new URL("../bin/pi-notify.mjs", import.meta.url));
	execFileSync("/bin/bash", ["-c", '"$0" "$1" --to "$PI_TEAM_AGENT_ID" --source build --text "Build completed successfully"', process.execPath, cli]);
	const store = NoticeStore.open(root);
	try {
		assert.deepEqual(store.claim(id)?.notices.map(({ text }) => text), ["Build completed successfully"]);
	} finally {
		store.close();
	}
});
