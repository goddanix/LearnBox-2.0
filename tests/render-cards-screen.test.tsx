/**
 * The Cards screen (Learnbox 2.0, 2026-11, slice 2), in a live linkedom page with the server FAKED by the real core: the fake
 * /api/cards answers run the search line, the sort, the counters and the card detail over the small collection of
 * tests/helpers/card-fixtures.ts — so what is checked is the screen's behaviour on honest answers.
 */
import { dom } from "./helpers/linkedom-page.ts";
import React, { act } from "react";
(globalThis as Record<string, unknown>).React = React;

import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, it } from "node:test";
import { createRoot, type Root } from "react-dom/client";
import { CardsView } from "../components/cards/cards-view.tsx";
import { buildFacts, cardDetail, cardFacets, listCards } from "../src/core/card-browse.ts";
import { parseCardQuery } from "../src/core/card-query.ts";
import type { CardSortKey } from "../src/core/contracts/cards.ts";
import { clockAt, groupReviews } from "../src/core/study-queue.ts";
import { CARDS, COURSES, JOB_NAMES, NOW, REVIEWS } from "./helpers/card-fixtures.ts";

const originalFetch = globalThis.fetch;
let root: Root | undefined;
let host: HTMLDivElement | undefined;
let requests: string[] = [];
const storage = new Map<string, string>();

beforeEach(() => {
	requests = [];
	storage.clear();
	(globalThis as Record<string, unknown>).localStorage = {
		getItem: (k: string) => storage.get(k) ?? null,
		setItem: (k: string, v: string) => void storage.set(k, v),
		removeItem: (k: string) => void storage.delete(k),
	};
	globalThis.fetch = (async (input: RequestInfo | URL) => {
		const url = new URL(String(input), "http://test");
		requests.push(url.pathname + url.search);
		const facts = buildFacts({ courses: COURSES, cards: CARDS, reviews: REVIEWS, jobNames: JOB_NAMES, now: NOW });
		const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
		if (url.pathname === "/api/cards/facets") return json(cardFacets(facts, COURSES));
		if (url.pathname === "/api/cards") {
			const q = parseCardQuery(url.searchParams.get("q") ?? "");
			if (!q.ok) return json({ error: q.error }, 400);
			return json(listCards(facts, q, (url.searchParams.get("sort") ?? "created") as CardSortKey, url.searchParams.get("dir") === "asc" ? "asc" : "desc", clockAt(NOW)));
		}
		const one = /^\/api\/cards\/([^/]+)$/.exec(url.pathname);
		if (one) {
			const found = facts.find((f) => f.card.id === decodeURIComponent(one[1]!));
			if (!found) return json({ error: "Unknown card" }, 404);
			return json(cardDetail(found, CARDS, groupReviews(REVIEWS).get(found.card.id) ?? [], () => "data:,"));
		}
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
const click = async (el: Element | null, init: Record<string, unknown> = {}) => {
	await act(async () => {
		(el as HTMLElement).dispatchEvent(Object.assign(new dom.window.Event("click", { bubbles: true, cancelable: true }), init));
	});
	await settle();
};
async function type(el: Element | null, value: string) {
	await act(async () => {
		Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el), "value")!.set!.call(el, value);
		el!.dispatchEvent(new dom.window.Event("input", { bubbles: true }));
	});
}
const key = async (el: Element | null, k: string, init: Record<string, unknown> = {}) => {
	await act(async () => {
		el!.dispatchEvent(Object.assign(new dom.window.Event("keydown", { bubbles: true, cancelable: true }), { key: k }, init));
	});
	await settle();
};

async function mount(initialQuery = "") {
	host = document.createElement("div");
	document.body.append(host);
	root = createRoot(host);
	await act(async () => root!.render(<CardsView initialQuery={initialQuery} />));
	await settle(80);
}

/** The document of one face: linkedom keeps React's srcDoc under whichever spelling it likes. */
const faceDoc = (face: "front" | "back") => {
	const frame = $(`card-face-${face}`)!.querySelector("iframe") as (HTMLIFrameElement & { srcDoc?: string }) | null;
	return frame?.getAttribute("srcdoc") ?? frame?.getAttribute("srcDoc") ?? frame?.srcDoc ?? "";
};
const rowIds = () => $$("cards-row").map((r) => r.dataset.id);
const facet = (term: string) => $$("cards-facet").find((b) => b.dataset.term === term) as HTMLElement;

describe("the Cards screen", () => {
	it("opens with every card in the table, the counters on the left and nothing selected", async () => {
		await mount();
		assert.equal(rowIds().length, CARDS.length);
		assert.match($("cards-count")!.textContent!, /7 cards/);
		assert.deepEqual(
			$$("cards-head-question").length + $$("cards-head-answer").length + $$("cards-head-status").length,
			3,
			"the default columns",
		);
		assert.equal($$("cards-head-lapses").length, 0, "the other columns are off until chosen");
		const courses = $("cards-facet-courses")!.textContent!;
		assert.match(courses, /Anatomy/);
		assert.match(courses, /Physiology/);
		assert.ok($("cards-detail-empty"));
		assert.equal(requests[0], "/api/cards?q=&sort=created&dir=desc");
	});

	it("a search runs after the line rests and keeps the table and the left pane in step", async () => {
		await mount();
		await type($("cards-search"), "kind:cloze");
		await settle(320);
		assert.deepEqual(rowIds().sort(), ["c2", "c3"]);
		assert.match($("cards-count")!.textContent!, /2 of 7 cards/);
		assert.equal(facet("kind:cloze").getAttribute("aria-pressed"), "true", "the term on the line is lit up on the left");
	});

	it("Enter runs the line at once; Escape clears it", async () => {
		await mount();
		await type($("cards-search"), "tier:3");
		await key($("cards-search"), "Enter");
		assert.deepEqual(rowIds(), ["c4"]);
		await key($("cards-search"), "Escape");
		assert.equal(($("cards-search") as HTMLInputElement).value, "");
		assert.equal(rowIds().length, CARDS.length);
	});

	it("a search that is not valid says why and keeps the last good table", async () => {
		await mount();
		await type($("cards-search"), "kind:cloze");
		await key($("cards-search"), "Enter");
		await type($("cards-search"), "decks:Anatomy");
		await key($("cards-search"), "Enter");
		assert.match($("cards-search-error")!.textContent!, /Unknown search "decks:"/);
		assert.deepEqual(rowIds().sort(), ["c2", "c3"], "still the cloze cards");
		await type($("cards-search"), "kind:mcq");
		await key($("cards-search"), "Enter");
		assert.equal($("cards-search-error"), null, "a good line clears the message");
		assert.deepEqual(rowIds(), ["c6"]);
	});

	it("an empty result says so", async () => {
		await mount("xyzzy");
		assert.ok($("cards-empty"));
		assert.match($("cards-empty")!.textContent!, /No card matches/);
	});

	it("opens with the search of the address", async () => {
		await mount("tag:Exam");
		assert.deepEqual(rowIds().sort(), ["c1", "c6"]);
		assert.equal(($("cards-search") as HTMLInputElement).value, "tag:Exam");
	});

	it("a click on a filter writes its term, a ⌘-click adds one, a second ⌘-click takes it out", async () => {
		await mount();
		await click(facet("is:new"));
		assert.equal(($("cards-search") as HTMLInputElement).value, "is:new");
		await click(facet("kind:basic"), { metaKey: true });
		assert.equal(($("cards-search") as HTMLInputElement).value, "is:new kind:basic");
		assert.deepEqual(rowIds().sort(), ["c4", "c5"]);
		await click(facet("is:new"), { metaKey: true });
		assert.equal(($("cards-search") as HTMLInputElement).value, "kind:basic");
		await click(facet("kind:basic"));
		assert.equal(($("cards-search") as HTMLInputElement).value, "", "clicking the only active term clears the line");
	});

	it("the course tree opens to its subdecks and searches them", async () => {
		await mount();
		const anatomy = $$("cards-facet").find((b) => b.dataset.term === "deck:Anatomy")!;
		const caret = anatomy.parentElement!.querySelector("button[aria-label='Expand']") as HTMLElement;
		await click(caret);
		await click(facet("deck:Anatomy::Heart"));
		assert.equal(($("cards-search") as HTMLInputElement).value, "deck:Anatomy::Heart");
		assert.deepEqual(rowIds().sort(), ["c1", "c2", "c3", "c7"]);
	});

	it("a click on a column head sorts it, a second click turns it round", async () => {
		await mount();
		await click($("cards-head-question"));
		assert.equal($("cards-head-question")!.getAttribute("aria-sort"), "ascending");
		assert.ok(requests.at(-1)!.includes("sort=question&dir=asc"));
		await click($("cards-head-question"));
		assert.equal($("cards-head-question")!.getAttribute("aria-sort"), "descending");
		assert.ok(requests.at(-1)!.includes("dir=desc"));
		assert.equal(storage.get("lh:cards-sort"), JSON.stringify({ key: "question", dir: "desc" }));
	});

	it("the column menu switches columns on and off and remembers it", async () => {
		await mount();
		await click($("cards-columns-toggle"));
		assert.equal($$("cards-column-source").length, 1);
		await click($("cards-column-source"));
		assert.equal($$("cards-head-source").length, 1);
		assert.deepEqual(JSON.parse(storage.get("lh:cards-columns")!), ["question", "answer", "course", "subdeck", "status", "due", "source", "tier"]);
		await click($("cards-column-source"));
		assert.equal($$("cards-head-source").length, 0);
	});

	it("selecting one card shows it whole: both faces, where it is, its schedule", async () => {
		await mount();
		await click($$("cards-row").find((r) => r.dataset.id === "c1")!);
		assert.equal($$("cards-row").find((r) => r.dataset.id === "c1")!.getAttribute("aria-selected"), "true");
		assert.equal($("card-preview")!.querySelectorAll("iframe").length, 2, "front and back one above the other");
		const front = faceDoc("front");
		const back = faceDoc("back");
		assert.match(front, /What pumps blood\?/);
		assert.match(back, /The <b>heart<\/b>/);
		assert.doesNotMatch(front, /<script/, "the preview never runs a script");
		const facts = $("card-facts")!.textContent!;
		assert.match(facts, /Anatomy › Heart/);
		assert.match(facts, /Anki/);
		assert.match(facts, /Exam::Ch1/);
		assert.match(facts, /4 · 1/, "reps and lapses");
	});

	it("Shift-click and ⌘-click select several; the arrows and ⌘A work on the table", async () => {
		await mount();
		const rows = $$("cards-row");
		await click(rows[0]!);
		await click(rows[2]!, { shiftKey: true });
		assert.match($("cards-count")!.textContent!, /3 selected/);
		assert.match($("cards-detail-many")!.textContent!, /3 cards selected/);
		await key($("cards-table"), "a", { metaKey: true });
		assert.match($("cards-count")!.textContent!, /7 selected/);
		await key($("cards-table"), "Escape");
		assert.equal($("cards-detail-empty") !== null, true, "Esc clears the selection");
		await key($("cards-table"), "ArrowDown");
		assert.match($("cards-count")!.textContent!, /1 selected/);
		const first = rowIds()[0];
		assert.equal($$("cards-row").find((r) => r.dataset.id === first)!.getAttribute("aria-selected"), "true");
		await key($("cards-table"), "ArrowDown");
		assert.equal($$("cards-row")[1]!.getAttribute("aria-selected"), "true");
	});

	it("a selection that a new search leaves out is let go", async () => {
		await mount();
		await click($$("cards-row").find((r) => r.dataset.id === "c1")!);
		await type($("cards-search"), "kind:mcq");
		await key($("cards-search"), "Enter");
		assert.ok($("cards-detail-empty"));
	});

	it("⌘F puts the cursor in the search line", async () => {
		await mount();
		// linkedom has no focus tracking and no select(): spy on the two calls the screen makes
		const calls: string[] = [];
		const input = $("cards-search") as unknown as { focus: () => void; select: () => void };
		input.focus = () => void calls.push("focus");
		input.select = () => void calls.push("select");
		await act(async () => {
			window.dispatchEvent(new dom.window.CustomEvent("lh:kbd-find"));
		});
		assert.deepEqual(calls, ["focus", "select"]);
	});

	it("the help lists what the search line understands", async () => {
		await mount();
		await click($("cards-help-toggle"));
		const help = $("cards-help")!.textContent!;
		for (const word of ["deck:", "tag:", "is:due", "origin:pdf", "prop:lapses>2", "core"]) assert.ok(help.includes(word), word);
	});
});
