import { randomUUID } from "node:crypto";
import { link, lstat, mkdir, open, readdir, readFile, rename, stat, unlink } from "node:fs/promises";
import { dirname, basename, join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";

import type {
	Message,
	MessageMetadata,
	ReadMessageOptions,
	ReadReceipt,
	WriteMessageInput,
} from "./types.ts";

function requireText(value: string, label: string, maximum: number): string {
	const normalized = value.trim();
	if (!normalized) throw new Error(`${label} must not be empty`);
	if (value.length > maximum) throw new Error(`${label} exceeds ${maximum} characters`);
	return normalized;
}

async function exists(path: string): Promise<boolean> {
	try {
		await stat(path);
		return true;
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code === "ENOENT") return false;
		throw error;
	}
}

export async function readJson<T>(path: string): Promise<T> {
	return JSON.parse(await readFile(path, "utf8")) as T;
}

async function syncDirectory(path: string): Promise<void> {
	const directory = await open(path, "r");
	try { await directory.sync(); }
	finally { await directory.close(); }
}

/** Also persist the directory entries of newly created inboxes. */
export async function ensureDirectory(path: string): Promise<void> {
	const first = await mkdir(path, { recursive: true, mode: 0o700 });
	if (!first) return;
	const stop = dirname(resolve(first));
	for (let dir = resolve(path); dir !== stop; dir = dirname(dir)) await syncDirectory(dirname(dir));
}

async function publish(path: string, content: string, exclusive: boolean): Promise<void> {
	const parent = dirname(path);
	await ensureDirectory(parent);
	const temporary = join(parent, `.${basename(path)}.${process.pid}.${randomUUID()}.tmp`);
	const file = await open(temporary, "wx", 0o600);
	let renamed = false;
	try {
		try {
			await file.writeFile(content, "utf8");
			await file.sync();
		} finally { await file.close(); }
		// A receipt is first-writer-wins. Never replace a concurrent reader's
		// timestamp (or a damaged receipt) between the check and publication.
		if (exclusive) await link(temporary, path);
		else {
			await rename(temporary, path);
			renamed = true;
		}
	} finally {
		if (!renamed) await unlink(temporary);
	}
	// A failed sync here means publication is uncertain, not successful.
	await syncDirectory(parent);
}

export async function writeAtomic(path: string, content: string): Promise<void> {
	await publish(path, content, false);
}

export async function writeJsonAtomic(path: string, value: unknown): Promise<void> {
	await writeAtomic(path, `${JSON.stringify(value, null, 2)}\n`);
}

/**
 * Advisory lock: a lock file created exclusively, removed on completion.
 * Stale locks (creator died) are reclaimed after 30 seconds.
 */
export async function withLock<T>(path: string, operation: () => Promise<T>): Promise<T> {
	await ensureDirectory(dirname(path));
	const lockPath = `${path}.lock`;
	const started = Date.now();
	let handle;
	while (!handle) {
		try {
			handle = await open(lockPath, "wx", 0o600);
			await handle.writeFile(`${process.pid}\n`);
		} catch (error) {
			if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
			if (Date.now() - started > 5_000) throw new Error(`timed out locking ${basename(path)}`);
			try {
				const lockStat = await stat(lockPath);
				if (Date.now() - lockStat.mtimeMs > 30_000) await unlink(lockPath);
			} catch (lockError) {
				if ((lockError as NodeJS.ErrnoException).code !== "ENOENT") throw lockError;
			}
			await delay(25);
		}
	}
	try {
		return await operation();
	} finally {
		await handle.close();
		if (await exists(lockPath)) await unlink(lockPath);
	}
}

export function messageMarkdown(metadata: MessageMetadata, body: string): string {
	return [
		"---",
		`id: ${JSON.stringify(metadata.id)}`,
		`from: ${JSON.stringify(metadata.from)}`,
		`to: ${JSON.stringify(metadata.to)}`,
		`channel: ${JSON.stringify(metadata.channel)}`,
		`created_at: ${JSON.stringify(metadata.created_at)}`,
		`reply_to: ${JSON.stringify(metadata.reply_to)}`,
		...(metadata.origin ? [`origin: ${JSON.stringify(metadata.origin)}`] : []),
		...(metadata.delivery ? [`delivery: ${JSON.stringify(metadata.delivery)}`] : []),
		...(metadata.broadcast_id ? [`broadcast_id: ${JSON.stringify(metadata.broadcast_id)}`] : []),
		...(metadata.teams ? [`teams: ${JSON.stringify(metadata.teams)}`] : []),
		...(metadata.agents ? [`agents: ${JSON.stringify(metadata.agents)}`] : []),
		"---",
		body,
		"",
	].join("\n");
}

export function parseMessage(path: string, raw: string, readAt: string | null): Message {
	const match = /^---\n([\s\S]*?)\n---\n?([\s\S]*)$/.exec(raw);
	if (!match?.[1] || match[2] === undefined) throw new Error(`invalid message format: ${path}`);
	const values: Record<string, unknown> = Object.create(null);
	for (const line of match[1].split("\n")) {
		const separator = line.indexOf(": ");
		if (separator < 0) throw new Error(`invalid message metadata: ${path}`);
		const field = line.slice(0, separator);
		if (Object.hasOwn(values, field)) throw new Error(`duplicate message metadata: ${path}`);
		values[field] = JSON.parse(line.slice(separator + 2));
	}
	const metadata = { ...values } as unknown as MessageMetadata;
	if (!nonempty(metadata.id) || !nonempty(metadata.from) || !timestamp(metadata.created_at) ||
		(metadata.delivery !== undefined && metadata.delivery !== "inline" && metadata.delivery !== "reference") ||
		(metadata.reply_to != null && !nonempty(metadata.reply_to)) ||
		(metadata.origin !== undefined && (!nonempty(metadata.origin?.machine) || !nonempty(metadata.origin?.peer) || !nonempty(metadata.origin?.name))) ||
		(metadata.broadcast_id !== undefined && !nonempty(metadata.broadcast_id)) ||
		![metadata.teams, metadata.agents].every((list) => list === undefined || (Array.isArray(list) && list.every(nonempty))) ||
		!match[2].trim() || match[2].includes("\0")) throw new Error(`invalid message: ${path}`);
	return { metadata, body: match[2], path, read_at: readAt };
}

function nonempty(value: unknown): value is string {
	return typeof value === "string" && value.trim() !== "";
}

function timestamp(value: unknown): boolean {
	return typeof value === "string" && Number.isFinite(Date.parse(value)) && new Date(value).toISOString() === value;
}

/** Never report message text, raw JSON parse errors or arbitrary filenames. */
function damaged(kind: "message" | "receipt", id: string): Error {
	const label = /^[0-9a-f-]{36}$/i.test(id) ? ` ${id}` : "";
	return new Error(`unreadable ${kind}${label}; read status unknown`);
}

function normalizeReadOptions(options: ReadMessageOptions): {
	since: number | undefined;
	limit: number;
} {
	let since: number | undefined;
	if (options.since !== undefined) {
		since = Date.parse(options.since);
		if (Number.isNaN(since)) throw new Error("since must be an ISO timestamp");
	}
	const limit = options.limit ?? 50;
	// Infinity lets delivery count a whole backlog; callers' own limits stay bounded.
	if (limit !== Infinity && (!Number.isInteger(limit) || limit < 1 || limit > 200)) {
		throw new Error("limit must be an integer from 1 to 200");
	}
	return { since, limit };
}

function filterAndLimit(messages: Message[], options: ReadMessageOptions): Message[] {
	const normalized = normalizeReadOptions(options);
	return messages
		.filter((message) => normalized.since === undefined || Date.parse(message.metadata.created_at) > normalized.since)
		.sort((a, b) => a.metadata.created_at.localeCompare(b.metadata.created_at) || a.metadata.id.localeCompare(b.metadata.id))
		.slice(-normalized.limit);
}

/**
 * Filesystem-backed durable message store. One file per message, atomic
 * writes, no database. Identity validation (what a "recipient" or "sender"
 * must look like) is deliberately left to consumers; this class only enforces
 * storage-layout constraints (channel names, body limits, read semantics).
 */
export class MessageStore {
	readonly root: string;

	constructor(root: string) {
		this.root = resolve(root);
	}

	async withDeliveryLock<T>(recipient: string, operation: () => Promise<T>): Promise<T> {
		return withLock(join(this.root, "locks", "deliveries", recipient), operation);
	}

	private async writeMessage(input: WriteMessageInput, metadata: MessageMetadata, path: string): Promise<Message> {
		requireText(input.body, "message", 100_000);
		const raw = messageMarkdown(metadata, input.body);
		// Never acknowledge a record that our own reader would quarantine.
		parseMessage(basename(path), raw, null);
		await writeAtomic(path, raw);
		return { metadata, body: `${input.body}\n`, path, read_at: null };
	}

	async sendDirect(input: WriteMessageInput & { to: string }): Promise<Message> {
		if (input.delivery !== undefined && input.delivery !== "inline" && input.delivery !== "reference") {
			throw new Error("delivery must be inline or reference");
		}
		const metadata: MessageMetadata = {
			id: randomUUID(),
			from: input.from,
			to: input.to,
			channel: null,
			created_at: new Date().toISOString(),
			reply_to: input.replyTo ?? null,
			delivery: input.delivery ?? "inline",
			...(input.broadcastId !== undefined ? { broadcast_id: input.broadcastId } : {}),
			...(input.teams !== undefined ? { teams: input.teams } : {}),
			...(input.agents !== undefined ? { agents: input.agents } : {}),
		};
		return this.writeMessage(input, metadata, join(this.root, "inboxes", input.to, `${metadata.id}.md`));
	}

	/** Publish a previously reserved delivery ID exactly once, including after
	 * a crash between linking the message and acknowledging its delivery. */
	async receiveDirect(metadata: MessageMetadata & { to: string; origin: NonNullable<MessageMetadata["origin"]> }, body: string): Promise<void> {
		for (const field of [metadata.id, metadata.to, metadata.from]) {
			if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(field)) throw new Error("Invalid delivery ID");
		}
		requireText(body, "message", 100_000);
		const path = join(this.root, "inboxes", metadata.to, `${metadata.id}.md`);
		const raw = messageMarkdown(metadata, body);
		if (metadata.channel !== null || !parseMessage(basename(path), raw, null).metadata.origin) throw new Error("Invalid delivery");
		// A surviving receipt must not suppress a newly created message.
		if (!(await exists(path)) && await this.readReceipt(path, metadata.to, metadata.id)) throw damaged("message", metadata.id);
		try {
			await publish(path, raw, true);
		} catch (error) {
			if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
			const existing = await this.readMessage(path, metadata.to, metadata.id);
			if (messageMarkdown(existing.metadata, existing.body.slice(0, -1)) !== raw || !existing.body.endsWith("\n")) {
				throw new Error("Conflicting delivery ID");
			}
			await syncDirectory(dirname(path));
		}
	}

	private async readReceipt(path: string, recipient: string, id: string): Promise<ReadReceipt | null> {
		const file = `${path}.read.json`;
		try {
			if (!(await lstat(file)).isFile()) throw damaged("receipt", id);
		} catch (error) {
			if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
			throw damaged("receipt", id);
		}
		try {
			const receipt = await readJson<ReadReceipt>(file);
			if (receipt.message_id === id && receipt.agent_id === recipient && timestamp(receipt.read_at)) return receipt;
		} catch { /* A present but unreadable receipt is not evidence of either state. */ }
		throw damaged("receipt", id);
	}

	private async readMessage(path: string, recipient: string, id: string, requester?: string): Promise<Message> {
		let message: Message;
		try {
			if (!(await lstat(path)).isFile()) throw damaged("message", id);
			const raw = new TextDecoder("utf-8", { fatal: true }).decode(await readFile(path));
			message = parseMessage(path, raw, null);
			if (message.metadata.id !== id || message.metadata.to !== recipient || message.metadata.channel !== null) throw damaged("message", id);
		} catch (error) {
			if ((error as NodeJS.ErrnoException).code === "ENOENT") throw error;
			throw damaged("message", id);
		}
		if (requester !== undefined && (message.metadata.origin || message.metadata.from !== requester)) throw new Error("only the sender can inspect this message's read status");
		message.read_at = (await this.readReceipt(path, recipient, id))?.read_at ?? null;
		return message;
	}

	async readInbox(recipient: string, options: ReadMessageOptions = {}): Promise<Message[]> {
		const directory = join(this.root, "inboxes", recipient);
		if (options.messageId !== undefined) {
			if (!nonempty(options.messageId)) throw new Error("message ID must not be empty");
			const message = await this.readMessage(join(directory, `${options.messageId}.md`), recipient, options.messageId);
			return [message];
		}
		if (!(await exists(directory))) return [];
		const messages: Message[] = [];
		const examples: string[] = [];
		let skipped = 0;
		const files = new Set(await readdir(directory));
		for (const name of files) {
			if (name.endsWith(".md.read.json") && !files.has(name.slice(0, -".read.json".length))) {
				skipped++;
				if (examples.length < 3) examples.push(damaged("message", name.slice(0, -".md.read.json".length)).message);
			}
			if (!name.endsWith(".md")) continue;
			const id = name.slice(0, -3);
			try {
				messages.push(await this.readMessage(join(directory, name), recipient, id));
			} catch (error) {
				skipped++;
				if (examples.length < 3) examples.push((error as NodeJS.ErrnoException).code === "ENOENT"
					? damaged("message", id).message : (error as Error).message);
			}
		}
		if (skipped) {
			const issue = new Error(`Skipped ${skipped} inbox ${skipped === 1 ? "record" : "records"}: ${examples.join("; ")}. Files left in place for recovery.`);
			if (options.onIssue) options.onIssue(issue);
			else console.error(`[pi-durable-inbox] ${issue.message}`);
		}
		return filterAndLimit(messages, options);
	}

	async markRead(recipient: string, messageId: string): Promise<ReadReceipt> {
		const [message] = await this.readInbox(recipient, { messageId });
		if (!message || message.metadata.to !== recipient) throw new Error("message is not in this agent's inbox");
		const receipt: ReadReceipt = { message_id: messageId, agent_id: recipient, read_at: message.read_at ?? new Date().toISOString() };
		if (message.read_at === null) {
			try {
				await publish(`${message.path}.read.json`, `${JSON.stringify(receipt, null, 2)}\n`, true);
				return receipt;
			} catch (error) {
				if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
			}
		}
		// A concurrent writer may have linked the receipt but not synced it yet.
		const existing = message.read_at === null ? await this.readReceipt(message.path, recipient, messageId) : receipt;
		if (!existing) throw damaged("receipt", messageId);
		await syncDirectory(dirname(message.path));
		return existing;
	}

	async getMessageStatus(requesterId: string, messageId: string) {
		const inboxRoot = join(this.root, "inboxes");
		if (await exists(inboxRoot)) {
			for (const entry of await readdir(inboxRoot, { withFileTypes: true })) {
				if (!entry.isDirectory()) continue;
				const path = join(inboxRoot, entry.name, `${messageId}.md`);
				if (!(await exists(path))) continue;
				const message = await this.readMessage(path, entry.name, messageId, requesterId);
				return {
					message_id: messageId,
					from: message.metadata.from,
					to: message.metadata.to,
					created_at: message.metadata.created_at,
					read: message.read_at !== null,
					read_at: message.read_at,
				};
			}
		}
		throw new Error("message not found");
	}
}
