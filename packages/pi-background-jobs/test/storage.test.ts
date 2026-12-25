import assert from "node:assert/strict";
import { mkdir, mkdtemp, readdir, rm, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { type TestContext } from "node:test";

import { KEEP_FINISHED_MS, moveLegacyRecords, SWEEP_EVERY_MS, sweepRecords } from "../src/storage.ts";
import { JobSupervisor } from "../src/supervisor.ts";

const DAY = 24 * 60 * 60 * 1000;
const SESSION = "11111111-2222-3333-4444-555555555555";
const OTHER = "99999999-2222-3333-4444-555555555555";

async function fixture(t: TestContext) {
	const base = await mkdtemp(join(tmpdir(), "pi-jobs-storage-"));
	t.after(() => rm(base, { recursive: true, force: true }));
	const root = join(base, "jobs"), output = join(base, "output");
	const add = async (session: string, id: string, record: Record<string, unknown>) => {
		await mkdir(join(root, session), { recursive: true });
		await mkdir(join(output, session), { recursive: true });
		const output_path = join(output, session, `${id}.output`);
		await writeFile(output_path, "log");
		await writeFile(join(root, session, `${id}.json`), JSON.stringify({ id, session_id: session, output_path, pid: null, ...record }));
	};
	return { base, root, output, add };
}

const list = async (path: string) => (await readdir(path).catch(() => [])).sort();
const ago = (ms: number) => new Date(Date.now() - ms).toISOString();

test("only records finished over 30 days ago are removed, with their output and emptied folders", async (t) => {
	const { root, output, add } = await fixture(t);
	await add(SESSION, "old", { status: "completed", completed_at: ago(KEEP_FINISHED_MS + DAY) });
	await add(SESSION, "recent", { status: "failed", completed_at: ago(KEEP_FINISHED_MS - DAY) });
	await add(SESSION, "live", { status: "running", completed_at: null, pid: process.pid });
	await add(OTHER, "gone", { status: "killed", completed_at: ago(KEEP_FINISHED_MS + DAY) });
	await writeFile(join(root, SESSION, "unrelated.json"), JSON.stringify({ id: "something-else" }));
	await sweepRecords(root, output);
	assert.deepEqual(await list(join(root, SESSION)), ["live.json", "recent.json", "unrelated.json"]);
	assert.deepEqual(await list(join(output, SESSION)), ["live.output", "recent.output"]);
	assert.deepEqual(await list(root), [SESSION, "last-sweep"]);
	assert.deepEqual(await list(output), [SESSION]);
});

test("a sweep runs at most once a day and never creates the folder", async (t) => {
	const { base, root, output, add } = await fixture(t);
	await sweepRecords(root, output);
	assert.deepEqual(await list(base), []);
	await add(SESSION, "new", { status: "completed", completed_at: ago(DAY) });
	await sweepRecords(root, output);
	await add(SESSION, "old", { status: "completed", completed_at: ago(KEEP_FINISHED_MS + DAY) });
	await sweepRecords(root, output);
	assert.deepEqual(await list(join(root, SESSION)), ["new.json", "old.json"]);
	await sweepRecords(root, output, Date.now() + SWEEP_EVERY_MS + 1000);
	assert.deepEqual(await list(join(root, SESSION)), ["new.json"]);
});

test("an abandoned running record is noted, not edited, and expires 30 days later", async (t) => {
	const { root, output, add } = await fixture(t);
	await add(SESSION, "lost", { status: "running", completed_at: null, pid: 2 ** 22 + 1, created_at: ago(90 * DAY) });
	await sweepRecords(root, output);
	assert.deepEqual(await list(join(root, SESSION)), ["lost.json", "lost.orphaned"]);
	const then = new Date(Date.now() - KEEP_FINISHED_MS - DAY);
	await utimes(join(root, SESSION, "lost.orphaned"), then, then);
	await sweepRecords(root, output, Date.now() + SWEEP_EVERY_MS + 1000);
	assert.deepEqual(await list(root), ["last-sweep"]);
});

test("old project records move for their own session only", async (t) => {
	const { base, root } = await fixture(t);
	const legacy = join(base, "project", ".pi", "jobs");
	for (const session of [SESSION, OTHER]) {
		await mkdir(join(legacy, session), { recursive: true });
		await writeFile(join(legacy, session, "a.json"), "{}");
	}
	await moveLegacyRecords(legacy, root, SESSION);
	assert.deepEqual(await list(legacy), [OTHER]);
	assert.deepEqual(await list(join(root, SESSION)), ["a.json"]);
	await moveLegacyRecords(legacy, root, OTHER);
	assert.deepEqual(await list(join(base, "project", ".pi")), [], "the emptied folder is removed");
	await moveLegacyRecords(legacy, root, OTHER);
});

test("a session that runs no job leaves no folder", async (t) => {
	const { base, root, output } = await fixture(t);
	const supervisor = new JobSupervisor(root, undefined, undefined, undefined, 2_000, output);
	await supervisor.restore(SESSION);
	await supervisor.shutdown();
	assert.deepEqual(await list(base), []);
});
