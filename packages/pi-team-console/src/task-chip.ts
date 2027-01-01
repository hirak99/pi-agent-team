import { isTaskTimer, type TaskChip } from "./protocol.ts";

const record = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);
const statuses = new Map([["pending", "Pending"], ["in_progress", "In progress"], ["completed", "Completed"], ["cancelled", "Cancelled"]]);
const status = (value: unknown) => typeof value === "string" ? statuses.get(value) : undefined;
const text = (value: unknown) => typeof value === "string" ? value.slice(0, 51500) : "";
const taskId = (value: unknown) => {
	const id = typeof value === "string" && /^(?:T#)?\d{1,16}$/.test(value) ? Number(value.replace(/^T#/, "")) : value;
	return typeof id === "number" && Number.isSafeInteger(id) && id > 0 ? id : undefined;
};
function ids(value: unknown): string {
	if (!Array.isArray(value)) return "";
	const shown = value.slice(0, 1000).map(taskId).filter(Boolean).map(id => `#${id}`);
	if (value.length > 1000) shown.push("…");
	return shown.join(", ");
}
const person = (value: unknown) => {
	if (record(value)) return value.isSelf ? "Self" : text(value.alias) || text(value.name);
	return value === "self" ? "Self" : text(value);
};

const timerValue = (value: unknown): value is string | null => value === null || isTaskTimer(value);
/** What a call set: "2h", "2h → 1d", "2h → off"; nothing for a task created without a reminder. */
function timerChange(timer: unknown, previous: unknown): string {
	if (!timerValue(timer)) return "";
	if (isTaskTimer(previous)) return `${previous} → ${timer ?? "off"}`;
	return timer ?? "";
}

export const taskMutation = (name: string) => name === "TaskCreate" || name === "TaskUpdate";
export const taskTool = (name: string) => taskMutation(name) || name === "TaskGet" || name === "TaskList";

/** Only short completion metadata may enter Console history. Never lift a subject
 * from a Get or List result: that task may belong to a different agent. */
export function taskChip(name: string, details: unknown): TaskChip | undefined {
	if (!record(details)) return;
	if (!taskTool(name)) return;
	if (name === "TaskList") return Array.isArray(details.tasks) ? { count: details.tasks.length } : undefined;
	const id = taskId(details.id);
	if (!id) return;
	const snapshot = details.taskSnapshot;
	if (!taskMutation(name) || !record(snapshot)) return { id };
	const { timer, previousTimer } = snapshot;
	return { id, subject: text(snapshot.subject).slice(0, 200), status: text(snapshot.status).slice(0, 16),
		...(timerValue(timer) ? { timer } : {}), ...(timerValue(previousTimer) ? { previousTimer } : {}) };
}

export function taskLabel(name: string, chip: TaskChip): string | undefined {
	if (name === "TaskList") {
		const n = chip.count;
		if (typeof n === "number" && Number.isSafeInteger(n) && n >= 0 && n <= 100) return `📋 Listed ${n} task${n === 1 ? "" : "s"}`;
		return;
	}
	const id = taskId(chip.id);
	if (!id) return;
	if (name === "TaskGet") return `📋 Viewed #${id}`;
	if (!taskMutation(name)) return;
	const state = status(chip.status);
	const verb = name === "TaskCreate" ? "Created" : state === "Completed" || state === "Cancelled" ? state : "Updated";
	const subject = text(chip.subject).slice(0, 200).replace(/\s+/g, " ").trim();
	const suffix = verb === "Updated" && state === "In progress" ? state : subject || state;
	const every = timerChange(chip.timer, chip.previousTimer);
	return `📋 ${verb} #${id}${every ? ` · ⏰ ${every}` : ""}${suffix ? ` · ${suffix}` : ""}`;
}

/** Format the saved call, never the current task. Unrecognized providers keep their normal output. */
export function taskPanel(name: string, args: Record<string, unknown> | undefined, details: Record<string, unknown> | undefined, receipt: string): string | undefined {
	if (name === "TaskList") {
		if (!Array.isArray(details?.tasks) || !/^T#\d+ /.test(receipt)) return;
		return receipt.replace(/^T#(\d+) (pending|in_progress|completed|cancelled)\b/gm, (_, id, state) => `#${id} · ${status(state)}`);
	}
	const id = taskId(details?.id);
	if (!id) return;
	const get = name === "TaskGet";
	let task: Record<string, unknown>;
	if (get) {
		// Use only the JSON already returned as text, including any requested history.
		let data: unknown;
		try { data = JSON.parse(receipt); } catch { return; }
		if (!record(data) || taskId(data.id) !== id || !text(data.subject) || !status(data.status)) return;
		task = data;
	} else {
		if (!args || !taskMutation(name) || !receipt.startsWith(`${name === "TaskCreate" ? "Created" : "Updated"} T#${id}.`)) return;
		if (name === "TaskUpdate" && taskId(args.taskId) !== id) return;
		task = record(details?.taskSnapshot) ? details.taskSnapshot : {};
	}
	const lines = [`Task #${id}`];
	function line(key: string, value?: string) { if (value) lines.push(`${key}: ${value}`); }
	line("Subject", text(task.subject) || text(args?.subject));
	const before = status(task.previousStatus), after = status(task.status ?? args?.status);
	line("Status", before && after && before !== after ? `${before} → ${after}` : after);
	line("Assignee", person(task.assignee ?? args?.assignee));
	line("Reminder", timerChange(task.timer ?? args?.timer, task.previousTimer));
	line("Blocked by", ids(task.blockedBy ?? args?.blockedBy));
	line("Added prerequisites", ids(args?.addBlockedBy));
	line("Removed prerequisites", ids(args?.removeBlockedBy));
	if (get) {
		line("Still waiting on", ids(task.unresolvedBlockers));
		line("Blocks", ids(task.blocks));
		for (const key of ["created", "started", "completed", "cancelled"]) {
			line(key[0]!.toUpperCase() + key.slice(1), [text(task[key + "At"]), person(task[key + "By"])].filter(Boolean).join(" · "));
		}
	}
	const description = text(args?.description ?? task.description);
	const result = text(args?.result ?? task.result);
	if (description || args?.description === "") lines.push("", "Description", description || "(cleared)");
	if (result) lines.push("", "Result", result);
	if (get && Array.isArray(task.history)) lines.push("", "History", task.history.map(event => JSON.stringify(event)).join("\n"));
	if (!get) lines.push("", receipt);
	return lines.join("\n");
}
