#!/usr/bin/env node
// Leaves a notice for a team agent, or mutes a source. See docs/adr/0004-local-program-notifications.md.
import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";

// Node 22 warns that node:sqlite is experimental. A program's error output should hold only our errors.
const emitWarning = process.emitWarning;
process.emitWarning = (warning, ...rest) => {
	if (!/SQLite is an experimental/.test(String(warning?.message ?? warning))) emitWarning.call(process, warning, ...rest);
};
const { cleanText, isSource, LIMITS, NoticeRefused, NoticeStore, utcMinute } = await import("../src/local-notices/store.js");

const USAGE = `Usage:
  pi-notify --to <agent-id> --source <name> --text <text>
  pi-notify mute --to <agent-id> --source <name> [--for <30m|12h|3d>]
  pi-notify unmute --to <agent-id> [--source <name>]

Leaves a one-way notice for a registered team agent. Its session delivers waiting
notices together, at most every ${LIMITS.gapMs / 1000} seconds; an offline agent gets them when it
next starts. <name> is lowercase letters, digits, ".", "_" and "-", up to 48.
<text> is up to ${LIMITS.textLength} characters. A mute lasts 24 hours by default, at most 7 days.

Exit codes: 0 stored, 1 failed (it may or may not be stored), 2 bad input or
unknown agent, 3 full, 4 muted by the agent. Failures print one line to stderr.`;

const CODES = { failed: 1, "bad input": 2, full: 3, muted: 4 };

class BadInput extends Error {}

function parse(args) {
	const command = args[0] === "mute" || args[0] === "unmute" ? args[0] : "send";
	const allowed = { send: ["to", "source", "text"], mute: ["to", "source", "for"], unmute: ["to", "source"] }[command];
	const options = {};
	for (let i = command === "send" ? 0 : 1; i < args.length; i++) {
		const [, name, inline] = /^--([a-z]+)(?:=([\s\S]*))?$/.exec(args[i]) ?? [];
		if (!allowed.includes(name)) throw new BadInput(`unexpected argument ${JSON.stringify(args[i])}; see pi-notify --help`);
		if (name in options) throw new BadInput(`--${name} was given twice`);
		// The next argument is the value even if it starts with "-": text can.
		const value = inline ?? args[++i];
		if (value === undefined) throw new BadInput(`--${name} needs a value`);
		options[name] = value;
	}
	return { command, options };
}

function agentId(root, value) {
	if (value === undefined) throw new BadInput("--to is required");
	const id = value.toLowerCase();
	if (!/^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(id)) throw new BadInput("--to must be a team agent ID");
	try {
		if (JSON.parse(readFileSync(join(root, "agents", `${id}.json`), "utf8")).status !== "deleted") return id;
	} catch (error) {
		if (error.code !== "ENOENT") throw error;
	}
	throw new BadInput(`no registered agent ${id}`);
}

function sourceName(value) {
	if (value === undefined) throw new BadInput("--source is required");
	if (!isSource(value)) throw new BadInput('--source may use lowercase letters, digits, ".", "_" and "-", up to 48, and starts with a letter or digit');
	return value;
}

function duration(value) {
	if (value === undefined) return LIMITS.muteMs;
	const [, count, unit] = /^(\d{1,5})([mhd])$/.exec(value) ?? [];
	const ms = Number(count) * { m: 60_000, h: 3_600_000, d: 86_400_000 }[unit];
	if (!(ms > 0 && ms <= LIMITS.maxMuteMs)) throw new BadInput("--for must be like 30m, 12h or 3d, and at most 7d");
	return ms;
}

function run(args) {
	if (args.at(-1) === "--help" && (args.length === 1 || /^(un)?mute$/.test(args[0]) && args.length === 2)) return console.log(USAGE);
	const { command, options } = parse(args);
	const root = resolve(process.env.PI_TEAM_DIR?.trim() || join(homedir(), ".pi", "agentic-team"));
	const agent = agentId(root, options.to);
	const source = command === "unmute" && options.source === undefined ? undefined : sourceName(options.source);
	const text = cleanText(options.text ?? "");
	if (command === "send" && !text) throw new BadInput("--text is required");
	if ([...text].length > LIMITS.textLength) throw new BadInput(`--text is ${[...text].length} characters; the limit is ${LIMITS.textLength}`);
	const muteFor = duration(options.for);

	const store = NoticeStore.open(root);
	try {
		if (command === "send") return store.add(agent, source, text);
		if (command === "mute") store.mute(agent, source, Date.now() + muteFor);
		else store.unmute(agent, source);
		const mutes = store.mutes(agent);
		console.log(mutes.length ? `Muted:\n${mutes.map((mute) => `- ${mute.source} until ${utcMinute(mute.until)}`).join("\n")}` : "Nothing is muted.");
	} finally {
		store.close();
	}
}

try {
	run(process.argv.slice(2));
} catch (error) {
	const kind = error instanceof BadInput ? "bad input" : error instanceof NoticeRefused ? error.reason : "failed";
	console.error(`pi-notify: error ${CODES[kind]} (${kind}): ${cleanText(String(error?.message ?? error))}`);
	process.exitCode = CODES[kind];
}
