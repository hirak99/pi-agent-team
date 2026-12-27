// Plain JavaScript: `pi-notify` runs from node_modules, where Node does not strip types. Types are in store.d.ts.
import { randomUUID } from "node:crypto";
import { closeSync, existsSync, mkdirSync, openSync } from "node:fs";
import { dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";

const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;

/** See docs/adr/0004-local-program-notifications.md. */
export const LIMITS = {
	gapMs: 2 * MINUTE,
	perSource: 20,
	perAgent: 100,
	perDay: 200,
	warnAfter: 10,
	warnWindowMs: 30 * MINUTE,
	textLength: 500,
	muteMs: DAY,
	maxMuteMs: 7 * DAY,
};

export class NoticeRefused extends Error {
	constructor(reason, message) {
		super(message);
		this.reason = reason;
	}
}

export const noticesPath = (root) => join(root, "notices.db");
export const utcMinute = (ms) => `${new Date(ms).toISOString().slice(0, 16).replace("T", " ")} UTC`;
export const isSource = (value) => /^[a-z0-9][a-z0-9._-]{0,47}$/.test(value);

/** One visible line: line breaks become spaces; control, direction and other invisible formatting characters go. */
export function cleanText(text) {
	return text.toWellFormed()
		.replace(/[\t\n\v\f\r\u0085\u2028\u2029]+/g, " ")
		.replace(/[\p{Cc}\u00ad\u061c\u180e\u200b\u200e\u200f\u202a-\u202e\u2060-\u206f\ufeff\u{e0000}-\u{e007f}]/gu, "")
		.trim();
}

export class NoticeStore {
	/** Creates the file, private to this user, unless `existing` is set and there is none. */
	static open(root, { existing = false } = {}) {
		const path = noticesPath(root);
		if (!existsSync(path)) {
			if (existing) return undefined;
			mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
			// SQLite gives its side files the mode of the database.
			closeSync(openSync(path, "a", 0o600));
		}
		return new NoticeStore(path);
	}

	constructor(path) {
		this.db = new DatabaseSync(path);
		try {
			this.db.exec("PRAGMA busy_timeout = 3000");
			this.transaction(() => {
				const version = this.db.prepare("PRAGMA user_version").get().user_version;
				if (version === 1) return;
				if (version !== 0) throw new Error("notices.db was written by a newer version. Update pi-agentic-team.");
				this.db.exec(`
					CREATE TABLE notices (
						id INTEGER PRIMARY KEY AUTOINCREMENT, agent TEXT NOT NULL, source TEXT NOT NULL,
						text TEXT NOT NULL, at INTEGER NOT NULL, delivery TEXT
					) STRICT;
					CREATE INDEX waiting ON notices(agent, source);
					CREATE TABLE deliveries (agent TEXT NOT NULL, at INTEGER NOT NULL) STRICT;
					CREATE INDEX recent_deliveries ON deliveries(agent, at);
					CREATE TABLE delivered_sources (
						agent TEXT NOT NULL, source TEXT NOT NULL, at INTEGER NOT NULL, warned INTEGER NOT NULL
					) STRICT;
					CREATE INDEX recent_sources ON delivered_sources(agent, at);
					CREATE TABLE mutes (agent TEXT NOT NULL, source TEXT NOT NULL, until INTEGER NOT NULL, PRIMARY KEY (agent, source)) STRICT;
					PRAGMA user_version = 1;
				`);
			});
		} catch (error) {
			this.db.close();
			throw error;
		}
	}

	close() {
		this.db.close();
	}

	transaction(run) {
		this.db.exec("BEGIN IMMEDIATE");
		try {
			const value = run();
			this.db.exec("COMMIT");
			return value;
		} catch (error) {
			if (this.db.isTransaction) this.db.exec("ROLLBACK");
			throw error;
		}
	}

	add(agent, source, text, now = Date.now()) {
		this.transaction(() => {
			const mute = this.db.prepare("SELECT until FROM mutes WHERE agent = ? AND source = ? AND until > ?").get(agent, source, now);
			if (mute) throw new NoticeRefused("muted", `the agent muted ${source} until ${utcMinute(mute.until)}`);
			// Notices being delivered still count: they come back if the delivery fails.
			const { total, own } = this.db.prepare("SELECT count(*) AS total, count(*) FILTER (WHERE source = ?) AS own FROM notices WHERE agent = ?").get(source, agent);
			if (own >= LIMITS.perSource) throw new NoticeRefused("full", `${own} notices from ${source} are already waiting for the agent`);
			if (total >= LIMITS.perAgent) throw new NoticeRefused("full", `${total} notices are already waiting for the agent`);
			this.db.prepare("INSERT INTO notices(agent, source, text, at) VALUES(?, ?, ?, ?)").run(agent, source, text, now);
		});
	}

	/** Drops what is waiting from the source, except notices already on their way. */
	mute(agent, source, until) {
		this.transaction(() => {
			this.db.prepare("INSERT INTO mutes(agent, source, until) VALUES(?, ?, ?) ON CONFLICT DO UPDATE SET until = excluded.until").run(agent, source, until);
			this.db.prepare("DELETE FROM notices WHERE agent = ? AND source = ? AND delivery IS NULL").run(agent, source);
		});
	}

	/** Every source when none is given. */
	unmute(agent, source) {
		this.db.prepare("DELETE FROM mutes WHERE agent = ? AND (? IS NULL OR source = ?)").run(agent, source ?? null, source ?? null);
	}

	mutes(agent, now = Date.now()) {
		return this.db.prepare("SELECT source, until FROM mutes WHERE agent = ? AND until > ? ORDER BY source").all(agent, now);
	}

	hasWaiting(agent) {
		return !!this.db.prepare("SELECT 1 FROM notices WHERE agent = ? LIMIT 1").get(agent);
	}

	/**
	 * Takes everything waiting as one delivery, if the limits allow one now and none is in progress. The delivery counts
	 * toward the limits from here on, so a crash cannot turn into a loop of immediate retries.
	 */
	claim(agent, now = Date.now()) {
		return this.transaction(() => {
			const notices = this.db.prepare("SELECT source, text, at, delivery FROM notices WHERE agent = ? ORDER BY id").all(agent);
			if (!notices.length || notices.some((notice) => notice.delivery !== null)) return undefined;
			this.db.prepare("DELETE FROM deliveries WHERE agent = ? AND at <= ?").run(agent, now - DAY);
			this.db.prepare("DELETE FROM delivered_sources WHERE agent = ? AND at <= ?").run(agent, now - LIMITS.warnWindowMs);
			this.db.prepare("DELETE FROM mutes WHERE agent = ? AND until <= ?").run(agent, now);
			const { count, first } = this.db.prepare("SELECT count(*) AS count, min(at) AS first FROM deliveries WHERE agent = ?").get(agent);
			// A time ahead of the clock means the clock was set back. It must not block deliveries until it catches up.
			const recent = this.db.prepare("SELECT 1 FROM deliveries WHERE agent = ? AND at > ? AND at <= ? LIMIT 1").get(agent, now - LIMITS.gapMs, now);
			if (recent || count >= LIMITS.perDay) return undefined;

			const id = randomUUID();
			this.db.prepare("UPDATE notices SET delivery = ? WHERE agent = ?").run(id, agent);
			this.db.prepare("INSERT INTO deliveries(agent, at) VALUES(?, ?)").run(agent, now);
			const noisy = [];
			for (const source of new Set(notices.map((notice) => notice.source))) {
				const past = this.db.prepare("SELECT count(*) AS times, coalesce(max(warned), 0) AS warned FROM delivered_sources WHERE agent = ? AND source = ?").get(agent, source);
				const warn = past.times + 1 >= LIMITS.warnAfter && !past.warned;
				if (warn) noisy.push({ source, times: past.times + 1 });
				this.db.prepare("INSERT INTO delivered_sources(agent, source, at, warned) VALUES(?, ?, ?, ?)").run(agent, source, now, warn ? 1 : 0);
			}
			return {
				id,
				notices: notices.map(({ source, text, at }) => ({ source, text, at })),
				noisy,
				...(count + 1 >= LIMITS.perDay ? { limitedUntil: (first ?? now) + DAY } : {}),
			};
		});
	}

	/** Deliveries that were started and neither finished nor released. */
	unfinished(agent) {
		return this.db.prepare("SELECT DISTINCT delivery FROM notices WHERE agent = ? AND delivery IS NOT NULL").all(agent).map((row) => row.delivery);
	}

	finish(delivery) {
		this.db.prepare("DELETE FROM notices WHERE delivery = ?").run(delivery);
	}

	/** Offers the notices again, except from a source muted since. */
	release(delivery, now = Date.now()) {
		this.transaction(() => {
			this.db.prepare("DELETE FROM notices WHERE delivery = ? AND EXISTS (SELECT 1 FROM mutes m WHERE m.agent = notices.agent AND m.source = notices.source AND m.until > ?)").run(delivery, now);
			this.db.prepare("UPDATE notices SET delivery = NULL WHERE delivery = ?").run(delivery);
		});
	}
}
