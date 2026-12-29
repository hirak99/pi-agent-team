import assert from "node:assert/strict";
import { once } from "node:events";
import { chmod, mkdir, mkdtemp, readdir, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test, { type TestContext } from "node:test";

import { consolePaths, DEFAULT_SESSION_CONTROLS, privateDirectory, SCRATCH_PROFILE } from "../src/config.ts";
import { launchSession } from "../src/hub/session-launcher.ts";

const key = "12345678-1111-2222-3333-444444444444";

test("Scratch preflight rejects shared or symlinked roots and refuses to reuse a workspace", { skip: !process.getuid?.() }, async () => {
	const dir = await mkdtemp(join(tmpdir(), "pi-scratch-test-"));
	const launch = (scratchRoot: string, authorized = () => true) => launchSession({
		paths: consolePaths(dir),
		settings: { ...DEFAULT_SESSION_CONTROLS, scratchRoot, piPath: process.execPath, tmuxPath: process.execPath },
		profile: SCRATCH_PROFILE, key, authorized,
	});
	try {
		const shared = join(dir, "shared");
		await mkdir(shared, { mode: 0o700 });
		await chmod(shared, 0o755);
		await assert.rejects(launch(shared), /must be a private directory/);
		assert.deepEqual(await readdir(shared), []);
		const writableParent = join(dir, "writable-parent");
		await mkdir(writableParent, { mode: 0o700 });
		await chmod(writableParent, 0o770);
		const child = join(writableParent, "root");
		await assert.rejects(launch(child), /trusted parent directories/);
		assert.deepEqual(await readdir(child), []);

		const privateRoot = join(dir, "private");
		await mkdir(privateRoot, { mode: 0o700 });
		const alias = join(dir, "alias");
		await symlink(privateRoot, alias);
		await assert.rejects(launch(alias), /must be a private directory/);
		assert.deepEqual(await readdir(privateRoot), []);

		let checks = 0;
		await assert.rejects(launch(privateRoot, () => ++checks === 1), /Permission to start sessions changed/);
		assert.deepEqual(await readdir(privateRoot), []);

		const existing = join(privateRoot, key);
		await mkdir(existing, { mode: 0o700 });
		await writeFile(join(existing, "keep.txt"), "kept");
		await assert.rejects(launch(privateRoot), /Could not create a new private Scratch workspace/);
		assert.deepEqual(await readdir(existing), ["keep.txt"]);
	} finally {
		await rm(dir, { recursive: true, force: true });
	}
});

test("the tmux socket stays out of the Console folder, and its folder must be private", { skip: !process.getuid?.() }, async () => {
	const dir = await mkdtemp(join(tmpdir(), "pi-socket-dir-"));
	try {
		assert.match(consolePaths(dir).tmuxSocket, /^\/tmp\/tmux-\d+\/pi-console-[0-9a-f]{8}$/);
		assert.notEqual(consolePaths(dir).tmuxSocket, consolePaths(`${dir}-other`).tmuxSocket);
		assert.equal(await privateDirectory(dir), true);
		await symlink(dir, join(dir, "link"));
		assert.equal(await privateDirectory(join(dir, "link")), false);
		await chmod(dir, 0o750);
		assert.equal(await privateDirectory(dir), false);
	} finally {
		await rm(dir, { recursive: true, force: true });
	}
});

async function tmuxQueryFixture(t: TestContext, query: string, prefix = "pi-tmux-") {
	const dir = await mkdtemp(join(tmpdir(), prefix));
	const server = createServer();
	t.after(async () => {
		if (server.listening) await new Promise<void>((resolve) => server.close(() => resolve()));
		await rm(dir, { recursive: true, force: true });
	});
	const paths = consolePaths(dir);
	await mkdir(dirname(paths.tmuxSocket), { mode: 0o700, recursive: true });
	const tmuxPath = join(dir, "fake-tmux");
	await writeFile(tmuxPath, `#!/bin/sh\nprintf '%s\\n' "$*" >> "$0.calls"\nif [ "$5" = list-sessions ]; then\n${query}\nfi\nexit 0\n`, { mode: 0o700 });
	await mkdir(paths.state, { mode: 0o700 });
	server.listen(paths.tmuxSocket);
	await once(server, "listening");
	const scratchRoot = join(dir, "scratch");
	await mkdir(scratchRoot, { mode: 0o700 });
	return {
		scratchRoot,
		async calls() { return (await readFile(`${tmuxPath}.calls`, "utf8")).trim().split("\n"); },
		launch: (resume?: { cwd: string }) => launchSession({
			paths,
			settings: { ...DEFAULT_SESSION_CONTROLS, scratchRoot, piPath: process.execPath, tmuxPath },
			profile: resume ? { id: "agent", label: "Agent", cwd: resume.cwd } : SCRATCH_PROFILE, key, authorized: () => true, ...(resume ? { resume: true } : {}),
		}),
	};
}

const noServer = `printf 'no server running on %s\\n' "$2" >&2`;

test("tmux's stale-socket response for the queried socket does not block a launch", { skip: !process.getuid?.() }, async (t) => {
	const fixture = await tmuxQueryFixture(t, `${noServer}; exit 1`);
	await fixture.launch();
	const calls = await fixture.calls();
	assert.equal(calls.length, 2);
	assert.match(calls[0]!, /list-sessions/);
	assert.match(calls[1]!, new RegExp(`new-session .* -x 120 -y 40 -s pi-${key} -c `));
	assert.match(calls[1]!, /-e PI_TEAM_AGENT= -e PI_TEAM_AGENT_ID= /);
});

test("restarting an agent resumes its session through the user's shell, outside the new-session limit", { skip: !process.getuid?.() }, async (t) => {
	const fixture = await tmuxQueryFixture(t, "printf 'pi-a\\npi-b\\npi-c\\npi-d\\n'; exit 0");
	await assert.rejects(fixture.launch(), /session limit/);
	const saved = process.env.PI_TEAM_DIR;
	delete process.env.PI_TEAM_DIR;
	t.after(() => { if (saved !== undefined) process.env.PI_TEAM_DIR = saved; });
	await fixture.launch({ cwd: fixture.scratchRoot });
	const command = (await fixture.calls()).at(-1)!;
	assert.doesNotMatch(command, /PI_TEAM_DIR=|PI_CODING_AGENT_DIR= |PI_OFFLINE= /);
	assert.match(command, new RegExp(`new-session .* -x 120 -y 40 -s agent-${key} -c `));
	assert.match(command, new RegExp(`-[il]+c exec "\\$@" pi-agent \\S+ --session ${key} -e `));
	assert.match(command, /-e COLORTERM=truecolor /);
	assert.match(command, /-e PI_TEAM_AGENT= -e PI_TEAM_AGENT_ID= /);
	assert.doesNotMatch(command, /--session-id/);
});

for (const [reason, query, prefix] of [
	["permission denial with the no-server phrase in the socket path", `printf 'error connecting to %s (Permission denied)\\n' "$2" >&2; exit 1`, "no server running-"],
	["a no-server response for a different socket", `printf 'no server running on %s.other\\n' "$2" >&2; exit 1`],
	["a no-server response with an unexpected exit status", `${noServer}; exit 2`],
] as const) {
	test(`tmux rejects ${reason} without creating a workspace`, { skip: !process.getuid?.() }, async (t) => {
		const fixture = await tmuxQueryFixture(t, query, prefix);
		await assert.rejects(fixture.launch(), /socket could not be queried/);
		assert.deepEqual(await readdir(fixture.scratchRoot), []);
		const calls = await fixture.calls();
		assert.equal(calls.length, 1);
		assert.match(calls[0]!, /list-sessions/);
	});
}
