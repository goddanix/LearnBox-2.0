/**
 * The Cards screen (Learnbox 2.0, 2026-11), in a live linkedom page. The "server" is the real src/server/cards.ts over an in-memory
 * store holding the small collection of tests/helpers/card-fixtures.ts — search, counters, card detail and edit — so what is checked is
 * the screen's behaviour on honest answers, and an edit really lands in the ledgers the next answer is read from.
 */
import { dom } from "./helpers/linkedom-page.ts";
import React, { act } from "react";
(globalThis as Record<string, unknown>).React = React;

import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, it } from "node:test";
import { createRoot, type Root } from "react-dom/client";
import { CardsView } from "../components/cards/cards-view.tsx";
import { cardChanges } from "../components/cards/card-editor-panel.tsx";
import { createMemoryStudyStore } from "../src/core/memory-study-store.ts";
import { StudyInputError } from "../src/core/study-engine.ts";
import { bulkNotice } from "../components/cards/bulk-text.ts";
import { restorePreview } from "../src/server/archive.ts";
import { bulkCards, cardCounters, createCard, editCard, findDuplicates, readCard, searchCards, type BrowseDeps } from "../src/server/cards.ts";
import { CARDS, COURSES, JOB_NAMES, NOW, REVIEWS, card } from "./helpers/card-fixtures.ts";

const originalFetch = globalThis.fetch;
let root: Root | undefined;
let host: HTMLDivElement | undefined;
let requests: string[] = [];
const storage = new Map<string, string>();

let deps: BrowseDeps;
let posts: Array<Record<string, unknown>> = [];
let clock = NOW.getTime();

beforeEach(() => {
	requests = [];
	posts = [];
	storage.clear();
	deps = { store: createMemoryStudyStore({ courses: COURSES, cards: CARDS, reviews: REVIEWS }), mediaDir: "/nonexistent-media", jobNames: () => JOB_NAMES };
	(globalThis as Record<string, unknown>).localStorage = {
		getItem: (k: string) => storage.get(k) ?? null,
		setItem: (k: string, v: string) => void storage.set(k, v),
		removeItem: (k: string) => void storage.delete(k),
	};
	// the real server functions over an in-memory store: what the screen shows is what the ledgers hold
	globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
		const url = new URL(String(input), "http://test");
		requests.push(url.pathname + url.search);
		const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
		try {
			if (url.pathname === "/api/cards/facets") return json(cardCounters(NOW, deps));
			if (url.pathname === "/api/cards/edit" && init?.method === "POST") {
				const body = JSON.parse(String(init.body)) as Record<string, unknown>;
				posts.push(body);
				clock += 60_000;
				return json(editCard(body, new Date(clock), deps));
			}
			if (url.pathname === "/api/cards/bulk" && init?.method === "POST") {
				const body = JSON.parse(String(init.body)) as Record<string, unknown>;
				posts.push(body);
				clock += 60_000;
				return json(bulkCards(body, new Date(clock), deps));
			}
			if (url.pathname === "/api/archive/restore-preview" && init?.method === "POST") return json(restorePreview(JSON.parse(String(init.body)) as Record<string, unknown>, NOW, deps));
			if (url.pathname === "/api/cards/new" && init?.method === "POST") {
				const body = JSON.parse(String(init.body)) as Record<string, unknown>;
				posts.push(body);
				clock += 60_000;
				return json(createCard(body, new Date(clock), deps));
			}
			if (url.pathname === "/api/cards/duplicates") return json(findDuplicates({ course: url.searchParams.get("course"), threshold: url.searchParams.get("threshold") }, NOW, deps));
			if (url.pathname === "/api/cards") return json(searchCards({ q: url.searchParams.get("q"), sort: url.searchParams.get("sort"), dir: url.searchParams.get("dir") }, NOW, deps));
			const one = /^\/api\/cards\/([^/]+)$/.exec(url.pathname);
			if (one) return json(readCard(decodeURIComponent(one[1]!), NOW, deps));
			return json({ error: "not faked" }, 404);
		} catch (e) {
			if (e instanceof StudyInputError) return json({ error: e.message }, e.status);
			throw e;
		}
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
		assert.deepEqual(JSON.parse(storage.get("lh:cards-columns")!), ["question", "answer", "course", "subdeck", "exams", "status", "due", "source", "tier"]);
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
		assert.match(facts, /Anki/);
		assert.match(facts, /4 · 1/, "reps and lapses");
		assert.equal(($("card-course") as HTMLSelectElement).value, "anatomy", "where it is: the editor");
		assert.equal(($("card-subdeck") as HTMLInputElement).value, "Heart");
		assert.deepEqual($$("card-tag").map((t) => t.textContent), ["Anki::Cardio", "Exam::Ch1"]);
	});

	it("a card made from a PDF page links to the page view of that page, other cards do not", async () => {
		await mount();
		await click($$("cards-row").find((r) => r.dataset.id === "c2")!);
		const link = $("card-open-page") as HTMLAnchorElement;
		assert.equal(link.getAttribute("href"), "/cards/page?job=j1&page=4");
		assert.match($("card-facts")!.textContent!, /Cardio Lecture 1\.pdf · p\. 4/);
		await click($$("cards-row").find((r) => r.dataset.id === "c1")!);
		assert.equal($("card-open-page"), null, "an Anki card has no page");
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

// ─── editing one card ────────────────────────────────────────────────────────

const field = (name: string) => $(`card-field-${name}`) as HTMLTextAreaElement;
/** linkedom keeps the text React first puts in a textarea in defaultValue, and what is typed later in value. */
const textOf = (el: HTMLTextAreaElement) => el.value || el.defaultValue;
const selectCard = async (id: string) => click($$("cards-row").find((r) => r.dataset.id === id)!);
const saved = () => $("card-save") as HTMLButtonElement;
/** Choose an option of a <select>. linkedom's select cannot report its value after an option is selected (React's onChange reads e.target.value), so the value is pinned on the element. */
async function choose(el: Element | null, value: string) {
	await act(async () => {
		for (const o of [...(el as HTMLSelectElement).options]) o.selected = o.value === value;
		Object.defineProperty(el, "value", { configurable: true, get: () => value });
		el!.dispatchEvent(new dom.window.Event("change", { bubbles: true }));
	});
	await settle();
}
/** The option a <select> shows as chosen (not its value, which `choose` has pinned). */
const chosen = (el: Element | null) => [...(el as HTMLSelectElement).options].find((o) => o.selected)?.value;
const rowText = (id: string) => $$("cards-row").find((r) => r.dataset.id === id)!.textContent!;

describe("editing one card", () => {
	it("shows the card's fields, tags, place and importance, with nothing to save yet", async () => {
		await mount();
		await selectCard("c2");
		assert.equal(textOf(field("Text")), "The {{c1::aorta}} leaves the {{c2::left ventricle}}");
		assert.match($("card-editor-note")!.textContent!, /also change the 1 other card of this note/);
		assert.deepEqual($$("card-tag").map((t) => t.textContent), ["Create::Lecture_1::S004"]);
		assert.equal(($("card-importance") as HTMLSelectElement).value, "core");
		assert.equal(saved().disabled, true);
		assert.equal($("card-editor-state")!.textContent, "");
		await selectCard("c5");
		assert.match($("card-editor-note")!.textContent!, /Only this card/);
		assert.equal(($("card-subdeck") as HTMLInputElement).value, "");
	});

	it("a changed field is saved alone, shows in the preview and the table, and the editor starts afresh", async () => {
		await mount();
		await selectCard("c1");
		await type(field("Back"), "The <b>heart</b>, a muscle");
		assert.equal($("card-editor-state")!.textContent, "Unsaved changes");
		assert.equal(saved().disabled, false);
		await click(saved());
		await settle(80);
		assert.deepEqual(posts, [{ id: "c1", fields: { Back: "The <b>heart</b>, a muscle" } }], "only what changed");
		assert.match(faceDoc("back"), /a muscle/, "the preview shows the saved card");
		assert.equal(textOf(field("Back")), "The <b>heart</b>, a muscle");
		assert.equal(saved().disabled, true);
		assert.match(rowText("c1"), /a muscle/, "and so does the table");
		assert.equal($("card-editor-error"), null);
	});

	it("a field of a PDF sentence is saved on its sibling card too", async () => {
		await mount();
		await selectCard("c2");
		await type(field("Extra"), "see p. 5");
		await click(saved());
		await settle(80);
		assert.equal(deps.store.readCards().find((c) => c.id === "c3")!.fields.Extra, "see p. 5");
	});

	it("adds tags with Enter or a comma, ignores a repeat in another letter case, removes with ×, and saves the list", async () => {
		await mount();
		await selectCard("c1");
		const input = $("card-tag-input");
		await type(input, "Heart");
		await key(input, "Enter");
		await type(input, "exam::ch1");
		await key(input, "Enter");
		await type(input, "Lungs, ");
		assert.deepEqual($$("card-tag").map((t) => t.textContent), ["Anki::Cardio", "Exam::Ch1", "Heart", "Lungs"], "the repeat is not added; the comma ended 'Lungs'");
		await click($$("card-tag")[0]!.querySelector("button"));
		assert.deepEqual($$("card-tag").map((t) => t.textContent), ["Exam::Ch1", "Heart", "Lungs"]);
		await click(saved());
		await settle(80);
		assert.deepEqual(posts, [{ id: "c1", tags: ["Exam::Ch1", "Heart", "Lungs"] }]);
		assert.deepEqual(deps.store.readCards().find((c) => c.id === "c1")!.tags, ["Exam::Ch1", "Heart", "Lungs"]);
		assert.match(rowText("c1") + $("cards-count")!.textContent!, /./);
	});

	it("a tag that is typed but not yet added is added when the box loses focus, so Save never drops it", async () => {
		await mount();
		await selectCard("c4");
		const input = $("card-tag-input");
		await type(input, "Revise");
		await act(async () => {
			input!.dispatchEvent(new dom.window.Event("blur", { bubbles: false }));
			input!.dispatchEvent(new dom.window.Event("focusout", { bubbles: true }));
		});
		assert.deepEqual($$("card-tag").map((t) => t.textContent), ["Revise"]);
	});

	it("moving to another course clears the subdeck, offers that course's own subdecks and moves the card", async () => {
		await mount();
		await selectCard("c1");
		const subdeckOptions = () => [...document.getElementById($("card-subdeck")!.getAttribute("list")!)!.querySelectorAll("option")].map((o) => o.getAttribute("value"));
		assert.deepEqual(subdeckOptions(), ["Heart", "Lungs"], "the subdecks of the card's own course");
		await choose($("card-course"), "physio");
		assert.equal(($("card-subdeck") as HTMLInputElement).value, "", "the old subdeck means nothing in the other course");
		assert.deepEqual(subdeckOptions(), ["Kidney"], "and now the other course's");
		await type($("card-subdeck"), "Kidney");
		await click(saved());
		await settle(80);
		assert.deepEqual(posts, [{ id: "c1", course: "physio", subdeck: "Kidney" }]);
		assert.match(rowText("c1"), /Physiology/);
		assert.equal(($("card-course") as HTMLSelectElement).value, "physio");
		assert.equal(($("card-subdeck") as HTMLInputElement).value, "Kidney");
	});

	it("moving to another course without a subdeck sends an empty one, so the card lands with none", async () => {
		await mount();
		await selectCard("c1");
		await choose($("card-course"), "physio");
		await click(saved());
		await settle(80);
		assert.deepEqual(posts, [{ id: "c1", course: "physio", subdeck: "" }]);
		assert.equal(($("card-subdeck") as HTMLInputElement).value, "");
	});

	it("changing only the subdeck sends only the subdeck; going back to the course it was in brings its subdeck back", async () => {
		await mount();
		await selectCard("c1");
		await type($("card-subdeck"), "  Valves ");
		await click(saved());
		await settle(80);
		assert.deepEqual(posts, [{ id: "c1", subdeck: "Valves" }]);
		await choose($("card-course"), "physio");
		await choose($("card-course"), "anatomy");
		assert.equal(($("card-subdeck") as HTMLInputElement).value, "Valves");
		assert.equal(saved().disabled, true, "back where it was: nothing to save");
	});

	it("importance is one choice and is saved as such", async () => {
		await mount();
		await selectCard("c4");
		assert.equal(($("card-importance") as HTMLSelectElement).value, "detail");
		await choose($("card-importance"), "core");
		await click(saved());
		await settle(80);
		assert.deepEqual(posts, [{ id: "c4", importance: "core" }]);
		const c4 = deps.store.readCards().find((c) => c.id === "c4")!;
		assert.deepEqual([c4.tier, c4.core], [1, true]);
		assert.match(rowText("c4"), /★ 1/);
	});

	it("Revert and Escape take the draft back to the saved card (that Escape goes no further)", async () => {
		await mount();
		await selectCard("c1");
		await type(field("Front"), "changed");
		await choose($("card-importance"), "core");
		await click($("card-revert"));
		assert.equal(textOf(field("Front")), "What pumps blood?");
		assert.equal(chosen($("card-importance")), "none");
		assert.equal(saved().disabled, true);
		await type(field("Front"), "changed again");
		await key(field("Front"), "Escape");
		assert.equal(textOf(field("Front")), "What pumps blood?");
		assert.match($("cards-count")!.textContent!, /1 selected/, "the selection is still there");
	});

	it("⌘Enter saves", async () => {
		await mount();
		await selectCard("c1");
		await type(field("Front"), "Which organ pumps blood?");
		await key(field("Front"), "Enter", { metaKey: true });
		await settle(80);
		assert.equal(posts.length, 1);
		assert.match(rowText("c1"), /Which organ pumps blood/);
	});

	it("a refused save says why and keeps what was typed", async () => {
		await mount();
		await selectCard("c1");
		await type($("card-subdeck"), "x".repeat(81));
		await click(saved());
		await settle(80);
		assert.match($("card-editor-error")!.textContent!, /1-80 characters/);
		assert.equal(($("card-subdeck") as HTMLInputElement).value, "x".repeat(81), "the draft is still there");
		assert.equal(saved().disabled, false);
		await type($("card-subdeck"), "Valves");
		await click(saved());
		await settle(80);
		assert.equal($("card-editor-error"), null, "a good save clears it");
	});

	it("a draft belongs to its card: selecting another one drops it", async () => {
		await mount();
		await selectCard("c1");
		await type(field("Front"), "changed");
		await selectCard("c5");
		assert.equal(textOf(field("Front")), "What is the GFR?");
		await selectCard("c1");
		assert.equal(textOf(field("Front")), "What pumps blood?");
		assert.equal(deps.store.readCards().find((c) => c.id === "c1")!.fields.Front, "What pumps blood?", "nothing was saved behind the learner's back");
		assert.equal(posts.length, 0);
	});

	it("with several cards selected there is no editor", async () => {
		await mount();
		await selectCard("c1");
		await click($$("cards-row")[2]!, { shiftKey: true });
		assert.equal($("card-editor"), null);
		assert.ok($("cards-detail-many"));
	});
});

describe("what the editor sends", () => {
	const detail = () => readCard("c2", NOW, { store: createMemoryStudyStore({ courses: COURSES, cards: CARDS, reviews: REVIEWS }), mediaDir: "/nonexistent-media", jobNames: () => JOB_NAMES });
	const draft = (over: Partial<Parameters<typeof cardChanges>[1]> = {}) => ({ fields: detail().fields, tags: detail().tags, courseId: "anatomy", subdeck: "Heart", importance: "core" as const, ...over });

	it("nothing when nothing changed", () => {
		assert.equal(cardChanges(detail(), draft()), null);
	});

	it("a card with a mixed importance is not rewritten unless the learner picks one", () => {
		assert.equal(cardChanges(detail(), draft({ importance: "mixed" })), null);
		assert.deepEqual(cardChanges(detail(), draft({ importance: "good" })), { importance: "good" });
	});

	it("the tag list counts as changed by its order and spelling", () => {
		assert.deepEqual(cardChanges(detail(), draft({ tags: ["create::lecture_1::s004"] })), { tags: ["create::lecture_1::s004"] });
	});
});

// ─── many cards at once ──────────────────────────────────────────────────────

const dialog = () => $("cards-delete-dialog");
const selectRows = async (...cardIds: string[]) => {
	await selectCard(cardIds[0]!);
	for (const id of cardIds.slice(1)) await click($$("cards-row").find((r) => r.dataset.id === id)!, { metaKey: true });
};
const live = (id: string) => deps.store.readCards().find((c) => c.id === id);

describe("actions on many cards", () => {
	it("the bar says how many are selected; without a selection it is there but its buttons are off", async () => {
		await mount();
		assert.match($("cards-bulk")!.textContent!, /No cards selected/);
		for (const id of ["cards-bulk-move", "cards-bulk-tags", "cards-bulk-status", "cards-bulk-importance", "cards-bulk-delete"]) assert.equal(($(id) as HTMLButtonElement).disabled, true, id);
		await selectRows("c1", "c2", "c5");
		assert.match($("cards-bulk")!.textContent!, /3 cards:/);
		assert.equal(($("cards-bulk-delete") as HTMLButtonElement).disabled, false);
		await key($("cards-table"), "Escape");
		assert.match($("cards-bulk")!.textContent!, /No cards selected/);
		await selectCard("c1");
		assert.match($("cards-bulk")!.textContent!, /1 card:/, "one card gets the bar too");
		assert.ok($("card-editor"), "and the editor");
	});

	it("pauses and resumes the selection from the Status menu", async () => {
		await mount();
		await selectRows("c1", "c5");
		await click($("cards-bulk-status"));
		await click($("cards-bulk-suspend"));
		await settle(60);
		assert.deepEqual(posts.at(-1), { action: "suspend", ids: ["c1", "c5"] });
		assert.equal(live("c1")!.suspended, true);
		assert.equal(live("c5")!.suspended, true);
		assert.match($("cards-notice")!.textContent!, /Paused 2 cards\./);
		assert.match(rowText("c1"), /Paused/, "the table shows it");
		await click($("cards-bulk-status"));
		await click($("cards-bulk-unsuspend"));
		await settle(60);
		assert.equal(live("c1")!.suspended, undefined);
		assert.match($("cards-notice")!.textContent!, /Resumed 2 cards\./);
	});

	it("buries until tomorrow and unburies", async () => {
		await mount();
		await selectRows("c1", "c2");
		await click($("cards-bulk-status"));
		await click($("cards-bulk-bury"));
		await settle(60);
		assert.match($("cards-notice")!.textContent!, /Buried 2 cards until tomorrow/);
		assert.equal(live("c1")!.buriedUntil, "2026-11-13");
		await click($("cards-bulk-status"));
		await click($("cards-bulk-unbury"));
		await settle(60);
		assert.equal(live("c1")!.buriedUntil, undefined);
	});

	it("is:archived lists the archived cards (they are in no other search) and Status → Restore brings them back (2026-12)", async () => {
		bulkCards({ action: "archive", ids: ["c1", "c5"] }, NOW, deps);
		await mount();
		assert.ok(!rowIds().includes("c1"), "an archived card is not in the plain list");
		await act(async () => {
			root!.unmount();
		});
		host!.remove();
		await mount("is:archived");
		assert.deepEqual(rowIds().sort(), ["c1", "c5"]);
		await selectRows("c1", "c5");
		await click($("cards-bulk-status"));
		assert.match($("cards-bulk-unarchive")!.textContent!, /Restore.*from the archive/);
		await click($("cards-bulk-unarchive"));
		await settle(60);
		assert.ok($("restore-progress-dialog"), "c1 was studied: the screen asks first (2026-12)");
		assert.equal(posts.length, 0, "...and has sent nothing yet (the archive of c1 and c5 was set up outside the screen)");
		assert.match($("restore-progress-title")!.textContent!, /^Bring back 2 cards\?$/);
		await click($("restore-progress-keep"));
		await settle(60);
		assert.deepEqual(posts.at(-1), { action: "unarchive", ids: ["c1", "c5"], progress: "keep" });
		assert.equal(live("c1")!.archivedAt, undefined);
		assert.match($("cards-notice")!.textContent!, /Brought back 2 cards from the archive/);
		assert.deepEqual(rowIds(), [], "they leave the is:archived list");
	});

	it("Status → Restore: Start as new restarts the cards, says so, and its Undo gives the progress back; Cancel changes nothing (2026-12)", async () => {
		bulkCards({ action: "archive", ids: ["c1", "c2"] }, NOW, deps);
		await mount("is:archived");
		await selectRows("c1", "c2");
		await click($("cards-bulk-status"));
		await click($("cards-bulk-unarchive"));
		await settle(60);
		await click($("restore-progress-cancel"));
		await settle(60);
		assert.equal($("restore-progress-dialog"), null);
		assert.equal(posts.length, 0, "Cancel sends nothing");
		assert.ok(live("c1")!.archivedAt, "still in the archive");
		assert.equal(($("cards-bulk-status") as HTMLButtonElement).disabled, false, "the bar is free again");
		await click($("cards-bulk-status"));
		await click($("cards-bulk-unarchive"));
		await settle(60);
		await click($("restore-progress-new"));
		await settle(80);
		assert.deepEqual(posts.at(-1), { action: "unarchive", ids: ["c1", "c2"], progress: "reset" });
		assert.ok(live("c1")!.resetAt && live("c2")!.resetAt, "both begin again");
		assert.equal(live("c1")!.archivedAt, undefined);
		assert.match($("cards-notice")!.textContent!, /Brought back 2 cards as new\./);
		const reviews = deps.store.readReviews().length;
		await click($("cards-undo"));
		await settle(80);
		assert.deepEqual(posts.at(-1), { action: "unreset", ids: ["c1", "c2"] });
		assert.equal(live("c1")!.resetAt, undefined);
		assert.equal(live("c2")!.resetAt, undefined);
		assert.match($("cards-notice")!.textContent!, /Gave 2 cards their progress back\./);
		assert.equal(deps.store.readReviews().length, reviews, "the ledger is never touched");
		assert.equal($("cards-undo"), null, "one Undo, once");
	});

	it("Status → Restore on cards that were never studied asks nothing: it keeps (nothing to lose)", async () => {
		bulkCards({ action: "archive", ids: ["c5"] }, NOW, deps);
		await mount("is:archived");
		await selectRows("c5");
		await click($("cards-bulk-status"));
		await click($("cards-bulk-unarchive"));
		await settle(80);
		assert.equal($("restore-progress-dialog"), null);
		assert.deepEqual(posts.at(-1), { action: "unarchive", ids: ["c5"], progress: "keep" });
		assert.equal(live("c5")!.archivedAt, undefined);
		assert.equal($("cards-undo"), null, "kept: no Undo of 'as new'");
	});

	it("sets the importance of the selection to one of the four", async () => {
		await mount();
		await selectRows("c1", "c5");
		await click($("cards-bulk-importance"));
		assert.deepEqual([...document.querySelectorAll('[data-testid^="cards-bulk-importance-"]')].map((b) => b.getAttribute("data-testid")), ["cards-bulk-importance-core", "cards-bulk-importance-good", "cards-bulk-importance-detail", "cards-bulk-importance-none"]);
		await click($("cards-bulk-importance-detail"));
		await settle(60);
		assert.deepEqual(posts.at(-1), { action: "importance", importance: "detail", ids: ["c1", "c5"] });
		assert.deepEqual([live("c1")!.tier, live("c1")!.core, live("c5")!.tier], [3, false, 3]);
		assert.match($("cards-notice")!.textContent!, /Changed the importance of 2 cards/);
	});

	it("adds tags to the selection and takes them away again", async () => {
		await mount();
		await selectRows("c1", "c5");
		await click($("cards-bulk-tags"));
		const input = $("card-tag-input");
		await type(input, "Revise");
		await key(input, "Enter");
		await click($("cards-bulk-tags-add"));
		await settle(60);
		assert.deepEqual(posts.at(-1), { action: "tags-add", tags: ["Revise"], ids: ["c1", "c5"] });
		assert.deepEqual(live("c5")!.tags, ["Revise"]);
		assert.ok(live("c1")!.tags.includes("Revise"));
		assert.equal($("cards-bulk-tags-panel"), null, "the panel closes after the action");
		await click($("cards-bulk-tags"));
		await type($("card-tag-input"), "Revise");
		await key($("card-tag-input"), "Enter");
		await click($("cards-bulk-tags-remove"));
		await settle(60);
		assert.deepEqual(live("c5")!.tags, []);
		assert.match($("cards-notice")!.textContent!, /Removed tags from 2 cards/);
	});

	it("moves the selection to a course and a subdeck", async () => {
		await mount();
		await selectRows("c1", "c2");
		await click($("cards-bulk-move"));
		assert.equal(chosen($("cards-bulk-course")), "anatomy", "it starts at the course of the first selected card");
		await choose($("cards-bulk-course"), "physio");
		await type($("cards-bulk-subdeck"), "Kidney");
		await click($("cards-bulk-move-go"));
		await settle(60);
		assert.deepEqual(posts.at(-1), { action: "move", course: "physio", subdeck: "Kidney", ids: ["c1", "c2"] });
		assert.deepEqual([live("c1")!.courseId, live("c1")!.topic, live("c2")!.courseId], ["physio", "Kidney", "physio"]);
		assert.match($("cards-notice")!.textContent!, /Moved 2 cards\./);
		assert.match(rowText("c1"), /Physiology/);
	});

	it("a menu closes on Escape, and the selection stays", async () => {
		await mount();
		await selectRows("c1", "c2");
		await click($("cards-bulk-status"));
		assert.ok($("cards-bulk-suspend"));
		await act(async () => {
			document.dispatchEvent(Object.assign(new dom.window.Event("keydown", { bubbles: true, cancelable: true }), { key: "Escape" }));
		});
		assert.equal($("cards-bulk-suspend"), null);
		assert.match($("cards-count")!.textContent!, /2 selected/);
	});

	it("Delete asks first, says how many, and Cancel changes nothing", async () => {
		await mount();
		await selectRows("c1", "c2", "c5");
		await click($("cards-bulk-delete"));
		assert.match($("cards-delete-title")!.textContent!, /Delete 3 cards\?/);
		assert.match(dialog()!.textContent!, /review history stays/);
		assert.match(dialog()!.textContent!, /phone drops them/);
		await click($("cards-delete-cancel"));
		assert.equal(dialog(), null);
		assert.equal(posts.length, 0);
		assert.equal(deps.store.readCards().length, CARDS.length);
	});

	it("Escape closes the dialog and goes no further; the selection is still there", async () => {
		await mount();
		await selectRows("c1", "c2");
		await click($("cards-bulk-delete"));
		await act(async () => {
			document.dispatchEvent(Object.assign(new dom.window.Event("keydown", { bubbles: true, cancelable: true }), { key: "Escape" }));
		});
		assert.equal(dialog(), null);
		assert.match($("cards-count")!.textContent!, /2 selected/);
	});

	it("deletes after the confirmation, says so, and Undo brings the cards back with their history", async () => {
		await mount();
		await selectRows("c1", "c2", "c5");
		await click($("cards-bulk-delete"));
		await click($("cards-delete-confirm"));
		await settle(80);
		assert.deepEqual(posts.at(-1), { action: "delete", cause: "cards-screen", ids: ["c1", "c2", "c5"] });
		assert.equal(dialog(), null);
		assert.equal(deps.store.readCards().length, CARDS.length - 3);
		assert.deepEqual(rowIds().sort(), ["c3", "c4", "c6", "c7"], "gone from the table");
		assert.match($("cards-notice")!.textContent!, /Deleted 3 cards\./);
		assert.match($("cards-bulk")!.textContent!, /No cards selected/, "and nothing is selected any more");
		assert.ok($("cards-undo"));
		const reviews = deps.store.readReviews().length;
		await click($("cards-undo"));
		await settle(80);
		assert.deepEqual(posts.at(-1), { action: "restore", ids: ["c1", "c2", "c5"] });
		assert.equal(deps.store.readCards().length, CARDS.length);
		assert.equal(rowIds().length, CARDS.length);
		assert.match($("cards-notice")!.textContent!, /Brought back 3 cards\./);
		assert.equal($("cards-undo"), null, "one Undo, once");
		assert.equal(deps.store.readReviews().length, reviews);
	});

	it("archives the selection, says so, and Undo brings the cards back (no dialog: nothing is lost)", async () => {
		await mount();
		await selectRows("c1", "c2", "c5");
		await click($("cards-bulk-status"));
		await click($("cards-bulk-archive"));
		await settle(80);
		assert.deepEqual(posts.at(-1), { action: "archive", ids: ["c1", "c2", "c5"] });
		assert.equal(dialog(), null, "no question asked");
		assert.equal(deps.store.readCards().length, CARDS.length, "nothing deleted");
		assert.deepEqual(rowIds().sort(), ["c3", "c4", "c6", "c7"], "gone from the table");
		assert.match($("cards-notice")!.textContent!, /Archived 3 cards\./);
		assert.match($("cards-bulk")!.textContent!, /No cards selected/);
		const reviews = deps.store.readReviews().length;
		await click($("cards-undo"));
		await settle(80);
		assert.deepEqual(posts.at(-1), { action: "unarchive", ids: ["c1", "c2", "c5"], progress: "keep" }, "the Undo of an archive keeps the progress and asks nothing");
		assert.equal(dialog(), null);
		assert.equal($("restore-progress-dialog"), null);
		assert.equal(rowIds().length, CARDS.length);
		assert.match($("cards-notice")!.textContent!, /Brought back 3 cards from the archive\./);
		assert.equal($("cards-undo"), null, "one Undo, once");
		assert.equal(deps.store.readReviews().length, reviews);
	});

	it("the Delete key on the table asks too (Backspace as well)", async () => {
		await mount();
		await selectCard("c4");
		await key($("cards-table"), "Delete");
		assert.match($("cards-delete-title")!.textContent!, /Delete this card\?/);
		await click($("cards-delete-cancel"));
		await key($("cards-table"), "Backspace");
		assert.ok(dialog());
		await click($("cards-delete-confirm"));
		await settle(80);
		assert.equal(live("c4"), undefined);
		assert.match($("cards-notice")!.textContent!, /Deleted 1 card\./);
	});

	it("Delete with nothing selected does nothing", async () => {
		await mount();
		await key($("cards-table"), "Delete");
		assert.equal(dialog(), null);
	});

	it("a refused action shows the reason in the line and changes nothing", async () => {
		await mount();
		await selectRows("c1");
		await click($("cards-bulk-move"));
		await choose($("cards-bulk-course"), "physio");
		await type($("cards-bulk-subdeck"), "x".repeat(81));
		await click($("cards-bulk-move-go"));
		await settle(60);
		assert.match($("cards-notice")!.textContent!, /1-80 characters/);
		assert.equal(live("c1")!.courseId, "anatomy");
	});

	it("the notice can be dismissed", async () => {
		await mount();
		await selectRows("c1");
		await click($("cards-bulk-status"));
		await click($("cards-bulk-suspend"));
		await settle(60);
		await click($("cards-notice-dismiss"));
		assert.equal($("cards-notice"), null);
	});
});

describe("what the screen says after an action", () => {
	const r = (over: Partial<Parameters<typeof bulkNotice>[0]>) => bulkNotice({ action: "move", changed: 0, unchanged: 0, missing: 0, ...over });

	it("one card or many, and why the rest did not change", () => {
		assert.equal(r({ action: "suspend", changed: 1 }), "Paused 1 card.");
		assert.equal(r({ action: "suspend", changed: 3, unchanged: 1 }), "Paused 3 cards. 1 was already like that.");
		assert.equal(r({ action: "tags-add", changed: 2, unchanged: 2 }), "Added tags to 2 cards. 2 were already like that.");
		assert.equal(r({ action: "delete", changed: 5, missing: 2 }), "Deleted 5 cards. 2 not found (the list was out of date).");
	});

	it("nothing changed says so", () => {
		assert.equal(r({ action: "importance", unchanged: 4 }), "Nothing changed — the cards were already like that.");
		assert.equal(r({ action: "restore" }), "Nothing to bring back.");
		assert.equal(r({ action: "unarchive" }), "Nothing to bring back.");
		assert.equal(r({ action: "archive", unchanged: 2 }), "Nothing changed — the cards were already like that.");
		assert.equal(r({ action: "archive", changed: 1 }), "Archived 1 card.");
	});
});

describe("the duplicates dialog", () => {
	const dupes = () => $("cards-dupes-dialog");
	const groups = () => $$("cards-dupes-group");
	const keptIn = (group: HTMLElement) => [...group.querySelectorAll('[data-testid="cards-dupes-card"]')].filter((c) => (c as HTMLElement).dataset.keep === "true").length;
	const esc = () =>
		act(async () => {
			document.dispatchEvent(Object.assign(new dom.window.Event("keydown", { bubbles: true, cancelable: true }), { key: "Escape" }));
		});
	const daysAgo = (n: number) => new Date(NOW.getTime() - n * 86_400_000).toISOString();
	/** c1 (Anki, with reviews) has the same text in another spelling, and Physiology has an identical pair of its own. */
	const addDuplicates = () =>
		deps.store.upsertCards([
			card("d1", { topic: "Heart", fields: { Front: "what pumps blood", Back: "The heart." }, createdAt: daysAgo(1) }),
			card("p1", { courseId: "physio", fields: { Front: "Define the glomerular filtration rate", Back: "Volume filtered per minute" }, createdAt: daysAgo(5) }),
			card("p2", { courseId: "physio", fields: { Front: "Define the glomerular filtration rate", Back: "Volume filtered per minute" }, createdAt: daysAgo(2) }),
		]);
	const open = async () => {
		await click($("cards-dupes-open"));
		await settle(80);
	};

	it("opens on the first course, scans it and shows each group with the suggested card marked", async () => {
		addDuplicates();
		await mount();
		await open();
		assert.ok(dupes());
		assert.equal(($("cards-dupes-course") as HTMLSelectElement).options.length, 2);
		assert.match(requests.at(-1)!, /^\/api\/cards\/duplicates\?course=anatomy&threshold=0\.8$/);
		assert.match($("cards-dupes-summary")!.textContent!, /1 group of similar cards among 6 in Anatomy/);
		assert.equal(groups().length, 1);
		assert.match(groups()[0]!.textContent!, /Identical.*2 cards/);
		const rows = $$("cards-dupes-card");
		assert.equal(rows.length, 2);
		assert.match(rows[0]!.textContent!, /What pumps blood\?/);
		assert.equal(rows[0]!.dataset.keep, "true", "the card with the reviews is the keeper");
		assert.equal(rows[1]!.dataset.keep, "false");
		assert.match(rows[0]!.textContent!, /Anki.*\d+ reviews/);
		assert.match(rows[1]!.textContent!, /Manual.*never answered/);
		assert.match($("cards-dupes-delete")!.textContent!, /Delete the others \(1 card\)/);
	});

	it("marks the words a card has that the others of its group do not; identical cards have nothing marked", async () => {
		deps.store.upsertCards([
			card("n1", { fields: { Front: "Which muscles form the rotator cuff of the shoulder joint", Back: "Supraspinatus, infraspinatus, teres minor, subscapularis" } }),
			card("n2", { fields: { Front: "Which four muscles form the rotator cuff of the shoulder", Back: "Supraspinatus, infraspinatus, teres minor, subscapularis" } }),
		]);
		await mount();
		await open();
		assert.equal(groups().length, 1);
		assert.match(groups()[0]!.textContent!, /8\d% alike/);
		assert.deepEqual($$("cards-dupes-diff").map((m) => m.textContent), ["joint", "four"]);
		addDuplicates();
		await choose($("cards-dupes-threshold"), "1");
		await settle(80);
		assert.equal($$("cards-dupes-diff").length, 0, "no similar groups at 100%: only the identical pair of c1 is left, and it has nothing to mark");
		assert.equal(groups().length, 1);
	});

	it("starts on the course of the selected card", async () => {
		addDuplicates();
		await mount();
		await selectCard("c5");
		await open();
		assert.equal(($("cards-dupes-course") as HTMLSelectElement).value, "physio");
		assert.match(requests.at(-1)!, /course=physio/);
		assert.match(groups()[0]!.textContent!, /Define the glomerular filtration rate/);
		assert.equal($$("cards-dupes-card").length, 2);
		assert.match($$("cards-dupes-card")[0]!.textContent!, /Manual.*never answered/);
		assert.equal($$("cards-dupes-card")[0]!.dataset.keep, "true", "the older card (p1) is the keeper when neither has reviews");
		assert.equal($$("cards-dupes-card")[1]!.dataset.keep, "false");
	});

	it("choosing another keeper changes which cards would go; Keep all deletes nothing", async () => {
		addDuplicates();
		await mount();
		await open();
		await click($$("cards-dupes-keep")[1]!);
		assert.equal($$("cards-dupes-card")[1]!.dataset.keep, "true");
		assert.equal($$("cards-dupes-card")[0]!.dataset.keep, "false");
		assert.equal(keptIn(groups()[0]!), 1);
		assert.match($("cards-dupes-delete")!.textContent!, /\(1 card\)/);
		await click($("cards-dupes-keep-all"));
		assert.equal(keptIn(groups()[0]!), 0);
		assert.equal(($("cards-dupes-delete") as HTMLButtonElement).disabled, true);
		assert.equal($("cards-dupes-delete")!.textContent!.trim(), "Delete the others");
	});

	it("another course or another strictness scans again", async () => {
		addDuplicates();
		await mount();
		await open();
		await choose($("cards-dupes-course"), "physio");
		await settle(80);
		assert.match(requests.at(-1)!, /course=physio&threshold=0\.8/);
		assert.match($("cards-dupes-summary")!.textContent!, /1 group of similar cards among 4 in Physiology/);
		await choose($("cards-dupes-threshold"), "1");
		await settle(80);
		assert.match(requests.at(-1)!, /course=physio&threshold=1/);
		assert.equal(groups().length, 1);
	});

	it("a course with no duplicates says so and has nothing to delete", async () => {
		await mount();
		await open();
		assert.equal(groups().length, 0);
		assert.match($("cards-dupes-summary")!.textContent!, /No duplicates among the 5 cards of Anatomy\./);
		assert.equal(($("cards-dupes-delete") as HTMLButtonElement).disabled, true);
	});

	it("deleting asks first; after the confirmation the others go, the group is gone, and Undo brings them back", async () => {
		addDuplicates();
		await mount();
		await open();
		await click($("cards-dupes-delete"));
		assert.match($("cards-delete-title")!.textContent!, /Delete this card\?/);
		await click($("cards-delete-cancel"));
		assert.equal(posts.length, 0, "cancel changes nothing");
		assert.ok(dupes(), "and the dialog stays");
		await click($("cards-dupes-delete"));
		await click($("cards-delete-confirm"));
		await settle(80);
		assert.deepEqual(posts.at(-1), { action: "delete", cause: "duplicates", ids: ["d1"] });
		assert.equal(live("d1"), undefined);
		assert.ok(live("c1"), "the keeper stays");
		assert.equal($("cards-delete-dialog"), null);
		assert.equal(groups().length, 0, "scanned again: nothing left");
		assert.match($("cards-dupes-notice")!.textContent!, /Deleted 1 card\./);
		assert.ok(!rowIds().includes("d1"), "the table behind it read again");
		await click($("cards-dupes-undo"));
		await settle(80);
		assert.deepEqual(posts.at(-1), { action: "restore", ids: ["d1"] });
		assert.ok(live("d1"));
		assert.equal(groups().length, 1, "back, and found again");
		assert.match($("cards-dupes-notice")!.textContent!, /Brought back 1 card\./);
		assert.equal($("cards-dupes-undo"), null, "one Undo, once");
	});

	it("deletes the unchosen cards of every group at once, and nothing of a group that is kept whole", async () => {
		addDuplicates();
		const asked = { Front: "Which vessel carries blood from the left ventricle", Back: "Aorta" };
		deps.store.upsertCards([card("d2", { fields: asked }), card("d3", { fields: asked }), card("d4", { fields: asked })]);
		await mount();
		await open();
		assert.equal(groups().length, 2);
		assert.match(groups()[0]!.textContent!, /3 cards/, "the bigger group first");
		assert.match($("cards-dupes-delete")!.textContent!, /\(3 cards\)/, "2 + 1");
		await click($$("cards-dupes-keep-all")[0]!);
		assert.match($("cards-dupes-delete")!.textContent!, /\(1 card\)/);
		await click($("cards-dupes-delete"));
		await click($("cards-delete-confirm"));
		await settle(80);
		assert.deepEqual(posts.at(-1), { action: "delete", cause: "duplicates", ids: ["d1"] });
		assert.ok(live("d2") && live("d3") && live("d4"), "the group kept whole is untouched");
	});

	it("one Escape closes the confirmation, the next closes the dialog", async () => {
		addDuplicates();
		await mount();
		await open();
		await click($("cards-dupes-delete"));
		assert.ok($("cards-delete-dialog"));
		await esc();
		assert.equal($("cards-delete-dialog"), null);
		assert.ok(dupes(), "the dialog under it stays");
		await esc();
		assert.equal(dupes(), null);
		assert.equal(posts.length, 0);
	});

	it("closes with the button, and the table behind is untouched", async () => {
		addDuplicates();
		await mount();
		await open();
		await click($("cards-dupes-done"));
		assert.equal(dupes(), null);
		assert.equal(posts.length, 0);
		assert.equal(rowIds().length, CARDS.length + 3);
	});

	it("a refused scan shows the reason", async () => {
		addDuplicates();
		await mount();
		await open();
		const real = globalThis.fetch;
		globalThis.fetch = (async () => new Response(JSON.stringify({ error: "Unknown course" }), { status: 404, headers: { "Content-Type": "application/json" } })) as typeof fetch;
		await choose($("cards-dupes-course"), "physio");
		await settle(80);
		globalThis.fetch = real;
		assert.match($("cards-dupes-error")!.textContent!, /Unknown course/);
		assert.equal(($("cards-dupes-delete") as HTMLButtonElement).disabled, true);
	});
});

describe("the New card dialog", () => {
	const dialog = () => $("cards-new-dialog");
	const area = (name: "front" | "back" | "extra") => $(`cards-new-${name}`) as HTMLTextAreaElement;
	const addButton = () => $("cards-new-add") as HTMLButtonElement;
	const esc = () =>
		act(async () => {
			document.dispatchEvent(Object.assign(new dom.window.Event("keydown", { bubbles: true, cancelable: true }), { key: "Escape" }));
		});
	const open = async () => {
		await click($("cards-new-open"));
		assert.ok(dialog(), "the dialog opened");
	};
	const newest = () => deps.store.readCards().filter((c) => c.id.startsWith("man_"));

	it("opens on the course of the selected card with Add off until a question and an answer are typed", async () => {
		await mount();
		await selectCard("c5");
		await open();
		assert.equal(chosen($("cards-new-course")), "physio");
		assert.equal(addButton().disabled, true);
		await type(area("front"), "What is the GFR?");
		assert.equal(addButton().disabled, true, "no answer yet");
		await type(area("back"), "About 120 ml/min");
		assert.equal(addButton().disabled, false);
	});

	it("adds the card, keeps the dialog open with the place kept and the texts cleared, and the table shows the card", async () => {
		await mount();
		await open();
		await type(area("front"), "Which nerve moves the diaphragm?");
		await type(area("back"), "The **phrenic** nerve");
		await type($("cards-new-subdeck"), "Lungs");
		await type($("card-tag-input"), "Exam");
		await key($("card-tag-input"), "Enter");
		await choose($("cards-new-importance"), "core");
		await click(addButton());
		assert.deepEqual(posts[0], {
			course: "anatomy",
			subdeck: "Lungs",
			front: "Which nerve moves the diaphragm?",
			back: "The **phrenic** nerve",
			extra: "",
			reverse: false,
			tags: ["Exam"],
			importance: "core",
		});
		assert.match($("cards-new-status")!.textContent!, /^Added 1 card to Anatomy · Lungs\.$/);
		assert.deepEqual([textOf(area("front")), textOf(area("back"))], ["", ""]);
		assert.equal(($("cards-new-subdeck") as HTMLInputElement).value, "Lungs");
		assert.deepEqual($$("card-tag").map((t) => t.textContent), ["Exam"]);
		assert.equal(addButton().disabled, true);
		const [made] = newest();
		assert.equal(made!.fields.Back, "The <b>phrenic</b> nerve");
		assert.equal(made!.tier, 1);
		await settle(80);
		assert.match($("cards-count")!.textContent!, /8 cards/);
		assert.ok(rowIds().includes(made!.id), "the table read the ledger again");
	});

	it("both ways makes two cards and says so; ⌘/Ctrl+Enter adds like the button", async () => {
		await mount();
		await open();
		await type(area("front"), "Which foramen carries the maxillary nerve?");
		await type(area("back"), "Foramen rotundum");
		// linkedom does not toggle a checkbox on click: set it, then click (React's change event sees the new state)
		($("cards-new-reverse") as HTMLInputElement).checked = true;
		await click($("cards-new-reverse"));
		await act(async () => {
			dialog()!.dispatchEvent(Object.assign(new dom.window.Event("keydown", { bubbles: true, cancelable: true }), { key: "Enter", metaKey: true }));
		});
		await settle();
		assert.equal(posts[0]!.reverse, true);
		assert.match($("cards-new-status")!.textContent!, /^Added 2 cards to Anatomy\.$/);
		assert.deepEqual(newest().map((c) => c.variant), [0, 1]);
	});

	it("a refused card shows the reason and keeps what was typed", async () => {
		await mount();
		await open();
		await type(area("front"), "x".repeat(20_001));
		await type(area("back"), "A");
		await click(addButton());
		assert.match($("cards-new-error")!.textContent!, /question is too long/);
		assert.equal(textOf(area("back")), "A");
		assert.equal(newest().length, 0);
	});

	it("Esc closes an empty dialog at once; with text it asks first, Esc keeps editing, Discard closes", async () => {
		await mount();
		await open();
		await esc();
		assert.equal(dialog(), null);

		await open();
		await type(area("front"), "Half a question");
		await esc();
		assert.ok(dialog() && $("cards-new-discard-ask"), "asks");
		await esc();
		assert.equal($("cards-new-discard-ask"), null, "Esc is 'keep editing'");
		assert.equal(textOf(area("front")), "Half a question");
		await click($("cards-new-done"));
		await click($("cards-new-discard"));
		assert.equal(dialog(), null);
		assert.equal(posts.length, 0);

		await open();
		await type(area("front"), "Q");
		await click($("cards-new-close"));
		await click($("cards-new-keep"));
		assert.ok(dialog());
	});

	it("without a course it says so and offers nothing to type into", async () => {
		deps = { ...deps, store: createMemoryStudyStore({ courses: [], cards: [], reviews: [] }) };
		await mount();
		await open();
		assert.ok($("cards-new-nocourse"));
		assert.equal($("cards-new-front"), null);
	});
});

// ─── exams (2026-12) ─────────────────────────────────────────────────────────

describe("exams on the Cards screen", () => {
	const withExams = () => {
		const [anat, physio] = deps.store.readCourses();
		deps.store.upsertCourse({ ...anat!, exams: [{ id: "e1", name: "Anatomy exam", date: "2026-12-11", bufferDays: 3, createdAt: NOW.toISOString() }, { id: "e2", name: "Anatomy final", date: "2027-02-01", bufferDays: 3, createdAt: NOW.toISOString() }] });
		deps.store.upsertCourse({ ...physio!, exams: [{ id: "p1", name: "Physiology exam", date: "2026-12-18", bufferDays: 3, createdAt: NOW.toISOString() }] });
		const c2 = live("c2")!;
		deps.store.upsertCard({ ...c2, inheritedExams: ["e1"] });
	};
	const tickBox = async (el: Element | undefined) => {
		assert.ok(el, "the checkbox exists");
		await act(async () => {
			const box = el as HTMLInputElement;
			box.checked = !box.checked;
			box.dispatchEvent(new dom.window.Event("click", { bubbles: true }));
		});
		await settle();
	};
	const examBox = (id: string) => $$("cards-bulk-exam").find((b) => b.getAttribute("data-exam") === id);

	it("lists a card's exams in the Exams column and finds them with exam:", async () => {
		withExams();
		await mount('exam:"Anatomy exam"');
		assert.deepEqual($$("cards-row").map((r) => r.dataset.id), ["c2"]);
		assert.match(rowText("c2"), /Anatomy exam/);
	});

	it("adds the selected cards to exams of their own courses and takes them out again", async () => {
		withExams();
		await mount();
		await selectRows("c1", "c5");
		await click($("cards-bulk-exams"));
		assert.deepEqual($$("cards-bulk-exam").map((b) => b.getAttribute("data-exam")), ["e1", "e2", "p1"], "the exams of both courses, nearest first in each");
		await tickBox(examBox("e2"));
		await tickBox(examBox("p1"));
		await click($("cards-bulk-exams-add"));
		await settle(60);
		assert.deepEqual(posts.at(-1), { action: "exams-add", exams: ["e2", "p1"], ids: ["c1", "c5"] });
		assert.deepEqual([live("c1")!.exams, live("c5")!.exams], [["e2"], ["p1"]]);
		assert.match($("cards-notice")!.textContent!, /Added 2 cards to the chosen exams/);
		await click($("cards-bulk-exams"));
		await tickBox(examBox("e2"));
		await click($("cards-bulk-exams-remove"));
		await settle(60);
		assert.equal(live("c1")!.exams, undefined);
		assert.deepEqual(live("c5")!.exams, ["p1"]);
	});

	it("the editor ticks the card's own exams and shows those from its PDF grey, not to be unticked", async () => {
		withExams();
		await mount();
		await selectCard("c2");
		const inherited = $$("card-exam-inherited");
		assert.equal(inherited.length, 1);
		assert.match(inherited[0]!.textContent!, /Anatomy exam.*from Cardio Lecture 1\.pdf/);
		assert.equal((inherited[0]!.querySelector("input") as HTMLInputElement).disabled, true);
		const own = $$("card-exam");
		assert.deepEqual(own.map((b) => [b.getAttribute("data-exam"), (b as HTMLInputElement).checked]), [["e2", false]]);
		await tickBox(own[0]);
		await click(saved());
		await settle(60);
		assert.deepEqual(posts.at(-1), { id: "c2", exams: ["e2"] });
		assert.deepEqual(live("c2")!.exams, ["e2"]);
		assert.deepEqual(live("c2")!.inheritedExams, ["e1"]);
	});
});
