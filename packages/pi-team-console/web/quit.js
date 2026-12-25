import { esc } from "./render.js";
import { agentLabel, send, store, toast } from "./store.js";
import { quitText } from "./quit-text.js";

const $ = (id) => document.getElementById(id);

let key = null;
let nextId = 0;

/** Asks before quitting; `onSent` runs once the request is on its way. */
export function confirmQuit(agent, onSent) {
	const text = quitText(agent, agentLabel(agent));
	key = agent.key;
	$("quit-title").textContent = text.title;
	$("quit-body").textContent = text.body;
	$("quit-warnings").innerHTML = text.warnings.map(esc).join("<br>");
	$("quit-warnings").hidden = text.warnings.length === 0;
	$("quit-confirm").onclick = () => {
		$("quit-dialog").close();
		if (store.selected !== key) return;
		if (!send({ type: "quitSession", requestId: `q-${Date.now().toString(36)}-${++nextId}`, agentKey: key })) return toast("Not connected. Try again after reconnecting.");
		onSent();
	};
	$("quit-dialog").showModal();
}

export function initQuit() {
	$("quit-cancel").addEventListener("click", () => $("quit-dialog").close());
}
