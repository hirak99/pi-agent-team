import assert from "node:assert/strict";
import test from "node:test";

import { remoteParty, remoteRecipient } from "../src/remote-party.ts";

const machine = "remote-a";
const to = "aaaaaaaa-1111-4111-8111-111111111111";

test("only bounded display fields cross the Console socket; local and malformed machine selectors are not badges", () => {
	for (const value of [null, "", "*", "local", "peer\n", "<peer>", "a".repeat(64)]) assert.equal(remoteParty({ machine: value }), undefined);
	assert.deepEqual(remoteParty({ machine, name: "\u202eFake" }), { machine });
	assert.deepEqual(remoteParty({ machine, name: " ", peer: "not for display" }), { machine });
	assert.deepEqual(remoteParty({ machine, name: "Key api_key=example" }), { machine, name: "Key api_key=***" });
	assert.deepEqual(remoteRecipient({ machine, to_name: "Desk" }, () => assert.fail("parent already matched")), { machine, name: "Desk" });
	assert.deepEqual(remoteRecipient({ machine, to }, () => { throw new Error("branch unavailable"); }), { machine });
});

test("a remote name must match both the machine and recipient in structured branch metadata", () => {
	const note = { type: "custom_message", customType: "team-message-notification", details: { remoteSender: { machine, name: "Desk", agent_id: to } } };
	const inbox = { type: "message", message: { role: "toolResult", toolName: "team_read_messages", details: {
		messages: [{ machine, from: to, from_name: "Desk", from_alias: "Lead", body: "unrelated" }],
	} } };
	assert.deepEqual(remoteRecipient({ machine, to }, () => [note]), { machine, name: "Desk" });
	assert.deepEqual(remoteRecipient({ machine, to }, () => [note, inbox]), { machine, name: "Lead" });
	assert.deepEqual(remoteRecipient({ machine, to }, () => [{ ...note, display: false }]), { machine });
	assert.deepEqual(remoteRecipient({ machine, to: "bbbbbbbb-1111-4111-8111-111111111111" }, () => [note, inbox]), { machine });
});
