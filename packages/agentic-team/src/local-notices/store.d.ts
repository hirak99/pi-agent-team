export interface Notice {
	source: string;
	text: string;
	/** When the program sent it, in ms. */
	at: number;
}

export interface NoticeDelivery {
	id: string;
	/** Oldest first. */
	notices: Notice[];
	/** Sources to warn about now, with how many recent deliveries they were in. */
	noisy: { source: string; times: number }[];
	/** Set when this delivery uses up the daily limit: when the next one can happen. */
	limitedUntil?: number;
}

export const LIMITS: {
	gapMs: number; perSource: number; perAgent: number; perDay: number; warnAfter: number; warnWindowMs: number;
	textLength: number; muteMs: number; maxMuteMs: number;
};

export class NoticeRefused extends Error {
	reason: "full" | "muted";
}

export function noticesPath(root: string): string;
export function utcMinute(ms: number): string;
export function isSource(value: string): boolean;
export function cleanText(text: string): string;

export class NoticeStore {
	static open(root: string): NoticeStore;
	static open(root: string, options: { existing: true }): NoticeStore | undefined;
	close(): void;
	add(agent: string, source: string, text: string, now?: number): void;
	mute(agent: string, source: string, until: number): void;
	unmute(agent: string, source?: string): void;
	mutes(agent: string, now?: number): { source: string; until: number }[];
	hasWaiting(agent: string): boolean;
	claim(agent: string, now?: number): NoticeDelivery | undefined;
	unfinished(agent: string): string[];
	finish(delivery: string): void;
	release(delivery: string, now?: number): void;
}
