import type { RemoteParty } from "./protocol.ts";
import { scrubSecrets } from "./hub/scrub.ts";

const record = (value: unknown): value is Record<string, unknown> => !!value && typeof value === "object" && !Array.isArray(value);

function displayName(value: unknown): string | undefined {
	if (typeof value !== "string" || value.length > 80 || /[\p{Cc}\p{Bidi_Control}]/u.test(value)) return;
	return value.trim() || undefined;
}

/** Whitelist just the two display fields at both ends of the Console socket. */
export function remoteParty(value: unknown): RemoteParty | undefined {
	if (!record(value) || typeof value.machine !== "string" || value.machine === "local" || !/^[a-z][a-z0-9-]{0,62}$/.test(value.machine)) return;
	const name = displayName(value.alias) ?? displayName(value.name);
	// Keep the validated machine ID intact for matching; scrub it only on the way into history.
	return { machine: value.machine, ...(name ? { name: scrubSecrets(name) } : {}) };
}

/** A send receipt identifies the machine and UUID, not necessarily the name. Use only
 * an exact match in this Pi branch, never the local registry or a fresh peer lookup. */
function previousName(branch: readonly unknown[], machine: string, id: unknown): string | undefined {
	if (typeof id !== "string" || !/^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i.test(id)) return;
	for (let i = branch.length - 1; i >= 0; i--) {
		const entry = branch[i];
		if (!record(entry)) continue;
		if (entry.type === "custom_message" && entry.display !== false && entry.customType === "team-message-notification" && record(entry.details)) {
			const sender = entry.details.remoteSender;
			if (record(sender) && sender.machine === machine && sender.agent_id === id) return remoteParty(sender)?.name;
		}
		const m = entry.message;
		if (entry.type !== "message" || !record(m) || m.role !== "toolResult" || m.isError || !record(m.details)) continue;
		if (m.toolName === "team_search_agents" || m.toolName === "team_list_agents") {
			const rows = m.details.agents;
			const agent = Array.isArray(rows) && rows.find(row => row?.machine === machine && row.agent_id === id);
			if (agent) return remoteParty(agent)?.name;
		} else if (m.toolName === "team_read_messages") {
			const rows = m.details.messages;
			const sender = Array.isArray(rows) && rows.find(row => row?.machine === machine && row.from === id);
			if (sender) return displayName(sender.from_alias) ?? displayName(sender.from_name);
		}
	}
}

export function remoteRecipient(details: unknown, branch: () => readonly unknown[]): RemoteParty | undefined {
	if (!record(details) || !details.machine) return;
	const party = remoteParty({ machine: details.machine, alias: details.to_alias, name: details.to_name });
	if (!party || party.name) return party;
	try {
		const name = previousName(branch(), party.machine, details.to);
		if (name) party.name = scrubSecrets(name);
	} catch { /* A missing branch must not drop the tool's outcome or the machine. */ }
	return party;
}
