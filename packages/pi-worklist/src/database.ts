import { mkdirSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";

export function worklistPath(env = process.env): string {
	return join(resolve(env.PI_WORKLIST_DIR || join(env.PI_CODING_AGENT_DIR || join(homedir(), ".pi", "agent"), "pi-worklist")), "worklist.db");
}

/** Synchronous only: never hold a SQLite write lock while asking another extension or sending a notice. */
export function transaction<T>(db: DatabaseSync, run: () => T, write = true): T {
	db.exec(write ? "BEGIN IMMEDIATE" : "BEGIN");
	try {
		const value = run();
		db.exec("COMMIT");
		return value;
	} catch (error) {
		if (db.isTransaction) db.exec("ROLLBACK");
		throw error;
	}
}

export function openDatabase(path: string): DatabaseSync {
	mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
	const db = new DatabaseSync(path);
	try {
		db.exec("PRAGMA busy_timeout = 3000; PRAGMA foreign_keys = ON");
		transaction(db, () => {
			const version = db.prepare("PRAGMA user_version").get()!.user_version;
			if (version !== 0 && version !== 1) throw new Error("Unsupported worklist database version. Update pi-worklist.");
			if (version === 0) db.exec(`
				CREATE TABLE bindings (
					id INTEGER PRIMARY KEY, session TEXT NOT NULL, agent TEXT NOT NULL, name TEXT NOT NULL,
					since TEXT NOT NULL, until TEXT, through_event INTEGER NOT NULL
				) STRICT;
				CREATE UNIQUE INDEX current_session ON bindings(session) WHERE until IS NULL;
				CREATE UNIQUE INDEX current_agent ON bindings(agent) WHERE until IS NULL;
				CREATE INDEX agent_history ON bindings(agent, id DESC);
				CREATE INDEX session_history ON bindings(session, through_event, id);

				CREATE TABLE tasks (
					id INTEGER PRIMARY KEY AUTOINCREMENT,
					subject TEXT NOT NULL, description TEXT NOT NULL,
					status TEXT NOT NULL CHECK(status IN ('pending','in_progress','completed','cancelled')),
					creator TEXT NOT NULL, creator_session TEXT NOT NULL, created_at TEXT NOT NULL,
					assignee TEXT NOT NULL, assignee_session TEXT NOT NULL, started_at TEXT,
					closed_by TEXT, closed_session TEXT, closed_at TEXT, result TEXT
				) STRICT;
				CREATE INDEX owned_tasks ON tasks(assignee, id);
				CREATE INDEX created_tasks ON tasks(creator, id);
				CREATE INDEX task_status ON tasks(status, id);
				CREATE INDEX open_tasks ON tasks(assignee, id) WHERE status IN ('pending','in_progress');
				CREATE TABLE dependencies (
					task INTEGER NOT NULL REFERENCES tasks(id), prerequisite INTEGER NOT NULL REFERENCES tasks(id),
					PRIMARY KEY (task, prerequisite), CHECK (task <> prerequisite)
				) STRICT;
				CREATE INDEX dependents ON dependencies(prerequisite, task);
				CREATE VIEW unresolved AS
					SELECT d.task, d.prerequisite FROM dependencies d JOIN tasks p ON p.id = d.prerequisite
					WHERE p.status <> 'completed';
				CREATE TABLE events (
					id INTEGER PRIMARY KEY, task INTEGER NOT NULL REFERENCES tasks(id), at TEXT NOT NULL,
					actor TEXT NOT NULL, actor_session TEXT NOT NULL, actor_name TEXT,
					kind TEXT NOT NULL, data TEXT NOT NULL
				) STRICT;
				CREATE INDEX task_history ON events(task, id);
				CREATE TABLE notices (
					id INTEGER PRIMARY KEY AUTOINCREMENT, recipient TEXT NOT NULL, body TEXT NOT NULL,
					created_at TEXT NOT NULL, lease TEXT, lease_until INTEGER, delivered_at TEXT
				) STRICT;
				CREATE INDEX pending_notices ON notices(recipient, id) WHERE delivered_at IS NULL;
				PRAGMA user_version = 1;
			`);
			// Additive v1 extension: no backfill. Older sessions still write the
			// same transition events, so their handoffs and closures also take
			// effect immediately without mistaking identity adoption for a handoff.
			db.exec(`
				CREATE TABLE IF NOT EXISTS task_timers (
					task INTEGER PRIMARY KEY REFERENCES tasks(id) ON DELETE CASCADE,
					period TEXT NOT NULL, interval_ms INTEGER NOT NULL CHECK(interval_ms > 0),
					due INTEGER, lease TEXT, lease_until INTEGER
				) STRICT;
				CREATE INDEX IF NOT EXISTS due_timers ON task_timers(due) WHERE due IS NOT NULL;
				CREATE INDEX IF NOT EXISTS leased_timers ON task_timers(lease) WHERE lease IS NOT NULL;
				CREATE TRIGGER IF NOT EXISTS timer_transition AFTER INSERT ON events
				WHEN NEW.kind IN ('assigned','reopened','completed','cancelled') BEGIN
					UPDATE task_timers SET lease = NULL, lease_until = NULL,
						due = CASE WHEN NEW.kind IN ('assigned','reopened')
							THEN round(unixepoch(NEW.at, 'subsec') * 1000) + interval_ms END
					WHERE task = NEW.task;
				END;
				CREATE TRIGGER IF NOT EXISTS timer_unblocked AFTER INSERT ON events
				WHEN NEW.kind = 'unblocked' BEGIN
					UPDATE task_timers SET lease = NULL, lease_until = NULL,
						due = round(unixepoch(NEW.at, 'subsec') * 1000) + interval_ms
					WHERE task = NEW.task AND due IS NOT NULL;
				END;
			`);
		});
		return db;
	} catch (error) {
		db.close();
		throw error;
	}
}
