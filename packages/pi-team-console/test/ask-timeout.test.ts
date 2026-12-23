import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import { savedTimeout, TIMEOUT_ENTRY } from "../src/ask/permission-adapter.ts";
import { BUILT_IN_MS, configPath, formatTimeout, parseTimeout, readDefault, timeoutControl, type Choice } from "../src/ask/timeout.ts";

const MINUTE = 60_000;

test("reads and words times, and refuses what is unclear", () => {
	for (const [text, ms] of [["15m", 15], ["1h", 60], ["1h30m", 90], [" 1H 30M ", 90], ["24h", 1440]] as const) assert.deepEqual(parseTimeout(text), { ok: true, ms: ms * MINUTE }, text);
	assert.deepEqual(parseTimeout("off"), { ok: true, ms: null });
	for (const bad of ["", "15", "0m", "25h", "90s", "-5m", "15 minutes", 15, null, {}]) assert.equal(parseTimeout(bad).ok, false, String(bad));
	assert.deepEqual([1, 15, 60, 90, 121].map((n) => formatTimeout(n * MINUTE)), ["1 minute", "15 minutes", "1 hour", "1 hour 30 minutes", "2 hours 1 minute"]);
	assert.equal(configPath({ PI_CODING_AGENT_DIR: "/a" }), "/a/pi-ask.json");
	assert.equal(configPath({ PI_ASK_CONFIG: "/b.json", PI_CODING_AGENT_DIR: "/a" }), "/b.json");
});

test("a session's choice beats the default file, which beats the built-in 15 minutes", async () => {
	const dir = await mkdtemp(join(tmpdir(), "pi-ask-"));
	const path = join(dir, "sub", "pi-ask.json");
	const saved: Choice[] = [];
	const warned: string[] = [];
	try {
		const make = (choice: Choice) => timeoutControl({ path, choice, save: (next) => saved.push(next), warn: (problem) => warned.push(problem) });
		const one = make(undefined), other = make(5 * MINUTE);
		assert.equal(one.current(), 15 * MINUTE);
		assert.match(one.apply("").message, /denied automatically after 15 minutes \(the default\)/);

		assert.equal(one.apply("global 30m").ok, true);
		assert.deepEqual(JSON.parse(await readFile(path, "utf8")), { permissionTimeout: "30m" });
		assert.deepEqual([one.current(), other.current()], [30 * MINUTE, 5 * MINUTE], "running sessions follow at once, unless they have their own");
		assert.equal(one.apply("off").ok, true);
		assert.equal(one.current(), null);
		assert.match(one.apply("").message, /wait until somebody answers \(set for this session\)/);
		assert.match(one.apply("global").message, /30 minutes/);
		assert.equal(one.apply("default").ok, true);
		assert.equal(one.current(), 30 * MINUTE);
		assert.deepEqual(saved, [null, undefined]);

		assert.equal(one.apply("global off").ok, true);
		assert.equal(one.current(), null);
		await writeFile(path, '{"other":1,"permissionTimeout":"1h"}');
		assert.equal(one.current(), 60 * MINUTE);
		assert.equal(one.apply("global default").ok, true);
		assert.deepEqual(JSON.parse(await readFile(path, "utf8")), { other: 1 }, "other keys stay");
		assert.equal(one.current(), BUILT_IN_MS);
		for (const bad of ["15", "soon", "global nope", "global 30m please"]) assert.equal(one.apply(bad).ok, false, bad);

		// A broken file never means "wait forever", is reported once and is not overwritten.
		await writeFile(path, "{oops");
		assert.deepEqual([one.current(), one.current()], [BUILT_IN_MS, BUILT_IN_MS]);
		assert.equal(warned.length, 1);
		assert.equal(one.apply("global 30m").ok, false);
		assert.equal(await readFile(path, "utf8"), "{oops");
		await writeFile(path, '{"permissionTimeout": 15}');
		assert.equal(readDefault(path).ms, BUILT_IN_MS);
		assert.match(readDefault(path).problem!, /30m/);
	} finally {
		await rm(dir, { recursive: true, force: true });
	}
});

test("the latest choice saved in the session is used after a restart", () => {
	const entry = (timeout: unknown) => ({ type: "custom", customType: TIMEOUT_ENTRY, data: { timeout } });
	assert.equal(savedTimeout([]), undefined);
	assert.equal(savedTimeout([entry(null), entry(60_000), { type: "message" }]), 60_000);
	assert.equal(savedTimeout([entry(60_000), entry(null)]), null);
	for (const other of ["default", -1, "x"]) assert.equal(savedTimeout([entry(60_000), entry(other)]), undefined);
});
