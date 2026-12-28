import { sniffImage } from "./image.ts";
import type { ImagePart } from "./protocol.ts";

// Match web/attachments.js. Keep both existing WebSocket frame limits, even
// for four photos. Only the final send/prompt can commit a batch.
const CHUNK = 192 * 1024;
const MAX_IMAGES = 4;
const MAX_BYTES = 1024 * 1024;
const MAX_EDGE = 2048;
export type PromptImage = { type: "image"; mimeType: string; data: string };

// Accept the static PNG and JPEG output of the browser canvas, not
// arbitrary formats or caller-supplied MIME types. Bound dimensions before Pi
// decodes a compressed image. This is a header check, not a full decoder.
function mediaType(bytes: Buffer): string | undefined {
	const type = sniffImage(bytes);
	const edge = (n: number) => n > 0 && n <= MAX_EDGE;
	if (type === "image/png" && bytes.length >= 45 && bytes.toString("latin1", 12, 16) === "IHDR" &&
		edge(bytes.readUInt32BE(16)) && edge(bytes.readUInt32BE(20)) && bytes.toString("latin1", bytes.length - 8, bytes.length - 4) === "IEND") return type;
	if (type !== "image/jpeg" || bytes.readUInt16BE(bytes.length - 2) !== 0xffd9) return;
	for (let i = 2; i + 9 < bytes.length && bytes[i] === 0xff;) {
		const marker = bytes[i + 1];
		const size = bytes.readUInt16BE(i + 2);
		if (size < 2 || i + 2 + size > bytes.length || marker === 0xda) return;
		if (marker === 0xc0 || marker === 0xc2) {
			if (size >= 8 && edge(bytes.readUInt16BE(i + 5)) && edge(bytes.readUInt16BE(i + 7))) return type;
			return;
		}
		i += size + 2;
	}
}

/** One per socket. Incomplete or stale uploads never become file identifiers. */
export class ImageTransfer {
	private batch: { key: string; id: string; images: string[]; parts: number; until: number } | undefined;

	private expiry?: ReturnType<typeof setTimeout>;

	get agentKey(): string | undefined { return this.batch?.key; }

	clear(): void {
		clearTimeout(this.expiry);
		this.batch = undefined;
	}

	append(part: ImagePart): void {
		const { agentKey: key, requestId: id, index, offset, data } = part;
		if (index === 0 && offset === 0) {
			this.clear();
			this.batch = { key, id, images: [], parts: 0, until: Date.now() + 90_000 };
			this.expiry = setTimeout(() => this.clear(), 90_000).unref();
		}
		const batch = this.batch;
		if (!batch || batch.key !== key || batch.id !== id || batch.until < Date.now() || ++batch.parts > 32 ||
			!Number.isInteger(index) || index < 0 || index >= MAX_IMAGES || index > batch.images.length || index < batch.images.length - 1 ||
			typeof data !== "string" || !data.length || data.length > CHUNK || !/^[A-Za-z0-9+/=]+$/.test(data) ||
			offset !== (batch.images[index]?.length ?? 0) || offset + data.length > Math.ceil(MAX_BYTES / 3) * 4) {
			this.clear();
			return;
		}
		batch.images[index] = (batch.images[index] ?? "") + data;
	}

	take(key: string, id: string, count: number): PromptImage[] | undefined {
		const batch = this.batch;
		this.clear();
		if (!batch || batch.key !== key || batch.id !== id || batch.until < Date.now() || batch.images.length !== count || !count) return;
		const images: PromptImage[] = [];
		for (const data of batch.images) {
			const bytes = Buffer.from(data, "base64");
			const mimeType = mediaType(bytes);
			if (!mimeType || bytes.length > MAX_BYTES || bytes.toString("base64") !== data) return;
			images.push({ type: "image", mimeType, data });
		}
		return images;
	}
}

export function* imageParts(agentKey: string, requestId: string, images: PromptImage[]): Generator<ImagePart> {
	for (const [index, image] of images.entries()) {
		for (let offset = 0; offset < image.data.length; offset += CHUNK) {
			yield { type: "imagePart", agentKey, requestId, index, offset, data: image.data.slice(offset, offset + CHUNK) };
		}
	}
}
