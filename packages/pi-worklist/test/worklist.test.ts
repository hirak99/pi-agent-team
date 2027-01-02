import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import test, { type TestContext } from "node:test";
import { Worker } from "node:worker_threads";
import type { Registration, Resolver } from "../src/identity.ts";
import { LocalWorklist } from "../src/worklist.ts";
import { BRIEF_INLINE_MAX } from "../src/notifications.ts";

function fixture(t: TestContext) {
	const root = mkdtempSync(join(tmpdir(), "worklist-"));
	const path = join(root, "worklist.db");
	const handles: LocalWorklist[] = [];
	const peers = new Map<string, Registration>();
	const register = (sessionId: string, name: string, agentId = randomUUID() as string) => {
		const entry: Registration = { agentId, sessionId, name, status: "active" };
		peers.set(agentId, entry);
		return entry;
	};
	const session = (id: string, team = false) => {
		const resolve: Resolver = async (ids) => ({
			self: [...peers.values()].find((p) => p.sessionId === id) ?? null,
			agents: [...peers.values()].filter((p) => ids.includes(p.agentId)),
		});
		const handle = new LocalWorklist(path, id, team ? resolve : undefined);
		handles.push(handle);
		return handle;
	};
	t.after(() => {
		for (const handle of handles) handle.close();
		rmSync(root, { recursive: true, force: true });
	});
	return { path, session, register };
}
async function notices(owner: LocalWorklist) {
	const bodies: string[] = [];
	await owner.drain((_id, body) => bodies.push(body));
	return bodies;
}

const minute = 60_000;
const clock = Date.parse("2026-01-01T12:00:00.123Z");
const at = (minutes: number) => new Date(clock + minutes * minute).toISOString();

test("new timers default to seven days; edits leave them alone, explicit reset restarts, null disables", async t => {
	t.mock.timers.enable({ apis: ["Date"], now: clock });
	const { session } = fixture(t);
	const a = session("solo");
	await a.create({ subject: "Default" });
	await a.create({ subject: "Off", timer: null });
	const task = await a.get(1);
	assert.equal(task.timer, "7d"); assert.equal(task.nextReminderAt, at(7 * 1440));
	assert.equal((await a.get(2)).timer, null); assert.ok(!("nextReminderAt" in await a.get(2)));
	assert.doesNotMatch(JSON.stringify(await a.list()), /timer|nextReminderAt/);
	t.mock.timers.tick(minute);
	await a.update({ taskId: 1, subject: "Edited", status: "in_progress" });
	assert.equal((await a.get(1)).nextReminderAt, task.nextReminderAt);
	await a.update({ taskId: 1, timer: "2w" });
	assert.equal((await a.get(1)).nextReminderAt, at(1 + 14 * 1440));
	await a.update({ taskId: 1, timer: "1m" });
	t.mock.timers.tick(minute - 1);
	assert.deepEqual(await notices(a), []);
	await a.update({ taskId: 1, timer: "1m" });
	t.mock.timers.tick(1);
	assert.deepEqual(await notices(a), []);
	await a.update({ taskId: 1, timer: null });
	t.mock.timers.tick(30 * 1440 * minute);
	assert.deepEqual(await notices(a), []);
	assert.deepEqual((await a.get(1, true)).history?.filter(e => "timer" in e).map(e => e.timer), ["7d", "2w", "1m", "1m", null]);
	await assert.rejects(a.create({ subject: "Bad", timer: "0m" }), /timer:/);
	await assert.rejects(a.update({ taskId: 1, timer: "1x", subject: "Rollback" }), /timer:/);
	assert.equal((await a.get(1)).subject, "Edited"); assert.equal((await a.list()).tasks.length, 2);
});

test("offline intervals coalesce by assignee; in-progress work repeats, blocked work waits, closures pause until reopen", async t => {
	t.mock.timers.enable({ apis: ["Date"], now: clock });
	const { session } = fixture(t);
	const a = session("a"), b = session("b");
	await a.create({ subject: "First", timer: "30m" });
	await a.create({ subject: "Waiting", description: "Not in reminder", timer: "1h", blockedBy: [1] });
	await a.update({ taskId: 1, status: "in_progress" });
	await b.create({ subject: "Someone else", timer: "1h" });
	a.close();
	t.mock.timers.tick(750 * minute);
	const resumed = session("a");
	const all = (await Promise.all([notices(resumed), notices(session("a"))])).flat();
	assert.equal(all.length, 1); assert.match(all[0]!, /T#1 — First.*30m/s);
	assert.match(all[0]!, /this open task\. If it's waiting on something, set a longer timer\./);
	assert.doesNotMatch(all[0]!, /Waiting|Not in reminder|Someone else/);
	assert.equal((await resumed.get(1)).nextReminderAt, at(780));
	assert.deepEqual(await notices(resumed), []);
	assert.match((await notices(b))[0]!, /T#3/);
	t.mock.timers.tick(30 * minute);
	const repeated = await notices(resumed);
	assert.equal(repeated.length, 1); assert.match(repeated[0]!, /First/); assert.doesNotMatch(repeated[0]!, /Waiting/);
	await resumed.update({ taskId: 2, status: "cancelled" });
	await resumed.update({ taskId: 1, status: "completed" });
	assert.equal((await resumed.get(1)).nextReminderAt, undefined);
	t.mock.timers.tick(120 * minute);
	assert.deepEqual(await notices(resumed), []);
	await resumed.update({ taskId: 2, status: "pending" });
	assert.equal((await resumed.get(2)).nextReminderAt, at(960));
	t.mock.timers.tick(60 * minute);
	assert.match((await notices(resumed))[0]!, /Waiting/);
});

test("a cancelled prerequisite resumes reminders, a full interval later, and is named", async t => {
	const { session, path } = fixture(t);
	const a = session("solo");
	const first = await a.create({ subject: "First", timer: null });
	const second = await a.create({ subject: "Second", timer: null });
	const task = await a.create({ subject: "Publish", timer: "2h", blockedBy: [first.id, second.id] });
	const due = () => {
		const db = new DatabaseSync(path);
		try { db.prepare("UPDATE task_timers SET due = 0 WHERE task = ?").run(task.id); } finally { db.close(); }
	};
	const reminders = async () => (await notices(a)).filter(body => body.startsWith("⏰"));
	due();
	assert.deepEqual(await reminders(), []);
	const before = Date.now();
	await a.update({ taskId: first.id, status: "cancelled" });
	assert.deepEqual(await reminders(), []);
	assert.ok(Date.parse((await a.get(task.id)).nextReminderAt!) >= before + 7_200_000);
	assert.equal(a.summary().items.find(item => item.id === String(task.id))?.blockerCancelled, true);
	due();
	const [body] = await reminders();
	assert.match(body!, new RegExp(`T#${task.id} — Publish \\(next in 2h; blocker T#${first.id} was cancelled: remove it or drop this task\\)`));
	await a.update({ taskId: task.id, removeBlockedBy: [first.id] });
	due();
	assert.deepEqual(await reminders(), []);
	assert.equal(a.summary().items.find(item => item.id === String(task.id))?.blockerCancelled, undefined);
});

test("a task-update backlog delivers the newest, names the older ones and warns that they waited", async t => {
	const { session, register } = fixture(t);
	const a = register("private-lead", "Lead"), b = register("private-worker", "Worker");
	const lead = session(a.sessionId, true), worker = session(b.sessionId, true);
	t.mock.timers.enable({ apis: ["Date"], now: clock });
	await worker.list();
	for (let i = 1; i <= 53; i++) await lead.create({ subject: `Job ${i}`, assignee: b.agentId });
	t.mock.timers.tick(2 * 60 * minute);
	const bodies = await notices(worker);
	assert.equal(bodies.length, 51);
	assert.match(bodies[0]!, /^3 older task updates are not shown, about T#1, T#2, T#3\. Check with TaskGet or TaskList\.\nSome task updates have waited since 2026-01-01 12:00 UTC\./);
	assert.match(bodies[1]!, /T#4 — Job 4/);
	assert.match(bodies.at(-1)!, /T#53 — Job 53/);
	assert.deepEqual(await notices(worker), []);
	await lead.create({ subject: "Fresh", assignee: b.agentId });
	const [fresh, ...rest] = await notices(worker);
	assert.match(fresh!, /assigned you T#54 — Fresh/);
	assert.deepEqual(rest, []);
});

test("the saved snapshot records only the reminder that call set", async t => {
	const { session } = fixture(t);
	const a = session("solo");
	const timers = async (change: Promise<{ taskSnapshot?: { timer?: string | null; previousTimer?: string | null } }>) => {
		const { timer, previousTimer } = (await change).taskSnapshot!;
		return [timer, previousTimer];
	};
	assert.deepEqual(await timers(a.create({ subject: "One", timer: "2h" })), ["2h", undefined]);
	assert.deepEqual(await timers(a.update({ taskId: 1, subject: "Renamed" })), [undefined, undefined]);
	assert.deepEqual(await timers(a.update({ taskId: 1, timer: "1d" })), ["1d", "2h"]);
	assert.deepEqual(await timers(a.update({ taskId: 1, timer: "1d" })), ["1d", undefined]);
	assert.deepEqual(await timers(a.update({ taskId: 1, timer: null })), [null, "1d"]);
	assert.deepEqual(await timers(a.create({ subject: "Two", timer: null })), [null, undefined]);
	assert.equal(a.summary().items.find(item => item.id === "2")?.timer, undefined);
	assert.equal(a.summary().details?.find(detail => detail.id === "2")?.timer, null);
});

test("unblocking restarts the countdown", async t => {
	t.mock.timers.enable({ apis: ["Date"], now: clock });
	const { session } = fixture(t);
	const a = session("solo");
	await a.create({ subject: "First", timer: null });
	await a.create({ subject: "By completion", timer: "1h", blockedBy: [1] });
	await a.create({ subject: "By removal", timer: "1h", blockedBy: [1] });
	t.mock.timers.tick(300 * minute);
	assert.deepEqual(await notices(a), []);
	await a.update({ taskId: 3, removeBlockedBy: [1] });
	await a.update({ taskId: 1, status: "completed" });
	assert.equal((await a.get(2)).nextReminderAt, at(360));
	assert.equal((await a.get(3)).nextReminderAt, at(360));
	assert.ok((await notices(a)).every(body => !body.startsWith("⏰")));
	t.mock.timers.tick(60 * minute);
	const [due] = await notices(a);
	assert.match(due!, /these open tasks\. For any task that's waiting/);
	assert.match(due!, /By completion/); assert.match(due!, /By removal/);
});

test("config.json sets the default for new tasks only; a bad file fails only when it is needed", async t => {
	t.mock.timers.enable({ apis: ["Date"], now: clock });
	const { session, path } = fixture(t);
	const a = session("solo");
	const config = (text: string) => writeFileSync(join(dirname(path), "config.json"), text);
	await a.create({ subject: "Before" });
	config('{"defaultTimer": "2h"}');
	await a.create({ subject: "Two hours" });
	config('{"defaultTimer": null}');
	await a.create({ subject: "Off" });
	config('{}');
	await a.create({ subject: "Unset" });
	assert.deepEqual(await Promise.all([1, 2, 3, 4].map(async id => (await a.get(id)).timer)), ["7d", "2h", null, "7d"]);
	for (const bad of ['{"defaultTimer": "soon"}', '{"defaultTimer": 2}', "null", "{"]) {
		config(bad);
		await assert.rejects(a.create({ subject: "Bad" }), /config\.json.*defaultTimer/);
	}
	await a.create({ subject: "Explicit", timer: "1d" });
	assert.equal((await a.list()).tasks.length, 5);
});

test("only the current assigner can separately change a delegate's timer; reassignment resets the deadline and authority", async t => {
	t.mock.timers.enable({ apis: ["Date"], now: clock });
	const { session, register } = fixture(t);
	const lead = register("a", "Lead"), worker = register("b", "Worker"), other = register("c", "Other");
	const a = session("a", true), b = session("b", true), c = session("c", true);
	await Promise.all([a.refreshIdentity(), b.refreshIdentity(), c.refreshIdentity()]);
	await a.create({ subject: "Review", description: "Brief", assignee: worker.agentId });
	assert.equal((await notices(b)).length, 1);
	const change = await a.update({ taskId: 1, timer: "1m" });
	assert.deepEqual(change, { id: 1 });
	await assert.rejects(a.update({ taskId: 1, timer: null, subject: "No" }), /Only the assignee/);
	await assert.rejects(c.update({ taskId: 1, timer: null }), /Only the assignee/);
	t.mock.timers.tick(minute);
	await b.update({ taskId: 1, assignee: other.agentId });
	assert.equal((await c.get(1)).nextReminderAt, at(2));
	assert.deepEqual(await notices(b), []);
	assert.equal((await notices(c)).length, 1, "only the assignment, no overdue reminder");
	await assert.rejects(a.update({ taskId: 1, timer: null }), /Only the assignee/);
	await b.update({ taskId: 1, timer: "2m" });
	await c.update({ taskId: 1, timer: "1m", description: "Current" });
	t.mock.timers.tick(minute);
	assert.match((await notices(c))[0]!, /Review/);
	assert.deepEqual(await notices(b), []); assert.deepEqual(await notices(a), []);
	await c.update({ taskId: 1, status: "completed", result: "Done" });
	await assert.rejects(b.update({ taskId: 1, timer: null }), /Only the assignee/);
	assert.equal((await c.get(1)).createdBy.agentId, lead.agentId);
});

test("large overdue batches are bounded, identify overflow and do not generate a burst", async t => {
	t.mock.timers.enable({ apis: ["Date"], now: clock });
	const { session } = fixture(t);
	const owner = session("solo");
	for (let i = 1; i <= 102; i++) await owner.create({ subject: "📝".repeat(200), timer: "1m" });
	t.mock.timers.tick(minute);
	const batch = await notices(owner);
	assert.equal(batch.length, 1);
	assert.match(batch[0]!, /Also due: T#21, .*T#100\.\nAnd 2 more/);
	assert.ok(Buffer.byteLength(batch[0]!) < 16_384);
	assert.deepEqual(await notices(owner), []);
	assert.equal((await owner.get(102)).nextReminderAt, at(2));
});

test("a failed reminder stays due; leases expire and resets or closure supersede old delivery", async t => {
	t.mock.timers.enable({ apis: ["Date"], now: clock });
	const { session, path } = fixture(t);
	const a = session("a");
	await a.create({ subject: "Reminder", timer: "1m" });
	t.mock.timers.tick(minute);
	await assert.rejects(a.drain(() => { throw new Error("not ready"); }), /not ready/);
	assert.equal((await a.get(1)).nextReminderAt, at(1));
	const db = new DatabaseSync(path);
	try {
		db.prepare("UPDATE task_timers SET lease = 'abandoned', lease_until = ?").run(Date.now() + 30_000);
		assert.deepEqual(await notices(a), []);
		t.mock.timers.tick(30_000);
		await a.drain(() => db.exec("UPDATE task_timers SET lease = NULL, lease_until = NULL, due = 123"));
		assert.equal((await a.get(1)).nextReminderAt, new Date(123).toISOString(), "stale acknowledgment cannot override a reset");
		await a.update({ taskId: 1, status: "completed" });
		assert.deepEqual(await notices(a), []);
	} finally { db.close(); }
});

test("a timer follows registration adoption and a session move without resetting or waking the old owner", async t => {
	t.mock.timers.enable({ apis: ["Date"], now: clock });
	const { session, register } = fixture(t);
	const solo = session("before", true);
	await solo.create({ subject: "Follow", timer: "1m" });
	t.mock.timers.tick(minute / 2);
	const agent = register("before", "Agent");
	await solo.refreshIdentity();
	assert.equal((await solo.get(1)).nextReminderAt, at(1));
	agent.sessionId = "after";
	t.mock.timers.tick(minute / 2);
	assert.deepEqual(await notices(solo), []);
	const next = session("after", true);
	await next.refreshIdentity();
	assert.match((await notices(next))[0]!, /Follow/);
	assert.deepEqual(await notices(solo), []);
});

test("an existing v1 database opens without backfilling timers; legacy work can opt in", async t => {
	const { session, path } = fixture(t);
	const before = session("a");
	await before.create({ subject: "Legacy" }); before.close();
	const db = new DatabaseSync(path);
	try { db.exec("DROP TRIGGER timer_transition; DROP TABLE task_timers"); } finally { db.close(); }
	const after = session("a");
	assert.equal((await after.get(1)).timer, null);
	await after.update({ taskId: 1, timer: "12h" });
	assert.equal((await after.get(1)).timer, "12h");
	assert.equal((await after.get((await after.create({ subject: "New" })).id)).timer, "7d");
});

test("Console totals partition all open tasks, including blocked work beyond the first 20", async (t) => {
	const { session } = fixture(t);
	const owner = session("owner"), peer = session("peer");
	await peer.create({ subject: "First check" });
	await peer.create({ subject: "Second check" });
	for (let i = 0; i < 22; i++) await owner.create({ subject: `Item ${i}` });
	await owner.update({ taskId: 3, status: "in_progress" });
	await owner.update({ taskId: 4, status: "in_progress", addBlockedBy: [1, 2] });
	const before = owner.summary();
	assert.equal(before.open, 22);
	assert.equal(before.items.length, 20);
	assert.deepEqual(before.breakdown, { inProgress: 1, pending: 20, blocked: 1 });
	await owner.update({ taskId: 24, addBlockedBy: [1] });
	assert.deepEqual(owner.summary().items, before.items);
	assert.deepEqual(owner.summary().breakdown, { inProgress: 1, pending: 19, blocked: 2 });
	await peer.update({ taskId: 1, status: "completed" });
	assert.deepEqual(owner.summary().breakdown, before.breakdown);
	await peer.update({ taskId: 2, status: "completed" });
	assert.deepEqual(owner.summary().breakdown, { inProgress: 2, pending: 20, blocked: 0 });
});

test("Console details show current open prerequisites and bound private metadata", async (t) => {
	const { register, session } = fixture(t);
	const a = register("private-viewed", "Viewed"), b = register("private-peer", "Peer");
	const viewed = session(a.sessionId, true), peer = session(b.sessionId, true);
	const other = await peer.create({ subject: "Review deployment" });
	const mine = await viewed.create({ subject: "Automation test" });
	await viewed.update({ taskId: mine.id, status: "cancelled" });
	const complete = await peer.create({ subject: "Done check" });
	await peer.update({ taskId: complete.id, status: "completed" });
	const task = await peer.create({ subject: "Prepare notes", description: "First line\nSecond line", assignee: a.agentId, blockedBy: [other.id, mine.id, complete.id] });
	const detail = viewed.summary().details?.[0];
	assert.deepEqual(detail, {
		id: String(task.id), createdAt: (await viewed.get(task.id)).createdAt, description: "First line\nSecond line", creator: b.agentId,
		timer: "7d", nextReminderAt: (await viewed.get(task.id)).nextReminderAt,
		waiting: [{ id: String(other.id), subject: "Review deployment", state: "pending", assignee: b.agentId },
			{ id: String(mine.id), subject: "Automation test", state: "cancelled", assignee: "self" }],
	});
	assert.doesNotMatch(JSON.stringify(viewed.summary()), /private-viewed|private-peer/);
});

test("Console uses the recorded legacy update, not the migration time", async (t) => {
	const { path, session } = fixture(t);
	const owner = session("import-fixture");
	const { id } = await owner.create({ subject: "Imported fixture" });
	const createdAt = "2026-01-01T10:00:00.000Z", updatedAt = "2026-01-02T10:00:00.000Z";
	const creator = randomUUID();
	const db = new DatabaseSync(path);
	try {
		db.prepare("UPDATE tasks SET created_at = ?, creator = ? WHERE id = ?").run(createdAt, creator, id);
		db.prepare("UPDATE events SET kind = 'imported', at = ?, data = ? WHERE task = ?")
			.run("2026-01-03T10:00:00.000Z", JSON.stringify({ legacyUpdatedAt: updatedAt }), id);
	} finally { db.close(); }
	const { nextReminderAt } = await owner.get(id);
	assert.deepEqual(owner.summary().details, [{ id: String(id), createdAt, updatedAt, creator, creatorInferred: true, timer: "7d", nextReminderAt }]);
});

test("anyone may change prerequisites of open work; the waiting and blocking assignees hear once and the actor never does", async (t) => {
	const { session } = fixture(t);
	const a = session("alpha"), b = session("bravo"), c = session("charlie");
	await a.create({ subject: "A one" });
	await a.create({ subject: "A two" });
	await b.create({ subject: "Waiting" });
	await c.create({ subject: "C one" });
	await notices(a); await notices(b); await notices(c);

	// A third agent adds two prerequisites: the waiting assignee hears once, the blocker (the actor) not at all.
	await a.update({ taskId: 3, addBlockedBy: [1, 2] });
	const added = await notices(b);
	assert.equal(added.length, 1);
	assert.match(added[0]!, /Another session changed the prerequisites of T#3.*Added: T#1 — A one; T#2 — A two\..*Blocked by T#1, T#2/s);
	assert.deepEqual([await notices(a), await notices(c)], [[], []]);
	assert.deepEqual((await b.get(3)).blockedBy, [1, 2]);

	// A bystander adds a third: the waiting assignee hears; the owners of T#1 and T#2 are not part of this change.
	await c.update({ taskId: 3, addBlockedBy: [4] });
	assert.equal((await notices(b)).length, 1);
	assert.deepEqual([await notices(a), await notices(c)], [[], []]);
	// The prerequisite's own assignee hears when work waits on it and when it stops.
	await b.update({ taskId: 3, removeBlockedBy: [1] });
	const removed = await notices(a);
	assert.equal(removed.length, 1);
	assert.match(removed[0]!, /Another session removed T#1 — A one from the prerequisites of T#3/);
	assert.doesNotMatch(removed[0]!, /T#2/);
	assert.deepEqual(await notices(b), [], "the actor is silent");
	const made = await b.create({ subject: "Needs C", blockedBy: [4] });
	const created = await notices(c);
	assert.equal(created.length, 1);
	assert.match(created[0]!, new RegExp(`Another session made T#${made.id} — Needs C wait on your T#4`));
	assert.deepEqual(await notices(b), []);

	// One person who is both waiting and blocking hears once, without a second paragraph.
	await b.create({ subject: "B base" });
	await b.create({ subject: "B top" });
	await notices(b);
	await c.update({ taskId: 7, addBlockedBy: [6] });
	const both = await notices(b);
	assert.equal(both.length, 1);
	assert.doesNotMatch(both[0]!, /wait on your/);
	// Nobody hears about work the actor owns on both sides.
	await a.create({ subject: "A base" });
	await a.update({ taskId: 8, addBlockedBy: [1] });
	await a.create({ subject: "A top", blockedBy: [8] });
	assert.deepEqual([await notices(a), await notices(b), await notices(c)], [[], [], []]);

	// Clearing the last prerequisite for someone else says so, in the same notice; closed work and mixed edits are refused.
	await c.create({ subject: "C waits", blockedBy: [2] });
	await notices(a);
	await notices(c);
	await a.update({ taskId: 10, removeBlockedBy: [2] });
	const ready = await notices(c);
	assert.equal(ready.length, 1);
	assert.match(ready[0]!, /Removed: T#2.*\n\nT#10 — C waits is ready/s);
	assert.deepEqual(await notices(a), []);
	await c.update({ taskId: 10, status: "completed" });
	await assert.rejects(a.update({ taskId: 10, addBlockedBy: [1] }), /Only the assignee/);
	await assert.rejects(a.update({ taskId: 3, addBlockedBy: [1], assignee: "self" }), /separately/);
	await assert.rejects(a.update({ taskId: 3, addBlockedBy: [1], description: "x" }), /separately/);
	await assert.rejects(a.update({ taskId: 3, status: "completed" }), /separately/);
	assert.deepEqual((await b.get(3)).blockedBy, [2, 4]);
});

test("prerequisite notices name registered agents and skip the one who made the change", async (t) => {
	const { session, register } = fixture(t);
	const lead = register("secret-lead", "Lead"), worker = register("secret-worker", "Reviewer"), peer = register("secret-peer", "Planner");
	const a = session(lead.sessionId, true), b = session(worker.sessionId, true), c = session(peer.sessionId, true);
	await Promise.all([a.refreshIdentity(), b.refreshIdentity(), c.refreshIdentity()]);
	await a.create({ subject: "Plan", assignee: peer.agentId });
	await a.create({ subject: "Review", assignee: worker.agentId });
	await notices(a); await notices(b); await notices(c);
	await a.update({ taskId: 2, addBlockedBy: [1] });
	assert.match((await notices(b))[0]!, /Lead changed the prerequisites of T#2.*Added: T#1 — Plan/);
	assert.match((await notices(c))[0]!, /Lead made T#2 — Review wait on your T#1 — Plan/);
	assert.deepEqual(await notices(a), []);
	assert.doesNotMatch(JSON.stringify(await b.get(2, true)), /secret-/);
});

test("change receipts preserve the owner's brief and transition, not a later edit or another owner's data", async (t) => {
	const { session } = fixture(t);
	const a = session("private-a"), b = session("private-b");
	await a.create({ subject: "Prepare notes", description: "Original brief" });
	await b.create({ subject: "Review" });
	const other = await b.update({ taskId: 1, addBlockedBy: [2] });
	assert.equal(other.taskSnapshot, undefined);
	const started = await a.update({ taskId: 1, status: "in_progress" });
	const edited = await a.update({ taskId: 1, description: "Later brief" });
	assert.equal(edited.taskSnapshot?.description, undefined, "Pi already saves the input");
	assert.deepEqual(started.taskSnapshot, {
		subject: "Prepare notes", status: "in_progress", previousStatus: "pending", assignee: "self",
		description: "Original brief", blockedBy: [2],
	});
	const closed = await a.update({ taskId: 1, status: "completed", result: "Done" });
	assert.equal(closed.taskSnapshot?.description, "Later brief");
	assert.equal(closed.taskSnapshot?.previousStatus, "in_progress");
});

test("standalone default lists and Console snapshots are personal/open; closed history survives reopen and resume", async (t) => {
	const { session } = fixture(t);
	const alice = session("private-a"), bob = session("private-b");
	assert.deepEqual(await alice.create({ subject: "First" }), { id: 1, taskSnapshot: { subject: "First", status: "pending", assignee: "self", timer: "7d" } });
	await bob.create({ subject: "Second" });
	await alice.create({ subject: "Third" });
	await alice.update({ taskId: 1, status: "in_progress" });
	await alice.update({ taskId: 1, status: "completed", result: "Done" });
	assert.deepEqual(await alice.list(), { tasks: [{ id: 3, subject: "Third", status: "pending" }] });
	assert.deepEqual(alice.summary(), { open: 1, breakdown: { inProgress: 0, pending: 1, blocked: 0 }, items: [{ id: "3", subject: "Third", state: "pending", timer: "7d" }], details: [{ id: "3", createdAt: (await alice.get(3)).createdAt, timer: "7d", nextReminderAt: (await alice.get(3)).nextReminderAt }] });
	assert.equal((await bob.get(1)).result, "Done");
	assert.equal((await alice.list({ status: "completed" })).tasks.length, 1);
	assert.equal((await bob.list({ assignee: "all", status: "all" })).tasks.length, 3);
	alice.close();
	const resumed = session("private-a");
	await resumed.update({ taskId: 1, status: "pending" });
	await resumed.update({ taskId: 1, status: "cancelled" });
	const detail = await resumed.get(1, true);
	assert.ok(detail.startedAt && detail.cancelledAt && !detail.completedAt && !detail.result);
	assert.deepEqual(detail.history?.map((e) => e.kind), ["created", "in_progress", "completed", "reopened", "cancelled"]);
	assert.equal(detail.history?.[2]?.result, "Done");
	assert.doesNotMatch(JSON.stringify(detail), /private-a/);
	assert.deepEqual(await notices(resumed), []);
});

test("a team registration follows its agent; old sessions, unrelated registrations and forks do not take over", async (t) => {
	const { register, session } = fixture(t);
	const firstId = randomUUID(), nextId = randomUUID();
	const original = session(firstId, true);
	await original.create({ subject: "Before joining" });
	const first = register(firstId, "Lead");
	assert.equal((await original.get(1)).createdBy.agentId, first.agentId);
	assert.equal((await session(firstId).list()).tasks.length, 1, "optional plugin can be disabled");
	const fork = session(nextId, true);
	assert.deepEqual(await fork.list(), { tasks: [] });
	register(nextId, "Lead renamed", first.agentId);
	assert.equal((await fork.list()).tasks.length, 1);
	assert.equal((await session(firstId).list()).tasks.length, 0);
	register(firstId, "Different registration");
	await assert.rejects(original.update({ taskId: 1, subject: "Wrong" }), /Only the assignee/);
	await fork.update({ taskId: 1, status: "completed" });
	const current = await fork.get(1, true);
	assert.equal(current.assignee.name, "Lead renamed");
	assert.equal(current.completedBy?.agentId, first.agentId);
	assert.deepEqual(current.history?.[0]?.actor, { agentId: first.agentId, name: "Lead", isSelf: true });
	assert.deepEqual(current.history?.[0]?.assignee, current.history?.[0]?.actor);
	assert.doesNotMatch(JSON.stringify(current), new RegExp(`${firstId}|${nextId}`));
});

test("a delayed registry lookup cannot reclaim a team binding from a newer session", async (t) => {
	const { path, register, session } = fixture(t);
	const first = register("old", "Lead");
	await session("old", true).create({ subject: "Owned by Lead" });
	let release!: () => void;
	const waiting = new Promise<void>((resolve) => { release = resolve; });
	const stale = new LocalWorklist(path, "old", async () => {
		await waiting;
		return { self: first, agents: [] };
	});
	try {
		const delayed = stale.update({ taskId: 1, status: "completed" });
		register("new", "Lead", first.agentId);
		const current = session("new", true);
		await current.refreshIdentity();
		release();
		await assert.rejects(delayed, /identity changed/);
		assert.equal(current.summary().open, 1);
		assert.equal(stale.summary().open, 0);
	} finally { stale.close(); }
});

test("assignment notices carry the description whole, or point to TaskGet when it is too long", async (t) => {
	const { session, register } = fixture(t);
	const lead = register("brief-lead", "Lead");
	const worker = register("brief-worker", "Worker");
	const other = register("brief-other", "Other");
	const a = session(lead.sessionId, true), b = session(worker.sessionId, true), c = session(other.sessionId, true);
	await b.refreshIdentity(); await c.refreshIdentity();
	const brief = "Check the March export.\n\nDone when every row has a region. Results go to out/regions.json.";
	await a.create({ subject: "Fill regions", description: `  ${brief}\n`, assignee: worker.agentId });
	assert.deepEqual(await notices(b), [`Lead assigned you T#1 — Fill regions.\nDescription:\n${brief}`]);

	await a.create({ subject: "No brief", assignee: worker.agentId });
	assert.deepEqual(await notices(b), ["Lead assigned you T#2 — No brief."]);

	const exact = "x".repeat(BRIEF_INLINE_MAX);
	await a.create({ subject: "At the limit", description: exact, assignee: worker.agentId });
	assert.equal((await notices(b))[0], `Lead assigned you T#3 — At the limit.\nDescription:\n${exact}`);

	await a.create({ subject: "Long brief", description: "y".repeat(BRIEF_INLINE_MAX + 1), blockedBy: [1], assignee: worker.agentId });
	assert.deepEqual(await notices(b), ["Lead assigned you T#4 — Long brief. Blocked by T#1.\nThe description is 4,001 characters, too long to include here. Read it with TaskGet T#4 before starting."]);

	// A handoff by the assignee carries the updated description in the same call.
	await b.update({ taskId: 1, description: "Now only rows from April.", assignee: other.agentId });
	assert.deepEqual(await notices(c), ["Worker assigned you T#1 — Fill regions.\nDescription:\nNow only rows from April."]);
	assert.deepEqual(await notices(b), []);
});

test("apply permissions against the pre-update owner, preserve results, and notify on reassignment", async (t) => {
	const { session, register } = fixture(t);
	const lead = register("secret-lead", "Lead");
	const worker = register("secret-worker", "Reviewer");
	worker.alias = "Desk";
	const a = session(lead.sessionId, true), b = session(worker.sessionId, true), c = session("secret-third");
	await b.refreshIdentity();
	await a.create({ subject: "Validate", assignee: worker.agentId });
	assert.match((await notices(b))[0]!, /Lead assigned you T#1/);
	assert.deepEqual(await notices(b), []);
	await assert.rejects(a.update({ taskId: 1, subject: "Illicit edit" }), /Only the assignee/);
	await assert.rejects(c.update({ taskId: 1, assignee: "self", status: "completed" }), /separately/);
	for (const status of ["cancelled", "completed"] as const) {
		await assert.rejects(b.update({ taskId: 1, status, result: "  " }), /Include a result/);
	}
	await b.update({ taskId: 1, description: "desk review" });
	await b.update({ taskId: 1, status: "completed", result: "Verified" });
	const detail = await b.get(1, true);
	assert.equal(detail.completedBy?.alias, "Desk");
	assert.equal(detail.description, "desk review");
	assert.doesNotMatch(JSON.stringify(detail), /secret-/);
	assert.match((await notices(a))[0]!, /Reviewer completed T#1.*\nVerified/);
	await b.update({ taskId: 1, status: "pending" });
	await c.update({ taskId: 1, assignee: "self" });
	assert.match((await notices(b))[0]!, /no longer yours/);
	assert.deepEqual(await notices(c), []);
	await c.update({ taskId: 1, status: "cancelled", result: "No longer needed" });
	assert.match((await notices(a))[0]!, /cancelled.*\nNo longer needed/);
	assert.equal((await a.list({ createdBy: "self", status: "cancelled", assignee: "all" })).tasks.length, 1);
});

test("dependencies are atomic, derived and cross-agent; only the last completed prerequisite releases work", async (t) => {
	const { session } = fixture(t);
	const a = session("alpha"), b = session("bravo");
	await a.create({ subject: "One" });
	await a.create({ subject: "Two" });
	await b.create({ subject: "Both", blockedBy: [1, 2] });
	await b.update({ taskId: 3, status: "in_progress" });
	assert.deepEqual((await b.list({ status: "blocked" })).tasks[0]?.unresolvedBlockers, [1, 2]);
	assert.equal((await b.list({ status: "in_progress" })).tasks.length, 1);
	assert.deepEqual((await a.get(2)).blocks, [3]);
	await assert.rejects(a.update({ taskId: 1, addBlockedBy: [2, 3] }), /cycle/);
	assert.equal((await a.get(1)).blockedBy, undefined, "partial changes rolled back");
	await assert.rejects(a.create({ subject: "Missing", blockedBy: [888] }), /does not exist/);
	await a.update({ taskId: 1, status: "completed" });
	assert.deepEqual(await notices(b), []);
	await a.update({ taskId: 2, status: "cancelled" });
	assert.match((await notices(b))[0]!, /cancelled/);
	assert.deepEqual((await b.get(3)).unresolvedBlockers, [2]);
	await a.update({ taskId: 2, status: "pending" });
	assert.deepEqual(await notices(b), [], "a cancelled prerequisite never stopped blocking work");
	await a.update({ taskId: 2, status: "completed" });
	await a.update({ taskId: 2, status: "completed" });
	assert.equal((await notices(b)).length, 1);
	assert.equal((await b.get(3)).status, "in_progress");
	await a.update({ taskId: 1, status: "pending" });
	assert.match((await notices(b))[0]!, /reopened/);
	await a.update({ taskId: 1, status: "completed" });
	assert.match((await notices(b))[0]!, /ready/);
	await b.create({ subject: "Already ready", blockedBy: [1] });
	assert.deepEqual(await notices(b), [], "the agent who attached a finished prerequisite to its own task needs no notice");
	await b.update({ taskId: 4, addBlockedBy: [1] });
	assert.deepEqual(await notices(b), []);
	await b.update({ taskId: 4, addBlockedBy: [3] });
	await b.update({ taskId: 4, status: "completed" });
	assert.equal((await b.get(4)).status, "completed", "can close blocked work");
});

test("another handle recovers mail after a crashed dispatcher's lease expires, but not before", async (t) => {
	const { path, register, session } = fixture(t);
	const peer = register("recipient", "Owner");
	const receiver = session("recipient", true);
	await receiver.refreshIdentity();
	await session("creator", true).create({ subject: "Recovery", assignee: peer.agentId });
	const db = new DatabaseSync(path);
	try {
		db.prepare("UPDATE notices SET lease = 'crashed', lease_until = ?").run(Date.now() + 30_000);
		assert.deepEqual(await notices(receiver), []);
		db.exec("UPDATE notices SET lease_until = 0");
		const simultaneous = await Promise.all([notices(receiver), notices(session("recipient", true))]);
		assert.equal(simultaneous.flat().length, 1);
		assert.match(simultaneous.flat()[0]!, /Recovery/);
	} finally { db.close(); }
});

test("coalesced notices survive dispatch failure and recipient movement", async (t) => {
	const { register, session } = fixture(t);
	const lead = register("first", "Lead"), peer = register("second", "Peer");
	const a = session(lead.sessionId, true), b = session(peer.sessionId, true);
	await a.create({ subject: "Build", assignee: peer.agentId });
	await a.create({ subject: "Review", blockedBy: [1] });
	await b.update({ taskId: 1, status: "completed", result: "OK" });
	await assert.rejects(a.drain(() => { throw new Error("not ready"); }), /not ready/);
	register("next", "Lead", lead.agentId);
	assert.deepEqual(await notices(a), [], "old session rechecks identity before dispatch");
	const next = session("next", true);
	await next.refreshIdentity();
	const delivered = await notices(next);
	assert.equal(delivered.length, 1);
	assert.match(delivered[0]!, /completed T#1.*\nOK[\s\S]+T#2.*ready/);
	assert.deepEqual(await notices(next), []);
});

test("pagination uses task IDs; text and filter queries intersect without exposing standalone keys", async (t) => {
	const { register, session } = fixture(t);
	const a = register("private-id", "Lead"), b = register("other-id", "Other");
	const owner = session(a.sessionId, true);
	for (const subject of ["First", "Second", "Third"]) await owner.create({ subject, description: "A benchmark" });
	const options = { limit: 2, query: "^first|benchMARK$", assignee: [b.agentId, a.agentId], createdBy: [a.agentId] };
	const first = await owner.list(options);
	assert.equal(first.tasks.length, 2);
	assert.doesNotMatch(JSON.stringify(first), /private-id/);
	await owner.update({ taskId: 1, status: "completed" });
	const second = await owner.list({ ...options, cursor: first.cursor! });
	assert.deepEqual(second.tasks.map((item) => item.id), [3]);
	assert.equal(second.cursor, undefined);
	await assert.rejects(owner.list({ query: "[" }), /Invalid regular expression/);
});

test("concurrent independent writers allocate one sequence and cannot race a cycle into the graph", async (t) => {
	const { path, session } = fixture(t);
	const local = session("one");
	await local.create({ subject: "One" });
	await local.create({ subject: "Two" });
	const run = (id: number) => new Promise<string>((resolve, reject) => {
		const worker = new Worker(`
			const { parentPort, workerData } = require('node:worker_threads');
			import(workerData.module).then(async ({ LocalWorklist }) => {
				const list = new LocalWorklist(workerData.path, 'one');
				try {
					for (let i = 0; i < 10; i++) await list.create({ subject: 'Worker ' + i });
					await list.update({ taskId: workerData.id, addBlockedBy: [3 - workerData.id] });
					parentPort.postMessage('ok');
				} catch (e) { parentPort.postMessage(e.message); }
				finally { list.close(); }
			});`, { eval: true, workerData: { path, id, module: new URL("../src/worklist.ts", import.meta.url).href } });
		worker.once("message", resolve);
		worker.once("error", reject);
	});
	const results = await Promise.all([run(1), run(2)]);
	assert.equal(results.filter((result) => result === "ok").length, 1);
	assert.ok(results.some((result) => result.includes("cycle")));
	assert.deepEqual((await local.list()).tasks.map((item) => item.id), Array.from({ length: 22 }, (_, i) => i + 1));
	assert.equal(local.summary().open, 22);
	assert.equal(local.summary().items.length, 20);
});
