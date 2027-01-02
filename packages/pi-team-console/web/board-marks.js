// Which marks the board lists for a tab. The board is the viewer's to-do list: a flag or highlight addressed to
// other people stays in the chat (muted there) but never appears here. A mark counts as for you unless the hub
// said otherwise (`forYou: false`), so one with no addressees, or addressed to everyone, is on every board.

/** @param {Array<{kind: string, state: string, forYou?: boolean, owner?: string}>} marks
 *  @param {string} tab all | flags | highlights | mine | cleared
 *  @param {string | undefined} userId the viewer */
export function boardMarks(marks, tab, userId) {
	const mine = (m) => m.kind !== "bookmark" || !m.owner || !userId || m.owner === userId;
	const forMe = (m) => m.forYou !== false;
	const set = (kind) => marks.filter((m) => m.kind === kind && m.state === "set" && mine(m) && forMe(m));
	if (tab === "flags") return set("flag");
	if (tab === "highlights") return set("highlight");
	if (tab === "mine") return set("bookmark");
	if (tab === "cleared") return marks.filter((m) => m.state === "cleared" && mine(m) && forMe(m));
	return marks.filter((m) => m.state === "set" && mine(m) && forMe(m));
}

// Header shortcuts cover every chat, and deliberately exclude bookmarks, unlike the Board total.

/** Chats with open reviews (`flags`) or highlights for the viewer: the open one first, then the busiest.
 *  @param {string} tab flags | highlights
 *  @param {number | undefined} here the open chat's count from its own marks, once they are loaded */
export function alertChats(agents, tab, selected, here) {
	return agents
		.map((a) => ({ key: a.key, name: a.alias || a.name, count: a.key === selected && here !== undefined ? here : a[tab] }))
		.filter((chat) => chat.count > 0)
		.sort((a, b) => Number(b.key === selected) - Number(a.key === selected) || b.count - a.count || a.name.localeCompare(b.name));
}

export function boardAlert(chats, tab, selected) {
	const count = chats.reduce((sum, chat) => sum + chat.count, 0);
	if (!count) return null;
	const review = tab === "flags";
	const elsewhere = chats.some((chat) => chat.key !== selected);
	return {
		text: `${review ? "⚑" : "★"} ${count > 99 ? "99+" : count}`,
		label: `Show ${count} open ${review ? "review" : "highlight"}${count === 1 ? "" : "s"}${elsewhere ? ` in ${chats.length} chat${chats.length === 1 ? "" : "s"}` : ""}`,
		elsewhere,
	};
}
