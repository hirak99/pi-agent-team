import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";

import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import type { createNativeNotifier } from "pi-durable-inbox";

import { formatNotices, noticeSources } from "./format.ts";
import { NoticeStore } from "./store.js";

export const LOCAL_NOTICE_TYPE = "local-notice";
const COMMAND = fileURLToPath(new URL("../../bin/pi-notify.mjs", import.meta.url));

interface Running {
	ctx: ExtensionContext;
	agentId: string;
	isCurrent: () => Promise<boolean>;
	timer: NodeJS.Timeout;
	store?: NoticeStore | undefined;
	/** The one delivery in progress. `seen` once Pi has read it from its queue, just before it saves it. */
	delivery?: { id: string; seen: boolean } | undefined;
	busy: boolean;
	lastError?: string | undefined;
}

/** Whether the session file holds the delivery. Pi writes no file before a session's first reply. */
function isSaved(ctx: ExtensionContext, id: string): boolean {
	const file = ctx.sessionManager.getSessionFile();
	if (file && !existsSync(file)) return false;
	return ctx.sessionManager.getEntries().some((entry) =>
		entry.type === "custom_message" && entry.customType === LOCAL_NOTICE_TYPE &&
		(entry.details as { deliveryId?: unknown } | undefined)?.deliveryId === id);
}

/** Delivers what `pi-notify` left for this session's agent. ADR 0004 explains the limits and the handover. */
export function createNoticeDelivery(pi: ExtensionAPI, root: string, notify: ReturnType<typeof createNativeNotifier>, pollMs = 2_000) {
	let running: Running | undefined;

	pi.on("message_end", async ({ message }) => {
		if (message.role !== "custom" || message.customType !== LOCAL_NOTICE_TYPE || !running?.delivery) return;
		if ((message.details as { deliveryId?: unknown } | undefined)?.deliveryId === running.delivery.id) running.delivery.seen = true;
	});

	/** Settles what an earlier session of this agent, or an earlier load of this extension, left unfinished. */
	function open(current: Running): NoticeStore | undefined {
		if (current.store) return current.store;
		const store = NoticeStore.open(root, { existing: true });
		if (!store) return undefined;
		try {
			for (const id of store.unfinished(current.agentId)) isSaved(current.ctx, id) ? store.finish(id) : store.release(id);
		} catch (error) {
			store.close();
			throw error;
		}
		current.store = store;
		return store;
	}

	async function tick(current: Running): Promise<void> {
		if (current.busy) return;
		current.busy = true;
		try {
			const pending = current.delivery;
			if (pending) {
				if (!pending.seen || !isSaved(current.ctx, pending.id)) return;
				current.store?.finish(pending.id);
				current.delivery = undefined;
			}
			// An agent can be registered again elsewhere: only its current session may settle or deliver.
			if (!current.store && !(await current.isCurrent())) return;
			if (running !== current || !open(current)?.hasWaiting(current.agentId)) return;
			if (!(await current.isCurrent()) || running !== current) return;
			const delivery = current.store?.claim(current.agentId);
			if (!delivery) return;
			const state = { id: delivery.id, seen: false };
			current.delivery = state;
			notify({
				customType: LOCAL_NOTICE_TYPE,
				content: formatNotices(delivery, current.agentId, COMMAND),
				// The Console shows senderName on its one-line note.
				details: { deliveryId: delivery.id, senderName: `${delivery.notices.length} from ${noticeSources(delivery.notices).join(", ")}` },
			}, () => { state.seen = true; });
			current.lastError = undefined;
		} catch (error) {
			const text = error instanceof Error ? error.message : String(error);
			if (text !== current.lastError && current.ctx.hasUI) current.ctx.ui.notify(`Local notices could not be read: ${text}`, "error");
			current.lastError = text;
		} finally {
			current.busy = false;
		}
	}

	function stop(): void {
		const current = running;
		running = undefined;
		if (!current) return;
		clearInterval(current.timer);
		try {
			if (current.delivery) isSaved(current.ctx, current.delivery.id) ? current.store?.finish(current.delivery.id) : current.store?.release(current.delivery.id);
			current.store?.close();
		} catch {
			// The agent's next session settles it.
		}
	}

	return {
		start(ctx: ExtensionContext, agentId: string, isCurrent: () => Promise<boolean>): void {
			stop();
			const current: Running = { ctx, agentId, isCurrent, busy: false, timer: setInterval(() => void tick(current), pollMs).unref() };
			running = current;
		},
		stop,
	};
}
