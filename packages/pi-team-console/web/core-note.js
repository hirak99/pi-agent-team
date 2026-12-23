// Tells someone who installed only the Console why there are no teams or tasks.

/** True when sessions are connected and every one of them says it has no team tools. */
export function needsCoreNote(agents) {
	const connected = agents.filter((agent) => agent.connected);
	return connected.length > 0 && connected.every((agent) => agent.teamTools === false);
}
