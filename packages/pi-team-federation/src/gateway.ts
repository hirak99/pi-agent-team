import { lstat, unlink } from "node:fs/promises";
import { createServer, request, type Server } from "node:http";
import { createConnection } from "node:net";
import { join } from "node:path";
import { check, load, record } from "./config.ts";
import { openLinks, type Links } from "./links.ts";
import type { Router } from "./router.ts";

const limit = 1024 * 1024;

async function bind(server: Server, path: string) {
	check(Buffer.byteLength(path) < 104, "Gateway socket path is too long. Use a shorter PI_TEAM_DIR.");
	const listen = () => new Promise<void>((resolve, reject) => {
		server.once("error", reject);
		server.listen(path, () => { server.off("error", reject); resolve(); });
	});
	try { await listen(); } catch (error) {
		if ((error as NodeJS.ErrnoException).code !== "EADDRINUSE") throw error;
		const before = await lstat(path);
		check(before.isSocket() && before.uid === process.getuid?.(), "Unexpected gateway socket");
		const stale = await new Promise<boolean>(resolve => {
			const socket = createConnection(path);
			socket.once("error", (e: NodeJS.ErrnoException) => resolve(e.code === "ECONNREFUSED"));
			socket.once("connect", () => { socket.destroy(); resolve(false); });
		});
		check(stale && (await lstat(path)).ino === before.ino, "Gateway already running");
		await unlink(path);
		await listen();
	}
}

export async function serve(root: string, heartbeat?: number, timeout?: number) {
	const config = load(root, "serve");
	let links: Links | undefined;
	let router: Router | undefined;
	const local = createServer({ requestTimeout: 10_000, headersTimeout: 5_000 }, async (req, res) => {
		if (!router || !links || req.method !== "POST" || req.url !== "/v1" || req.headers["content-type"] !== "application/json") {
			res.writeHead(400).end(); return;
		}
		try {
			const chunks: Buffer[] = [];
			let size = 0;
			for await (const chunk of req) {
				size += chunk.length;
				if (size > limit) return res.writeHead(413).end();
				chunks.push(chunk);
			}
			const data: unknown = JSON.parse(Buffer.concat(chunks).toString());
			check(record(data));
			const response = JSON.stringify(await router.local(links, data));
			res.end(Buffer.byteLength(response) <= limit ? response : '{"error":"narrow_scope"}');
		} catch { res.writeHead(503).end(); }
	});
	local.maxConnections = 64;
	local.setTimeout(12_000);
	await bind(local, join(config.dir, "gateway.sock"));
	function close() {
		local.close();
		local.closeAllConnections();
		links?.close();
		router?.close();
	}
	try {
		const { Router } = await import("./router.ts");
		const routes = router = new Router(config);
		links = await openLinks(config, (peer, data) => routes.receive(peer, data), heartbeat, timeout);
		return { close, machines: links.machines };
	} catch (error) { close(); throw error; }
}

export function status(root: string): Promise<{ name: string; status: string; is_self?: true; last_error?: string }[]> {
	return new Promise((resolve, reject) => {
		const req = request({ method: "POST", path: "/v1", socketPath: join(root, "federation", "gateway.sock"),
			headers: { "Content-Type": "application/json" }, agent: false, signal: AbortSignal.timeout(3_000) }, res => {
			let data = "";
			res.on("data", chunk => { data += chunk; });
			res.on("error", reject);
			res.on("end", () => {
				try {
					const result = JSON.parse(data);
					check(Array.isArray(result.machines));
					resolve(result.machines);
				} catch { reject(new Error("Gateway unavailable")); }
			});
		});
		req.on("error", reject);
		req.end('{"op":"machines"}');
	});
}
