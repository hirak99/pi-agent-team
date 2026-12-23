// How long a permission question waits before it is denied: this session's choice, or the default from a small file.

import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";

const MINUTE = 60_000;
/** Used when neither the session nor the file says anything. */
export const BUILT_IN_MS = 15 * MINUTE;
const MIN_MS = MINUTE;
const MAX_MS = 24 * 60 * MINUTE;
const HELP = 'Use a time such as 30m, 1h or 1h30m (from 1m to 24h), or "off" to wait forever.';
const KEY = "permissionTimeout";

/** Milliseconds, or null to wait forever. */
export type Timeout = number | null;
/** What this session chose. Undefined follows the default. */
export type Choice = Timeout | undefined;

export function parseTimeout(value: unknown): { ok: true; ms: Timeout } | { ok: false; error: string } {
	const text = typeof value === "string" ? value.trim().toLowerCase() : "";
	if (text === "off") return { ok: true, ms: null };
	const match = /^(?:(\d{1,4})h)?\s*(?:(\d{1,5})m)?$/.exec(text);
	const ms = match && text ? (Number(match[1] ?? 0) * 60 + Number(match[2] ?? 0)) * MINUTE : 0;
	return ms >= MIN_MS && ms <= MAX_MS ? { ok: true, ms } : { ok: false, error: HELP };
}

export function formatTimeout(ms: number): string {
	const total = Math.round(ms / MINUTE);
	const part = (count: number, unit: string): string => (count ? `${count} ${unit}${count === 1 ? "" : "s"}` : "");
	return [part(Math.floor(total / 60), "hour"), part(total % 60, "minute")].filter(Boolean).join(" ") || "less than a minute";
}

/** `~/.pi/agent/pi-ask.json`, or `$PI_ASK_CONFIG`. Kept out of Pi's own settings. */
export function configPath(env: NodeJS.ProcessEnv = process.env, home: string = homedir()): string {
	return env.PI_ASK_CONFIG?.trim() || join(env.PI_CODING_AGENT_DIR?.trim() || join(home, ".pi", "agent"), "pi-ask.json");
}

function readObject(path: string): Record<string, unknown> {
	if (!existsSync(path)) return {};
	const parsed: unknown = JSON.parse(readFileSync(path, "utf8"));
	if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error("not an object");
	return parsed as Record<string, unknown>;
}

/** The default for sessions without their own. A file that cannot be used never means "wait forever". */
export function readDefault(path: string): { ms: Timeout; problem?: string } {
	let wanted: unknown;
	try {
		wanted = readObject(path)[KEY];
	} catch {
		return { ms: BUILT_IN_MS, problem: `${path} is not a valid JSON object like {"${KEY}": "15m"}` };
	}
	if (wanted === undefined) return { ms: BUILT_IN_MS };
	const parsed = parseTimeout(wanted);
	return parsed.ok ? { ms: parsed.ms } : { ms: BUILT_IN_MS, problem: `${KEY} in ${path} is not valid. ${HELP}` };
}

/** Undefined removes the setting. Keeps other keys, and never overwrites a file it cannot parse. */
function writeDefault(path: string, value: string | undefined): string | undefined {
	let content: Record<string, unknown>;
	try {
		content = readObject(path);
	} catch {
		return `${path} is not valid JSON. Fix or delete it first.`;
	}
	try {
		if (value === undefined) delete content[KEY];
		else content[KEY] = value;
		mkdirSync(dirname(path), { recursive: true });
		const temp = `${path}.${process.pid}.tmp`;
		writeFileSync(temp, `${JSON.stringify(content, null, 2)}\n`, { mode: 0o600 });
		renameSync(temp, path);
		return undefined;
	} catch (error) {
		return `Could not write ${path}: ${error instanceof Error ? error.message.slice(0, 120) : String(error)}`;
	}
}

export interface TimeoutControl {
	/** The timeout for a question asked now. */
	current(): Timeout;
	/** Runs what a person typed after `/ask-timeout`. */
	apply(text: string): { ok: boolean; message: string };
}

const waits = (ms: Timeout): string => (ms === null ? "wait until somebody answers" : `are denied automatically after ${formatTimeout(ms)}`);

export function timeoutControl(options: { path: string; choice: Choice; save(choice: Choice): void; warn(problem: string): void }): TimeoutControl {
	const { path } = options;
	let choice = options.choice;
	let warned: string | undefined;
	const fallback = (): Timeout => {
		const { ms, problem } = readDefault(path);
		if (problem && problem !== warned) options.warn(`${problem} Using ${formatTimeout(BUILT_IN_MS)}.`);
		warned = problem;
		return ms;
	};
	const choose = (next: Choice): void => {
		choice = next;
		options.save(next);
	};
	const current = (): Timeout => (choice === undefined ? fallback() : choice);
	return {
		current,
		apply(text) {
			const [first = "", ...rest] = text.trim().toLowerCase().split(/\s+/);
			const isGlobal = first === "global";
			const wanted = isGlobal ? rest.join(" ") : [first, ...rest].join(" ");
			if (wanted === "") {
				if (isGlobal) return { ok: true, message: `By default, permission questions ${waits(fallback())}.` };
				return { ok: true, message: `Permission questions ${waits(current())} (${choice === undefined ? "the default" : "set for this session"}).` };
			}
			if (wanted === "default") {
				if (!isGlobal) {
					choose(undefined);
					return { ok: true, message: `This session follows the default again: permission questions ${waits(current())}.` };
				}
				const failed = writeDefault(path, undefined);
				return failed ? { ok: false, message: failed } : { ok: true, message: `Default removed. Without one, permission questions ${waits(fallback())}.` };
			}
			const parsed = parseTimeout(wanted);
			if (!parsed.ok) return { ok: false, message: parsed.error };
			if (!isGlobal) {
				choose(parsed.ms);
				return { ok: true, message: `From the next one, permission questions in this session ${waits(parsed.ms)}.` };
			}
			const failed = writeDefault(path, wanted);
			if (failed) return { ok: false, message: failed };
			return { ok: true, message: `Default set. From the next one, permission questions ${waits(parsed.ms)}, in every session without its own setting.` };
		},
	};
}
