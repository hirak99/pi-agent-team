import { watch, type FSWatcher } from "node:fs";
import { basename, join } from "node:path";

import { ensureDirectory, type MessageStore } from "./store.ts";
import type { Message } from "./types.ts";

export type NativeMessageSender<Sender extends SenderIdentity = SenderIdentity> = (
	prompt: string,
	message: Message,
	sender: Sender,
) => void | Promise<void>;

export interface SenderIdentity {
	name: string;
}

/**
 * Presentation hooks: consumers decide who a message is from and how a
 * wake-up prompt is rendered. Keeping these out of the watcher is what makes
 * the delivery machinery reusable across packages with different identity
 * models and prompt formats.
 */
export interface DeliveryHooks<Sender extends SenderIdentity = SenderIdentity> {
	/** Caps what is delivered from the unread messages found at start. */
	backlog?: {
		limit: number;
		/** Called before the newest `limit` are delivered. The `skipped` older ones stay unread. */
		announce(found: { skipped: number; oldest: string }): void | Promise<void>;
	};
	resolveSender(message: Message): Promise<Sender>;
	formatInline(sender: Sender, message: Message): string;
	formatReference(sender: Sender, message: Message): string;
}

/**
 * Delivers durable inbox messages through a native custom-message API (e.g.
 * pi.sendMessage via createNativeNotifier). Never writes to the terminal or
 * enters Pi's user-input path.
 */
export class InboxDelivery<Sender extends SenderIdentity = SenderIdentity> {
	private watcher: FSWatcher | undefined;
	private recipient: string | undefined;
	private generation = 0;
	private readonly delivered = new Set<string>();
	private queue: Promise<void> = Promise.resolve();
	private readonly store: Pick<MessageStore, "root" | "readInbox">;
	private readonly hooks: DeliveryHooks<Sender>;
	private readonly sendPrompt: NativeMessageSender<Sender>;
	private readonly onError: (error: Error) => void;

	constructor(
		store: Pick<MessageStore, "root" | "readInbox">,
		hooks: DeliveryHooks<Sender>,
		sendPrompt: NativeMessageSender<Sender>,
		onError: (error: Error) => void = (error) => console.error(`[pi-durable-inbox] ${error.message}`),
	) {
		this.store = store;
		this.hooks = hooks;
		this.sendPrompt = sendPrompt;
		this.onError = onError;
	}

	async start(recipient: string, previouslyDelivered: Iterable<string> = []): Promise<void> {
		await this.stop();
		for (const messageId of previouslyDelivered) this.delivered.add(messageId);
		const generation = ++this.generation;
		this.recipient = recipient;
		const directory = join(this.store.root, "inboxes", recipient);
		await ensureDirectory(directory);
		this.watcher = watch(directory, { persistent: false }, (_eventType, filename) => {
			// A receipt or temp file must not trigger another full scan (and
			// another warning for every damaged entry) on every write.
			if (!filename) void this.scan(generation).catch((error: Error) => this.onError(error));
			else if (filename.endsWith(".md")) this.enqueue(basename(filename, ".md"), generation);
			else if (filename.endsWith(".md.read.json")) this.enqueue(basename(filename, ".md.read.json"), generation);
		});
		this.watcher.on("error", (error) => this.onError(error));
		await this.scan(generation, true);
	}

	async stop(options: { preserveDelivered?: boolean } = {}): Promise<void> {
		++this.generation;
		this.watcher?.close();
		this.watcher = undefined;
		this.recipient = undefined;
		await this.queue;
		if (!options.preserveDelivered) this.delivered.clear();
	}

	/** IDs whose native delivery completed before a preserved reload handoff. */
	snapshotDelivered(): Set<string> {
		return new Set(this.delivered);
	}

	async flush(): Promise<void> {
		await this.queue;
	}

	enqueue(messageId: string, generation = this.generation): void {
		if (!this.recipient || generation !== this.generation || this.delivered.has(messageId)) return;
		this.delivered.add(messageId);
		this.queue = this.queue.then(() => this.deliver(messageId, generation)).catch((error: Error) => {
			this.delivered.delete(messageId);
			this.onError(error);
		});
	}

	private async scan(generation: number, starting = false): Promise<void> {
		const recipient = this.recipient;
		if (!recipient || generation !== this.generation) return;
		const backlog = starting ? this.hooks.backlog : undefined;
		const messages = await this.store.readInbox(recipient, { limit: backlog ? Infinity : 200, onIssue: this.onError });
		let unread = messages.filter((message) => message.read_at === null && !this.delivered.has(message.metadata.id));
		if (backlog && unread.length) {
			const oldest = unread[0]!.metadata.created_at;
			const skipped = unread.slice(0, -backlog.limit);
			for (const message of skipped) this.delivered.add(message.metadata.id);
			unread = unread.slice(skipped.length);
			this.queue = this.queue.then(() => generation === this.generation ? backlog.announce({ skipped: skipped.length, oldest }) : undefined)
				.catch((error: Error) => this.onError(error));
		}
		for (const message of unread) this.enqueue(message.metadata.id, generation);
	}

	private async deliver(messageId: string, generation: number): Promise<void> {
		const recipient = this.recipient;
		if (!recipient || generation !== this.generation) {
			this.delivered.delete(messageId);
			return;
		}
		const [message] = await this.store.readInbox(recipient, { messageId });
		if (!message || message.read_at !== null || generation !== this.generation) {
			this.delivered.delete(messageId);
			return;
		}
		const sender = await this.hooks.resolveSender(message);
		if (generation !== this.generation) {
			this.delivered.delete(messageId);
			return;
		}
		const delivery = message.metadata.delivery ?? "inline";
		const prompt = delivery === "inline"
			? this.hooks.formatInline(sender, message)
			: this.hooks.formatReference(sender, message);
		await this.sendPrompt(prompt, message, sender);
	}
}
