// Plain JS so the worker also runs inside an installed npm package. Searches only the fields sent by the hub.
import { parentPort, workerData } from "node:worker_threads";

const { query, regex, direction, cursor } = workerData;
const older = direction === "older";
let pattern;
try {
	pattern = new RegExp(regex ? query : query.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "giu");
} catch {
	parentPort.postMessage({ error: "Invalid regular expression." });
}

// A cursor identifies an occurrence, not just a message. The second field is
// always after the label, regardless of which direction we are walking.
function inField(message, field, text) {
	if (!text) return;
	let hit;
	for (const match of text.matchAll(pattern)) {
		if (!match[0].length) continue;
		if (message.seq === cursor?.seq) {
			const delta = field === cursor.field ? match.index - cursor.start : field === "text" ? -1 : 1;
			if (older && delta >= 0) break;
			if (!older && delta <= 0) continue;
		}
		hit = { seq: message.seq, messageId: message.id, field, start: match.index, length: match[0].length };
		if (!older) break;
	}
	return hit;
}

if (pattern) parentPort.on("message", (page) => {
	for (const m of page) {
		const label = () => inField(m, "text", m.text);
		const more = () => m.detail ? inField(m, "detail", m.detail) : inField(m, "body", m.body);
		const hit = older ? more() || label() : label() || more();
		if (hit) return parentPort.postMessage({ hit });
	}
	parentPort.postMessage({});
});
