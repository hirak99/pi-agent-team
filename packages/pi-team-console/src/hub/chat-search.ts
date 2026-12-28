import { Worker } from "node:worker_threads";
import type { ChatMessage, ChatSearch, SearchResult } from "../protocol.ts";

const PAGE = 128;
const PAGE_CHARS = 512 * 1024;
let active = 0;

export function validSearch(request: ChatSearch): boolean {
	const { query, regex, direction, cursor, firstSeq, lastSeq } = request;
	return typeof query === "string" && query.length > 0 && query.length <= 256 && typeof regex === "boolean" &&
		(direction === "older" || direction === "newer") && Number.isSafeInteger(firstSeq) && Number.isSafeInteger(lastSeq) &&
		(cursor === undefined || (!!cursor && Number.isSafeInteger(cursor.seq) && Number.isSafeInteger(cursor.start) &&
			cursor.start >= 0 && ["text", "detail", "body"].includes(cursor.field)));
}

/** Never run user regexes on the hub event loop. Bound concurrency, wall time and
 * the amount cloned at once. Only a position leaves the worker, never an excerpt. */
export async function searchHistory(messages: readonly ChatMessage[], request: ChatSearch, signal: AbortSignal, timeout = 2000): Promise<SearchResult> {
	if (signal.aborted) return {};
	if (active >= 4) return { error: "Search is busy. Try again shortly." };
	const { query, regex, direction, cursor } = request;
	const older = direction === "older";
	let index = older ? messages.length : 0;
	if (cursor) {
		if (older) while (index && messages[index - 1]!.seq > cursor.seq) index--;
		else while (index < messages.length && messages[index]!.seq < cursor.seq) index++;
	}
	const worker = new Worker(new URL("./chat-search-worker.js", import.meta.url), {
		workerData: { query, regex, direction, cursor: cursor && { seq: cursor.seq, field: cursor.field, start: cursor.start } },
		execArgv: [], env: {}, resourceLimits: { maxOldGenerationSizeMb: 64 },
	});
	active++;
	try {
		return await new Promise<SearchResult>((resolve) => {
			const stop = () => finish({});
			const timer = setTimeout(() => finish({ error: "Search timed out. Try a simpler pattern." }), timeout);
			function finish(result: SearchResult) {
				clearTimeout(timer);
				signal.removeEventListener("abort", stop);
				resolve(result);
			}
			function next(result: SearchResult) {
				if (result.hit || result.error || signal.aborted) return finish(result);
				const page = [];
				let size = 0;
				while (page.length < PAGE && size < PAGE_CHARS && (older ? index > 0 : index < messages.length)) {
					const m = messages[older ? --index : index++]!;
					const text = m.tool?.label ?? m.text;
					const detail = m.role === "tool" ? m.tool?.detail : undefined;
					const body = m.role === "note" ? m.body : undefined;
					size += text.length + (detail?.length ?? 0) + (body?.length ?? 0);
					page.push({ id: m.id, seq: m.seq, text, detail, body });
				}
				if (!page.length) return finish({});
				worker.postMessage(page);
			}
			signal.addEventListener("abort", stop, { once: true });
			worker.on("message", next);
			worker.on("error", () => finish({ error: "Search failed. Try a simpler pattern." }));
			worker.on("exit", () => finish({ error: "Search stopped." }));
			next({});
		});
	} finally {
		await worker.terminate();
		active--;
	}
}
