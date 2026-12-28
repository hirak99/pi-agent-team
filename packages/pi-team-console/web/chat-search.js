import { store, send, toast, on } from "./store.js";

const $ = (id) => document.getElementById(id);
let serial = 0;
let pending;
let timer;

function settle() {
	clearTimeout(timer);
	pending = null;
	$("find-chat").removeAttribute("aria-busy");
}

function reset() {
	settle();
	store.searchHit = null;
	const feed = $("feed");
	for (const mark of feed.querySelectorAll("mark.find-hit")) mark.replaceWith(...mark.childNodes);
	feed.querySelector(".find-target")?.classList.remove("find-target");
}

export function closeSearch() {
	if ($("find-chat").hidden) return;
	reset();
	$("find-chat").hidden = true;
	$("chead").classList.remove("finding");
	$("find-query").value = "";
	$("find-regex").setAttribute("aria-pressed", "false");
}

function find(direction) {
	const input = $("find-query");
	if (!input.value) return input.focus();
	if (!store.loaded || !store.selected) return toast("Wait for the chat to load.");
	const requestId = `find-${++serial}`;
	const request = { type: "chatSearch", agentKey: store.selected, requestId, query: input.value,
		regex: $("find-regex").getAttribute("aria-pressed") === "true", direction,
		firstSeq: store.messages[0]?.seq ?? 0, lastSeq: store.messages.at(-1)?.seq ?? 0, cursor: store.searchHit ?? undefined };
	if (!send(request)) return toast("Not connected. Try again after reconnecting.");
	settle();
	pending = request;
	$("find-chat").setAttribute("aria-busy", "true");
	if (matchMedia("(pointer: coarse)").matches) input.blur();
	timer = setTimeout(() => { settle(); toast("Search timed out."); }, 8000);
}

export function receiveSearch(result, reveal) {
	if (!pending || pending.requestId !== result.requestId || result.agentKey !== store.selected || pending.agentKey !== result.agentKey) return;
	const { direction, cursor } = pending;
	settle();
	if (result.error) return toast(result.error);
	if (!result.hit) return toast(cursor ? `No ${direction} matches.` : "No matches.");
	$("toast").hidden = true;
	reveal(result.hit, result.window);
}

export function initSearch() {
	const input = $("find-query"), form = $("find-chat"), regex = $("find-regex");
	function open() {
		form.hidden = false;
		$("chead").classList.add("finding");
		input.focus();
		input.select();
	}
	$("find-open").addEventListener("click", open);
	$("find-back").addEventListener("click", closeSearch);
	form.addEventListener("submit", (event) => { event.preventDefault(); find("older"); });
	$("find-newer").addEventListener("click", () => find("newer"));
	input.addEventListener("input", reset);
	regex.addEventListener("click", () => {
		reset();
		regex.setAttribute("aria-pressed", String(regex.getAttribute("aria-pressed") !== "true"));
	});
	document.addEventListener("keydown", (event) => {
		if (event.defaultPrevented || event.isComposing || document.querySelector("dialog[open], .lightbox") ||
			document.body.matches(".show-agents,.show-terminal,.show-board,.show-tasks") || !store.selected || !$("chat").offsetParent) return;
		if ((event.ctrlKey || event.metaKey) && !event.altKey && !event.shiftKey && event.key.toLowerCase() === "f") {
			event.preventDefault();
			open();
		} else if (!form.hidden && event.key === "Escape") {
			event.preventDefault();
			closeSearch();
		} else if (event.target === input && event.key === "Enter") {
			event.preventDefault();
			find(event.shiftKey ? "newer" : "older");
		}
	});
	on("beforeSelect", closeSearch);
	on("view", closeSearch);
}

// Search uses stored text, not rendered HTML. Locate the matching occurrence in
// text nodes, even inside formatted Markdown. Never interpolate a query into HTML.
export function paintSearch(feed) {
	const hit = store.searchHit;
	if (!hit) return;
	const m = store.messages.find((item) => item.id === hit.messageId);
	if (!m) return;
	const el = feed.querySelector(`[data-mid="${CSS.escape(m.id)}"]`);
	if (!el) return;
	const detail = hit.field !== "text";
	const source = detail ? m.tool?.detail ?? m.body : m.tool?.label ?? m.text;
	const target = detail ? feed.querySelector(`.tdetail pre[data-detail="${CSS.escape(m.id)}"]`) : el;
	if (!target || !source) return;
	const needle = source.slice(hit.start, hit.start + hit.length);
	// The same spelling may occur more than once in a single reply.
	let occurrence = 0;
	if (needle) for (let i = source.indexOf(needle); i >= 0 && i < hit.start; i = source.indexOf(needle, i + needle.length)) occurrence++;
	const roots = el.matches(".msg") ? el.querySelectorAll(".tagline, .body, figcaption") : [target];
	for (const root of roots) {
		const text = root.textContent;
		if (!needle) break;
		let at = text.indexOf(needle);
		while (at >= 0 && occurrence > 0) {
			occurrence--;
			at = text.indexOf(needle, at + needle.length);
		}
		if (at < 0) continue;
		const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
		const parts = [];
		for (let node = walker.nextNode(); node && at + needle.length > 0; node = walker.nextNode()) {
			if (at < node.length) parts.push([node, Math.max(0, at), Math.min(node.length, at + needle.length)]);
			at -= node.length;
		}
		let first;
		for (const [node, start, end] of parts) {
			for (let p = node.parentElement; p && p !== root; p = p.parentElement) if (p.tagName === "DETAILS") p.open = true;
			const mark = document.createElement("mark");
			mark.className = "find-hit";
			node.splitText(end);
			const match = node.splitText(start);
			match.replaceWith(mark);
			mark.append(match);
			first ??= mark;
		}
		if (first) return first;
	}
	// For matches in Markdown syntax or a link destination, outline the message.
	target.classList.add("find-target");
	return target;
}
