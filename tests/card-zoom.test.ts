/**
 * Zoom into a card's picture in the review (Learnbox 2.0, 2026-11): the view helpers, the field's markup in the rendered faces and the
 * fixed script itself — run here against a linkedom page whose layout numbers are set by hand (linkedom has no layout).
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { parseHTML } from "linkedom";
import { cleanZoomView, hasZoomField, ZOOM_CSS, ZOOM_MAX, ZOOM_SCRIPT, zoomField, zoomViewAttr } from "../src/core/card-zoom.ts";
import type { StudyCard } from "../src/core/contracts/study.ts";
import { CARD_CSS, cardDocument, renderFace } from "../src/core/study-render.ts";

const resolve = (name: string): string | null => `data:x/${encodeURIComponent(name)}`;

const make = (over: Partial<StudyCard>): StudyCard => ({
	id: "c1",
	courseId: "k1",
	kind: "basic",
	fields: {},
	tags: [],
	core: false,
	origin: { kind: "manual" },
	createdAt: "2026-10-01T00:00:00.000Z",
	...over,
});

describe("zoom view helpers", () => {
	it("cleanZoomView accepts a view from zoom 1 to the maximum and nothing else", () => {
		assert.deepEqual(cleanZoomView({ z: 2, fx: -0.3, fy: -0.1 }), { z: 2, fx: -0.3, fy: -0.1 });
		assert.deepEqual(cleanZoomView({ z: 1, fx: 0, fy: 0 }), { z: 1, fx: 0, fy: 0 });
		assert.deepEqual(cleanZoomView({ z: ZOOM_MAX, fx: 0, fy: 0, extra: "ignored" }), { z: ZOOM_MAX, fx: 0, fy: 0 });
		for (const bad of [null, undefined, 3, "x", [], {}, { z: 2 }, { z: "2", fx: 0, fy: 0 }, { z: 0.5, fx: 0, fy: 0 }, { z: ZOOM_MAX + 0.1, fx: 0, fy: 0 }]) {
			assert.equal(cleanZoomView(bad), null, JSON.stringify(bad));
		}
		assert.equal(cleanZoomView({ z: 2, fx: Number.NaN, fy: 0 }), null);
		assert.equal(cleanZoomView({ z: 2, fx: 0, fy: Number.POSITIVE_INFINITY }), null);
		assert.equal(cleanZoomView({ z: 2, fx: 99, fy: 0 }), null, "an offset far outside the field is not a view");
	});

	it("zoomViewAttr rounds to four decimals", () => {
		assert.equal(zoomViewAttr({ z: 2, fx: -0.123456, fy: 0 }), "2,-0.1235,0");
		assert.equal(zoomViewAttr({ z: 1.33333333, fx: 0.00004, fy: -0.5 }), "1.3333,0,-0.5");
	});

	it("hasZoomField finds the field and nothing that merely mentions it", () => {
		assert.equal(hasZoomField(zoomField('<img src="x">')), true);
		assert.equal(hasZoomField('<div class="lh-zoom bcsv-img">'), true);
		assert.equal(hasZoomField('<div class="lh-zoom-box">'), false);
		assert.equal(hasZoomField("<p>lh-zoom</p>"), false);
		assert.equal(hasZoomField('<img src="x">'), false);
	});
});

describe("zoom field in the rendered faces", () => {
	const BILD = make({
		kind: "cloze",
		variant: 0,
		fields: {
			Text:
				'<img src="arm_covered.png" data-clean="arm_clean.png">' +
				'<span class="legend-mark" data-n="1" data-box="0.1,0.2,0.3,0.4" data-shape="box"></span>' +
				'<span class="legend-cover" data-n="1" data-box="0.1,0.2,0.3,0.4"></span>' +
				'<span class="legend-cover" data-box="0.8,0.1,0.9,0.2"></span><br>' +
				'<div>1: {{c1::<span class="legend-gap" data-n="1">A</span>}}</div>',
			LegendCloze: "1",
		},
	});
	const OCC = make({ kind: "occlusion", fields: { Header: "Plexus", QuestionImage: '<img src="q.png">', AnswerImage: '<img src="a.png">', Answer: "Fasciculus" } });

	for (const face of ["front", "back"] as const) {
		it(`Bildcloze ${face}: the covers and the frame are children of the box that is zoomed, with the picture`, () => {
			const { document } = parseHTML(`<body>${renderFace(BILD, face, resolve).html}</body>`);
			const box = document.querySelector(".lh-zoom.bcsv-img > .lh-zoom-box.bcsv-imgwrap");
			assert.ok(box, "field > box");
			const kids = [...box.children] as Element[];
			assert.equal(kids.filter((k) => k.tagName === "IMG").length, 1);
			assert.equal(kids.filter((k) => k.classList.contains("legend-mark")).length, 1);
			assert.equal(kids.filter((k) => k.classList.contains("legend-cover")).length, face === "front" ? 2 : 1);
			assert.equal(document.querySelector(".bcsv-text .lh-zoom"), null, "the text is not zoomed");
		});
	}

	it("occlusion: the picture of either side sits in a field, the header and the answer stay outside", () => {
		for (const [face, src] of [["front", "q.png"], ["back", "a.png"]] as const) {
			const { document } = parseHTML(`<body>${renderFace(OCC, face, resolve).html}</body>`);
			const img = document.querySelector(".lh-zoom > .lh-zoom-box > img");
			assert.ok(img, face);
			assert.equal(img.getAttribute("src"), `data:x/${src}`);
			assert.equal(document.querySelectorAll(".lh-zoom").length, 1);
			assert.equal(document.querySelector(".header .lh-zoom"), null);
			assert.equal(document.querySelector(".answer .lh-zoom"), null);
		}
	});

	it("occlusion without a picture (text in the field) gets no field", () => {
		const text = make({ kind: "occlusion", fields: { Header: "h", QuestionImage: "no picture here", AnswerImage: "", Answer: "a" } });
		assert.equal(hasZoomField(renderFace(text, "front", resolve).html), false);
		assert.equal(hasZoomField(renderFace(text, "back", resolve).html), false);
	});

	it("cards without a picture (basic, cloze, mcq) have no field", () => {
		const basic = make({ fields: { Front: "q", Back: "a" } });
		const cloze = make({ kind: "cloze", fields: { Text: "A {{c1::b}}" } });
		const mcq = make({ kind: "mcq", fields: { Question: "q", OptionA: "a", OptionB: "b", Correct: "A" } });
		for (const c of [basic, cloze, mcq]) for (const face of ["front", "back"] as const) assert.equal(hasZoomField(renderFace(c, face, resolve).html), false, `${c.kind} ${face}`);
	});

	it("the grey fields and the frame keep their line width while zoomed", () => {
		assert.match(CARD_CSS, /\.legend-cover \{[^}]*border:calc\(1px \/ var\(--lh-z, 1\)\) solid/);
		assert.match(CARD_CSS, /\.legend-mark \{[^}]*border:calc\(3px \/ var\(--lh-z, 1\)\) solid/);
		assert.ok(CARD_CSS.includes(ZOOM_CSS), "the zoom rules are part of the card CSS");
	});

	it("until the script has restored a view, a restored picture box stays hidden (no jump)", () => {
		assert.match(ZOOM_CSS, /html\[data-lh-view\] \.lh-zoom-box \{ visibility:hidden; \}/);
		assert.match(ZOOM_CSS, /html\[data-lh-view\]\.lh-ready \.lh-zoom-box \{ visibility:visible; \}/);
	});
});

describe("cardDocument with a zoom field", () => {
	const body = zoomField('<img src="data:x/q.png">');

	it("runs the zoom script only when asked and only when the face has a field", () => {
		const doc = cardDocument(body, { dark: false, zoom: { nonce: "zz11" } });
		assert.match(doc, /script-src 'nonce-zz11'/);
		assert.equal(/script-src [^;"]*/.exec(doc)?.[0], "script-src 'nonce-zz11'");
		assert.equal((doc.match(/<script/g) ?? []).length, 1);
		assert.match(doc, /<script nonce="zz11">\(function\(\)\{var field=document\.querySelector\("\.lh-zoom"\)/);
		assert.doesNotMatch(doc, /<html[^>]*data-lh-view/);

		assert.doesNotMatch(cardDocument(body, { dark: false }), /script-src|<script/, "no zoom option, no script");
		assert.doesNotMatch(cardDocument("<p>no picture</p>", { dark: false, zoom: { nonce: "zz11" } }), /script-src|<script/, "no field, no script");
	});

	it("restores a view through the html attribute", () => {
		const doc = cardDocument(body, { dark: true, zoom: { nonce: "n", view: { z: 2.5, fx: -0.25, fy: -0.1 } } });
		assert.match(doc, /<html class="dark" data-lh-view="2\.5,-0\.25,-0\.1">/);
	});

	it("an MCQ script and the zoom script can both be allowed, each by its own nonce", () => {
		const doc = cardDocument(body, { dark: false, mcqNonce: "m1", zoom: { nonce: "z1" } });
		assert.equal(/script-src [^;"]*/.exec(doc)?.[0], "script-src 'nonce-m1' 'nonce-z1'");
		assert.equal((doc.match(/<script/g) ?? []).length, 2);
	});

	it("the script reaches nothing outside the page except parent.postMessage", () => {
		for (const banned of ["fetch(", "XMLHttpRequest", "eval(", "localStorage", "document.cookie", "window.open", "innerHTML", "WebSocket", "import("]) {
			assert.equal(ZOOM_SCRIPT.includes(banned), false, banned);
		}
		assert.equal((ZOOM_SCRIPT.match(/postMessage/g) ?? []).length, 1);
		assert.match(ZOOM_SCRIPT, /parent\.postMessage\(\{lhZoom:/);
	});
});

// ---------------------------------------------------------------------------------------------------------------------------------------
// the script itself
// ---------------------------------------------------------------------------------------------------------------------------------------

interface Layout {
	/** the field (its padding box) */
	field: { w: number; h: number };
	/** the box at zoom 1, in the field's coordinates */
	box: { left: number; top: number; w: number; h: number };
}

type Listener = (e: Record<string, unknown>) => void;

/** Runs the real script against a linkedom page; layout numbers are plain properties set here. */
function mount(layout: Layout, opts: { attr?: string; loaded?: boolean } = {}) {
	const { document } = parseHTML('<html><body><div class="lh-zoom"><div class="lh-zoom-box"><img src="x"></div></div></body></html>');
	if (opts.attr !== undefined) document.documentElement.setAttribute("data-lh-view", opts.attr);
	const field = document.querySelector(".lh-zoom") as unknown as HTMLElement;
	const box = document.querySelector(".lh-zoom-box") as unknown as HTMLElement;
	const props = (el: unknown, values: Record<string, unknown>) => {
		for (const [k, v] of Object.entries(values)) Object.defineProperty(el, k, { value: v, configurable: true, writable: true });
	};
	const fakeStyle = () => ({
		transform: "",
		vars: {} as Record<string, string>,
		setProperty(name: string, value: string) {
			this.vars[name] = value;
		},
	});
	// the layout numbers are read live, so a test can change them (a resize)
	const live = (el: unknown, getters: Record<string, () => number>) => {
		for (const [k, get] of Object.entries(getters)) Object.defineProperty(el, k, { get, configurable: true });
	};
	live(field, { clientWidth: () => layout.field.w, clientHeight: () => layout.field.h, clientLeft: () => 0, clientTop: () => 0 });
	props(field, { getBoundingClientRect: () => ({ left: 0, top: 0, width: layout.field.w, height: layout.field.h }), style: fakeStyle() });
	live(box, { offsetLeft: () => layout.box.left, offsetTop: () => layout.box.top, offsetWidth: () => layout.box.w, offsetHeight: () => layout.box.h });
	props(box, { style: fakeStyle() });
	props(document, { readyState: opts.loaded === false ? "loading" : "complete" });

	const winListeners = new Map<string, Listener[]>();
	const frames: Array<() => void> = [];
	const posts: Array<{ lhZoom: { z: number; fx: number; fy: number } }> = [];
	const win = {
		requestAnimationFrame: (f: () => void) => void frames.push(f),
		addEventListener: (type: string, fn: Listener) => void winListeners.set(type, [...(winListeners.get(type) ?? []), fn]),
	};
	const parent = { postMessage: (m: { lhZoom: { z: number; fx: number; fy: number } }, target: string) => (assert.equal(target, "*"), void posts.push(m)) };
	new Function("document", "window", "parent", ZOOM_SCRIPT)(document, win, parent);

	const fire = (type: string, props: Record<string, unknown> = {}) => {
		const e = new (document.defaultView as unknown as { Event: typeof Event }).Event(type, { bubbles: true, cancelable: true }) as Event & Record<string, unknown>;
		Object.assign(e, props);
		(field as unknown as EventTarget).dispatchEvent(e);
		return e;
	};
	const style = (el: HTMLElement) => (el as unknown as { style: { transform: string; vars: Record<string, string> } }).style;
	return {
		document,
		field,
		box,
		posts,
		layout,
		/** run the queued animation frames (the script reports once per frame) */
		flush: () => {
			while (frames.length) frames.shift()!();
		},
		load: () => (winListeners.get("load") ?? []).forEach((f) => f({})),
		resize: () => (winListeners.get("resize") ?? []).forEach((f) => f({})),
		wheel: (deltaY: number, x: number, y: number, extra: Record<string, unknown> = {}) => fire("wheel", { deltaY, deltaMode: 0, clientX: x, clientY: y, ctrlKey: false, ...extra }),
		down: (x: number, y: number, extra: Record<string, unknown> = {}) => fire("pointerdown", { button: 0, clientX: x, clientY: y, pointerId: 1, ...extra }),
		move: (x: number, y: number) => fire("pointermove", { clientX: x, clientY: y, pointerId: 1 }),
		up: () => fire("pointerup", { pointerId: 1 }),
		dbl: () => fire("dblclick"),
		button: (label: string) => [...field.querySelectorAll(".lh-zoom-ui button")].find((b) => b.getAttribute("aria-label") === label) as unknown as HTMLButtonElement,
		transform: () => style(box).transform,
		zVar: () => style(field).vars["--lh-z"],
		ready: () => document.documentElement.classList.contains("lh-ready"),
	};
}

/** The picture fills a 400 × 300 field exactly. */
const FILL: Layout = { field: { w: 400, h: 300 }, box: { left: 0, top: 0, w: 400, h: 300 } };
/** A 200 × 150 picture centred in the 400 × 300 field (a small image with padding around it). */
const SMALL: Layout = { field: { w: 400, h: 300 }, box: { left: 100, top: 75, w: 200, h: 150 } };

const parseTransform = (t: string): { tx: number; ty: number; z: number } => {
	const m = /^translate\((-?[\d.]+)px,(-?[\d.]+)px\) scale\(([\d.]+)\)$/.exec(t);
	assert.ok(m, `a translate+scale transform, got "${t}"`);
	return { tx: Number(m[1]), ty: Number(m[2]), z: Number(m[3]) };
};

/** Where a point of the picture (in box coordinates at zoom 1) ends up on screen. */
const screenOf = (page: ReturnType<typeof mount>, px: number, py: number): { x: number; y: number } => {
	const { tx, ty, z } = parseTransform(page.transform());
	return { x: page.layout.box.left + tx + px * z, y: page.layout.box.top + ty + py * z };
};

describe("zoom script", () => {
	it("starts exactly like today's view: nothing moved, three buttons, only + usable", () => {
		const page = mount(FILL);
		assert.equal(page.transform(), "");
		assert.equal(page.zVar(), "1");
		assert.equal(page.ready(), true);
		assert.equal(page.field.hasAttribute("data-live"), true);
		assert.equal(page.field.hasAttribute("data-zoomed"), false);
		const labels = [...page.field.querySelectorAll(".lh-zoom-ui button")].map((b) => b.getAttribute("aria-label"));
		assert.deepEqual(labels, ["Zoom in", "Zoom out", "Reset zoom"]);
		assert.equal(page.button("Zoom in").disabled, false);
		assert.equal(page.button("Zoom out").disabled, true);
		assert.equal(page.button("Reset zoom").disabled, true);
		assert.equal(page.button("Reset zoom").textContent, "Reset");
		assert.deepEqual(page.posts, [], "nothing to report before the first change");
	});

	it("waits for the page to load (the picture's size) before it settles", () => {
		const page = mount(FILL, { loaded: false });
		assert.equal(page.ready(), false);
		page.load();
		assert.equal(page.ready(), true);
	});

	it("the wheel zooms in at the pointer: the point under the pointer stays where it is", () => {
		const page = mount(FILL);
		const e = page.wheel(-300, 100, 50);
		assert.equal(e.defaultPrevented, true, "the page does not scroll while zooming");
		const { z } = parseTransform(page.transform());
		assert.ok(z > 1.5 && z < 1.6, `z ${z}`);
		const at = screenOf(page, 100, 50);
		assert.ok(Math.abs(at.x - 100) < 0.01 && Math.abs(at.y - 50) < 0.01, `pointer point moved to ${at.x},${at.y}`);
		assert.equal(page.field.hasAttribute("data-zoomed"), true);
		assert.equal(page.zVar(), String(z));
		assert.equal(page.button("Zoom out").disabled, false);
		assert.equal(page.button("Reset zoom").disabled, false);
	});

	it("the wheel the other way zooms out, never below today's view, and resets the transform", () => {
		const page = mount(FILL);
		page.wheel(-300, 200, 150);
		page.wheel(-300, 200, 150);
		page.wheel(300, 200, 150);
		assert.ok(parseTransform(page.transform()).z > 1);
		for (let i = 0; i < 6; i++) page.wheel(300, 200, 150);
		assert.equal(page.transform(), "", "back at zoom 1 nothing is transformed");
		assert.equal(page.zVar(), "1");
		assert.equal(page.field.hasAttribute("data-zoomed"), false);
		assert.equal(page.button("Zoom out").disabled, true);
	});

	it("zoom stops at the maximum, and + is then disabled", () => {
		const page = mount(FILL);
		for (let i = 0; i < 12; i++) page.wheel(-300, 123, 77);
		assert.equal(parseTransform(page.transform()).z, ZOOM_MAX);
		assert.equal(page.button("Zoom in").disabled, true);
		assert.equal(page.button("Zoom out").disabled, false);
		const at = screenOf(page, 123, 77);
		assert.ok(Math.abs(at.x - 123) < 0.01 && Math.abs(at.y - 77) < 0.01, "still anchored at the pointer");
	});

	it("a trackpad pinch (ctrl + wheel) zooms faster than a plain wheel step, line-mode wheels count as lines", () => {
		const a = mount(FILL);
		a.wheel(-10, 200, 150);
		const b = mount(FILL);
		b.wheel(-10, 200, 150, { ctrlKey: true });
		assert.ok(parseTransform(b.transform()).z > parseTransform(a.transform()).z);
		const c = mount(FILL);
		c.wheel(-3, 200, 150, { deltaMode: 1 });
		assert.ok(parseTransform(c.transform()).z > 1.05, "3 lines zoom in");
	});

	it("the picture never leaves the field: no gap shows at any edge, wherever the pointer was", () => {
		for (const [x, y] of [[0, 0], [400, 300], [400, 0], [0, 300], [200, 150]] as const) {
			const page = mount(FILL);
			for (let i = 0; i < 4; i++) page.wheel(-200, x, y);
			const { tx, ty, z } = parseTransform(page.transform());
			assert.ok(tx <= 0 && ty <= 0, `left/top edge inside at ${x},${y}`);
			assert.ok(tx + 400 * z >= 400 - 1e-9 && ty + 300 * z >= 300 - 1e-9, `right/bottom edge covers the field at ${x},${y}`);
		}
	});

	it("dragging moves the picture only when it is zoomed, and stops at the field's edges", () => {
		const page = mount(FILL);
		page.down(100, 100);
		assert.equal(page.field.hasAttribute("data-dragging"), false, "nothing to drag at zoom 1");
		page.move(150, 140);
		assert.equal(page.transform(), "");
		page.up();

		page.wheel(-300, 200, 150); // z ≈ 1.57, picture 628 × 471, centred on the pointer
		const before = parseTransform(page.transform());
		page.down(200, 150);
		assert.equal(page.field.hasAttribute("data-dragging"), true);
		page.move(180, 140);
		const moved = parseTransform(page.transform());
		assert.ok(Math.abs(moved.tx - (before.tx - 20)) < 0.01 && Math.abs(moved.ty - (before.ty - 10)) < 0.01, "follows the pointer");
		page.move(-4000, -4000);
		const far = parseTransform(page.transform());
		assert.ok(Math.abs(far.tx - (400 - 400 * far.z)) < 1e-6 && Math.abs(far.ty - (300 - 300 * far.z)) < 1e-6, "stops at the far edges");
		page.move(9000, 9000);
		const near = parseTransform(page.transform());
		assert.ok(near.tx === 0 && near.ty === 0, "stops at the near edges");
		page.up();
		assert.equal(page.field.hasAttribute("data-dragging"), false);
		page.move(0, 0);
		assert.deepEqual(parseTransform(page.transform()), near, "after releasing, moving the pointer moves nothing");
	});

	it("only the main button drags", () => {
		const page = mount(FILL);
		page.wheel(-300, 200, 150);
		page.down(200, 150, { button: 2 });
		assert.equal(page.field.hasAttribute("data-dragging"), false);
	});

	it("a double click resets a zoomed picture (and does nothing at zoom 1)", () => {
		const page = mount(FILL);
		page.dbl();
		page.flush();
		assert.deepEqual(page.posts, []);
		page.wheel(-300, 30, 40);
		page.dbl();
		assert.equal(page.transform(), "");
		assert.equal(page.zVar(), "1");
		assert.equal(page.field.hasAttribute("data-zoomed"), false);
	});

	it("the buttons zoom around the field's centre, step by step, and Reset goes back", () => {
		const page = mount(FILL);
		page.button("Zoom in").click();
		const one = parseTransform(page.transform());
		assert.ok(Math.abs(one.z - 1.4) < 1e-9);
		const centre = screenOf(page, 200, 150);
		assert.ok(Math.abs(centre.x - 200) < 1e-9 && Math.abs(centre.y - 150) < 1e-9, "the centre stays put");
		page.button("Zoom in").click();
		assert.ok(Math.abs(parseTransform(page.transform()).z - 1.96) < 1e-9);
		page.button("Zoom out").click();
		assert.ok(Math.abs(parseTransform(page.transform()).z - 1.4) < 1e-9);
		page.button("Reset zoom").click();
		assert.equal(page.transform(), "");
		assert.equal(page.button("Zoom out").disabled, true);
		for (let i = 0; i < 10; i++) page.button("Zoom in").click();
		assert.equal(parseTransform(page.transform()).z, ZOOM_MAX);
		assert.equal(page.button("Zoom in").disabled, true);
	});

	it("a click on a button does not reach the field (no drag, no double-click reset)", () => {
		const page = mount(FILL);
		page.button("Zoom in").click();
		const t = page.transform();
		let reached = 0;
		(page.field as unknown as EventTarget).addEventListener("click", () => reached++);
		page.button("Zoom in").click();
		assert.equal(reached, 0);
		assert.notEqual(page.transform(), t);
	});

	it("a picture smaller than the field stays centred while it is smaller than the field, then fills it", () => {
		const page = mount(SMALL);
		assert.equal(page.transform(), "");
		page.button("Zoom in").click(); // 280 × 210 inside 400 × 300
		const a = parseTransform(page.transform());
		assert.ok(Math.abs(screenOf(page, 0, 0).x - (200 - 140)) < 1e-9, "still centred horizontally");
		assert.ok(Math.abs(screenOf(page, 0, 0).y - (150 - 105)) < 1e-9, "still centred vertically");
		assert.ok(a.z > 1);
		for (let i = 0; i < 5; i++) page.button("Zoom in").click();
		const z = parseTransform(page.transform()).z;
		assert.ok(200 * z > 400 && 150 * z > 300, "now bigger than the field");
		const left = screenOf(page, 0, 0);
		const right = screenOf(page, 200, 150);
		assert.ok(left.x <= 1e-9 && left.y <= 1e-9 && right.x >= 400 - 1e-9 && right.y >= 300 - 1e-9, "fills the field, no gap");
	});

	it("reports the view (shares of the field) once per frame, the latest one", () => {
		const page = mount(FILL);
		page.wheel(-300, 100, 50);
		page.wheel(-300, 100, 50);
		assert.equal(page.posts.length, 0, "nothing before the frame");
		page.flush();
		assert.equal(page.posts.length, 1);
		const { tx, ty, z } = parseTransform(page.transform());
		const msg = page.posts[0]!.lhZoom;
		assert.ok(Math.abs(msg.z - z) < 1e-9 && Math.abs(msg.fx - tx / 400) < 1e-9 && Math.abs(msg.fy - ty / 300) < 1e-9);
		assert.ok(cleanZoomView(msg), "the page accepts what the script sends");
		page.dbl();
		page.flush();
		assert.deepEqual(page.posts.at(-1), { lhZoom: { z: 1, fx: 0, fy: 0 } }, "a reset is reported too");
	});

	it("restores a given view on load: same zoom and section, then shows the picture", () => {
		const page = mount(FILL, { attr: "2,-0.25,-0.1" });
		assert.deepEqual(parseTransform(page.transform()), { tx: -100, ty: -30, z: 2 });
		assert.equal(page.ready(), true);
		assert.equal(page.button("Reset zoom").disabled, false);
		const back = mount(FILL, { attr: "2,-0.25,-0.1", loaded: false });
		assert.equal(back.transform(), "");
		assert.equal(back.ready(), false, "hidden (CSS) until the picture is placed");
		back.load();
		assert.deepEqual(parseTransform(back.transform()), { tx: -100, ty: -30, z: 2 });
		assert.equal(back.ready(), true);
	});

	it("a restored view that does not fit this picture is pulled back inside the field", () => {
		const page = mount(FILL, { attr: "1.5,-3,-3" });
		const { tx, ty, z } = parseTransform(page.transform());
		assert.equal(z, 1.5);
		assert.ok(Math.abs(tx - (400 - 600)) < 1e-9 && Math.abs(ty - (300 - 450)) < 1e-9);
	});

	it("ignores a view that is not a clean one", () => {
		for (const attr of ["9,0,0", "0.5,0,0", "x", "2,1", "2,a,b", "", "Infinity,0,0", "1,0,0"]) {
			const page = mount(FILL, { attr });
			assert.equal(page.transform(), "", attr);
			assert.equal(page.ready(), true, attr);
		}
	});

	it("does nothing to a picture that has no size yet (not loaded)", () => {
		const page = mount({ field: { w: 400, h: 300 }, box: { left: 0, top: 0, w: 0, h: 0 } }, { attr: "2,-0.25,-0.1" });
		assert.equal(page.transform(), "");
		assert.equal(page.ready(), true);
	});

	it("a resize re-fits the picture to the new field", () => {
		const layout: Layout = { field: { w: 400, h: 300 }, box: { left: 0, top: 0, w: 400, h: 300 } };
		const page = mount(layout);
		page.wheel(-1000, 400, 300); // zoomed in at the bottom-right corner
		const before = parseTransform(page.transform());
		assert.ok(before.tx < 0);
		layout.field.w = 300;
		layout.field.h = 200;
		layout.box.w = 300;
		layout.box.h = 200;
		page.resize();
		const after = parseTransform(page.transform());
		assert.equal(after.z, before.z);
		assert.ok(after.tx + 300 * after.z >= 300 - 1e-9 && after.ty + 200 * after.z >= 200 - 1e-9, "still fills the smaller field");
		assert.ok(after.tx <= 0 && after.ty <= 0);
	});
});
