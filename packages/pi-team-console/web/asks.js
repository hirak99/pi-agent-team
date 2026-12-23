// An agent's open question, docked above the message box so it cannot scroll away. The agent is stuck until it is answered.
import { store, send, on, selectedAgent, toast } from "./store.js";
import { esc, dur } from "./render.js";
import { countdown } from "./ask-time.js";

const $ = (id) => document.getElementById(id);
const ANSWER_TIMEOUT_MS = 8000;
/** A new question can appear under a finger that is still tapping, so its buttons ignore the first moment. */
const SETTLE_MS = 700;

let asks = [];
let reasonFor = null; // the choice whose optional text is being written: { ask, choice, text }
let sending = null; // { ask, timer }
let painted = "";
let shown = { id: null, at: 0 };
let onTerminal = () => {};

/** Characters that could make a command look different from what it is are written out. */
export function visible(text) {
	return text.replace(/[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u00ad\u061c\u200b-\u200f\u2028-\u202e\u2060-\u206f\ufeff]/g, (c) => `\\u{${c.codePointAt(0).toString(16)}}`);
}

/** Questions waiting for this viewer on the selected agent. */
export const openAsks = () => (selectedAgent()?.access === "chat" && selectedAgent()?.connected ? asks : []);

export function receiveAsks(message) {
	if (message.agentKey !== store.selected) return;
	asks = (Array.isArray(message.asks) ? message.asks : []).map((ask) => (typeof ask.expiresIn === "number" ? { ...ask, deadline: Date.now() + ask.expiresIn } : ask));
	if (sending && !asks.some((ask) => ask.id === sending.ask)) stopSending();
	if (reasonFor && !asks.some((ask) => ask.id === reasonFor.ask)) reasonFor = null;
	renderAsks();
}

function stopSending() {
	clearTimeout(sending?.timer);
	sending = null;
}

export function resetAsks() {
	asks = [];
	reasonFor = null;
	stopSending();
	renderAsks();
}

function card(ask, waiting) {
	const reason = reasonFor?.ask === ask.id ? reasonFor : null;
	const off = sending?.ask === ask.id ? " disabled" : "";
	const button = (choice, label = choice.label) => `<button type="button" class="ask-btn ${esc(choice.style ?? "")}" data-choice="${esc(choice.id)}"${off}>${esc(label)}</button>`;
	const agent = selectedAgent();
	const list = ask.choices.length > 0 && ask.choices.every((choice) => !choice.style);
	const buttons = ask.terminalOnly
		? agent?.terminal ? '<button type="button" class="ask-btn" data-terminal="1">Open terminal</button>' : ""
		: reason
			? `${button(ask.choices.find((choice) => choice.id === reason.choice))}<button type="button" class="ask-btn" data-back="1"${off}>Back</button>`
			: ask.choices.map((choice) => button(choice, choice.reason !== undefined ? `${choice.label}…` : choice.label)).join("");
	return `<div class="ask-head"><strong id="ask-title">${esc(ask.title)}</strong><span class="ask-age" id="ask-age" aria-live="off"></span></div>` +
		(ask.detail ? `<pre class="ask-detail" tabindex="0">${esc(visible(ask.detail))}</pre>` : "") +
		`<div class="ask-note">${[ask.note ? visible(ask.note) : "", ask.source ? `Asked by ${ask.source}` : ""].filter(Boolean).map(esc).join("\n")}</div>` +
		(ask.terminalOnly ? '<div class="ask-only">This one can only be answered in the terminal.</div>' : "") +
		(reason ? `<textarea id="ask-reason" rows="2" maxlength="2000" aria-label="Reason" placeholder="${esc(ask.choices.find((choice) => choice.id === reason.choice).reason)}"${off}></textarea>` : "") +
		(buttons ? `<div class="ask-buttons${list ? " list" : ""}">${buttons}</div>` : "") +
		(waiting ? `<div class="ask-more">${waiting} more waiting after this one</div>` : "");
}

export function renderAsks() {
	const bar = $("askbar");
	const open = openAsks();
	const ask = open[0];
	bar.hidden = !ask;
	if (!ask) {
		bar.innerHTML = painted = "";
		return;
	}
	if (shown.id !== ask.id) shown = { id: ask.id, at: performance.now() };
	// Repainting would drop the focus and the text being typed, so only do it when the card changed.
	const html = card(ask, open.length - 1);
	if (html !== painted) {
		const focused = bar.contains(document.activeElement);
		bar.innerHTML = painted = html;
		const field = $("ask-reason");
		if (field) {
			field.value = reasonFor.text;
			field.focus({ preventScroll: true });
		} else if (focused) bar.focus({ preventScroll: true });
	}
	showTime(ask);
}

/** The time left, or how long ago it was asked when it waits forever. */
function showTime(ask) {
	const age = dur(new Date(ask.openedAt).toISOString());
	const { text, soon } = ask.deadline === undefined ? { text: age === "<1m" ? "just now" : `${age} ago`, soon: false } : countdown(ask.deadline - Date.now(), ask.choices.some((choice) => choice.style === "deny"));
	const label = $("ask-age");
	if (label.textContent !== text) label.textContent = text;
	label.classList.toggle("soon", soon);
}

function answer(ask, choice) {
	if (sending) return;
	const reason = reasonFor?.ask === ask.id ? reasonFor.text.trim() : "";
	if (!send({ type: "answerAsk", agentKey: store.selected, askId: ask.id, choice: choice.id, ...(reason ? { reason } : {}) })) return toast("Not connected. The question is still open.");
	sending = {
		ask: ask.id,
		timer: setTimeout(() => {
			stopSending();
			renderAsks();
			toast("The answer was not confirmed. The question is still open.");
		}, ANSWER_TIMEOUT_MS),
	};
	renderAsks();
	if (choice.id === "terminal" && selectedAgent()?.terminal) onTerminal();
}

export function initAsks(openTerminal) {
	onTerminal = openTerminal;
	const bar = $("askbar");
	bar.addEventListener("click", (e) => {
		const button = e.target.closest("button");
		const ask = openAsks()[0];
		if (!button || !ask || performance.now() - shown.at < SETTLE_MS) return;
		if (button.dataset.terminal) return onTerminal();
		if (button.dataset.back) {
			reasonFor = null;
			return renderAsks();
		}
		const choice = ask.choices.find((entry) => entry.id === button.dataset.choice);
		if (!choice) return;
		if (choice.reason !== undefined && reasonFor?.choice !== choice.id) {
			reasonFor = { ask: ask.id, choice: choice.id, text: "" };
			return renderAsks();
		}
		answer(ask, choice);
	});
	bar.addEventListener("input", (e) => {
		if (e.target.id === "ask-reason" && reasonFor) reasonFor.text = e.target.value;
	});
	on("select", resetAsks);
	setInterval(() => {
		const ask = openAsks()[0];
		if (ask?.deadline !== undefined && $("ask-age")) showTime(ask);
	}, 1000);
}

/** The hub refused an answer: let the person try again. */
export function askFailed() {
	if (!sending) return;
	stopSending();
	renderAsks();
}
