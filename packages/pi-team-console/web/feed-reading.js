const FOLD_OVER = 320; // Taller bubbles fold to 190px (see .body.collapsed in styles.css).

// Measure the natural wrap before placing later chips below the panel. Keep the panel
// mounted: moving it in the DOM resets the scroll position of its arguments and output.
export function placeToolPanel(feed) {
	const chip = feed.querySelector(".tool.open");
	if (!chip) return;
	chip.parentElement.querySelector(".row-end")?.classList.remove("row-end");
	const top = chip.offsetTop;
	let end = chip;
	while (end.nextElementSibling?.offsetTop === top) end = end.nextElementSibling;
	if (end.nextElementSibling?.classList.contains("tool")) end.classList.add("row-end");
}

// A redraw replaces every element in the feed. Only carry reading state across for the same message.
export function captureReading(feed) {
	const panel = feed.querySelector(".tdetail pre");
	const latest = feed.querySelector(".body[data-latest]");
	const bounds = feed.getBoundingClientRect();
	const rect = panel?.getBoundingClientRect();
	const output = panel?.parentElement?.querySelector(".tool-output");
	const outRect = output?.getBoundingClientRect();
	return {
		// The latest answer had no Show more button. Once superseded, treat it like one the reader opened.
		// Include answers above the viewport: folding them would shift the text being read below them.
		latest: latest && latest.getBoundingClientRect().top < bounds.bottom ? latest.dataset.latest : undefined,
		panel: panel && {
			id: panel.dataset.detail,
			top: panel.scrollTop,
			left: panel.scrollLeft,
			output: output && { top: output.scrollTop, left: output.scrollLeft,
				offset: outRect.bottom > bounds.top && outRect.top < bounds.bottom ? outRect.top - bounds.top : undefined },
			offset: rect.bottom > bounds.top && rect.top < bounds.bottom ? rect.top - bounds.top : undefined,
		},
	};
}

/** Restore the inner scroll position. A new row of chips can also move the whole panel down. */
export function restorePanel(feed, saved) {
	if (!saved) return;
	const panel = feed.querySelector(".tdetail pre");
	if (!panel || panel.dataset.detail !== saved.id) return;
	panel.scrollTop = saved.top;
	panel.scrollLeft = saved.left;
	const output = saved.output && panel.parentElement.querySelector(".tool-output");
	if (output) {
		output.scrollTop = saved.output.top;
		output.scrollLeft = saved.output.left;
		if (saved.output.offset !== undefined && (saved.output.top || saved.output.left)) {
			return feed.scrollTop + output.getBoundingClientRect().top - feed.getBoundingClientRect().top - saved.output.offset;
		}
	}
	if (saved.offset !== undefined && (saved.top || saved.left)) {
		return feed.scrollTop + panel.getBoundingClientRect().top - feed.getBoundingClientRect().top - saved.offset;
	}
}

/** Collapse tall bubbles; safe to call repeatedly (e.g. after images or fonts load). */
export function foldMessages(feed, expanded, previousLatest) {
	for (const body of feed.querySelectorAll(".body[data-fold]")) {
		const more = body.nextElementSibling;
		if (!more || !more.classList.contains("more")) continue;
		body.classList.remove("collapsed");
		if (body.scrollHeight <= FOLD_OVER) {
			more.hidden = true;
			continue;
		}
		const id = body.dataset.id;
		if (id === previousLatest) expanded.add(id);
		const open = expanded.has(id);
		body.classList.toggle("collapsed", !open);
		more.hidden = false;
		more.textContent = open ? "Show less ▴" : "Show more ▾";
	}
}
