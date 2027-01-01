import { randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { transaction } from "./database.ts";
import { currentOwner, historicalPerson, type Owner } from "./identity.ts";

export const DEFAULT_TIMER = "7d";
const minutes = { m: 1, h: 60, d: 1440, w: 10080 };

export function intervalMs(timer: string): number {
	const match = typeof timer === "string" && /^([1-9]\d*)([mhdw])$/.exec(timer);
	if (match) {
		const ms = Number(match[1]) * minutes[match[2] as keyof typeof minutes] * 60_000;
		if (Number.isSafeInteger(ms) && ms <= 8_640_000_000_000_000 - Date.now()) return ms;
	}
	throw new Error("timer: use a positive whole interval like 30m, 12h, 7d or 2w, or null to disable.");
}

/** Read on every creation, so edits apply without a reload. */
export function defaultTimer(directory: string): string | null {
	const path = join(directory, "config.json");
	try {
		const value = JSON.parse(readFileSync(path, "utf8")).defaultTimer;
		if (value === undefined) return DEFAULT_TIMER;
		if (value !== null) intervalMs(value);
		return value;
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code === "ENOENT") return DEFAULT_TIMER;
		throw new Error(`Could not use ${path}. Expected {"defaultTimer": "2h"} (m, h, d or w) or null. Fix it, or set timer on this task.`);
	}
}

/** The assigner is the actor who last changed ownership, not necessarily the
 * creator. Resolve old solo keys the same way as TaskGet's event history. */
export function isAssigner(db: DatabaseSync, task: number, creator: string, actor: Owner): boolean {
	const event = db.prepare("SELECT id, actor FROM events WHERE task = ? AND kind = 'assigned' ORDER BY id DESC LIMIT 1").get(task);
	return event ? !!historicalPerson(db, String(event.actor), actor, Number(event.id)).isSelf : creator === actor.key;
}

export function setTimer(db: DatabaseSync, task: number, timer: string | null, start: string | null): void {
	if (timer === null) {
		db.prepare("DELETE FROM task_timers WHERE task = ?").run(task);
		return;
	}
	const interval = intervalMs(timer);
	db.prepare(`INSERT OR REPLACE INTO task_timers(task, period, interval_ms, due)
		VALUES (?, ?, ?, ?)`).run(task, timer, interval, start ? Date.parse(start) + interval : null);
}

export function timerDetail(db: DatabaseSync, task: number) {
	const row = db.prepare("SELECT period, due FROM task_timers WHERE task = ?").get(task);
	return { timer: row ? String(row.period) : null,
		...(row?.due != null ? { nextReminderAt: new Date(Number(row.due)).toISOString() } : {}) };
}

/** A cancelled prerequisite never completes, so someone has to act on the task. */
export function cancelledBlockers(db: DatabaseSync, task: number): number[] {
	return db.prepare(`SELECT u.prerequisite FROM unresolved u JOIN tasks p ON p.id = u.prerequisite
		WHERE u.task = ? AND p.status = 'cancelled' ORDER BY u.prerequisite`).all(task).map(row => Number(row.prerequisite));
}

// Check the due index first, even on a large worklist. Do not wake a session
// or acquire a write lock just because another agent has overdue work.
const due = `SELECT r.task FROM task_timers r CROSS JOIN tasks t ON t.id = r.task
	WHERE r.due <= ? AND (r.lease_until IS NULL OR r.lease_until <= ?)
	AND t.assignee = ? AND t.status IN ('pending','in_progress')
	AND (NOT EXISTS (SELECT 1 FROM unresolved u WHERE u.task = r.task)
		OR EXISTS (SELECT 1 FROM unresolved u JOIN tasks p ON p.id = u.prerequisite WHERE u.task = r.task AND p.status = 'cancelled'))`;

export function hasReminders(db: DatabaseSync, owner: string, now: number) {
	return !!db.prepare(`${due} LIMIT 1`).get(now, now, owner);
}

/** The schedule itself is durable pending mail. Don't accumulate stale notices
 * while offline. Claim one batch for the current owner, send outside the lock,
 * and restart only the timers still carrying this lease after acceptance. */
export function drainReminders(db: DatabaseSync, session: string, send: (id: string, body: string) => void): void {
	const now = Date.now();
	if (!hasReminders(db, currentOwner(db, session).key, now)) return;
	const lease = randomUUID();
	const body = transaction(db, () => {
		const owner = currentOwner(db, session).key;
		const count = Number(db.prepare(`UPDATE task_timers SET lease = ?, lease_until = ? WHERE task IN (${due})`)
			.run(lease, now + 30_000, now, now, owner).changes);
		if (!count) return;
		const rows = db.prepare(`SELECT t.id, substr(t.subject, 1, 161) AS subject, r.period
			FROM task_timers r JOIN tasks t ON t.id = r.task WHERE r.lease = ? ORDER BY r.due, t.id LIMIT 100`).all(lease);
		const lines = rows.slice(0, 20).map(row => {
			const title = [...String(row.subject)];
			const dropped = cancelledBlockers(db, Number(row.id)).slice(0, 10).map(id => `T#${id}`);
			const why = dropped.length ? `; blocker ${dropped.join(", ")} was cancelled: remove it or drop this task` : "";
			return `T#${row.id} — ${title.length > 160 ? title.slice(0, 160).join("") + "…" : row.subject} (next in ${row.period}${why})`;
		});
		if (rows.length > 20) lines.push(`Also due: ${rows.slice(20).map(row => `T#${row.id}`).join(", ")}.`);
		if (count > rows.length) lines.push(`And ${count - rows.length} more. Use TaskList to review your open work.`);
		const ask = count === 1 ? "this open task. If it's waiting on something, set a longer timer."
			: "these open tasks. For any task that's waiting on something, set a longer timer.";
		return `⏰ Please follow up on ${ask}\n${lines.join("\n")}`;
	});
	if (!body) return;
	try { send(lease, body); }
	catch (error) {
		db.prepare("UPDATE task_timers SET lease = NULL, lease_until = NULL WHERE lease = ?").run(lease);
		throw error;
	}
	db.prepare("UPDATE task_timers SET due = ? + interval_ms, lease = NULL, lease_until = NULL WHERE lease = ?").run(Date.now(), lease);
}
