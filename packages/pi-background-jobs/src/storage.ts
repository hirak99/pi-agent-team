// Where job records live, and when they are removed. See docs/adr/0003-job-record-storage.md.
import { mkdir, readdir, readFile, rmdir, stat, unlink, writeFile } from "node:fs/promises";
import { basename, join } from "node:path";

import { getAgentDir } from "@earendil-works/pi-coding-agent";
import { readJson } from "pi-durable-inbox";
import { deleteOutput } from "pi-output-store";

import type { JobTask } from "./types.ts";

const DAY_MS = 24 * 60 * 60 * 1000;
export const KEEP_FINISHED_MS = 30 * DAY_MS;
export const SWEEP_EVERY_MS = DAY_MS;
const SESSION_FOLDER = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/;

export function defaultRoot(): string {
	return join(getAgentDir(), "pi-agent-team", "jobs");
}

/** Where versions up to 0.1 kept records, inside the launch directory. */
export function legacyRoot(cwd: string): string {
	return join(cwd, ".pi", "jobs");
}

const ignore = (...codes: string[]) => (error: NodeJS.ErrnoException): void => {
	if (!codes.includes(error.code ?? "")) throw error;
};
const removeFile = (path: string) => unlink(path).catch(ignore("ENOENT"));
const removeEmpty = (path: string) => rmdir(path).catch(ignore("ENOENT", "ENOTEMPTY", "EEXIST"));

/** Moves one session's records out of the project folder, leaving other files alone. */
export async function moveLegacyRecords(legacy: string, root: string, sessionId: string): Promise<void> {
	const from = join(legacy, sessionId);
	let names: string[];
	try {
		names = await readdir(from);
	} catch (error) {
		return ignore("ENOENT", "ENOTDIR")(error as NodeJS.ErrnoException);
	}
	const to = join(root, sessionId);
	for (const name of names) {
		if (!name.endsWith(".json")) continue;
		await mkdir(to, { recursive: true, mode: 0o700 });
		// Copy then unlink: the two folders can be on different filesystems.
		await writeFile(join(to, name), await readFile(join(from, name)), { flag: "wx", mode: 0o600 }).catch(ignore("EEXIST"));
		await removeFile(join(from, name));
	}
	await removeEmpty(from);
	await removeEmpty(legacy);
}

function processAlive(pid: number | null): boolean {
	if (pid === null || !Number.isSafeInteger(pid) || pid <= 1) return false;
	try {
		process.kill(pid, 0);
		return true;
	} catch (error) {
		return (error as NodeJS.ErrnoException).code !== "ESRCH";
	}
}

/**
 * The time a record's retention counts from, or undefined to keep it. A record
 * still "running" with no process was abandoned by a Pi that died. It belongs to
 * another session, so it is not edited: a dated note beside it starts the clock.
 */
async function finishedAt(task: JobTask, note: string): Promise<number | undefined> {
	if (task.status !== "running") return Date.parse(task.completed_at ?? "");
	if (processAlive(task.pid)) {
		await removeFile(note);
		return undefined;
	}
	await writeFile(note, "", { flag: "wx", mode: 0o600 }).catch(ignore("EEXIST"));
	return (await stat(note)).mtimeMs;
}

async function sweepSession(folder: string, now: number): Promise<boolean> {
	let removed = false;
	for (const name of await readdir(folder)) {
		if (!name.endsWith(".json")) continue;
		try {
			const task = await readJson<JobTask>(join(folder, name));
			// Only files this package wrote.
			if (name !== `${task.id}.json` || basename(task.output_path ?? "") !== `${task.id}.output`) continue;
			const note = join(folder, `${task.id}.orphaned`);
			const since = await finishedAt(task, note);
			if (since === undefined || !(now - since > KEEP_FINISHED_MS)) continue;
			await deleteOutput(task.output_path);
			await removeFile(join(folder, name));
			await removeFile(note);
			removed = true;
		} catch {
			// An unreadable record, or one another session just removed.
		}
	}
	return removed;
}

/** Removes records finished over 30 days ago. Does nothing if one ran within the last day. */
export async function sweepRecords(root: string, outputRoot: string, now = Date.now()): Promise<void> {
	const marker = join(root, "last-sweep");
	try {
		if (now - (await stat(marker)).mtimeMs < SWEEP_EVERY_MS) return;
	} catch (error) {
		ignore("ENOENT")(error as NodeJS.ErrnoException);
	}
	try {
		// Also the check that there is anything to sweep: no folder is created for this.
		await writeFile(marker, "", { mode: 0o600 });
	} catch (error) {
		return ignore("ENOENT")(error as NodeJS.ErrnoException);
	}
	for (const entry of await readdir(root, { withFileTypes: true })) {
		if (!entry.isDirectory()) continue;
		const folder = join(root, entry.name);
		if (!await sweepSession(folder, now).catch(() => false) && !SESSION_FOLDER.test(entry.name)) continue;
		await removeEmpty(folder).catch(() => undefined);
		await removeEmpty(join(outputRoot, entry.name)).catch(() => undefined);
	}
}
