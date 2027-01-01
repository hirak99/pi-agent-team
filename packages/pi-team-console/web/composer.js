// Composer: textarea, send/stop, quote-reply chip, slash-command menu.
import { agentLabel, store, send, on, selectedAgent, toast } from "./store.js";
import { esc } from "./render.js";
import { openAsks } from "./asks.js";
import { goLatest, setStick } from "./feed.js";
import { matchCommands } from "./command-menu.js";
import { confirmQuit } from "./quit.js";
import { clearImages, imageDraft, imageError, initImages, renderImages, sendImages, retainImages } from "./attachments.js";

const $ = (id) => document.getElementById(id);

let menuItems = [];
let menuIndex = 0;
const drafts = new Map(); // agentKey -> unsent text and reply metadata
const pending = new Map(); // in this tab only; never auto-resend a prompt
const notices = new Map();
const AFTER_ANSWER = "Sent. The agent gets it after the question above is answered.";
const ACK_TIMEOUT_MS = 8000;
const RETRY_WINDOW_MS = 15 * 60_000;
let draftOwner = null;
let clock = null;

function serverNow() {
	return clock && Math.floor(clock.server + performance.now() - clock.received);
}

export function composerUser(userId) {
	if (userId === draftOwner) return;
	draftOwner = userId;
	for (const entry of pending.values()) clearTimeout(entry.timer);
	pending.clear();
	drafts.clear();
	clearImages();
	notices.clear();
	$("input").value = "";
	store.quote = null;
	store.clearFlagOnReply = true;
}

export function composerConnection(sendClock) {
	clock = Number.isFinite(sendClock) ? { server: sendClock, received: performance.now() } : null;
	if (!clock) {
		for (const entry of pending.values()) {
			entry.reconcile = true;
			clearTimeout(entry.timer);
			entry.phase = "unknown";
			entry.error = "Connection lost. Your draft is still here.";
		}
	}
	renderComposer();
}

function transmit(entry, checking) {
	const { agentKey, requestId } = entry.message;
	if (!checking && entry.images) {
		const error = imageError(selectedAgent());
		if (error) return toast(error);
	}
	const sent = clock && (checking ? send({ type: "sendStatus", agentKey, requestId }) :
		entry.images ? sendImages(entry.message, entry.images) : send(entry.message));
	if (!sent) {
		entry.phase = "unknown";
		entry.error = "Not connected. Your draft is still here.";
	} else {
		entry.reconcile = false;
		entry.phase = checking ? "checking" : "sending";
		entry.error = "";
		clearTimeout(entry.timer);
		entry.timer = setTimeout(() => {
			entry.phase = "unknown";
			entry.error = "Delivery not confirmed. Your draft is still here.";
			renderComposer();
		}, ACK_TIMEOUT_MS);
	}
	renderComposer();
}

export function checkComposerSends() {
	const allowed = new Set(store.agents.filter((a) => a.access === "chat").map((a) => a.key));
	retainImages(allowed);
	for (const [key, entry] of pending) {
		if (entry.images && !allowed.has(key)) {
			clearTimeout(entry.timer);
			pending.delete(key);
			notices.set(key, "Chat access changed. Check delivery before resending.");
		}
	}
	if (!clock) return;
	for (const entry of pending.values()) {
		if (entry.reconcile && store.agents.some((agent) => agent.key === entry.message.agentKey && agent.access === "chat")) transmit(entry, true);
	}
}

export function receiveSendResult(result) {
	const entry = pending.get(result.agentKey);
	if (!entry || entry.message.requestId !== result.requestId) return;
	clearTimeout(entry.timer);
	if (result.status === "saved" || result.status === "rejected") {
		pending.delete(result.agentKey);
		if (result.status === "saved") {
			drafts.delete(result.agentKey);
			clearImages(result.agentKey);
			if (store.selected === result.agentKey) {
				$("input").value = "";
				store.quote = null;
				if (store.hasNewer) goLatest();
				else setStick(true);
			}
			if (result.notForwarded) notices.set(result.agentKey, "Saved in chat, but not forwarded to Pi.");
			else if (store.selected === result.agentKey && openAsks().length && !entry.message.text.startsWith("/")) notices.set(result.agentKey, AFTER_ANSWER);
			else if (entry.phase !== "sending") notices.set(result.agentKey, "Saved in chat. Receipt by Pi is not confirmed here.");
		} else notices.set(result.agentKey, result.error || "Message rejected. Your draft is still here.");
	} else {
		entry.phase = result.status === "missing" ? "retry" : "unknown";
		entry.error = result.error || (entry.phase === "retry" ? "No saved message found. You can retry when the agent is connected." : "Delivery not confirmed. Your draft is still here.");
	}
	renderMenu();
	renderComposer();
}

/** Matches only while the first word is being typed, so paths like /home/x never open the menu. */
function menuQuery() {
	if (pending.has(store.selected)) return null;
	const m = /^\/([^\s/]*)$/.exec($("input").value);
	return m ? m[1].toLowerCase() : null;
}

function renderMenu() {
	const q = menuQuery();
	menuItems = q === null ? [] : matchCommands(q, selectedAgent());
	const menu = $("cmdmenu");
	menu.hidden = menuItems.length === 0;
	if (menu.hidden) return;
	menuIndex = Math.min(menuIndex, menuItems.length - 1);
	menu.innerHTML = menuItems
		.map((c, i) => `<div class="cmd${i === menuIndex ? " sel" : ""}" data-i="${i}"><b>${esc(c.name)}${c.args ? ` ${esc(c.args)}` : ""}</b><span>${esc(c.help)}</span></div>`)
		.join("");
	// On a short (keyboard-open) viewport, scroll the menu, not the page.
	if (menu.scrollHeight > menu.clientHeight) {
		const row = menu.children[menuIndex];
		const bottom = row.offsetTop + row.offsetHeight;
		if (row.offsetTop < menu.scrollTop) menu.scrollTop = row.offsetTop;
		else if (bottom > menu.scrollTop + menu.clientHeight) menu.scrollTop = bottom - menu.clientHeight;
	}
}

function pick(i) {
	const c = menuItems[i];
	if (!c) return;
	$("input").value = c.name + (c.args ? " " : "");
	renderMenu();
	$("input").focus();
}

export function renderQuote() {
	const el = $("qchip");
	const entry = pending.get(store.selected);
	const q = entry ? entry.quote : store.quote;
	el.hidden = !q;
	if (!q) return;
	el.innerHTML = `<span>↩</span><span class="ttl"><b>Re:</b> ${esc(q.title)}</span>` + (entry ? "" :
		(q.flagged ? `<label><input type="checkbox" id="clearflag"${store.clearFlagOnReply ? " checked" : ""}> clear flag on reply</label>` : "") +
		'<span class="x" id="qx" title="Cancel reply">✕</span>');
}

export function renderComposer() {
	const agent = selectedAgent();
	const input = $("input");
	// An agent the user may only view: nothing can be sent, interrupted or commanded.
	const readOnly = agent?.access === "view";
	const entry = pending.get(agent?.key);
	const off = !agent || !agent.connected || readOnly;
	const asking = openAsks().length > 0;
	if (!asking && notices.get(agent?.key) === AFTER_ANSWER) notices.delete(agent.key);
	const inFlight = entry?.phase === "sending" || entry?.phase === "checking";
	const expired = !!entry && !!clock && serverNow() - entry.issued >= RETRY_WINDOW_MS;
	const status = $("send-status");
	const text = entry?.phase === "sending" ? "Sending…" : entry?.phase === "checking" ? "Checking whether this message was saved…" :
		expired ? "Retry window expired. Check the chat before sending this text again." : entry?.error || notices.get(agent?.key) ||
		(!off && !clock ? "Not connected to a hub that can confirm sends." : "");
	if (status.textContent !== text) status.textContent = text;
	$("send-recovery").hidden = !text;
	$("edit-send").hidden = !entry || inFlight || readOnly;
	$("composer").classList.toggle("readonly", readOnly);
	input.disabled = !agent || readOnly;
	input.readOnly = !!entry;
	const label = entry ? (entry.phase === "retry" && !expired ? "Retry" : "Check") : "Send";
	const button = $("sendbtn");
	button.querySelector(".lbl").textContent = label;
	button.classList.toggle("recovering", !!entry);
	button.title = label;
	button.setAttribute("aria-label", label);
	renderImages(agent, !!entry);
	button.disabled = !clock || !agent || readOnly || inFlight || !!imageDraft(agent?.key)?.loading || (!agent.connected && (!entry || label === "Retry"));
	$("stop").disabled = off || !clock;
	// Stop only does something while the agent is working: phones hide it otherwise (see
	// styles.css) and desktop greys it out. Typing /stop works either way.
	const busy = agent?.state === "busy";
	$("stop").dataset.busy = String(busy);
	$("stop").setAttribute("aria-disabled", String(!busy));
	$("stop").title = off ? "Agent is offline" : busy ? "Interrupt the agent (or type /stop)" : agent?.state === "waiting" ? "Nothing to stop: only subagents are running (or type /stop)" : "Nothing to stop (or type /stop)";
	// Naming the recipient here guards against sending to the wrong agent.
	const name = agentLabel(agent);
	input.placeholder = readOnly ? "Read-only: you can view this agent but not message it." : !agent ? "Select an agent to start chatting…" : !clock ? `Not connected — you can still write a draft to ${name}.` : off ? `${name} is offline — you can still write a draft.` : asking ? `Message ${name} (delivered after you answer above)` : `Message ${name}…`;
	renderQuote();
}

function submit() {
	const input = $("input");
	const agent = selectedAgent();
	if (!agent || agent.access === "view" || $("sendbtn").disabled) return;
	const existing = pending.get(agent.key);
	if (existing) return transmit(existing, existing.phase !== "retry" || serverNow() - existing.issued >= RETRY_WINDOW_MS);
	const text = input.value.trim();
	const images = imageDraft(agent.key)?.images;
	if (!text && !images?.length) return;
	if (images && /^\/[A-Za-z][\w-]*(?:\s|$)/.test(text)) return toast("Send slash commands without images.");
	if (images && imageError(agent)) return toast(imageError(agent));
	// Never sent as a message: it is confirmed here and has its own request.
	if (text === "/quit") {
		if (!agent.canQuit) return toast("This session can't be quit from here. If it was started before the last update, send /reload first.");
		$("cmdmenu").hidden = true;
		return confirmQuit(agent, () => {
			if (input.value.trim() === "/quit") input.value = "";
			renderMenu();
		});
	}
	const issued = serverNow();
	const nonce = Array.from(crypto.getRandomValues(new Uint8Array(16)), (n) => n.toString(16).padStart(2, "0")).join("");
	const message = { type: "send", agentKey: agent.key, requestId: `${issued}-${nonce}`, text };
	const quote = store.quote;
	if (quote) {
		message.replyToMessageId = quote.messageId;
		if (quote.flagged && !store.clearFlagOnReply) message.keepMark = true;
	}
	const entry = { message, quote, issued, images };
	pending.set(agent.key, entry);
	notices.delete(agent.key);
	if (store.hasNewer) goLatest();
	else setStick(true);
	renderMenu();
	transmit(entry, false);
}

/** Phones and tablets have no Shift+Enter, so there Enter adds a line and the Send button sends. */
const touchKeyboard = () => window.matchMedia("(hover: none) and (pointer: coarse)").matches;

export function initComposer() {
	initImages(renderComposer);
	const input = $("input");
	if (touchKeyboard()) {
		const hint = document.querySelector(".hint");
		if (hint) hint.innerHTML = "<kbd>Enter</kbd> adds a new line; tap <b>Send</b> to send. Type <kbd>/</kbd> for commands.";
	}
	input.addEventListener("input", () => {
		menuIndex = 0;
		renderMenu();
	});
	input.addEventListener("keydown", (e) => {
		if (input.readOnly) return;
		const open = !$("cmdmenu").hidden;
		if (open && (e.key === "ArrowDown" || e.key === "ArrowUp")) {
			e.preventDefault();
			menuIndex = (menuIndex + (e.key === "ArrowDown" ? 1 : -1) + menuItems.length) % menuItems.length;
			return renderMenu();
		}
		if (open && e.key === "Escape") {
			e.preventDefault();
			$("cmdmenu").hidden = true;
			return;
		}
		if (open && (e.key === "Tab" || (e.key === "Enter" && !e.shiftKey && input.value.trim() !== menuItems[menuIndex].name))) {
			e.preventDefault();
			return pick(menuIndex);
		}
		if (e.key === "Enter" && !e.shiftKey && !e.isComposing && !touchKeyboard()) {
			e.preventDefault();
			submit();
		}
	});
	// Typing with no field active goes to the message box. Focusing during keydown lets
	// the browser deliver the key itself, so nothing is inserted by hand.
	document.addEventListener("keydown", (e) => {
		if (e.defaultPrevented || touchKeyboard() || !input.offsetParent || input.disabled || input.readOnly) return;
		const altGraph = e.getModifierState("AltGraph");
		const command = (e.ctrlKey || e.metaKey || e.altKey) && !altGraph;
		const paste = command && !e.altKey && e.key.toLowerCase() === "v";
		// "Dead" and "Process" start an accented letter or an input method.
		const typing = !command && e.key !== " " && (e.key.length === 1 || e.key === "Dead" || e.key === "Process");
		if (!paste && !typing) return;
		if (e.target.closest?.('input, textarea, select, [contenteditable], [role="menu"], [role="dialog"]')) return;
		if (document.querySelector("dialog[open], .lightbox")) return;
		input.focus({ preventScroll: true });
	});
	$("cmdmenu").addEventListener("mousedown", (e) => {
		const item = e.target.closest(".cmd");
		if (item) {
			e.preventDefault();
			pick(Number(item.dataset.i));
		}
	});
	$("sendbtn").addEventListener("click", submit);
	$("edit-send").addEventListener("click", () => {
		const key = store.selected;
		const entry = pending.get(key);
		if (!entry || entry.phase === "sending" || entry.phase === "checking") return;
		if (!confirm("This message may already be saved. Check the chat before sending it as a new message. Unlock the draft?")) return;
		clearTimeout(entry.timer);
		pending.delete(key);
		notices.set(key, "Draft unlocked. Sending it again starts a new message.");
		store.quote = entry.quote;
		store.clearFlagOnReply = !entry.message.keepMark;
		renderComposer();
		input.focus();
	});
	$("stop").addEventListener("click", () => {
		const agent = selectedAgent();
		if (!agent || !agent.connected) return;
		if (agent.state !== "busy") return toast("Nothing to stop. (Typing /stop still works.)");
		if (!send({ type: "send", agentKey: agent.key, text: "/stop" })) toast("Not connected.");
	});
	$("qchip").addEventListener("click", (e) => {
		if (!pending.has(store.selected) && e.target.closest("#qx")) {
			store.quote = null;
			renderQuote();
		}
	});
	$("qchip").addEventListener("change", (e) => {
		if (e.target.id === "clearflag") store.clearFlagOnReply = e.target.checked;
	});
	on("quote", renderQuote);
	// Keep unsent text and quote metadata while switching or reconnecting in this tab.
	on("beforeSelect", (key) => {
		if (!key) return;
		if (input.value || imageDraft(key)) drafts.set(key, { text: input.value, quote: store.quote, clearFlag: store.clearFlagOnReply });
		else drafts.delete(key);
	});
	on("select", (key) => {
		const draft = drafts.get(key);
		input.value = draft?.text ?? "";
		store.quote = draft?.quote ?? null;
		store.clearFlagOnReply = draft?.clearFlag ?? true;
		renderMenu();
		renderComposer();
	});
}
