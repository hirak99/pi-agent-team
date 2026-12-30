import { createHash } from "node:crypto";
import { chmodSync } from "node:fs";
import { lstat } from "node:fs/promises";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { MessageStore, readJson } from "pi-durable-inbox";
import { allowed, check, record, uuid, type Config, type Peer } from "./config.ts";
import { unknownDelivery, type Links } from "./links.ts";

type Data = Record<string, unknown>;
interface Envelope { text: string; delivery: "inline" | "reference"; reply: string | null }
function validMessage(data: Data): data is Data & Envelope {
	const { text, delivery, reply } = data;
	return typeof text === "string" && !!text.trim() && text.length <= 100_000 && !text.includes("\0") && text.isWellFormed() &&
		(delivery === "reference" || delivery === "inline") && (reply === null || uuid(reply));
}
const denied = { error: "recipient_unavailable" };
const conflict = { error: "conflicting_message_id" };
const invalid = { error: "invalid_request" };
const outboundDenied = { error: "outbound_denied" };
// Peer responses are untrusted. Forward only the reasons defined by the protocol.
function refusal(answer: Data, operation: "send" | "status") {
	const known = ["recipient_unavailable", "peer_offline", "peer_disabled", "busy", "invalid_request",
		operation === "send" ? "conflicting_message_id" : "receipt_unavailable"];
	if (typeof answer.error === "string" && known.includes(answer.error)) return { error: answer.error };
	return operation === "send" ? unknownDelivery : { error: "status_unknown" };
}
const safeName = (n: unknown): n is string => typeof n === "string" && !!n.trim() && n.length <= 80 &&
	!/[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/u.test(n);
const instant = (v: unknown): v is string => typeof v === "string" && Number.isFinite(Date.parse(v)) && new Date(v).toISOString() === v;

interface Route {
	id: string; direction: "in" | "out"; peer: string; sender: string; recipient: string;
	digest: string; created: string; name: string;
}

/** Durable identity and routing only. No message bodies, wake queues or receipt copies. */
export class Router {
	private config: Config;
	private inbox: MessageStore;
	private db: DatabaseSync;

	constructor(config: Config) {
		this.config = config;
		this.inbox = new MessageStore(config.root);
		check(typeof this.inbox.receiveDirect === "function", "Upgrade pi-durable-inbox before starting federation");
		const path = join(config.dir, "routes.db");
		this.db = new DatabaseSync(path);
		chmodSync(path, 0o600);
		this.db.exec(`PRAGMA synchronous=FULL; PRAGMA busy_timeout=1500;
			CREATE TABLE IF NOT EXISTS routes(
				id TEXT PRIMARY KEY, direction TEXT NOT NULL, peer TEXT NOT NULL, sender TEXT NOT NULL,
				recipient TEXT NOT NULL, digest TEXT NOT NULL, created TEXT NOT NULL, name TEXT NOT NULL
			) STRICT;`);
	}

	close() { this.db.close(); }

	private route(id: string) {
		return this.db.prepare("SELECT * FROM routes WHERE id=?").get(id) as unknown as Route | undefined;
	}

	private reserve(direction: Route["direction"], peer: Peer, sender: string, recipient: string, name: string,
		id: string, { text, delivery, reply }: Envelope, retry: boolean) {
		const digest = createHash("sha256").update(JSON.stringify([text, delivery, reply])).digest("hex");
		if (!retry) this.db.prepare("INSERT INTO routes VALUES(?,?,?,?,?,?,?,?) ON CONFLICT(id) DO NOTHING")
			.run(id, direction, peer.id, sender, recipient, digest, new Date().toISOString(), name);
		const saved = this.route(id);
		if (saved?.direction === direction && saved.peer === peer.id && saved.sender === sender &&
			saved.recipient === recipient && saved.digest === digest) return saved;
		return undefined;
	}

	// A legacy reader may resolve `from` against its own registry. A UUID
	// reserved here can never be a remote sender, even after archival. Check
	// active first (archival writes the archive before removing the active file).
	private async localIdentity(id: string) {
		for (const directory of ["agents", "agents/archived"]) {
			try { await lstat(join(this.config.root, directory, `${id}.json`)); return true; }
			catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") return true; }
		}
		return false;
	}

	/** Read only granted registrations. Never return the full record to a peer. */
	private async agent(id: string) {
		if (!uuid(id)) return;
		const row = await readJson<Data>(join(this.config.root, "agents", `${id}.json`)).catch(() => undefined);
		if (!row || row.agent_id !== id || !uuid(row.instance_id) || typeof row.name !== "string" ||
			(row.status !== "active" && row.status !== "inactive")) return;
		let live = false;
		if (row.status === "active" && typeof row.pid === "number" && Number.isSafeInteger(row.pid) && row.pid > 0) {
			try { process.kill(row.pid, 0); live = true; } catch { /* Not demonstrably running. */ }
		}
		return { agent_id: id, name: row.name, status: row.status, live, instance: row.instance_id };
	}

	/** Network input can only list allowed recipients, deliver to this machine, or query a sent message. */
	async receive(peer: Peer, req: Data): Promise<Data> {
		const { op, from, to, id, name } = req;
		if (!uuid(from)) return invalid;
		if (await this.localIdentity(from)) return op === "list" ? { agents: [] } : denied;
		if (op === "list") {
			const ids = new Set(peer.allow.map(r => r.to).filter(target => allowed(peer.allow, from, target)));
			const agents = [];
			for (const target of ids) {
				const agent = await this.agent(target);
				if (agent && safeName(agent.name)) agents.push({ agent_id: target, name: agent.name, live: agent.live, status: agent.status });
			}
			return { agents };
		}
		if (!uuid(to) || !uuid(id) || !allowed(peer.allow, from, to)) return denied;
		const recipient = await this.agent(to);
		if (!recipient) return denied;
		if (op === "status") {
			const route = this.route(id);
			if (route?.direction !== "in" || route.peer !== peer.id || route.sender !== from || route.recipient !== to) return denied;
			const [msg] = await this.inbox.readInbox(to, { messageId: id }).catch(() => []);
			if (!msg) return { error: "receipt_unavailable" };
			if (msg.metadata.origin?.peer !== peer.id || msg.metadata.from !== from) return denied;
			return { read_at: msg.read_at, created_at: msg.metadata.created_at };
		}
		if (op !== "send" || !safeName(name) || !validMessage(req)) return invalid;
		if (req.reply !== null && !this.thread(req.reply, "out", peer, from, to)) return denied;
		const saved = this.reserve("in", peer, from, to, name, id, req, false);
		if (!saved) return conflict;
		await this.inbox.receiveDirect({ id, from, to, created_at: saved.created, channel: null, reply_to: req.reply,
			delivery: req.delivery, origin: { machine: peer.name, peer: peer.id, name: saved.name } }, req.text);
		return { stored: true, live: recipient.live };
	}

	private thread(id: string, direction: Route["direction"], peer: Peer, from: string, to: string) {
		const route = this.route(id);
		return route?.direction === direction && route.peer === peer.id && route.sender === to && route.recipient === from;
	}

	private async discover(links: Links, peer: Peer, from: string) {
		// Do not even send the caller's UUID if no outbound grant applies.
		if (peer.send && !peer.send.some(rule => allowed(peer.send, from, rule.to))) return [];
		const answer = await links.request(peer, { op: "list", from });
		if (!Array.isArray(answer.agents) || answer.agents.length > 512) return;
		const agents = [];
		for (const row of answer.agents) {
			if (!record(row) || !uuid(row.agent_id) || !safeName(row.name) || typeof row.live !== "boolean") return;
			if (row.status !== undefined && row.status !== "active" && row.status !== "inactive") return;
			if (allowed(peer.send, from, row.agent_id)) agents.push({ machine: peer.name, agent_id: row.agent_id,
				name: row.name, live: row.live, status: row.status ?? (row.live ? "active" : "unknown") });
		}
		return agents;
	}

	/** Requests on the private Unix socket only. The Team extension supplies the current instance. */
	async local(links: Links, req: Data): Promise<Data> {
		const { op, machine, from, to, id } = req;
		if (op === "machines") return { machines: links.machines() };
		if (!uuid(from) || !uuid(req.instance)) return denied;
		const caller = await this.agent(from);
		if (!caller?.live || caller.instance !== req.instance) return { error: "registration_unavailable" };
		const peer = typeof machine === "string" ? this.config.peers.get(machine) : undefined;
		if (!peer && machine !== "*") return { error: typeof machine === "string" && this.config.disabled.has(machine) ? "peer_disabled" : "unknown_machine" };
		if (op === "list") {
			const peers = peer ? [peer] : [...this.config.peers.values()];
			const groups = await Promise.all(peers.map(p => this.discover(links, p, from)));
			const unreachable = peers.filter((_, i) => !groups[i]).map(p => p.name);
			if (machine === "*") unreachable.push(...this.config.disabled.keys());
			return { agents: groups.flatMap(group => group ?? []), ...(unreachable.length ? { unreachable } : {}) };
		}
		if (!peer || !uuid(id)) return invalid;
		if (op === "status") {
			const saved = this.route(id);
			if (saved?.direction !== "out" || saved.peer !== peer.id || saved.sender !== from) return denied;
			if (!allowed(peer.send, from, saved.recipient)) return outboundDenied;
			const answer = await links.request(peer, { op, id, from, to: saved.recipient });
			if (!instant(answer.created_at) || !(answer.read_at === null || instant(answer.read_at))) return refusal(answer, "status");
			return { message_id: id, machine, from, to: saved.recipient, created_at: answer.created_at,
				read: answer.read_at !== null, read_at: answer.read_at };
		}
		if (op !== "send" || !uuid(to) || !validMessage(req)) return invalid;
		const { text, delivery, reply } = req;
		if (!allowed(peer.send, from, to)) return outboundDenied;
		if (!safeName(caller.name)) return { error: "invalid_sender_name" };
		if (reply !== null && !this.thread(reply, "in", peer, from, to)) return denied;
		if (req.retry === true && !this.route(id)) return { error: "unknown_retry_id" };
		const saved = this.reserve("out", peer, from, to, caller.name, id, req, req.retry === true);
		if (!saved) return conflict;
		const answer = await links.request(peer, { op, id, from, to, text, reply, delivery, name: saved.name });
		if (answer.stored === true && typeof answer.live === "boolean") {
			return { machine, to, message_id: id, ...(reply ? { reply_to: reply } : {}), persisted: true,
				wake_status: answer.live ? "unconfirmed" : "agent_offline" };
		}
		return refusal(answer, "send");
	}
}
