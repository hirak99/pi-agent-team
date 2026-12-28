// One tab's unsent images. Preview data URLs live in memory, not browser storage.
import { selectedAgent, send, store, toast } from "./store.js";

const $ = (id) => document.getElementById(id);
const drafts = new Map();
const LIMIT = 4;
const CHUNK = 192 * 1024; // src/prompt-images.ts; fits the existing 256 KiB socket limit
const MAX_BYTES = 1024 * 1024;

export function imageError(agent) {
	if (!agent?.connected) return "Connect to the agent before attaching images.";
	if (agent.imageInput === false) return "Choose a model that accepts images.";
	if (!agent.imageInput) return "Send /reload to this agent before attaching images.";
}

// Re-encode locally: flatten animation, apply orientation, omit GPS/EXIF,
// preserve crisp screenshots as PNG when they fit, shrink photos as needed.
async function prepare(file) {
	if (file.size > 24 * 1024 * 1024) throw Error("Choose an image under 24 MiB.");
	if (!/^image\/(?:png|jpeg|webp|gif|heic|heif)$/i.test(file.type)) throw Error("Choose a PNG, JPEG, WebP or GIF image.");
	const bitmap = await window.createImageBitmap?.(file).catch(() => null);
	if (!bitmap) throw Error("The browser couldn't open this image. Try PNG or JPEG.");
	try {
		const canvas = document.createElement("canvas");
		const ctx = canvas.getContext("2d");
		let scale = Math.min(1, 2048 / Math.max(bitmap.width, bitmap.height));
		for (let i = 0; i < 5; i++, scale *= 0.75) {
			canvas.width = Math.max(1, Math.round(bitmap.width * scale));
			canvas.height = Math.max(1, Math.round(bitmap.height * scale));
			if (!i && file.type !== "image/jpeg") {
				ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
				const png = await encode(canvas, "image/png");
				if (png) return png;
			}
			ctx.fillStyle = "white";
			ctx.fillRect(0, 0, canvas.width, canvas.height);
			ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
			const jpg = await encode(canvas, "image/jpeg");
			if (jpg) return jpg;
		}
		throw Error("Couldn't shrink this image enough. Try a smaller one.");
	} finally { bitmap.close(); }
}

async function encode(canvas, type) {
	const blob = await new Promise((resolve) => canvas.toBlob(resolve, type, 0.9));
	if (!blob || blob.size > MAX_BYTES) return;
	return new Promise((resolve, reject) => {
		const reader = new FileReader();
		reader.onload = () => resolve(reader.result);
		reader.onerror = () => reject(Error("Couldn't prepare the image."));
		reader.readAsDataURL(blob);
	});
}

export function clearImages(key) {
	if (key === undefined) drafts.clear();
	else drafts.delete(key);
	if (key === undefined || key === store.selected) {
		$("attachments").draft = null;
		$("attachments").replaceChildren();
		$("attachments").hidden = true;
	}
}

export function imageDraft(key) { return drafts.get(key); }

export function retainImages(allowed) {
	for (const key of drafts.keys()) if (!allowed.has(key)) clearImages(key);
}

export function renderImages(agent, locked) {
	const button = $("attach");
	const row = $("attachments");
	const draft = drafts.get(agent?.key);
	button.hidden = !agent || agent.access !== "chat";
	button.title = imageError(agent) || "Attach images";
	button.disabled = locked || !!draft?.loading;
	row.hidden = !draft || button.hidden;
	if (row.hidden) {
		row.draft = null;
		return row.replaceChildren();
	}
	if (row.draft === draft && row.locked === locked && row.childElementCount) return;
	row.draft = draft;
	row.locked = locked;
	row.replaceChildren();
	for (const [i, src] of draft.images.entries()) {
		const item = document.createElement("div");
		const img = document.createElement("img");
		img.src = src;
		img.alt = `Attached image ${i + 1}`;
		item.append(img);
		if (!locked && !draft.loading) {
			const remove = document.createElement("button");
			remove.textContent = "×";
			remove.setAttribute("aria-label", `Remove image ${i + 1}`);
			remove.onclick = () => {
				const images = draft.images.filter((_, n) => n !== i);
				if (images.length) drafts.set(agent.key, { images });
				else clearImages(agent.key);
				renderImages(agent, false);
			};
			item.append(remove);
		}
		row.append(item);
	}
	if (draft.loading) row.append("Preparing images…");
}

export function initImages(redraw) {
	const chat = $("chat");
	const picker = $("image-picker");
	let picking;
	function enabled() {
		const agent = selectedAgent();
		if (!agent || agent.access !== "chat" || $("attach").disabled) return false;
		const error = imageError(agent);
		if (error) toast(error);
		return !error;
	}
	async function add(files) {
		if (!files.length || !enabled()) return;
		const key = store.selected;
		const previous = drafts.get(key);
		const images = [...(previous?.images ?? [])];
		if (images.length + files.length > LIMIT) return toast(`Attach up to ${LIMIT} images per message.`);
		const work = { images: previous?.images ?? [], loading: true };
		drafts.set(key, work);
		redraw();
		try {
			for (const file of files) {
				images.push(await prepare(file));
				if (drafts.get(key) !== work) return;
			}
			drafts.set(key, { images });
		} catch (error) {
			if (drafts.get(key) !== work) return;
			if (previous) drafts.set(key, previous);
			else drafts.delete(key);
			if (key === store.selected) toast(error.message);
		} finally { redraw(); }
	}
	$("attach").onclick = () => {
		if (!enabled()) return;
		picking = selectedAgent().key;
		picker.click();
	};
	picker.onchange = () => {
		if (picking === store.selected) void add([...picker.files]);
		picker.value = "";
	};
	$("input").addEventListener("paste", (event) => {
		const files = [...(event.clipboardData?.files ?? [])];
		if (!files.length) return;
		event.preventDefault();
		void add(files);
	});
	for (const name of ["dragover", "drop"]) chat.addEventListener(name, (event) => {
		if (!event.dataTransfer?.types.includes("Files")) return;
		event.preventDefault();
		if (name === "drop") void add([...event.dataTransfer.files]);
	});
}

// An ordered burst on this socket. Never send parts on a status check.
export function sendImages(message, images) {
	for (const [index, url] of images.entries()) {
		const data = url.slice(url.indexOf(",") + 1);
		for (let offset = 0; offset < data.length; offset += CHUNK) {
			if (!send({ type: "imagePart", agentKey: message.agentKey, requestId: message.requestId, index, offset, data: data.slice(offset, offset + CHUNK) })) return false;
		}
	}
	return send({ ...message, type: "sendImages", imageCount: images.length });
}
