// The countdown on an open question (no DOM, so it is unit tested).

/** `left`: milliseconds until the question closes by itself. */
export function countdown(left, denies) {
	const what = denies ? "auto-deny" : "closes";
	const seconds = Math.ceil(left / 1000);
	if (seconds <= 0) return { text: `${what} now`, soon: true };
	if (seconds <= 60) return { text: `${what} in ${seconds} s`, soon: true };
	const minutes = Math.ceil(seconds / 60);
	const hours = Math.floor(minutes / 60);
	return { text: `${what} in ${[hours ? `${hours} h` : "", minutes % 60 ? `${minutes % 60} min` : ""].filter(Boolean).join(" ")}`, soon: false };
}
