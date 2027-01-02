import { randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { transaction } from "./database.ts";
import { currentOwner, type Owner } from "./identity.ts";
import type { Status } from "./api.ts";

interface Task { id: number; subject: string; description?: string; creator: string; assignee: string; status: Status; result: string | null }
const open = (status: Status) => status === "pending" || status === "in_progress";
const title = (task: Task) => `T#${task.id} — ${task.subject}`;
/** The assignment notice carries the brief whole or not at all: a cut brief reads as complete. About 1,000 tokens. */
export const BRIEF_INLINE_MAX = 4_000;
const brief = (task: Task) => {
	const text = task.description?.trim() ?? "";
	if (!text) return "";
	if (text.length > BRIEF_INLINE_MAX) {
		return `\nThe description is ${text.length.toLocaleString("en-US")} characters, too long to include here. Read it with TaskGet T#${task.id} before starting.`;
	}
	return `\nDescription:\n${text}`;
};
const blockers = (ids: number[]) => ids.length ? ` Blocked by ${ids.map((id) => `T#${id}`).join(", ")}.` : "";

/** Notification matrix (ADR 0001). Decisions run inside the task transaction, not on delivery.
 * - Self-creation, ordinary edits and repeated transitions are silent.
 * - Assignment informs the new and former owners, except the actor. Include outstanding blockers, and the
 *   description when it fits (BRIEF_INLINE_MAX); otherwise say how long it is and to read it with TaskGet.
 * - Closing delegated work informs its creator, with the result, including cancellation.
 * - An open dependent becomes ready only after its LAST blocker clears. Attaching an already
 *   completed prerequisite to a ready task also signals readiness. A later reopen can block it again.
 * - Cancellation is NOT completion: inform affected owners, do not unblock or cascade cancellation.
 * - Readiness is for the current assignee, unless they made the change themselves. Coalesce per recipient per change.
 * - Anyone may add or remove prerequisites of an open task. Its assignee learns who changed what, and the assignee
 *   of each open prerequisite learns that work now waits on it (or no longer does). The actor is never notified, and a
 *   person who is both gets one message.
 */
export class Notifications {
	private readonly pending = new Map<string, string[]>();
	private readonly actor: Owner;
	constructor(actor: Owner) { this.actor = actor; }

	private add(key: string, body: string): void {
		const parts = this.pending.get(key) ?? [];
		parts.push(body);
		this.pending.set(key, parts);
	}
	assignment(task: Task, old: string | undefined, unresolved: number[]): void {
		if (old === task.assignee) return;
		if (task.assignee !== this.actor.key) {
			this.add(task.assignee, `${this.actor.name ?? "Another session"} assigned you ${title(task)}.${blockers(unresolved)}${brief(task)}`);
		}
		if (old && old !== this.actor.key) this.add(old, `${title(task)} was reassigned. It is no longer yours.`);
	}
	closed(task: Task): void {
		if (task.creator !== task.assignee) this.add(task.creator,
			`${this.actor.name ?? "Another session"} ${task.status} ${title(task)}.\n${task.result}`);
	}
	/** `waiting` is false when the task is new: its assignee is already told by the assignment notice. */
	dependencies(task: Task, added: Task[], removed: Task[], unresolved: number[], waiting: boolean): void {
		const who = this.actor.name ?? "Another session";
		const list = (items: Task[]) => items.map(title).join("; ");
		if (waiting && task.assignee !== this.actor.key) {
			const lines = [`${who} changed the prerequisites of ${title(task)}.`];
			if (added.length) lines.push(`Added: ${list(added)}.`);
			if (removed.length) lines.push(`Removed: ${list(removed)}.`);
			this.add(task.assignee, `${lines.join(" ")}${blockers(unresolved)}`);
		}
		const owners = new Map<string, string[]>();
		const note = (prerequisite: Task, text: string) => {
			if (!open(prerequisite.status) || prerequisite.assignee === this.actor.key || prerequisite.assignee === task.assignee) return;
			owners.set(prerequisite.assignee, [...(owners.get(prerequisite.assignee) ?? []), text]);
		};
		for (const item of added) note(item, `${who} made ${title(task)} wait on your ${title(item)}.`);
		for (const item of removed) note(item, `${who} removed ${title(item)} from the prerequisites of ${title(task)}. It no longer waits on your work.`);
		for (const [recipient, parts] of owners) this.add(recipient, parts.join("\n"));
	}
	ready(task: Task): void { this.add(task.assignee, `${title(task)} is ready. No unresolved prerequisites remain.`); }
	prerequisite(task: Task, prerequisite: Task, cancelled: boolean): void {
		const action = cancelled ? "was cancelled; review the dependency" : "reopened";
		this.add(task.assignee, `${title(prerequisite)} ${action}. ${title(task)} is blocked.`);
	}
	queue(db: DatabaseSync, now: string): number {
		const insert = db.prepare("INSERT INTO notices(recipient,body,created_at) VALUES(?,?,?)");
		for (const [recipient, parts] of this.pending) insert.run(recipient, parts.join("\n\n"), now);
		return this.pending.size;
	}
}

export function hasNotices(db: DatabaseSync, recipient: string): boolean {
	return !!db.prepare(`SELECT 1 FROM notices WHERE recipient = ? AND delivered_at IS NULL AND
		(lease_until IS NULL OR lease_until <= ?) LIMIT 1`).get(recipient, Date.now());
}

/** A session that starts with more waiting gets only the newest, so they don't fill its context. */
export const BACKLOG_LIMIT = 50;
const STALE_AFTER_MS = 60 * 60_000;

/** What to say ahead of a backlog. Task state stays readable, so older updates are only named. */
function backlogNote(older: string[], oldest: string, now: number): string | undefined {
	const lines: string[] = [];
	if (older.length) {
		const tasks = [...new Set(older.flatMap((body) => /T#\d+/.exec(body)?.[0] ?? []))];
		const more = tasks.length > BACKLOG_LIMIT ? ` and ${tasks.length - BACKLOG_LIMIT} more` : "";
		lines.push(`${older.length} older task update${older.length === 1 ? " is" : "s are"} not shown, about ${tasks.slice(0, BACKLOG_LIMIT).join(", ")}${more}. Check with TaskGet or TaskList.`);
	}
	if (now - Date.parse(oldest) > STALE_AFTER_MS) {
		lines.push(`Some task updates have waited since ${oldest.slice(0, 16).replace("T", " ")} UTC. Check they're still current before acting on them.`);
	}
	return lines.join("\n") || undefined;
}

/** SQLite is the durable inbox for task events, independent of the team message/reply namespace.
 * Claim before native dispatch, acknowledge after acceptance. A crash between dispatch and ack
 * can redeliver a notice, never a task mutation. An abandoned lease expires on the next drain.
 */
export function drainNotices(db: DatabaseSync, session: string, send: (id: number, body: string) => void): void {
	const now = Date.now();
	const lease = randomUUID();
	const claimed = transaction(db, () => {
		const owner = currentOwner(db, session);
		return db.prepare(`UPDATE notices SET lease = ?, lease_until = ?
			WHERE recipient = ? AND delivered_at IS NULL AND (lease_until IS NULL OR lease_until <= ?)
			RETURNING id, body, created_at`).all(lease, now + 30_000, owner.key, now);
	});
	const delivered = (through: number, from = through) => db.prepare(`UPDATE notices SET delivered_at = ?, lease = NULL, lease_until = NULL
		WHERE id BETWEEN ? AND ? AND lease = ?`).run(new Date().toISOString(), from, through, lease);
	try {
		const rows = claimed.sort((a, b) => Number(a.id) - Number(b.id));
		if (!rows.length) return;
		const older = rows.slice(0, -BACKLOG_LIMIT);
		const note = backlogNote(older.map((row) => String(row.body)), String(rows[0]!.created_at), now);
		if (note) send(Number(rows[0]!.id), note);
		if (older.length) delivered(Number(older.at(-1)!.id), Number(older[0]!.id));
		for (const row of rows.slice(older.length)) {
			send(Number(row.id), String(row.body));
			delivered(Number(row.id));
		}
	} catch (error) {
		db.prepare("UPDATE notices SET lease = NULL, lease_until = NULL WHERE lease = ?").run(lease);
		throw error;
	}
}
