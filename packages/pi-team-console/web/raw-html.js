// Raw HTML in a message is shown as typed: "a<b and b>c" is text, not a <b> tag (no DOM).
const FORMATTING = /&lt;(\/?(?:br|details|summary))\s*\/?&gt;/gi;
const ENTITIES = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };

/** For marked's `html` tokens. Only a few formatting tags, written without attributes, still work. */
export function rawHtml({ text, block }) {
	const escaped = String(text).replace(/[&<>"']/g, (c) => ENTITIES[c]).replace(FORMATTING, "<$1>");
	// A block keeps its lines unless it is made of allowed tags, which lay themselves out.
	if (!block || !escaped.includes("&lt;")) return escaped;
	return `<p>${escaped.trim().replace(/\n/g, "<br>")}</p>`;
}
