// What the /quit confirmation says (no DOM, so it is unit tested).

const count = (n, noun) => `${n} ${noun}${n === 1 ? "" : "s"} will be stopped.`;

export function quitText(agent, name) {
	const warnings = [];
	if (agent.waitingForInput) warnings.push("It is waiting for an answer. If it does not quit, answer or dismiss the question first.");
	else if (agent.state === "busy") warnings.push("It is working now, and that work will be interrupted.");
	if (agent.jobs > 0) warnings.push(count(agent.jobs, "background job"));
	if (agent.subagents > 0) warnings.push(count(agent.subagents, "subagent"));
	return {
		title: `Quit ${name}?`,
		body: agent.ephemeral ? "Its Pi session ends and cannot be started again from here."
			: "Its Pi session ends. Bring it back with ▶ Start; the conversation is kept.",
		warnings,
	};
}
