import assert from "node:assert/strict";
import test from "node:test";

// @ts-expect-error Plain browser module.
import { initViewport } from "../web/viewport.js";

test("pinching a desktop page on a phone leaves layout and panning alone, even below 100%", (t) => {
	const vv = Object.assign(new EventTarget(), { width: 979.9, height: 1960, scale: 0.367, offsetTop: 0 });
	const props = new Map<string, string>();
	const root = { clientWidth: 980, style: { setProperty: props.set.bind(props), removeProperty: props.delete.bind(props) } };
	let resets = 0;
	const win = { visualViewport: vv, scrollY: 0, scrollTo: () => resets++ };
	Object.defineProperty(globalThis, "window", { configurable: true, value: win });
	Object.defineProperty(globalThis, "document", { configurable: true, value: { documentElement: root } });
	t.after(() => {
		Reflect.deleteProperty(globalThis, "window");
		Reflect.deleteProperty(globalThis, "document");
	});
	const resize = (width: number, height: number, scale: number) => {
		Object.assign(vv, { width, height, scale });
		vv.dispatchEvent(new Event("resize"));
	};
	initViewport();
	assert.equal(props.get("--app-h"), "1960px");
	resize(514, 1029, 0.7);
	assert.equal(props.has("--app-h"), false);
	vv.offsetTop = 60;
	vv.dispatchEvent(new Event("scroll"));
	assert.equal(resets, 0);
	resize(980, 1140, 0.367); // back to fit width, keyboard showing
	assert.equal(props.get("--app-h"), "1140px");
	assert.equal(resets, 1);
	vv.offsetTop = 0;
	root.clientWidth = 360; // regular phone layout
	resize(360, 720, 1);
	assert.equal(props.get("--app-h"), "720px");
	resize(360, 420, 1);
	assert.equal(props.get("--app-h"), "420px");
	resize(180, 210, 2);
	assert.equal(props.has("--app-h"), false);
});
