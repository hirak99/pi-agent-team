export interface NativeNotificationApi {
	sendMessage<T = unknown>(
		message: { customType: string; content: string; display: boolean; details?: T },
		options: { deliverAs: "steer" | "followUp"; triggerTurn: boolean },
	): void;
	on(event: any, handler: (event: any, ctx: any) => void): unknown;
}

export interface NativeNotificationInput<T = unknown> {
	customType: string;
	content: string;
	details?: T;
}

interface Pending {
	input: NativeNotificationInput;
	/** A run ended without delivering it. Pi drains its queue before a run ends, so it is no longer queued. */
	missed: boolean;
	onSaved?: (() => void) | undefined;
}

/**
 * Returns a function that delivers visible custom messages without entering Pi's user-input path. Call it once, while
 * the extension loads. Pi steers active runs and starts a new run when idle because triggerTurn is true.
 *
 * While the agent is busy a message waits in Pi's queue. Esc, Stop and restoring queued messages to the editor empty
 * that queue without telling extensions. Messages lost that way are sent again when the run settles. After a stop they
 * are only saved to the session, where the agent reads them on its next turn: the user has just stopped it.
 *
 * `onSaved` reports that case, because Pi emits no message_end to extensions for a message saved without a turn.
 */
export function createNativeNotifier(pi: NativeNotificationApi): <T>(input: NativeNotificationInput<T>, onSaved?: () => void) => void {
	let pending: Pending[] = [];
	let signal: AbortSignal | undefined;

	function send(item: Pending): void {
		pending.push(item);
		// Queued now, it would stay behind until the next run. Hold it until this one settles.
		if (signal?.aborted) return;
		pi.sendMessage({ ...item.input, display: true }, { deliverAs: "steer", triggerTurn: true });
	}

	pi.on("agent_start", (_event, ctx) => { signal = ctx?.signal; });
	pi.on("message_end", ({ message }) => {
		if (message.role !== "custom") return;
		const index = pending.findIndex(({ input }) => input.customType === message.customType && input.content === message.content);
		if (index >= 0) pending.splice(index, 1);
	});
	pi.on("agent_end", () => { for (const item of pending) item.missed = true; });
	pi.on("agent_settled", (event) => {
		const stopped = event?.aborted ?? signal?.aborted ?? false;
		signal = undefined;
		const lost = pending.filter((item) => stopped || item.missed);
		pending = pending.filter((item) => !lost.includes(item));
		for (const item of lost) {
			if (!stopped) {
				send({ ...item, missed: false });
				continue;
			}
			pi.sendMessage({ ...item.input, display: true }, { deliverAs: "steer", triggerTurn: false });
			item.onSaved?.();
		}
	});

	return (input, onSaved) => send({ input, missed: false, onSaved });
}
