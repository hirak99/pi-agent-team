// Board panel (flags, highlights, bookmarks) and the agent view tabs.
import { store, send, nameOf, agentLabel, selectedAgent, selectAgent, emit, on } from "./store.js";
import { esc, dur, fmtTime, renderInline, renderMarkdown } from "./render.js";
import { jumpTo, onFeedShown } from "./feed.js";
import { alertChats, boardAlert, boardMarks } from "./board-marks.js";
import { imagePath } from "./paths.js";

// Cards re-render on every mark or state change; markdown and math are rendered once per text.
const renderCache = new Map();
function cached(kind, text) {
	const key = `${kind}|${text}`;
	let html = renderCache.get(key);
	if (html === undefined) {
		if (renderCache.size > 500) renderCache.clear();
		html = kind === "i" ? renderInline(text) : renderMarkdown(text);
		renderCache.set(key, html);
	}
	return html;
}

const $ = (id) => document.getElementById(id);

// The board is your to-do list: only what is for you (or everyone), never what is addressed to others.
const marksFor = (tab) => boardMarks(store.marks, tab, store.user?.id);

export const boardCount = () => ["flags", "highlights", "mine"].reduce((n, t) => n + marksFor(t).length, 0);

function card(m) {
	const off = m.state === "cleared";
	const cls = m.kind === "flag" ? "flag" : m.kind === "highlight" ? "star" : "mark";
	const icon = m.kind === "flag" ? "⚑" : m.kind === "highlight" ? "★" : "🔖";
	const msg = store.messages.find((x) => x.id === m.messageId);
	const image = msg?.image ?? msg?.attachments?.[0];
	const thumb = image ? `<img class="thumb" src="${esc(imagePath(image.id))}" loading="lazy" decoding="async" alt="">` : "";
	let when;
	if (off && m.withdrawn) when = `withdrawn by ${esc(nameOf(m.clearedBy))} · ${esc(fmtTime(m.clearedAt))}: ${esc(m.withdrawnReason)}`;
	else if (off) when = `${m.answered ? "answered" : m.kind === "flag" ? "reviewed" : "removed"} by ${esc(nameOf(m.clearedBy))}${m.clearedAt ? ` · ${esc(fmtTime(m.clearedAt))}` : ""}`;
	else if (m.kind === "flag") when = `open ${esc(dur(m.at))}`;
	else when = `${m.by === "agent" ? esc(agentLabel(selectedAgent())) : esc(nameOf(m.by))} · ${esc(fmtTime(m.at))}`;
	const button = off ? "" : m.kind === "flag"
		? `<button class="btn" data-clear="${esc(m.id)}">✓ Reviewed</button>`
		: `<button class="btn" data-clear="${esc(m.id)}">Remove</button>`;
	return `<div class="card ${cls}${off ? " off" : ""}"><div class="ct">${icon}<span class="ctt">${cached("i", m.title)}</span></div>` +
		(m.preview ? `<div class="md cardbody">${cached("b", m.preview)}</div>` : "") + thumb +
		`<div class="meta"><span>${when}</span><a data-jump="${esc(m.messageId)}">Jump to message</a>${button}</div></div>`;
}

const chatsWith = (tab) => alertChats(store.agents, tab, store.selected, store.loaded ? marksFor(tab).length : undefined);

let menuTab = null; // which header shortcut's chat list is open

function closeAlertMenu() {
	menuTab = null;
	$("alert-menu").hidden = true;
}

export function renderAlerts() {
	const alerts = $("board-alerts");
	const menu = $("alert-menu");
	let any = false;
	for (const button of alerts.querySelectorAll("[data-board]")) {
		const tab = button.dataset.board;
		const chats = chatsWith(tab);
		const alert = boardAlert(chats, tab, store.selected);
		button.hidden = !alert;
		button.classList.toggle("elsewhere", Boolean(alert?.elsewhere));
		if (menuTab === tab) {
			if (!alert?.elsewhere) closeAlertMenu();
			else {
				const html = chats.map((chat) => `<button type="button" data-chat="${esc(chat.key)}"${chat.key === store.selected ? ' aria-current="true"' : ""}>` +
					`<span>${esc(chat.name)}</span><span class="n">${chat.count}</span></button>`).join("");
				if (menu.innerHTML !== html) menu.innerHTML = html;
			}
		}
		if (!alert) continue;
		any = true;
		if (button.textContent !== alert.text) button.textContent = alert.text;
		button.title = alert.label;
		button.setAttribute("aria-label", alert.label);
	}
	alerts.hidden = !any;
}

function openBoard(tab, key = store.selected) {
	closeAlertMenu();
	store.boardTab = tab;
	if (key !== store.selected) selectAgent(key);
	// Wide layouts already show the Board alongside the chat.
	if (!$("board").getClientRects().length) switchView("board");
	renderBoard();
	$("board").scrollTop = 0;
	$("board").focus({ preventScroll: true });
}

export function renderBoard() {
	renderAlerts();
	const agent = selectedAgent();
	const tabs = [["all", "All"], ["flags", "Flags"], ["highlights", "★ Highlights"], ["mine", "🔖 Mine"], ["cleared", "✓ Cleared"]];
	const tabHtml = tabs.map(([id, text]) => {
		const n = id === "all" ? "" : ` · ${marksFor(id).length}`;
		return `<span class="btab${store.boardTab === id ? " on" : ""}" data-tab="${id}">${text}${n}</span>`;
	}).join("");
	const when = (m) => Date.parse(store.boardTab === "cleared" ? (m.clearedAt ?? m.at) : m.at);
	const list = marksFor(store.boardTab).sort((a, b) => when(b) - when(a));
	const note = store.boardTab === "cleared" ? `<div class="empty">Cleared items disappear after 24 hours.</div>` : "";
	const empty = store.boardTab === "cleared" ? "Nothing cleared in the last 24 hours." : agent ? "Nothing here yet." : "Select an agent.";
	$("board").innerHTML = `<div class="bhead">Board</div><div class="btabs">${tabHtml}</div>` + note +
		(list.length ? list.map(card).join("") : `<div class="empty">${empty}</div>`);
	renderTabs();
}

/** Card bodies taller than their box scroll; mark them so a shadow shows there is more. */
function markClipped() {
	for (const body of document.querySelectorAll("#board .cardbody")) body.classList.toggle("clipped", body.scrollHeight > body.clientHeight + 1);
}

// The board replaces chat on narrow screens; the terminal replaces chat at any width.
export function renderTabs() {
	markClipped();
	const active = document.body.classList.contains("show-terminal") ? "terminal" :
		document.body.classList.contains("show-board") ? "board" : "chat";
	const boardTab = $("board-tab");
	const label = `Board · ${boardCount()}`;
	if (boardTab.textContent !== label) boardTab.textContent = label;
	for (const tab of $("tabs").querySelectorAll("[data-view]")) {
		if (tab.classList.toggle("on", tab.dataset.view === active)) tab.setAttribute("aria-current", "true");
		else tab.removeAttribute("aria-current");
	}
}

export function switchView(view) {
	document.body.classList.toggle("show-board", view === "board");
	// The phone's folded-bars reading mode belongs to the chat; leave it behind.
	document.body.classList.remove("reading");
	emit("view", view);
	if (view === "chat") onFeedShown();
}

export function initBoard() {
	const alerts = $("board-alerts");
	// Keep the header folded until click, even if the composer has focus.
	alerts.addEventListener("mousedown", (e) => e.preventDefault());
	alerts.addEventListener("click", (e) => {
		e.stopPropagation(); // a tap here must not also unfold the phone header
		const chat = e.target.closest("[data-chat]");
		if (chat) return openBoard(menuTab, chat.dataset.chat);
		const button = e.target.closest("[data-board]");
		if (!button || button.hidden) return;
		const tab = button.dataset.board;
		if (!button.classList.contains("elsewhere")) return openBoard(tab);
		const closing = menuTab === tab;
		closeAlertMenu();
		if (closing) return;
		menuTab = tab;
		renderAlerts();
		$("alert-menu").hidden = false;
	});
	document.addEventListener("click", (e) => {
		if (menuTab && !e.target.closest("#board-alerts")) closeAlertMenu();
	});
	document.addEventListener("keydown", (e) => {
		if (!menuTab || e.key !== "Escape") return;
		e.preventDefault();
		e.stopPropagation();
		closeAlertMenu();
	}, true);
	on("select", closeAlertMenu);
	$("board").addEventListener("click", (e) => {
		const tab = e.target.closest("[data-tab]");
		if (tab) {
			store.boardTab = tab.dataset.tab;
			return renderBoard();
		}
		const clear = e.target.closest("[data-clear]");
		if (clear) return void send({ type: "clearMark", markId: clear.dataset.clear });
		const jump = e.target.closest("[data-jump]");
		if (jump) jumpTo(jump.dataset.jump);
	});
	$("tabs").addEventListener("click", (e) => {
		const tab = e.target.closest("[data-view]");
		if (tab && !tab.hidden) switchView(tab.dataset.view);
	});
}
