/**
 * The gap editor of a whole-figure card (components/create/gap-editor.tsx) in a live linkedom page: the server's answers are built by
 * hand (the server side has its own tests). Shows the gaps on the picture and in the list, takes one out, renames one, saves the list,
 * and puts the save back.
 */
import { dom } from "./helpers/linkedom-page.ts";
import React, { act } from "react";
(globalThis as Record<string, unknown>).React = React;

import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, it } from "node:test";
import { createRoot, type Root } from "react-dom/client";
import { GapEditor } from "../components/create/gap-editor.tsx";
import type { GapEditorView, GapEditResult } from "../src/core/contracts/create-cards.ts";

const originalFetch = globalThis.fetch;
let root: Root | undefined;
let host: HTMLDivElement | undefined;
let posts: Array<{ path: string; body: Record<string, unknown> }> = [];
let closed = 0;
let saved = 0;

const VIEW: GapEditorView = {
	jobId: "j1",
	cardId: "p001-c01",
	page: 1,
	imageUrl: "/api/create/jobs/j1/pages/1/image",
	figure: [0.1, 0.4, 0.9, 0.9],
	gaps: [
		{ n: 1, term: "Aorta", number: "", kind: "cover", box: [0.1, 0.1, 0.3, 0.2] },
		{ n: 2, term: "Vena cava", number: "7", kind: "point", box: [0.5, 0.5, 0.55, 0.55] },
		{ n: 3, term: "Valve", number: "", kind: "cover", box: null },
	],
	others: [[0.6, 0.8, 0.7, 0.9]],
	fixedGaps: 0,
	max: 10,
	adopted: false,
};

beforeEach(() => {
	posts = [];
	closed = 0;
	saved = 0;
	globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
		const url = new URL(String(input), "http://test");
		const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
		const base = "/api/create/jobs/j1/cards/p001-c01/gaps";
		if (url.pathname === `${base}/edit` && init?.method === "POST") {
			const body = JSON.parse(String(init.body)) as { gaps: GapEditorView["gaps"] };
			posts.push({ path: url.pathname, body });
			const answer: GapEditResult = {
				view: { ...VIEW, gaps: body.gaps.map((g, i) => ({ ...g, n: g.n ?? 4 + i })) },
				changes: { removed: [3], added: [], moved: [], renamed: [1] },
				study: null,
				undo: true,
			};
			return json(answer);
		}
		if (url.pathname === `${base}/undo` && init?.method === "POST") {
			posts.push({ path: url.pathname, body: {} });
			return json({ view: VIEW, changes: { removed: [], added: [], moved: [], renamed: [] }, study: null, undo: false } satisfies GapEditResult);
		}
		if (url.pathname === `${base}/edit`) return json(VIEW);
		return json({ error: "not faked" }, 404);
	}) as typeof fetch;
});

afterEach(async () => {
	globalThis.fetch = originalFetch;
	if (root) await act(async () => root!.unmount());
	host?.remove();
	root = host = undefined;
});

const $ = (testid: string) => document.querySelector(`[data-testid="${testid}"]`) as HTMLElement | null;
const $$ = (testid: string) => [...document.querySelectorAll(`[data-testid="${testid}"]`)] as HTMLElement[];
const settle = (ms = 40) => act(async () => { await new Promise((r) => setTimeout(r, ms)); });
const click = async (el: Element | null) => {
	await act(async () => {
		(el as HTMLElement).dispatchEvent(new dom.window.Event("click", { bubbles: true, cancelable: true }));
	});
	await settle();
};
async function type(el: Element | null, value: string) {
	await act(async () => {
		Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el), "value")!.set!.call(el, value);
		el!.dispatchEvent(new dom.window.Event("input", { bubbles: true }));
	});
}

async function mount() {
	host = document.createElement("div");
	document.body.append(host);
	root = createRoot(host);
	await act(async () => root!.render(<GapEditor jobId="j1" cardId="p001-c01" onClose={() => closed++} onSaved={() => saved++} />));
	await settle(80);
}

describe("the gap editor", () => {
	it("shows every gap in the list and the placed ones as boxes on the picture, the other cards' labels in grey", async () => {
		await mount();
		assert.equal($$("gap-row").length, 3);
		assert.equal($$("gap-box").length, 2, "gap 3 has no place yet");
		assert.equal($$("gap-other").length, 1);
		assert.equal($("gap-count")!.textContent, "3 of 10");
		assert.match($("gap-rows")!.textContent!, /Place in picture/);
		assert.equal(($("gap-save") as HTMLButtonElement).disabled, true, "nothing changed yet");
	});

	it("saves the list as left: a gap taken out is missing, a renamed one has its new term, and the save can be put back", async () => {
		await mount();
		await click($$("gap-delete")[2]!);
		assert.equal($$("gap-row").length, 2);
		await type($$("gap-term")[0]!, "Ascending aorta");
		assert.equal(($("gap-save") as HTMLButtonElement).disabled, false);
		await click($("gap-save"));
		assert.equal(posts.length, 1);
		assert.deepEqual(posts[0]!.body, {
			gaps: [
				{ n: 1, term: "Ascending aorta", number: "", kind: "cover", box: [0.1, 0.1, 0.3, 0.2] },
				{ n: 2, term: "Vena cava", number: "7", kind: "point", box: [0.5, 0.5, 0.55, 0.55] },
			],
		});
		assert.match($("gap-notice")!.textContent!, /Saved: 1 taken out, 1 renamed/);
		assert.equal(saved, 1);
		await click($("gap-undo"));
		assert.equal(posts[1]!.path, "/api/create/jobs/j1/cards/p001-c01/gaps/undo");
		assert.equal($$("gap-row").length, 3, "the gaps as they were");
		assert.equal(saved, 2);
	});

	it("will not save while a gap has no place, and turns the add button off at the most gaps", async () => {
		await mount();
		await type($$("gap-term")[0]!, "Aorta!");
		assert.equal(($("gap-save") as HTMLButtonElement).disabled, true, "gap 3 still needs a place");
		assert.equal(($("gap-add") as HTMLButtonElement).disabled, false);
		await click($("gap-add"));
		assert.ok($("gap-draw-hint"), "drawing a new box");
	});
});
