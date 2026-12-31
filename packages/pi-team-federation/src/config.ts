import { execFileSync } from "node:child_process";
import { X509Certificate, createPrivateKey } from "node:crypto";
import { lstatSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

export const uuid = (value: unknown): value is string => typeof value === "string" &&
	/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(value);
export const label = (value: unknown): value is string => typeof value === "string" && value !== "local" &&
	/^[a-z][a-z0-9-]{0,62}$/.test(value);
export const record = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
export function check(condition: unknown, reason = "Invalid federation configuration"): asserts condition {
	if (!condition) throw new Error(reason);
}

function privatePath(path: string, directory = false) {
	const st = lstatSync(path);
	check((directory ? st.isDirectory() : st.isFile()) && st.uid === process.getuid?.() && !(st.mode & 0o077),
		"Use owner-only federation directories (0700) and private keys (0600), not symlinks");
}

/** Never replace an existing identity, even if setup was interrupted. */
export function initialize(root: string, name: string) {
	check(label(name), "Use a short lowercase machine name, not local");
	const dir = join(root, "federation");
	mkdirSync(root, { recursive: true, mode: 0o700 });
	mkdirSync(dir, { mode: 0o700 });
	mkdirSync(join(dir, "peers"), { mode: 0o700 });
	execFileSync("openssl", ["req", "-x509", "-newkey", "ec", "-pkeyopt", "ec_paramgen_curve:P-256", "-nodes",
		"-days", "730", "-subj", `/CN=${name}`, "-addext", `subjectAltName=DNS:${name}`,
		"-addext", "basicConstraints=critical,CA:FALSE", "-addext", "extendedKeyUsage=serverAuth,clientAuth",
		"-out", join(dir, "public.crt"), "-keyout", join(dir, "private.key")], { stdio: "ignore" });
	writeFileSync(join(dir, "config.json"), JSON.stringify({ name, peers: {} }, null, 2) + "\n", { flag: "wx", mode: 0o600, flush: true });
}

function port(value: unknown): number {
	check(typeof value === "string" && /^127\.0\.0\.1:[1-9][0-9]{0,4}$/.test(value), "Use 127.0.0.1:PORT (forward over SSH)");
	const n = Number(value.split(":")[1]);
	check(n <= 65535);
	return n;
}

function certificate(dir: string, file: string, machine: string) {
	let cert: X509Certificate;
	let matches: boolean;
	try {
		cert = new X509Certificate(readFileSync(join(dir, file)));
		matches = cert.checkHost(machine, { wildcards: false, subject: "never" }) === machine && cert.verify(cert.publicKey);
	} catch { throw new Error(`${machine}: missing, unreadable or invalid ${file}`); }
	check(matches, `${machine}: ${file} has the wrong identity or signature`);
	check(Date.parse(cert.validFrom) <= Date.now(), `${machine}: ${file} is not yet valid; check the clock`);
	check(Date.parse(cert.validTo) > Date.now(), `${machine}: ${file} has expired`);
	return cert;
}

/** Which remote agents each local agent may talk with. A pair works both ways or not at all. */
export type Expose = Map<string, "*" | Set<string>>;

export type Peer = {
	name: string; id: string; cert: string; expires: number; connect: number | undefined;
	expose: Expose;
};

export function permits(expose: Expose, local: string, remote: string) {
	const who = expose.get(local);
	return who === "*" || (who?.has(remote) ?? false);
}

function exposure(machine: string, input: unknown): Expose {
	const help = `${machine}: expose maps each local agent UUID to "*" or a list of remote agent UUIDs`;
	check(record(input) && Object.keys(input).length <= 512, help);
	return new Map(Object.entries(input).map(([local, who]): [string, "*" | Set<string>] => {
		check(uuid(local), help);
		if (who === "*") return [local, "*"];
		check(Array.isArray(who) && who.length > 0 && who.length <= 512 && who.every(uuid), help);
		return [local, new Set<string>(who)];
	}));
}

export function load(root: string, mode: "validate" | "serve" = "validate") {
	const dir = join(root, "federation");
	privatePath(dir, true);
	privatePath(join(dir, "peers"), true);
	privatePath(join(dir, "private.key"));
	const raw: unknown = JSON.parse(readFileSync(join(dir, "config.json"), "utf8"));
	check(record(raw) && Object.keys(raw).every(k => ["name", "listen", "peers"].includes(k)) && label(raw.name) && record(raw.peers));
	const name = raw.name;
	const identity = certificate(dir, "public.crt", name);
	const key = readFileSync(join(dir, "private.key"));
	check(identity.checkPrivateKey(createPrivateKey(key)), "Machine identity mismatch");
	const listen = raw.listen === undefined ? undefined : port(raw.listen);
	const peers = new Map<string, Peer>();
	const disabled = new Map<string, string>();
	const ids = new Set([identity.fingerprint256]);
	for (const [machine, entry] of Object.entries(raw.peers)) {
		check(label(machine) && machine !== name && peers.size + disabled.size < 64 && record(entry));
		check(entry.allow === undefined && entry.send === undefined, `${machine}: allow and send were replaced by expose (see the README)`);
		check(Object.keys(entry).every(k => ["connect", "expose"].includes(k)));
		const connect = entry.connect === undefined ? undefined : port(entry.connect);
		check(connect !== undefined || listen !== undefined, "Each peer must connect or have a listener");
		check(connect === undefined || connect !== listen, `${machine}: connect points to this gateway's own listener`);
		const expose = exposure(machine, entry.expose ?? {});
		let cert: X509Certificate;
		try { cert = certificate(dir, `peers/${machine}.crt`, machine); }
		catch (error) {
			// Validation is strict. At runtime never admit this peer or use its
			// pin, but don't take down independent, correctly paired machines.
			if (mode !== "serve") throw error;
			disabled.set(machine, (error as Error).message);
			continue;
		}
		const id = cert.fingerprint256;
		check(!ids.has(id), "Duplicate machine identity");
		ids.add(id);
		peers.set(machine, { name: machine, id, cert: cert.toString(), expires: Date.parse(cert.validTo), connect, expose });
	}
	if (listen && peers.size && !disabled.size) check([...peers.values()].some(p => !p.connect),
		"Unused listener: all peers have connect. Set connect on only one side of each pair.");
	return { root, dir, name, cert: identity.toString(), expires: Date.parse(identity.validTo), key, listen, peers, disabled };
}
export type Config = ReturnType<typeof load>;
