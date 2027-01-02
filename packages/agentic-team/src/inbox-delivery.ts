import { InboxDelivery as CoreInboxDelivery } from "pi-durable-inbox";

import { readConsoleAliases } from "./console-alias.ts";
import { audienceLabel, formatInlineMessage, isTeamMessageId, teamSenderLabel } from "./message-format.ts";
import type { TeamStore } from "./store.ts";
import type { AgentRegistration, TeamMessage } from "./types.ts";

type TeamSender = Pick<AgentRegistration, "agent_id" | "name"> & { alias?: string };

export type NativeMessageSender = (
	prompt: string,
	message: TeamMessage,
	sender: TeamSender,
) => void | Promise<void>;

export async function resolveTeamSender(store: TeamStore, agentId: string): Promise<AgentRegistration> {
	try {
		return await store.getAgent(agentId);
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
		return await store.getArchivedAgent(agentId);
	}
}

function teamHooks(store: TeamStore) {
	return {
		async resolveSender(message: TeamMessage): Promise<TeamSender> {
			const { origin, from } = message.metadata;
			if (origin) return { agent_id: from, name: `${origin.name} [machine: ${origin.machine}]` };
			const sender = await resolveTeamSender(store, from);
			if (sender.status === "deleted") return sender;
			const alias = (await readConsoleAliases(store.root, [sender])).get(sender.agent_id);
			return alias ? { ...sender, alias } : sender;
		},
		formatInline(sender: TeamSender, message: TeamMessage): string {
			return formatInlineMessage(
				teamSenderLabel(sender.name, sender.alias),
				sender.agent_id,
				message.metadata.id,
				message.body.trimEnd(),
				message.metadata.reply_to,
				message.metadata.broadcast_id ? { teams: message.metadata.teams ?? [], agents: message.metadata.agents ?? [] } : undefined,
			);
		},
		formatReference(sender: TeamSender, message: TeamMessage): string {
			const threading = isTeamMessageId(message.metadata.reply_to) ? ` (in reply to ${message.metadata.reply_to})` : "";
			const kind = message.metadata.broadcast_id ? "Team broadcast" : "Team message";
			const audience = message.metadata.broadcast_id
				? ` to ${audienceLabel({ teams: message.metadata.teams ?? [], agents: message.metadata.agents ?? [] })}`
				: "";
			return [
				`${kind} ${message.metadata.id} from ${teamSenderLabel(sender.name, sender.alias)}${audience} is waiting in your inbox${threading}.`,
				"Use team_read_messages with message_id to read it.",
			].join(" ");
		},
	};
}

/** An agent that starts with more unread messages gets only the newest, so they don't fill its context. */
export const BACKLOG_LIMIT = 50;
const STALE_AFTER_MS = 60 * 60_000;

export function backlogNote({ skipped, oldest }: { skipped: number; oldest: string }, now = Date.now()): string | undefined {
	const lines: string[] = [];
	if (skipped) lines.push(`${skipped} older unread team message${skipped === 1 ? " is" : "s are"} not shown. To read ${skipped === 1 ? "it" : "them"}, use team_read_messages with a higher limit (up to 200).`);
	if (now - Date.parse(oldest) > STALE_AFTER_MS) {
		lines.push(`Some team messages have waited since ${oldest.slice(0, 16).replace("T", " ")} UTC. Check they're still current before acting on them.`);
	}
	return lines.join("\n") || undefined;
}

/**
 * Team-flavored durable inbox delivery: resolves sender names (including
 * archived agents) and optional Console aliases for team-style prompts.
 * Delivery mechanics live in pi-durable-inbox and are shared with other
 * consumers; this class only supplies the team identity and formatting.
 */
export class InboxDelivery extends CoreInboxDelivery<TeamSender> {
	constructor(store: TeamStore, sendPrompt: NativeMessageSender, onError?: (error: Error) => void, onBacklog?: (note: string) => void) {
		super(store, {
			...teamHooks(store),
			...(onBacklog ? { backlog: { limit: BACKLOG_LIMIT, announce: (found) => {
				const note = backlogNote(found);
				if (note) onBacklog(note);
			} } } : {}),
		}, sendPrompt, onError);
	}
}
