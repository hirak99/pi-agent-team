#!/usr/bin/env node
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { createJiti } from "jiti";

process.umask(0o077);
const root = resolve(process.env.PI_TEAM_DIR?.trim() || join(homedir(), ".pi", "agentic-team"));
const [command, name, ...extra] = process.argv.slice(2);
const jiti = createJiti(import.meta.url);
const { initialize, label, load } = await jiti.import("../src/config.ts");
const { serve, status } = await jiti.import("../src/gateway.ts");
const usage = `pi-team-federation init NAME   Create an identity and empty peer configuration
                   validate    Check configuration and certificates
                   serve       Start the local gateway (foreground)
                   status      List machine connections as JSON
                   check NAME  Exit 0 online, 1 disconnected, 2 unknown or local failure
Uses PI_TEAM_DIR/federation (default ~/.pi/agentic-team/federation).`;
try {
	if (extra.length || (name !== undefined && !["init", "check"].includes(command))) throw new Error("usage");
	if (command === "init" && label(name)) {
		initialize(root, name);
		console.log("Created federation/config.json and federation/public.crt. Keep private.key on this machine.");
	} else if (command === "serve") {
		const server = await serve(root);
		for (const signal of ["SIGINT", "SIGTERM"]) process.once(signal, () => server.close());
		console.log("Federation gateway listening");
	} else if (command === "validate") {
		const config = load(root);
		console.log(`Configuration valid: ${config.peers.size} peer(s)`);
		for (const { name, expires } of [config, ...config.peers.values()]) {
			const soon = expires - Date.now() < 30 * 86400_000;
			console.log(`${name}: certificate expires ${new Date(expires).toISOString()}${soon ? " (renew soon)" : ""}`);
		}
	} else if (command === "status") {
		console.log(JSON.stringify({ machines: await status(root) }));
	} else if (command === "check" && label(name)) {
		const peer = (await status(root)).find(machine => machine.name === name && !machine.is_self);
		if (!peer) throw new Error("unknown peer");
		console.log(`${name} ${peer.status}${peer.last_error ? `: ${peer.last_error}` : ""}`);
		process.exitCode = peer.status === "online" ? 0 : peer.status === "offline" ? 1 : 2;
	} else {
		console.log(usage);
		if (command !== "--help") process.exitCode = 2;
	}
} catch (error) {
	// No certificate contents, raw parser diagnostics, or registry data in logs.
	const message = command === "check" || command === "status" ? "local gateway unavailable or unknown peer" :
		error instanceof SyntaxError ? "invalid configuration JSON" : error.code || error.message;
	console.error(`pi-team-federation: ${message}`);
	process.exitCode = 2;
}
