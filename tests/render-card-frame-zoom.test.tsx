/**
 * The card frame of the review and the picture zoom (Learnbox 2.0, 2026-11): which faces may run the zoom script, how the sandbox
 * follows, and how the view of the front opens the back — in a live linkedom page, the iframe's own messages faked.
 */
import { dom } from "./helpers/linkedom-page.ts";
import React, { act } from "react";
(globalThis as Record<string, unknown>).React = React;

import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, it } from "node:test";
import { createRoot, type Root } from "react-dom/client";
import { CardFrame, forgetZoom, recalledZoom } from "../components/study/card-frame.tsx";
import type { StudyCardView } from "../src/core/index.ts";

let root: Root | undefined;
let host: HTMLDivElement | undefined;

beforeEach(() => forgetZoom());
afterEach(async () => {
	if (root) await act(async () => root!.unmount());
	host?.remove();
	root = host = undefined;
});

const NOOP = () => {};
const view = (over: Partial<StudyCardView>): StudyCardView => ({
	id: "c1",
	kind: "basic",
	bucket: "review",
	core: false,
	front: "<p>Front</p>",
	back: "<p>Back</p>",
	fields: {},
	siblings: 0,
	split: false,
	intervals: { 1: "1m", 2: "6m", 3: "10m", 4: "3d" },
	...over,
});
const PICTURE = view({
	kind: "occlusion",
	front: '<div class="lh-zoom"><div class="lh-zoom-box"><img src="data:x/q.png"></div></div>',
	back: '<div class="lh-zoom"><div class="lh-zoom-box"><img src="data:x/a.png"></div></div><hr id="answer"><div class="answer">Nerve</div>',
});
const MCQ = view({ kind: "mcq", front: '<div class="mcq-opts"><div class="mcq-opt" data-key="A">A</div></div>', back: '<div class="mcq-back">done</div>' });

async function mount(props: { card: StudyCardView; revealed?: boolean; zoomKey?: string; picked?: string[] }) {
	host = document.createElement("div");
	document.body.append(host);
	root = createRoot(host);
	const render = (p: typeof props) =>
		act(async () => root!.render(<CardFrame card={p.card} revealed={p.revealed ?? false} picked={p.picked ?? []} onPick={NOOP} zoomKey={p.zoomKey} />));
	await render(props);
	return { rerender: render };
}

const iframe = () => document.querySelector("iframe") as HTMLIFrameElement;
// React writes the attribute as `srcDoc`; linkedom keeps that spelling
const srcdoc = () => iframe().getAttribute("srcDoc") ?? iframe().getAttribute("srcdoc") ?? "";
const scripts = (doc: string) => (doc.match(/<script/g) ?? []).length;

/** The iframe's window, as the page sees a message's `source`. */
function frameWindow() {
	const w = {};
	Object.defineProperty(iframe(), "contentWindow", { value: w, configurable: true });
	return w;
}
const message = (source: unknown, data: unknown) => act(async () => void window.dispatchEvent(Object.assign(new dom.window.Event("message"), { data, source })));

describe("card frame — which faces may run the zoom script", () => {
	it("a picture face with a zoom key runs exactly the zoom script, in a sandbox that allows scripts", async () => {
		await mount({ card: PICTURE, zoomKey: "c1:0" });
		assert.equal(iframe().getAttribute("sandbox"), "allow-scripts");
		assert.equal(scripts(srcdoc()), 1);
		assert.match(srcdoc(), /script-src 'nonce-[0-9a-f]{32}'/);
		assert.match(srcdoc(), /parent\.postMessage\(\{lhZoom:/);
		assert.doesNotMatch(srcdoc(), /lhMcq/);
	});

	it("without a zoom key (a preview) the same face stays script-free and sandboxed shut", async () => {
		await mount({ card: PICTURE });
		assert.equal(iframe().getAttribute("sandbox"), "");
		assert.equal(scripts(srcdoc()), 0);
		assert.doesNotMatch(srcdoc(), /script-src/);
	});

	it("a card without a picture stays script-free, key or not", async () => {
		await mount({ card: view({}), zoomKey: "c2:0" });
		assert.equal(iframe().getAttribute("sandbox"), "");
		assert.equal(scripts(srcdoc()), 0);
	});

	it("the back of an occlusion card runs the zoom script too", async () => {
		await mount({ card: PICTURE, revealed: true, zoomKey: "c1:0" });
		assert.equal(iframe().getAttribute("sandbox"), "allow-scripts");
		assert.equal(scripts(srcdoc()), 1);
		assert.match(srcdoc(), /data:x\/a\.png/);
	});

	it("an MCQ front keeps its own script and gets no zoom script", async () => {
		await mount({ card: MCQ, zoomKey: "c3:0" });
		assert.equal(iframe().getAttribute("sandbox"), "allow-scripts");
		assert.equal(scripts(srcdoc()), 1);
		assert.match(srcdoc(), /lhMcq/);
		assert.doesNotMatch(srcdoc(), /lhZoom/);
	});

	it("the MCQ back is script-free again", async () => {
		await mount({ card: MCQ, revealed: true, zoomKey: "c3:0" });
		assert.equal(iframe().getAttribute("sandbox"), "");
		assert.equal(scripts(srcdoc()), 0);
	});
});

describe("card frame — the view travels from the front to the back", () => {
	it("remembers the view its own page reports, and the back opens on it", async () => {
		await mount({ card: PICTURE, zoomKey: "c1:0" });
		assert.doesNotMatch(srcdoc(), /<html[^>]*data-lh-view/, "a first look starts zoomed out");
		await message(frameWindow(), { lhZoom: { z: 2, fx: -0.25, fy: -0.1 } });
		assert.deepEqual(recalledZoom("c1:0"), { z: 2, fx: -0.25, fy: -0.1 });

		await act(async () => root!.unmount());
		host!.remove();
		await mount({ card: PICTURE, revealed: true, zoomKey: "c1:0" });
		assert.match(srcdoc(), /<html class="[^"]*" data-lh-view="2,-0\.25,-0\.1">/);
	});

	it("the next showing of a card (another key) and the next card start zoomed out", async () => {
		await mount({ card: PICTURE, zoomKey: "c1:0" });
		await message(frameWindow(), { lhZoom: { z: 3, fx: -0.5, fy: -0.5 } });
		for (const key of ["c1:1", "c2:0"]) {
			assert.equal(recalledZoom(key), undefined, key);
			await act(async () => root!.unmount());
			host!.remove();
			await mount({ card: PICTURE, revealed: true, zoomKey: key });
			assert.doesNotMatch(srcdoc(), /<html[^>]*data-lh-view/, key);
		}
	});

	it("zooming never reloads the document: the page keeps its view in the iframe itself", async () => {
		const { rerender } = await mount({ card: PICTURE, zoomKey: "c1:0" });
		const before = srcdoc();
		await message(frameWindow(), { lhZoom: { z: 2, fx: -0.25, fy: -0.1 } });
		await rerender({ card: PICTURE, zoomKey: "c1:0", picked: [] });
		assert.equal(srcdoc(), before);
	});

	it("takes a message only from its own iframe, and only a clean view", async () => {
		await mount({ card: PICTURE, zoomKey: "c1:0" });
		const mine = frameWindow();
		await message({}, { lhZoom: { z: 2, fx: 0, fy: 0 } });
		assert.equal(recalledZoom("c1:0"), undefined, "another window");
		for (const bad of [{ z: 9, fx: 0, fy: 0 }, { z: 0.2, fx: 0, fy: 0 }, { z: 2, fx: "a", fy: 0 }, { z: 2 }, "zoom", null, { z: Number.NaN, fx: 0, fy: 0 }]) {
			await message(mine, { lhZoom: bad });
			assert.equal(recalledZoom("c1:0"), undefined, JSON.stringify(bad));
		}
		await message(mine, null);
		await message(mine, "text");
		assert.equal(recalledZoom("c1:0"), undefined);
		await message(mine, { lhZoom: { z: 1.5, fx: 0, fy: -0.2 } });
		assert.deepEqual(recalledZoom("c1:0"), { z: 1.5, fx: 0, fy: -0.2 });
	});

	it("a face without the zoom script does not listen for views", async () => {
		await mount({ card: view({}), zoomKey: "c2:0" });
		await message(frameWindow(), { lhZoom: { z: 2, fx: 0, fy: 0 } });
		assert.equal(recalledZoom("c2:0"), undefined);
	});

	it("an MCQ's picks still arrive next to the zoom listener", async () => {
		const picks: string[][] = [];
		host = document.createElement("div");
		document.body.append(host);
		root = createRoot(host);
		await act(async () => root!.render(<CardFrame card={MCQ} revealed={false} picked={[]} onPick={(l) => picks.push(l)} zoomKey="c3:0" />));
		await message(frameWindow(), { lhMcq: ["B", "x", "D"] });
		assert.deepEqual(picks, [["B", "D"]]);
	});
});
