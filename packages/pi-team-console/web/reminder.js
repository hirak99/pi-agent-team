// How a task's recurring reminder reads. Blocked tasks are not reminded, unless a blocker was cancelled.
const time = new Intl.DateTimeFormat(undefined, { timeStyle: "short" });
const dateTime = new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "short" });

/** For list rows; empty when there is no reminder. */
export function reminderShort(timer, blocked) {
	return timer ? `⏰ ${blocked ? "paused" : timer}` : "";
}

/** For a task's details; empty when the reminder is not reported. */
export function reminderLong(timer, next, blocked, now = Date.now()) {
	if (timer === null) return "No reminder";
	if (!timer) return "";
	const at = Date.parse(next ?? "");
	let when = "";
	if (blocked) when = "paused while blocked";
	else if (at <= now) when = "due, waiting for the agent";
	else if (at > now) when = `next at ${(new Date(at).toDateString() === new Date(now).toDateString() ? time : dateTime).format(at)}`;
	return `Every ${timer}${when ? ` · ${when}` : ""}`;
}
