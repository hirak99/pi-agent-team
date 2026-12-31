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

type Rule = { from: string[]; to: string };
/** An outbound rule without `to` lets its senders try any remote recipient; the peer still decides. */
type SendRule = { from: string[]; to?: string };
export type Peer = {
	name: string; id: string; cert: string; expires: number; connect: number | undefined;
	allow: Rule[]; send: SendRule[] | undefined;
};

/** Shorthand for both directions: these local agents, with whatever the peer exposes back. */
function exposure(input: unknown): { allow: Rule[]; send: SendRule[] } {
	check(Array.isArray(input) && input.length <= 512 && input.every(uuid), "expose: use a list of local agent UUIDs");
	// An empty from means any sender, so no exposed agents must mean no send rule at all.
	return { allow: input.map(to => ({ to, from: [] })), send: input.length ? [{ from: input }] : [] };
}

/** Rules always name one destination UUID. An omitted from means any registered sender. */
function rules(input: unknown): Rule[] {
	check(Array.isArray(input) && input.length <= 512);
	return input.map((item) => {
		if (uuid(item)) return { to: item, from: [] };
		check(record(item) && Object.keys(item).every(k => ["from", "to"].includes(k)) && uuid(item.to) &&
			Array.isArray(item.from) && item.from.length && item.from.every(uuid), "Use destination UUIDs or {from: [UUID, ...], to: UUID}");
		return { from: item.from, to: item.to };
	});
}

export function allowed(rules: SendRule[] | undefined, from: string, to?: string) {
	return rules === undefined || rules.some(rule => (rule.to === undefined || rule.to === to) && (!rule.from.length || rule.from.includes(from)));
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
		check(label(machine) && machine !== name && peers.size + disabled.size < 64 && record(entry) &&
			Object.keys(entry).every(k => ["connect", "allow", "send", "expose"].includes(k)));
		const connect = entry.connect === undefined ? undefined : port(entry.connect);
		check(connect !== undefined || listen !== undefined, "Each peer must connect or have a listener");
		check(connect === undefined || connect !== listen, `${machine}: connect points to this gateway's own listener`);
		check(entry.expose === undefined || (entry.allow === undefined && entry.send === undefined),
			`${machine}: use either expose or allow/send, not both`);
		const { allow, send } = entry.expose !== undefined ? exposure(entry.expose)
			: { allow: rules(entry.allow ?? []), send: entry.send === undefined ? undefined : rules(entry.send) };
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
		peers.set(machine, { name: machine, id, cert: cert.toString(), expires: Date.parse(cert.validTo), connect, allow, send });
	}
	if (listen && peers.size && !disabled.size) check([...peers.values()].some(p => !p.connect),
		"Unused listener: all peers have connect. Set connect on only one side of each pair.");
	return { root, dir, name, cert: identity.toString(), expires: Date.parse(identity.validTo), key, listen, peers, disabled };
}
export type Config = ReturnType<typeof load>;
