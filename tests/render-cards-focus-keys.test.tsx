/**
 * ← / → in the focus screen of a cards job (Learnbox 2.0, 2026-11-24): they turn the page like the arrow buttons. Not while typing, not with
 * a modifier, not while the gap editor is open and not while a box is in hand (turning would drop it). A live linkedom page; the server is
 * faked (the focus screen is shown on its own, `onPage` is a spy).
 */
import { dom } from "./helpers/linkedom-page.ts";
import React, { act } from "react";
(globalThis as Record<string, unknown>).React = React;

import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import { createRoot, type Root } from "react-dom/client";
import { CardsFocus } from "../components/create/cards-focus.tsx";
import { DEFAULT_CARD_SETTINGS } from "../src/core/index.ts";
import type { CardDraft, CardsJobDetail, CreateJobSummary } from "../src/core/index.ts";

const originalFetch = globalThis.fetch;
let root: Root | undefined;
let host: HTMLDivElement | undefined;

afterEach(async () => {
	globalThis.fetch = originalFetch;
	if (root) await act(async () => root!.unmount());
	host?.remove();
	root = host = undefined;
});

const $ = (testid: string) => document.querySelector(`[data-testid="${testid}"]`) as HTMLElement | null;
const settle = () => act(async () => { await new Promise((r) => setTimeout(r, 40)); });
const click = async (el: Element | null | undefined) => {
	assert.ok(el, "the element to click exists");
	await act(async () => { (el as HTMLElement).click(); });
	await settle();
};
const noop = async () => {};

/** A key lands on `target` (the window when none) and bubbles up to the window, where the handler sits. */
const press = async (key: string, mods: { shiftKey?: boolean; metaKey?: boolean; ctrlKey?: boolean; altKey?: boolean } = {}, target?: Element) => {
	await act(async () => {
		const event = Object.assign(new dom.window.Event("keydown", { bubbles: true, cancelable: true }), { key, ...mods });
		(target ?? window).dispatchEvent(event);
	});
	await settle();
};

const job: CreateJobSummary = {
	id: "j1",
	kind: "cards",
	name: "Skull",
	state: "done",
	running: false,
	createdAt: "2026-11-20T10:00:00.000Z",
	nPages: 12,
	total: 3,
	counts: { pending: 0, running: 0, done: 3, error: 0 },
	drafts: 2,
	adopted: 0,
};

const base = { page: 5, tier: 2, whyType: "", extra: "", evidence: "", tags: [], warnings: [], deleted: false, include: true, manual: false, sourceIds: [], sourceBbox: null, image: null };
/** A label card of a labelled figure: "Move mask" puts a box in the learner's hand. */
const occlusion = {
	...base,
	id: "p005-c01",
	type: "image_occlusion",
	header: "",
	mode: "one",
	figureBbox: [0.1, 0.1, 0.9, 0.9],
	figureExact: false,
	maskExact: false,
	label: "Atlas",
	hint: "",
	boxes: [[0.2, 0.2, 0.3, 0.3]],
	markerBbox: null,
	allBoxes: [],
	needsCheck: false,
	questionFile: null,
	answerFile: null,
} as unknown as CardDraft;
/** A whole-figure cloze that is in the collection already: "Edit gaps" opens the gap editor. */
const atlas = {
	...base,
	id: "p005-c02",
	type: "cloze",
	text: "{{c1::Atlas}}",
	legendCloze: true,
	markerBoxes: {},
	markerNums: {},
	image: { bbox: [0.1, 0.1, 0.9, 0.9], where: "front", file: "fig.png" },
	adopted: { at: "2026-11-24T10:00:00.000Z" },
} as unknown as CardDraft;

const detail = (): CardsJobDetail => ({
	job,
	settings: DEFAULT_CARD_SETTINGS,
	pages: [
		{ page: 4, status: "done", topic: "Skull", skipped: false, skipReason: "", cards: [], dropped: 0 },
		{ page: 5, status: "done", topic: "Atlas", skipped: false, skipReason: "", cards: [occlusion, atlas], dropped: 0 },
		{ page: 12, status: "pending", topic: "", skipped: false, skipReason: "", cards: [], dropped: 0, excluded: true },
	],
});

/** Shows the focus screen on `page`; returns the pages `onPage` was asked for. */
async function open(page: number): Promise<number[]> {
	globalThis.fetch = (async () => new Response(JSON.stringify({ error: "not in this test" }), { status: 404, headers: { "Content-Type": "application/json" } })) as typeof fetch;
	const turned: number[] = [];
	host = document.createElement("div");
	document.body.append(host);
	root = createRoot(host);
	await act(async () =>
		root!.render(<CardsFocus jobId="j1" detail={detail()} page={page} onPage={(n) => turned.push(n)} onClose={() => {}} onReload={noop} onStart={noop} onSkip={noop} />),
	);
	await settle();
	return turned;
}

describe("← / → in the focus screen of a cards job", () => {
	it("→ goes to the next page and ← to the one before, over the pages the job lists (a page left out too)", async () => {
		const turned = await open(5);
		await press("ArrowRight");
		await press("ArrowLeft");
		assert.deepEqual(turned, [12, 4]);
	});

	it("at the first page ← does nothing, at the last → does nothing", async () => {
		const first = await open(4);
		await press("ArrowLeft");
		assert.deepEqual(first, []);
		await press("ArrowRight");
		assert.deepEqual(first, [5]);
		await act(async () => root!.unmount());
		host!.remove();
		const last = await open(12);
		await press("ArrowRight");
		assert.deepEqual(last, []);
	});

	it("other keys do nothing, and so do the arrows with a modifier", async () => {
		const turned = await open(5);
		await press("ArrowUp");
		await press("ArrowDown");
		await press("ArrowRight", { shiftKey: true });
		await press("ArrowRight", { metaKey: true });
		await press("ArrowLeft", { ctrlKey: true });
		await press("ArrowLeft", { altKey: true });
		assert.deepEqual(turned, []);
	});

	it("while typing in a field the arrows belong to the field", async () => {
		const turned = await open(5);
		for (const tag of ["textarea", "input", "select"]) {
			const field = document.createElement(tag);
			document.body.append(field);
			await press("ArrowRight", {}, field);
			await press("ArrowLeft", {}, field);
			field.remove();
		}
		assert.deepEqual(turned, []);
		await press("ArrowRight", {}, document.body);
		assert.deepEqual(turned, [12], "anywhere else on the page they turn it");
	});

	it("the arrow buttons name their key", async () => {
		await open(5);
		assert.equal(document.querySelector('[aria-label="Previous page"]')!.getAttribute("title"), "Previous page (←)");
		assert.equal(document.querySelector('[aria-label="Next page"]')!.getAttribute("title"), "Next page (→)");
	});

	it("with a box in hand the arrows wait — until the box is put down", async () => {
		const turned = await open(5);
		await click($("card-move-mask"));
		assert.ok($("tool-banner"), "the box is in hand");
		await press("ArrowRight");
		await press("ArrowLeft");
		assert.deepEqual(turned, [], "turning would drop the unsaved box");
		await click([...document.querySelectorAll("button")].find((b) => b.textContent === "Cancel"));
		assert.equal($("tool-banner"), null);
		await press("ArrowRight");
		assert.deepEqual(turned, [12]);
	});

	it("while the gap editor is open the arrows wait — until it is closed", async () => {
		const turned = await open(5);
		await click($("card-edit-gaps"));
		assert.ok($("gap-editor"), "the gap editor is open");
		await press("ArrowRight");
		await press("ArrowLeft");
		assert.deepEqual(turned, []);
		await click(document.querySelector('[data-testid="gap-editor"] [aria-label="Close"]'));
		assert.equal($("gap-editor"), null);
		await press("ArrowLeft");
		assert.deepEqual(turned, [4]);
	});
});
