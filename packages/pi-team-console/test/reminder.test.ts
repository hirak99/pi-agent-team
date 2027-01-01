import assert from "node:assert/strict";
import test from "node:test";
// @ts-expect-error The browser modules are plain JavaScript without type declarations.
import { reminderLong, reminderShort } from "../web/reminder.js";

test("reminders read as their interval, pausing when blocked", () => {
	const now = Date.parse("2027-01-01T12:00:00.000Z");
	assert.equal(reminderShort("2h", false), "⏰ 2h");
	assert.equal(reminderShort("2h", true), "⏰ paused");
	assert.equal(reminderShort(undefined, true), "");
	assert.equal(reminderLong(undefined, undefined, false, now), "");
	assert.equal(reminderLong(null, undefined, false, now), "No reminder");
	assert.match(reminderLong("2h", "2027-01-01T13:00:00.000Z", false, now), /^Every 2h · next at /);
	assert.equal(reminderLong("2h", "2027-01-01T11:00:00.000Z", false, now), "Every 2h · due, waiting for the agent");
	assert.equal(reminderLong("2h", "2027-01-01T11:00:00.000Z", true, now), "Every 2h · paused while blocked");
});
