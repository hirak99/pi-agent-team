// Turns `tmux capture-pane -e` output into styled runs (no DOM). Only SGR is interpreted; other sequences are dropped.
const BASE = ["#1d1f21", "#cc6666", "#b5bd68", "#f0c674", "#81a2be", "#b294bb", "#8abeb7", "#c5c8c6",
	"#666666", "#d54e53", "#b9ca4a", "#e7c547", "#7aa6da", "#c397d8", "#70c0b1", "#eaeaea"];
const FLAGS = { 1: "bold", 2: "dim", 3: "italic", 4: "underline", 7: "inverse", 9: "strike" };
const RESETS = { 22: ["bold", "dim"], 23: ["italic"], 24: ["underline"], 27: ["inverse"], 29: ["strike"] };
const SEQUENCE = /\x1b\[([0-?]*)[ -/]*([@-~])|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)|\x1b[ -/]*[0-~]|[\x0e\x0f]/g;
const hex = (...rgb) => "#" + rgb.map((v) => Math.min(255, v | 0).toString(16).padStart(2, "0")).join("");

function color256(n) {
	if (n < 16) return BASE[n];
	if (n > 231) return hex(...Array(3).fill(8 + (n - 232) * 10));
	const level = (v) => (v ? 55 + v * 40 : 0), i = n - 16;
	return hex(level(Math.floor(i / 36)), level(Math.floor(i / 6) % 6), level(i % 6));
}

function apply(style, codes) {
	for (let i = 0; i < codes.length; i++) {
		const code = codes[i];
		if (code === 0) for (const key of Object.keys(style)) delete style[key];
		else if (FLAGS[code]) style[FLAGS[code]] = true;
		else if (RESETS[code]) for (const key of RESETS[code]) delete style[key];
		else if (code >= 30 && code <= 37) style.fg = BASE[code - 30];
		else if (code >= 90 && code <= 97) style.fg = BASE[code - 82];
		else if (code >= 40 && code <= 47) style.bg = BASE[code - 40];
		else if (code >= 100 && code <= 107) style.bg = BASE[code - 92];
		else if (code === 39) delete style.fg;
		else if (code === 49) delete style.bg;
		else if (code === 38 || code === 48) {
			const key = code === 38 ? "fg" : "bg";
			if (codes[i + 1] === 5) { style[key] = color256(codes[i + 2] & 255); i += 2; }
			else if (codes[i + 1] === 2) { style[key] = hex(codes[i + 2], codes[i + 3], codes[i + 4]); i += 4; }
		}
	}
}

export function ansiRuns(text) {
	const runs = [], style = {};
	let from = 0;
	const push = (end) => { if (end > from) runs.push({ text: text.slice(from, end), style: { ...style } }); };
	for (const match of text.matchAll(SEQUENCE)) {
		push(match.index);
		if (match[2] === "m") apply(style, (match[1] || "0").split(/[;:]/).map(Number));
		from = match.index + match[0].length;
	}
	push(text.length);
	return runs;
}

/** Inline style for one run; the defaults are the terminal box's own colors. */
export function runCss(style) {
	let { fg, bg } = style;
	if (style.inverse) [fg, bg] = [bg ?? "var(--code)", fg ?? "var(--text)"];
	const css = {};
	// Mix rather than use opacity, which would fade the background as well.
	if (style.dim) fg = `color-mix(in srgb, ${fg ?? "var(--text)"} 60%, transparent)`;
	if (fg) css.color = fg;
	if (bg) css.background = bg;
	if (style.bold) css.fontWeight = "bold";
	if (style.italic) css.fontStyle = "italic";
	const lines = [style.underline && "underline", style.strike && "line-through"].filter(Boolean).join(" ");
	if (lines) css.textDecoration = lines;
	return css;
}
