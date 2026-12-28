// One private result per tab, discarded as soon as its chip closes. Never put results in chat history or Markdown.
export function createToolOutput(send, redraw) {
	let current;
	let serial = 0;
	function clear() {
		clearTimeout(current?.timer);
		current = undefined;
	}
	function sync(agent, chip) {
		const available = agent?.access === "chat" && agent.toolOutputs;
		if (!available || !["ok", "error"].includes(chip?.tool?.state)) return clear();
		if (current?.agentKey === agent.key && current.messageId === chip.id && current.available === available) return;
		clear();
		const request = { agentKey: agent.key, messageId: chip.id, requestId: `out-${++serial}` };
		current = { ...request, available };
		if (available === "offline") current.note = "Output is available while the agent is connected.";
		else if (available === "upgrade") current.note = "Run /reload in this Pi session to enable output.";
		else if (available === "ready" && send({ type: "toolOutput", ...request })) {
			current.note = "Loading output…";
			current.timer = setTimeout(() => receive(request), 8000);
		} else current.note = "Output unavailable.";
	}
	function receive({ agentKey, messageId, requestId, output }) {
		if (!current || current.agentKey !== agentKey || current.messageId !== messageId || current.requestId !== requestId) return;
		clearTimeout(current.timer);
		current.requestId = null;
		current.output = output;
		current.note = "";
		if (!output) current.note = "Output unavailable for this call.";
		else if (!output.text && !output.imagesOmitted) current.note = output.written ? "Empty file." : "No text output.";
		redraw();
	}
	function replacesDetail(chip) {
		return current?.messageId === chip.id && current.output?.task && chip.tool.name !== "TaskList";
	}
	function html(chip, esc) {
		if (!current || current.messageId !== chip.id) return "";
		const { output, note } = current;
		const failed = chip.tool.state === "error";
		const title = failed ? "Error" : output?.diff ? "Diff" : output?.written ? "Written content" : "Output";
		let body = "";
		if (output?.text) {
			const text = output.diff ? output.text.split("\n").map((line) => {
				const style = line.startsWith("+") ? "added" : line.startsWith("-") ? "removed" : "context";
				return `<span class="${style}">${esc(line)}</span>`;
			}).join("\n") : esc(output.text);
			body = `<pre class="tool-output${failed ? " failed" : ""}" data-detail="${esc(chip.id)}-out">${text}</pre>`;
		}
		const notes = [note, output?.imagesOmitted && "Images omitted.", output?.piTruncated && "Pi truncated the result.",
			output?.truncated && `Console limit: showing the ${chip.tool.name === "bash" ? "end" : "start"} only (50 KiB or 2,000 lines).`];
		const heading = replacesDetail(chip) ? "" : `<div class="output-label">${title}</div>`;
		return heading + body + notes.filter(Boolean).map((s) => `<div class="output-note">${s}</div>`).join("");
	}
	return { sync, receive, html, replacesDetail, clear };
}
