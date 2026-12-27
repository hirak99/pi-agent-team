// Keeps the layout inside the visible area when a phone's on-screen keyboard opens.
// `100dvh` follows the browser's address bar but not the keyboard, which is drawn over the
// page, so the composer at the bottom ends up behind it. The visual viewport is what is
// actually visible, so the app height follows that.

export function initViewport() {
	const vv = window.visualViewport;
	if (!vv) return;
	const root = document.documentElement;
	const apply = () => {
		// Desktop site on a phone can start far below 100% scale. Pinching narrows the visible
		// width relative to the page; the keyboard only shortens it. Allow 1px for rounding.
		if (vv.width + 1 < root.clientWidth) return void root.style.removeProperty("--app-h");
		root.style.setProperty("--app-h", `${Math.round(vv.height)}px`);
		// The browser may have panned the page up to show the focused field; undo it so the header stays put.
		if (window.scrollY !== 0 || vv.offsetTop !== 0) window.scrollTo(0, 0);
	};
	vv.addEventListener("resize", apply);
	vv.addEventListener("scroll", apply);
	apply();
}
