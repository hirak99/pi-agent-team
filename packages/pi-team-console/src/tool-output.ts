import { stripVTControlCharacters } from "node:util";

import type { ToolOutput } from "./protocol.ts";
import { scrubSecrets } from "./hub/scrub.ts";
import { taskMutation, taskPanel, taskTool } from "./task-chip.ts";

const MAX_BYTES = 50 * 1024;
const MAX_LINES = 2000;
// A little context for scrubbing a value straddling a cut. Never copy an entire oversized result.
const SAMPLE = MAX_BYTES + 256;
const record = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null;

/** Apply the same boundary on both sides of the local socket. Whitelist fields, never spread a tool result. */
export function cleanToolOutput(raw: unknown, name: string): ToolOutput | undefined {
	if (!record(raw) || typeof raw.text !== "string") return undefined;
	const tail = name === "bash";
	// Bound the work before matching untrusted text. Scrub before the final byte cut (a mask can grow).
	const sample = tail ? raw.text.slice(-SAMPLE) : raw.text.slice(0, SAMPLE);
	const plain = stripVTControlCharacters(sample).replace(/\r\n?/g, "\n").replace(/[\x00-\x08\x0b-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]/g, "");
	// Never try to display a partial key block. Tool results also commonly contain quoted JSON fields.
	if (/-----(?:BEGIN|END) (?:[A-Z0-9 ]+ )?PRIVATE KEY-----/.test(plain)) return { text: "[Private key material omitted]" };
	const masked = plain.replace(/(["'][\w.-]{0,64}(?:password|passwd|token|secret|api[_-]?key|access[_-]?key|private[_-]?key|credential|authorization)[\w.-]{0,64}["']\s*:\s*)(?:"(?:[^"\\]|\\.)*"?|'[^']*'?|[^,}\n]+)/gi, "$1***");
	const lines = scrubSecrets(masked).split("\n");
	const bytes = Buffer.from((tail ? lines.slice(-MAX_LINES) : lines.slice(0, MAX_LINES)).join("\n"));
	const cut = raw.text.length > sample.length || bytes.length > MAX_BYTES || lines.length > MAX_LINES;
	let start = tail ? Math.max(0, bytes.length - MAX_BYTES) : 0;
	let end = tail ? bytes.length : Math.min(bytes.length, MAX_BYTES);
	while (start && (bytes.readUInt8(start) & 0xc0) === 0x80) start++;
	while (end < bytes.length && (bytes.readUInt8(end) & 0xc0) === 0x80) end--;
	const text = bytes.toString("utf8", start, end);
	return {
		text,
		...(name === "edit" && raw.diff === true ? { diff: true } : {}),
		...(name === "write" && raw.written === true ? { written: true } : {}),
		...(taskTool(name) && raw.task === true ? { task: true } : {}),
		...(cut || raw.truncated === true ? { truncated: true } : {}),
		...(raw.piTruncated === true ? { piTruncated: true } : {}),
		...(raw.imagesOmitted === true ? { imagesOmitted: true } : {}),
	};
}

/** Search only the current Pi branch, including pre-compaction results. Never read a file named in output. */
export function lookupToolOutput(branch: readonly unknown[], callId: string, name: string, taskInputs = false): ToolOutput | undefined {
	let match: Record<string, unknown> | undefined;
	const needsInput = name === "write" || (taskInputs && taskMutation(name));
	// null means a malformed or ambiguous input: use the receipt instead.
	let args: Record<string, unknown> | null | undefined;
	for (const entry of branch) {
		if (!record(entry) || entry.type !== "message" || !record(entry.message)) continue;
		const message = entry.message;
		if (needsInput && message.role === "assistant" && Array.isArray(message.content)) {
			for (const call of message.content) {
				if (call?.type !== "toolCall" || call.id !== callId) continue;
				args = !match && args === undefined && call.name === name && record(call.arguments) ? call.arguments : null;
			}
		}
		if (message.role !== "toolResult" || message.toolCallId !== callId) continue;
		if (match || message.toolName !== name) return undefined; // Ambiguous IDs must not return another call's result.
		match = message;
	}
	if (!match) return undefined;
	if (name === "write" && match.isError === false && typeof args?.content === "string") return cleanToolOutput({ written: true, text: args.content }, name);
	const details = record(match.details) ? match.details : undefined;
	if (name === "edit" && !match.isError && typeof details?.diff === "string" && details.diff) {
		return cleanToolOutput({ diff: true, text: details.diff }, name);
	}
	// Tool-specific details may contain private metadata, binary content or entire files. Only take text blocks.
	const blocks = Array.isArray(match.content) ? match.content : [];
	const tail = name === "bash";
	const parts: string[] = [];
	let remaining = SAMPLE;
	let imagesOmitted = false;
	for (let i = 0; i < blocks.length && remaining >= 0; i++) {
		const block = blocks[tail ? blocks.length - 1 - i : i];
		if (block?.type === "image") imagesOmitted = true;
		if (block?.type !== "text" || typeof block.text !== "string" || !block.text) continue;
		if (parts.length) remaining--;
		if (remaining > 0) parts.push(tail ? block.text.slice(-remaining) : block.text.slice(0, remaining));
		remaining -= block.text.length;
	}
	const text = (tail ? parts.reverse() : parts).join("\n");
	const piTruncated = record(details?.truncation) && details.truncation.truncated === true;
	if (taskTool(name) && match.isError === false && remaining >= 0 && !imagesOmitted && !piTruncated) {
		const panel = taskPanel(name, args ?? undefined, details, text);
		if (panel) return cleanToolOutput({ text: panel, task: true }, name);
	}
	return cleanToolOutput({ text, truncated: remaining < 0, imagesOmitted, piTruncated }, name);
}
