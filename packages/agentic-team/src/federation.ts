import { randomUUID } from "node:crypto";
import { lstat, readFile } from "node:fs/promises";
import { request } from "node:http";
import { join } from "node:path";
import { isTeamMessageId } from "./message-format.ts";

interface RemoteAgent { machine: string; agent_id: string; name: string; live: boolean; status?: string }
interface Discovery { agents: RemoteAgent[]; unreachable?: string[] }
interface Sender { from: string | undefined; instance: string | undefined }
interface Send {
	machine: string; to: string; text: string; reply_to?: string | undefined;
	delivery?: "inline" | "reference" | undefined; retry_of?: string | undefined;
}
type Result = Record<string, unknown>;
const unavailable = "Federation gateway unavailable";
function gatewayError(error: NodeJS.ErrnoException, fallback: string) {
	return ["ENOENT", "ECONNREFUSED"].includes(error.code ?? "") ? "gateway_unavailable" : fallback;
}
const scopeNote = 'Remote machines are configured. Without machine, scope is local. Use machine="*" to include direct peers.';

/** No import from the optional gateway and no connection on local calls. */
export function federation(root: string, sender: () => Sender) {
	const dir = join(root, "federation");
	async function config(): Promise<{ name: string; peers: string[]; error?: string }> {
		try {
			const data = JSON.parse(await readFile(join(dir, "config.json"), "utf8"));
			if (typeof data.name !== "string" || data.name === "local" || !/^[a-z][a-z0-9-]{0,62}$/.test(data.name) ||
				!data.peers || typeof data.peers !== "object" || Array.isArray(data.peers)) throw new Error();
			return { name: data.name as string, peers: Object.keys(data.peers) };
		} catch (error) {
			if ((error as NodeJS.ErrnoException).code === "ENOENT") return { name: "local", peers: [] };
			return { name: "local", peers: [], error: "Federation configuration unavailable" };
		}
	}
	async function call(body: Result, signal?: AbortSignal): Promise<Result> {
		const socketPath = join(dir, "gateway.sock");
		const directory = await lstat(dir);
		if (!directory.isDirectory() || directory.uid !== process.getuid?.() || directory.mode & 0o077 || Buffer.byteLength(socketPath) >= 104) {
			throw Object.assign(new Error(unavailable), { code: "ECONNREFUSED" });
		}
		const deadline = AbortSignal.timeout(9_000);
		return new Promise((resolve, reject) => {
			const req = request({ method: "POST", socketPath, path: "/v1", agent: false,
				signal: signal ? AbortSignal.any([signal, deadline]) : deadline, headers: { "Content-Type": "application/json" } }, res => {
				const chunks: Buffer[] = [];
				let size = 0;
				res.on("data", (chunk: Buffer) => {
					size += chunk.length;
					if (size > 1024 * 1024) res.destroy(new Error(unavailable));
					else chunks.push(chunk);
				});
				res.on("error", reject);
				res.on("end", () => {
					try {
						const answer = JSON.parse(Buffer.concat(chunks).toString());
						if (res.statusCode !== 200 || !answer || typeof answer !== "object") throw new Error();
						resolve(answer);
					} catch { reject(new Error(unavailable)); }
				});
			});
			req.on("error", reject);
			req.end(JSON.stringify({ ...body, ...sender() }));
		});
	}
	return {
		async machines(signal?: AbortSignal) {
			const { name, peers, error } = await config();
			const self = { name, is_self: true, status: "online" };
			if (!peers.length) return { machines: [self], ...(error ? { error } : {}) };
			return call({ op: "machines" }, signal).catch(() => ({ machines: [self, ...peers.map(name => ({ name, status: "unknown" }))], error: unavailable }));
		},
		async discover(machine: string | undefined, signal?: AbortSignal, includeInactive = false) {
			const { name, peers, error } = await config();
			const local = machine === undefined || machine === name || machine === "*";
			const extra: Result = {};
			if (machine === undefined && peers.length) extra.note = scopeNote;
			if (error) extra.warning = error;
			let remote: RemoteAgent[] = [];
			if (!local || (machine === "*" && peers.length)) {
				if (machine !== "*" && !peers.includes(machine!)) throw new Error(error ?? "Unknown machine");
				const response = await call({ op: "list", machine }, signal).catch(() => ({ error: unavailable }));
				if (response.error) {
					if (!local) throw new Error(String(response.error));
					extra.warning = response.error;
					extra.unreachable = peers;
				} else {
					const result = response as unknown as Discovery;
					remote = result.agents.filter(agent => includeInactive || (agent.status ?? (agent.live ? "active" : "unknown")) === "active");
					if (result.unreachable) extra.unreachable = result.unreachable;
				}
			}
			return { local, remote, extra, localFields: machine !== undefined ? { machine: name } : {} };
		},
		async isLocal(machine: string | undefined) {
			if (machine === undefined) return true;
			const configResult = await config();
			if (configResult.error) throw new Error(configResult.error);
			if (configResult.name === machine) return true;
			if (!configResult.peers.includes(machine) || machine === "*") throw new Error("Unknown machine");
			return false;
		},
		async send(input: Send, signal?: AbortSignal): Promise<Result> {
			const { machine, to, text, delivery = "inline", reply_to: reply = null, retry_of } = input;
			if (!isTeamMessageId(to) || (retry_of !== undefined && !isTeamMessageId(retry_of))) throw new Error("Expected a recipient UUID and optional retry UUID");
			const id = retry_of ?? randomUUID();
			const answer: Result = await call({ op: "send", machine, to, text, delivery, reply, id, retry: retry_of !== undefined }, signal)
				.catch((e: NodeJS.ErrnoException) => ({ error: gatewayError(e, "delivery_unknown") }));
			if (answer.persisted === true) return answer;
			// A definite first-attempt failure needs a new send, not an unusable
			// retry ID. Refusing a retry says nothing about the original delivery.
			const error = answer.error;
			if (!retry_of && error !== "delivery_unknown") return { machine, to, error, persisted: false };
			const note = error === "unknown_retry_id" ? "No local record of this ID. Only send anew if you know the original was not stored." :
				error === "delivery_unknown" ? "Check status or retry the identical request with retry_of set to message_id." :
				"Retry failed. Check the original delivery before sending again.";
			return { machine, to, message_id: id, error, persisted: null, note };
		},
		async status(machine: string, id: string, signal?: AbortSignal): Promise<Result> {
			const answer: Result = await call({ op: "status", machine, id }, signal).catch((e: NodeJS.ErrnoException) => ({ error: gatewayError(e, "status_unknown") }));
			return answer.error ? { machine, message_id: id, error: answer.error, read: null } : answer;
		},
	};
}
