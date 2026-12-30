import { randomUUID } from "node:crypto";
import { createServer } from "node:https";
import type { TLSSocket } from "node:tls";
import { WebSocket, WebSocketServer } from "ws";
import { check, record, uuid, type Config, type Peer } from "./config.ts";

const MAX_FRAME = 768 * 1024;
const MAX_PENDING = 32;
const PROTOCOL = "pi-team-v1";
const options = { perMessageDeflate: false, maxPayload: MAX_FRAME };
type Data = Record<string, unknown>;
type Receive = (peer: Peer, request: Data) => Promise<Data>;
type Pending = (response: Data) => void;
interface Link {
	socket: WebSocket;
	lastPong: number;
	pending: Map<string, Pending>;
	busy: number;
}

export const unknownDelivery = { error: "delivery_unknown" };

/** Each authenticated socket carries independent requests in either direction.
 * A closed or timed-out exchange is never implicitly retried. */
export async function openLinks(config: Config, receive: Receive, heartbeat = 5_000, timeout = 5_000) {
	const active = new Map<string, Link>();
	const connecting = new Set<WebSocket>();
	const reconnect = new Set<NodeJS.Timeout>();
	const seen = new Map<string, string>();
	let stopped = false;
	function attach(peer: Peer, socket: WebSocket) {
		socket.on("error", () => socket.terminate());
		if (stopped || active.has(peer.name) || socket.protocol !== PROTOCOL) return socket.terminate();
		const link: Link = { socket, lastPong: performance.now(), pending: new Map(), busy: 0 };
		active.set(peer.name, link);
		socket.on("pong", () => { link.lastPong = performance.now(); });
		socket.on("close", () => {
			active.delete(peer.name);
			seen.set(peer.name, new Date().toISOString());
			for (const finish of link.pending.values()) finish(unknownDelivery);
		});
		socket.on("message", (bytes, binary) => {
			let frame: unknown;
			try { frame = JSON.parse(bytes.toString()); } catch { return socket.terminate(); }
			if (binary || !record(frame) || !uuid(frame.id) || !record(frame.body)) return socket.terminate();
			const { id, body } = frame;
			if (frame.type === "result") return link.pending.get(id)?.(body);
			if (frame.type !== "request" || link.busy >= MAX_PENDING) return socket.terminate();
			link.busy++;
			void receive(peer, body).catch(() => unknownDelivery).then((answer) => {
				const data = JSON.stringify({ type: "result", id, body: answer });
				if (Buffer.byteLength(data) > MAX_FRAME || socket.bufferedAmount > MAX_FRAME * 2) return socket.terminate();
				if (socket.readyState === WebSocket.OPEN) socket.send(data);
			}).finally(() => { link.busy--; });
		});
	}

	const identity = { cert: config.cert, key: config.key, minVersion: "TLSv1.3" as const, rejectUnauthorized: true };
	const incoming = [...config.peers.values()].filter(p => !p.connect);
	const listener = createServer({ ...identity, requestCert: true, ca: incoming.map(p => p.cert), handshakeTimeout: 5_000 },
		(_req, res) => { res.writeHead(404).end(); });
	const wss = new WebSocketServer({ ...options, noServer: true, handleProtocols: offered => offered.has(PROTOCOL) && PROTOCOL });
	listener.on("upgrade", (request, socket, head) => {
		const tls = request.socket as TLSSocket;
		const peer = incoming.find(p => p.id === tls.getPeerCertificate()?.fingerprint256);
		if (!peer || !tls.authorized || request.url !== "/team" || request.headers.origin ||
			request.headers["sec-websocket-protocol"] !== PROTOCOL) return socket.destroy();
		wss.handleUpgrade(request, socket, head, ws => attach(peer, ws));
	});
	if (config.listen) {
		listener.maxConnections = 128;
		await new Promise<void>((resolve, reject) => {
			listener.once("error", reject);
			listener.listen(config.listen, "127.0.0.1", () => { listener.off("error", reject); resolve(); });
		});
	}
	function dial(peer: Peer, delay = 1_000) {
		if (stopped) return;
		const client = { ...options, ...identity, handshakeTimeout: 5_000, servername: peer.name, ca: peer.cert };
		const socket = new WebSocket(`wss://127.0.0.1:${peer.connect}/team`, PROTOCOL, client);
		// Node checks the CA and server name. Also pin this exact leaf before
		// allowing any protocol traffic, as on the accepting side.
		socket.once("upgrade", response => {
			const tls = response.socket as TLSSocket;
			if (!tls.authorized || tls.getPeerCertificate()?.fingerprint256 !== peer.id) socket.terminate();
		});
		connecting.add(socket);
		socket.on("error", () => socket.terminate());
		socket.once("open", () => { connecting.delete(socket); delay = 1_000; attach(peer, socket); });
		socket.once("close", () => {
			connecting.delete(socket);
			if (stopped) return;
			const timer = setTimeout(() => { reconnect.delete(timer); dial(peer, Math.min(delay * 2, 30_000)); }, delay);
			reconnect.add(timer);
		});
	}
	for (const peer of config.peers.values()) if (peer.connect) dial(peer);
	const timer = setInterval(() => {
		for (const { socket, lastPong } of active.values()) {
			if (performance.now() - lastPong > heartbeat * 2) socket.terminate();
			else if (socket.readyState === WebSocket.OPEN) socket.ping();
		}
	}, heartbeat);
	return {
		machines() {
			return [{ name: config.name, is_self: true, status: "online" }, ...[...config.peers.keys()].map(name => ({
				name, status: active.has(name) ? "online" : "offline",
				...(!active.has(name) && seen.has(name) ? { disconnected_at: seen.get(name) } : {}),
			}))];
		},
		async request(peer: Peer, body: Data): Promise<Data> {
			const link = active.get(peer.name);
			if (!link || link.socket.readyState !== WebSocket.OPEN) return { error: "peer_offline" };
			if (link.pending.size >= MAX_PENDING || link.socket.bufferedAmount > MAX_FRAME * 2) return { error: "busy" };
			const id = randomUUID();
			const data = JSON.stringify({ type: "request", id, body });
			check(Buffer.byteLength(data) <= MAX_FRAME, "Request too large");
			return new Promise(resolve => {
				const finish = (answer: Data) => { clearTimeout(deadline); link.pending.delete(id); resolve(answer); };
				const deadline = setTimeout(() => finish(unknownDelivery), timeout);
				link.pending.set(id, finish);
				link.socket.send(data, error => { if (error) finish(unknownDelivery); });
			});
		},
		close() {
			stopped = true;
			clearInterval(timer);
			for (const timer of reconnect) clearTimeout(timer);
			for (const socket of connecting) socket.terminate();
			for (const { socket } of active.values()) socket.terminate();
			wss.close();
			listener.close();
			listener.closeAllConnections();
		},
	};
}
export type Links = Awaited<ReturnType<typeof openLinks>>;
