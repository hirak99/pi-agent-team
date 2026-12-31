import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
import { copyFile, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createConnection, createServer, type Socket } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import test, { type TestContext } from "node:test";
import type { ExtensionAPI, ExtensionContext, ToolDefinition } from "@earendil-works/pi-coding-agent";
import team from "../../agentic-team/src/index.ts";
import { TeamStore } from "../../agentic-team/src/store.ts";
import { initialize, load } from "../src/config.ts";
import { federation } from "../../agentic-team/src/federation.ts";
import { serve, status } from "../src/gateway.ts";
import { Router } from "../src/router.ts";
import { openLinks } from "../src/links.ts";

function cli(root: string, ...args: string[]) {
	const bin = fileURLToPath(new URL("../bin/pi-team-federation.mjs", import.meta.url));
	return new Promise<{ code: number | string; stdout: string; stderr: string }>(resolve => {
		execFile(process.execPath, [bin, ...args], { env: { PATH: process.env.PATH, HOME: root, PI_TEAM_DIR: root }, timeout: 8000 },
			(error, stdout, stderr) => resolve({ code: error ? error.code ?? -1 : 0, stdout, stderr }));
	});
}

async function until(check: () => boolean, description: string) {
	for (let i = 0; i < 200; i++) {
		if (check()) return;
		await delay(30);
	}
	assert.fail(description);
}

async function port() {
	const server = createServer();
	await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
	const address = server.address();
	assert.ok(address && typeof address !== "string");
	await new Promise<void>(resolve => server.close(() => resolve()));
	return `127.0.0.1:${address.port}`;
}

async function fixture(t: TestContext) {
	const base = await mkdtemp(join(tmpdir(), "fed-"));
	const cleanup: Array<() => unknown> = [];
	const saved = ["PI_TEAM_DIR", "PI_TEAM_CONSOLE", "PI_TEAM_AGENT", "PI_TEAM_AGENT_ID"].map(k => [k, process.env[k]] as const);
	process.env.PI_TEAM_CONSOLE = "off";
	t.after(async () => {
		for (const close of cleanup.reverse()) await close();
		for (const [key, value] of saved) if (value === undefined) delete process.env[key]; else process.env[key] = value;
		await rm(base, { recursive: true, force: true });
	});
	async function host(name: string) {
		const root = join(base, name);
		const dir = join(root, "federation");
		const store = new TeamStore(root);
		const register = (label: string) => store.register({ name: label, duties: "Private role", teams: ["private"], sessionId: randomUUID(),
			cwd: root, pid: process.pid, transport: { type: "none" } });
		const self = await register("Ops/Agent");
		const hidden = await register("Private");
		const tools = new Map<string, ToolDefinition>();
		const handlers = new Map<string, (event: unknown, ctx: ExtensionContext) => Promise<void>>();
		const notices: string[] = [];
		const ctx = { cwd: root, hasUI: false, sessionManager: { getSessionId: () => self.session_id,
			getBranch: () => [{ type: "custom", customType: "pi-agentic-team-registration", data: { agent_id: self.agent_id } }] } } as unknown as ExtensionContext;
		process.env.PI_TEAM_DIR = root;
		team({ registerMessageRenderer() {}, registerCommand() {}, registerTool(tool: ToolDefinition) { tools.set(tool.name, tool); },
			on(event: string, callback: (event: unknown, ctx: ExtensionContext) => Promise<void>) { handlers.set(event, callback); },
			sendMessage(m: { content: string }) { notices.push(m.content); },
		} as unknown as ExtensionAPI);
		await handlers.get("session_start")!({}, ctx);
		cleanup.push(() => handlers.get("session_shutdown")!({ reason: "quit" }, ctx));
		let gateway: Awaited<ReturnType<typeof serve>> | undefined;
		function stop() { gateway?.close(); gateway = undefined; }
		cleanup.push(stop);
		return { name, root, dir, store, id: self.agent_id, hidden: hidden.agent_id, register, notices, stop,
			async start() { gateway = await serve(root, 300, 600); },
			online: () => gateway?.machines().some(m => !("is_self" in m) && m.status === "online") ?? false,
			async call(tool: string, params: object = {}, fail = false) {
				const answer = await tools.get(tool)!.execute("fixture", params, undefined, undefined, ctx as Parameters<ToolDefinition["execute"]>[4]);
				assert.equal(!!(answer as { isError?: boolean }).isError, fail, JSON.stringify(answer.details));
				return answer.details as Record<string, any>;
			},
			async config(data: object) { await writeFile(join(dir, "config.json"), JSON.stringify({ name, ...data })); },
		};
	}
	const a = await host("alpha"), b = await host("beta");
	const listen = await port();
	async function pair() {
		for (const h of [a, b]) initialize(h.root, h.name);
		await copyFile(join(a.dir, "public.crt"), join(b.dir, "peers/alpha.crt"));
		await copyFile(join(b.dir, "public.crt"), join(a.dir, "peers/beta.crt"));
		await a.config({ listen, peers: { beta: { allow: [{ from: [b.id], to: a.id }] } } });
		await b.config({ peers: { alpha: { connect: listen, allow: [b.id] } } });
	}
	async function start() {
		await a.start(); await b.start();
		await until(() => a.online() && b.online(), "mutual TLS connection");
	}
	return { a, b, pair, start, listen };
}

test("single machine needs no configuration; only configured implicit searches give a scope hint", async t => {
	const { a, pair } = await fixture(t);
	assert.deepEqual(await a.call("team_list_machines"), { machines: [{ name: "local", is_self: true, status: "online" }] });
	assert.deepEqual(await a.call("team_search_agents", { pattern: "absent" }), { agents: [], truncated: false });
	await pair();
	for (const tool of ["team_list_agents", "team_search_agents"]) {
		const params = tool === "team_list_agents" ? {} : { pattern: "Ops/Agent" };
		assert.match((await a.call(tool, params)).note, /machine="\*"/);
		const scoped = await a.call(tool, { ...params, machine: "alpha" });
		assert.equal(scoped.note, undefined);
		assert.equal(scoped.agents[0].machine, "alpha");
		const all = await a.call(tool, { ...params, machine: "*" });
		assert.deepEqual(all.unreachable, ["beta"]);
		assert.ok(all.agents.length);
	}
	assert.equal((await a.call("team_send_message", { to: a.hidden, text: "local" })).persisted, true);
	assert.equal((await a.call("team_list_machines")).machines[1].status, "unknown");
});

test("one connection: filtered discovery, reference, receipt, transparent inline reply and retries across restarts", async t => {
	const { a, b, pair, start } = await fixture(t);
	await pair(); await start();
	assert.deepEqual(await status(a.root), [{ name: "alpha", is_self: true, status: "online" }, { name: "beta", status: "online" }]);
	await assert.rejects(serve(a.root), /already running/);
	const found = await a.call("team_search_agents", { pattern: "Ops/Agent", machine: "*" });
	assert.deepEqual(found.agents.map((m: any) => [m.machine, m.agent_id]), [["alpha", a.id], ["beta", b.id]]);
	assert.equal(found.agents[1].is_self, undefined);
	assert.deepEqual((await b.call("team_list_agents", { machine: "alpha" })).agents,
		[{ agent_id: a.id, name: "Ops/Agent", machine: "alpha", live: true, status: "active" }]);
	const send = { machine: "beta", to: b.id, text: "reference body", delivery: "reference" };
	const denied = await a.call("team_send_message", { ...send, to: b.hidden }, true);
	assert.equal(denied.error, "recipient_unavailable");
	assert.deepEqual(await b.store.readInbox(b.hidden), []);
	const sent = await a.call("team_send_message", send);
	assert.equal(sent.persisted, true);
	await until(() => b.notices.length === 1, "reference notification");
	assert.match(b.notices[0]!, /machine: alpha/);
	assert.ok(!b.notices[0]!.includes(send.text));
	const query = { machine: "beta", message_id: sent.message_id };
	assert.equal((await a.call("team_message_status", query)).read, false);
	const received = (await b.call("team_read_messages", { message_id: sent.message_id })).messages[0];
	assert.equal(received.machine, "alpha"); assert.equal(received.from, a.id);
	assert.equal(received.body.trim(), send.text);
	assert.equal((await a.call("team_message_status", query)).read, true);
	const reply = await b.call("team_reply", { reply_to: sent.message_id, text: "response" });
	assert.equal(reply.machine, "alpha"); assert.equal(reply.to, a.id);
	await until(() => a.notices.length === 1, "inline reply");
	assert.match(a.notices[0]!, /machine: beta/); assert.match(a.notices[0]!, /response/);
	assert.equal((await a.store.readInbox(a.id))[0]!.metadata.reply_to, sent.message_id);
	b.stop(); await until(() => !a.online(), "peer goes offline");
	assert.equal((await a.call("team_send_message", send, true)).error, "peer_offline");
	const offline = await a.call("team_message_status", query, true);
	assert.equal(offline.read, null);
	assert.equal(offline.error, "peer_offline");
	assert.deepEqual((await a.call("team_list_agents", { machine: "*" })).unreachable, ["beta"]);
	a.stop(); await start();
	const retry = { ...send, retry_of: sent.message_id };
	assert.equal((await a.call("team_send_message", retry)).message_id, sent.message_id);
	assert.equal((await a.call("team_send_message", { ...retry, text: "changed" }, true)).error, "conflicting_message_id");
	assert.equal((await b.store.readInbox(b.id)).length, 1);
	assert.equal(b.notices.length, 1);
});

test("ACL checks sender, current grants, and local outbound policy; stopped recipients retain mail", async t => {
	const { a, b, pair, start, listen } = await fixture(t);
	await pair();
	const stopped = await b.register("Standby");
	await b.store.deactivate(stopped.agent_id, stopped.instance_id);
	await b.config({ peers: { alpha: { connect: listen, allow: [stopped.agent_id, { to: b.id, from: [a.hidden] }] } } });
	await start();
	const send = { machine: "beta", text: "store", to: stopped.agent_id };
	assert.equal((await a.call("team_send_message", { ...send, to: b.id }, true)).error, "recipient_unavailable");
	assert.deepEqual((await a.call("team_list_agents", { machine: "beta" })).agents, []);
	assert.deepEqual((await a.call("team_search_agents", { machine: "beta", pattern: "Standby" })).agents, []);
	const [inactive] = (await a.call("team_list_agents", { machine: "beta", include_inactive: true })).agents;
	assert.equal(inactive.status, "inactive"); assert.equal(inactive.live, false);
	assert.equal((await a.call("team_send_message", send)).wake_status, "agent_offline");
	assert.equal((await b.store.readInbox(stopped.agent_id)).length, 1);
	a.stop(); b.stop();
	await a.config({ listen, peers: { beta: { allow: [a.id], send: [] } } });
	await start();
	assert.deepEqual((await a.call("team_list_agents", { machine: "beta" })).agents, []);
	assert.equal((await a.call("team_send_message", send, true)).error, "outbound_denied");
});

test("expose connects every listed agent with every listed agent, and nobody else", async t => {
	const { a, b, pair, start, listen } = await fixture(t);
	await pair();
	const second = await a.register("Second");
	await a.config({ listen, peers: { beta: { expose: [a.id, second.agent_id] } } });
	await b.config({ peers: { alpha: { connect: listen, expose: [b.id] } } });
	await start();
	const sent = await a.call("team_send_message", { machine: "beta", to: b.id, text: "hello" });
	assert.equal(sent.persisted, true);
	assert.equal((await b.call("team_reply", { reply_to: sent.message_id, text: "back" })).persisted, true);
	for (const to of [a.id, second.agent_id]) assert.equal((await b.call("team_send_message", { machine: "alpha", to, text: "hi" })).persisted, true);
	assert.deepEqual((await b.call("team_list_agents", { machine: "alpha" })).agents.map((x: any) => x.agent_id).sort(), [a.id, second.agent_id].sort());
	// Unlisted agents are neither reachable nor able to send.
	assert.equal((await a.call("team_send_message", { machine: "beta", to: b.hidden, text: "no" }, true)).error, "recipient_unavailable");
	assert.equal((await b.call("team_send_message", { machine: "alpha", to: a.hidden, text: "no" }, true)).error, "recipient_unavailable");
	assert.deepEqual(await b.store.readInbox(b.hidden), []);
	b.stop(); a.stop();
	await b.config({ peers: { alpha: { connect: listen, expose: [b.hidden] } } });
	await start();
	assert.deepEqual((await b.call("team_list_agents", { machine: "alpha" })).agents, [], "the delisted caller sees nobody");
	assert.equal((await a.call("team_send_message", { machine: "beta", to: b.id, text: "gone" }, true)).error, "recipient_unavailable");
	assert.equal((await b.call("team_send_message", { machine: "alpha", to: a.id, text: "gone" }, true)).error, "outbound_denied");
	a.stop(); b.stop();
	await a.config({ listen, peers: { beta: { expose: [] } } });
	await start();
	assert.deepEqual((await a.call("team_list_agents", { machine: "beta" })).agents, []);
	assert.equal((await a.call("team_send_message", { machine: "beta", to: b.hidden, text: "no" }, true)).error, "outbound_denied");
	for (const bad of [{ expose: [a.id], allow: [] }, { expose: [a.id], send: [] }, { expose: ["Ops"] }, { expose: a.id }]) {
		await a.config({ listen, peers: { beta: bad } });
		assert.throws(() => load(a.root), /expose/);
	}
});

test("uncertain acknowledgement returns a usable ID, concurrent retries do not redeliver", async t => {
	const { a, b, pair, start } = await fixture(t);
	await pair(); await start();
	const original = Router.prototype.receive;
	const slow = t.mock.method(Router.prototype, "receive", async function(this: Router, ...args: Parameters<typeof original>) {
		const result = await original.apply(this, args);
		await delay(900);
		return result;
	});
	const request = { machine: "alpha", to: a.id, text: "only once" };
	const result = await b.call("team_send_message", request, true);
	assert.equal(result.persisted, null); assert.equal(result.error, "delivery_unknown");
	slow.mock.restore();
	assert.equal((await b.call("team_message_status", { machine: "alpha", message_id: result.message_id })).read, false);
	await Promise.all([1, 2, 3].map(() => b.call("team_send_message", { ...request, retry_of: result.message_id })));
	assert.equal((await a.store.readInbox(a.id)).length, 1);
	assert.equal(a.notices.length, 1);
});

test("status is sender-only, replies recheck grants, corrupt receipts are unknown, and no relay is possible", async t => {
	const { a, b, pair, start, listen } = await fixture(t);
	await pair(); await start();
	const send = { machine: "beta", to: b.id, text: "ask" };
	await assert.rejects(a.call("team_send_message", { ...send, machine: "*" }), /Unknown machine/);
	await assert.rejects(a.call("team_send_message", { ...send, machine: "third" }), /Unknown machine/);
	const result = await a.call("team_send_message", send);
	const id = result.message_id;
	const other = await a.store.getAgent(a.hidden);
	const client = federation(a.root, () => ({ from: other.agent_id, instance: other.instance_id }));
	assert.equal((await client.status("beta", id)).read, null);
	assert.equal((await client.send({ ...send, retry_of: id })).error, "conflicting_message_id");
	const stale = federation(a.root, () => ({ from: a.id, instance: randomUUID() }));
	assert.equal((await stale.send(send)).error, "registration_unavailable");
	a.stop(); b.stop();
	await a.config({ listen, peers: { beta: { allow: [] } } });
	await start();
	const denied = await b.call("team_reply", { reply_to: id, text: "reply" }, true);
	assert.equal(denied.error, "recipient_unavailable");
	assert.deepEqual(await a.store.readInbox(a.id), []);
	const [message] = await b.store.readInbox(b.id);
	await writeFile(message!.path + ".read.json", "{}");
	const status = await a.call("team_message_status", { machine: "beta", message_id: id }, true);
	assert.equal(status.read, null);
	assert.equal(status.error, "receipt_unavailable");
	a.stop(); b.stop();
	await b.config({ peers: { alpha: { connect: listen, allow: [] } } });
	await start();
	const revoked = await a.call("team_message_status", { machine: "beta", message_id: id }, true);
	assert.equal(revoked.error, "recipient_unavailable"); assert.equal(revoked.read, null);
	assert.equal((await a.call("team_send_message", { ...send, retry_of: id }, true)).persisted, null);
});

test("local UUIDs cannot be remote senders even if inactive, damaged or archived", async t => {
	const { a, b, pair } = await fixture(t);
	await pair();
	const config = load(b.root), peer = config.peers.get("alpha")!;
	const router = new Router(config);
	t.after(() => router.close());
	const bad = randomUUID();
	await writeFile(join(b.root, "agents", `${bad}.json`), "");
	const request = { op: "send", to: b.id, name: "Example", text: "body", delivery: "inline", reply: null, id: randomUUID() };
	async function rejected(from: string) {
		assert.deepEqual(await router.receive(peer, { ...request, from }), { error: "recipient_unavailable" });
		assert.deepEqual(await router.receive(peer, { op: "list", from }), { agents: [] });
	}
	await rejected(b.id);
	await rejected(bad);
	const row = await b.store.getAgent(b.hidden);
	await b.store.deactivate(b.hidden, row.instance_id);
	await rejected(b.hidden);
	await b.store.deleteAgent(b.hidden);
	assert.equal((await b.store.getArchivedAgent(b.hidden)).status, "deleted");
	await rejected(b.hidden);
	assert.deepEqual(await b.store.readInbox(b.id), []);
	// Collision rejections did not even reserve the ID.
	assert.equal((await router.receive(peer, { ...request, from: a.id })).stored, true);
});

test("distinguish unreserved IDs, definite refusals, and unknown delivery without forwarding peer diagnostics", async t => {
	const { a, b, pair, start } = await fixture(t);
	await pair();
	const send = { machine: "beta", to: b.id, text: "test" };
	const down = await a.call("team_send_message", send, true);
	assert.equal(down.persisted, false); assert.equal(down.error, "gateway_unavailable");
	assert.ok(!("message_id" in down));
	const id = randomUUID();
	assert.equal((await a.call("team_message_status", { machine: "beta", message_id: id }, true)).error, "gateway_unavailable");
	await start();
	const unsafe = await a.register("Ops\u202eExample");
	const client = federation(a.root, () => ({ from: unsafe.agent_id, instance: unsafe.instance_id }));
	assert.equal((await client.send(send)).error, "invalid_sender_name");
	const unknown = await a.call("team_send_message", { ...send, retry_of: id }, true);
	assert.equal(unknown.error, "unknown_retry_id"); assert.equal(unknown.persisted, null);
	let error = "invalid_request";
	t.mock.method(Router.prototype, "receive", async () => ({ error }));
	const refused = await a.call("team_send_message", send, true);
	assert.equal(refused.error, "invalid_request"); assert.equal(refused.persisted, false);
	error = "untrusted remote diagnostic";
	const uncertain = await a.call("team_send_message", send, true);
	assert.equal(uncertain.error, "delivery_unknown"); assert.equal(uncertain.persisted, null);
	assert.ok(!JSON.stringify(uncertain).includes(error));
	assert.deepEqual(await b.store.readInbox(b.id), []);
});

test("validation explains redundant dialers and missing pins; a disabled peer cannot interrupt a healthy pair", async t => {
	const { a, b, pair, start, listen } = await fixture(t);
	await pair();
	await a.config({ listen, peers: { beta: { connect: await port() } } });
	assert.throws(() => load(a.root), /connect on only one side|own listener/);
	assert.match((await cli(b.root, "validate")).stdout, /alpha: certificate expires/);
	await a.config({ listen, peers: { beta: {}, third: {} } });
	const invalid = await cli(a.root, "validate");
	assert.equal(invalid.code, 2); assert.match(invalid.stderr, /third: .*peers\/third\.crt/);
	assert.ok(!invalid.stderr.includes(a.root));
	await start();
	assert.equal((await cli(a.root, "check", "third")).code, 2);
	assert.equal((await cli(a.root, "check", "beta")).code, 0);
	assert.deepEqual((await a.call("team_list_agents", { machine: "*" })).unreachable, ["third"]);
	assert.equal((await a.call("team_send_message", { machine: "third", to: b.id, text: "test" }, true)).error, "peer_disabled");
});

test("validation flags certificate expiry without displaying certificate data", async t => {
	const { a, pair } = await fixture(t);
	await pair();
	const { expires } = load(a.root);
	t.mock.method(Date, "now", () => expires);
	assert.throws(() => load(a.root), { message: "alpha: public.crt has expired" });
});

test("a second connection cannot replace a paired gateway; expiry disables the existing link", async t => {
	const { a, b, pair } = await fixture(t);
	await pair(); await a.start();
	const config = load(b.root);
	const link = await openLinks(config, async () => ({}), 200);
	t.after(() => link.close());
	await until(() => a.online(), "original connection");
	const duplicate = await openLinks(load(b.root), async () => ({}));
	try {
		await until(() => duplicate.machines().some(m => "last_error" in m && m.last_error === "duplicate connection"), "duplicate refused");
		assert.equal(link.machines()[1]!.status, "online");
	} finally { duplicate.close(); }
	const peer = config.peers.get("alpha")!;
	// Fill the request window before yielding to I/O. A busy link must refuse
	// locally without dropping the connection or retrying any request.
	const requests = Array.from({ length: 32 }, () => link.request(peer, { op: "list", from: b.id }));
	assert.deepEqual(await link.request(peer, { op: "list", from: b.id }), { error: "busy" });
	assert.ok((await Promise.all(requests)).every(answer => Array.isArray(answer.agents)));
	peer.expires = Date.now() - 1;
	assert.deepEqual(await link.request(peer, { op: "list" }), { error: "peer_disabled" });
	await until(() => !a.online(), "expired connection closed");
	assert.equal(link.machines()[1]!.status, "unknown");
});

test("monitor CLI distinguishes local failure, disconnected and online; a silent link times out and reconnects", async t => {
	const { a, b, pair, listen } = await fixture(t);
	await pair();
	let pass = true;
	const sockets = new Set<Socket>();
	const proxy = createServer(client => {
		const upstream = createConnection(Number(listen.split(":")[1]), "127.0.0.1");
		for (const [source, target] of [[client, upstream], [upstream, client]] as const) {
			sockets.add(source);
			source.on("error", () => source.destroy());
			source.on("close", () => { sockets.delete(source); target.destroy(); });
			source.on("data", data => { if (pass) target.write(data); });
		}
	});
	await new Promise<void>(resolve => proxy.listen(0, "127.0.0.1", resolve));
	t.after(() => { proxy.close(); for (const socket of sockets) socket.destroy(); });
	const address = proxy.address(); assert.ok(address && typeof address !== "string");
	await b.config({ peers: { alpha: { connect: `127.0.0.1:${address.port}` } } });
	assert.equal((await cli(a.root, "check", "beta")).code, 2);
	await a.start();
	assert.equal((await cli(a.root, "check", "beta")).code, 1);
	await b.start();
	await until(() => a.online() && b.online(), "online through proxy");
	assert.equal((await cli(b.root, "check", "alpha")).code, 0);
	pass = false;
	await until(() => !a.online() && !b.online(), "heartbeat timeout");
	const lost = await cli(b.root, "check", "alpha");
	assert.equal(lost.code, 1); assert.match(lost.stdout, /heartbeat timeout|connection closed/);
	pass = true;
	await until(() => a.online() && b.online(), "online after reconnection");
	assert.equal((await status(b.root))[1]!.last_error, undefined);
	assert.equal((await cli(b.root, "check", "alpha")).code, 0);
});

test("a different certificate with the same name is not the paired machine", async t => {
	const { a, b, pair, listen } = await fixture(t);
	await pair();
	const other = join(a.root, "other"); initialize(other, "beta");
	await copyFile(join(other, "federation/public.crt"), join(a.dir, "peers/beta.crt"));
	await a.start(); await b.start(); await delay(500);
	assert.ok(!a.online() && !b.online());
	assert.match((await status(b.root))[1]!.last_error!, /handshake|certificate/);
	assert.throws(() => initialize(a.root, "alpha"));
	const config = JSON.parse(await readFile(join(a.dir, "config.json"), "utf8"));
	await a.config({ ...config, listen: "0.0.0.0:9999" });
	assert.throws(() => load(a.root), /127.0.0.1/);
	await a.config({ listen, peers: { beta: { allow: [{ to: a.id, from: [] }] } } });
	assert.throws(() => load(a.root), /UUID/);
});
