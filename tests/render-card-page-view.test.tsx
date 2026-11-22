/**
 * The page view of the Cards screen (Learnbox 2.0, 2026-11), in a live linkedom page. The page answers (`GET /api/cards/page`) are built by
 * hand — the server side has its own tests — and the card of a row in the collection is the real `readCard` over the small collection of
 * tests/helpers/card-fixtures.ts.
 */
import { dom } from "./helpers/linkedom-page.ts";
import React, { act } from "react";
(globalThis as Record<string, unknown>).React = React;

import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, it } from "node:test";
import { createRoot, type Root } from "react-dom/client";
import { CardPageView } from "../components/cards/card-page-view.tsx";
import type { CardPageAdded, CardPageRow, CardPageView as PageView, CardRedrawResult } from "../src/core/contracts/cards.ts";
import { createMemoryStudyStore } from "../src/core/memory-study-store.ts";
import { StudyInputError } from "../src/core/study-engine.ts";
import { cardCounters, readCard, type BrowseDeps } from "../src/server/cards.ts";
import { CARDS, COURSES, JOB_NAMES, NOW, REVIEWS } from "./helpers/card-fixtures.ts";

const originalFetch = globalThis.fetch;
let root: Root | undefined;
let host: HTMLDivElement | undefined;
let requests: string[] = [];
let deps: BrowseDeps;
let posts: Array<{ path: string; body: Record<string, unknown> }> = [];
/** Set once a redraw went through: the pages then come back with current masks. */
let redrawn = false;
/** What the next redraw answers, and a gate that holds the answer back until a test lets it through. */
let redrawAnswer: CardRedrawResult;
let gate: Promise<void> = Promise.resolve();
/** A card was added on page 4 (the page then lists it), and what the next add answers. */
let added = false;
let addAnswer: CardPageAdded;
let addFails: string | null = null;

const row = (over: Partial<CardPageRow> & Pick<CardPageRow, "id" | "number">): CardPageRow => ({
	type: "basic",
	tier: 2,
	question: "A question?",
	answer: "An answer.",
	fate: "draft",
	studyCardId: null,
	sourceBox: null,
	maskBox: null,
	figureBox: null,
	outdated: false,
	gaps: false,
	...over,
});

const PAGES = [4, 5, 12];

/** Page 4 holds one card of each fate; 5 was skipped; 12 holds a single draft. */
function pageOf(n: number): PageView {
	const base = {
		jobId: "j1",
		jobName: "Cardio Lecture 1",
		page: n,
		pages: PAGES,
		imageUrl: `/api/create/jobs/j1/pages/${n}/image`,
		skipped: false,
		outdated: 0,
		masks: 0,
		jobMasks: 1,
		jobOutdated: redrawn ? 0 : 1,
		defaults: n === 4 ? { courseId: "anatomy", subdeck: "Heart" } : null,
	};
	if (n === 4) {
		const cards = [
			row({ id: "p004-c01", number: 1, tier: 1, fate: "mine", studyCardId: "c2", question: "The aorta leaves the …", sourceBox: [0.1, 0.2, 0.9, 0.3], gaps: true }),
			row({
				id: "p004-c02",
				number: 2,
				type: "image_occlusion",
				question: "Name the structure",
				answer: "Aorta",
				maskBox: [0.2, 0.5, 0.3, 0.55],
				figureBox: [0.1, 0.4, 0.9, 0.9],
				outdated: !redrawn,
			}),
			row({ id: "p004-c03", number: 3, tier: 3, fate: "removed", question: "A card that was deleted?", answer: "Yes.", sourceBox: [0.1, 0.6, 0.9, 0.7] }),
		];
		if (added) cards.push(row({ id: "p004-c04", number: 4, fate: "mine", studyCardId: "c3", question: "A card added by hand?", sourceBox: [0.1, 0.8, 0.9, 0.9] }));
		return { ...base, topic: "The heart", cards, outdated: redrawn ? 0 : 1, masks: 1 };
	}
	if (n === 5) return { ...base, topic: "Contents", skipped: true, cards: [] };
	if (n === 8) return { ...base, topic: "Nothing yet", cards: [] };
	if (n === 12) return { ...base, topic: "Valves", cards: [row({ id: "p012-c01", number: 1, question: "Which valve closes first?", sourceBox: [0.1, 0.1, 0.9, 0.2] })] };
	throw new StudyInputError("Unknown page", 404);
}

beforeEach(() => {
	requests = [];
	posts = [];
	redrawn = false;
	added = false;
	addFails = null;
	addAnswer = { id: "p004-c04", cardIds: ["c3"], courseId: "anatomy", subdeck: "Heart", redrawn: [] };
	gate = Promise.resolve();
	redrawAnswer = { jobId: "j1", pages: [4], pictures: 1, cards: 1, busy: [], failed: [], undo: [{ id: "c2", QuestionImage: '<img src="old_q.png">', AnswerImage: '<img src="old_a.png">' }] };
	deps = { store: createMemoryStudyStore({ courses: COURSES, cards: CARDS, reviews: REVIEWS }), mediaDir: "/nonexistent-media", jobNames: () => JOB_NAMES };
	globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
		const url = new URL(String(input), "http://test");
		requests.push(url.pathname + url.search);
		const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
		try {
			if (url.pathname === "/api/cards/redraw" && init?.method === "POST") {
				posts.push({ path: url.pathname, body: JSON.parse(String(init.body)) });
				await gate;
				redrawn = true;
				return json(redrawAnswer);
			}
			if (url.pathname === "/api/cards/facets") return json(cardCounters(NOW, deps));
			if (url.pathname === "/api/cards/page/card" && init?.method === "POST") {
				posts.push({ path: url.pathname, body: JSON.parse(String(init.body)) });
				if (addFails) return json({ error: addFails }, 400);
				added = true;
				return json(addAnswer);
			}
			if (url.pathname === "/api/cards/redraw/undo" && init?.method === "POST") {
				posts.push({ path: url.pathname, body: JSON.parse(String(init.body)) });
				redrawn = false;
				return json({ restored: 1, missing: 0 });
			}
			if (url.pathname === "/api/cards/page") {
				if (url.searchParams.get("job") !== "j1") return json({ error: "Unknown job" }, 404);
				return json(pageOf(Number(url.searchParams.get("page"))));
			}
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
const click = async (el: Element | null) => {
	await act(async () => {
		(el as HTMLElement).dispatchEvent(new dom.window.Event("click", { bubbles: true, cancelable: true }));
	});
	await settle();
};
const pressKey = async (k: string) => {
	await act(async () => {
		window.dispatchEvent(Object.assign(new dom.window.Event("keydown", { bubbles: true, cancelable: true }), { key: k }));
	});
	await settle();
};
const markers = () => [...document.querySelectorAll('[data-testid="page-picture"] button')] as HTMLElement[];

async function mount(jobId = "j1", page = 4) {
	host = document.createElement("div");
	document.body.append(host);
	root = createRoot(host);
	await act(async () => root!.render(<CardPageView jobId={jobId} initialPage={page} />));
	await settle(80);
}

describe("the page view", () => {
	it("shows the page, its position among the pages and every card with its fate", async () => {
		await mount();
		assert.equal(requests[0], "/api/cards/page?job=j1&page=4");
		assert.match($("page-view-title")!.textContent!, /Cardio Lecture 1 · The heart/);
		assert.equal($("page-position")!.textContent, "Page 4 · 1 of 3");
		assert.equal(document.querySelector('[data-testid="page-picture"] img')!.getAttribute("src"), "/api/create/jobs/j1/pages/4/image");
		assert.equal($("page-count")!.textContent, "3 cards");
		assert.deepEqual($$("page-number-p004-c01").concat($$("page-number-p004-c02"), $$("page-number-p004-c03")).map((n) => n.textContent), ["1", "2", "3"]);
		assert.deepEqual(["p004-c01", "p004-c02", "p004-c03"].map((id) => $(`page-fate-${id}`)!.textContent), ["In collection", "Draft", "Removed"]);
		assert.ok($("page-outdated-p004-c02"), "the card with an old mask says so");
		assert.equal($("page-outdated-p004-c01"), null);
		assert.deepEqual(markers().map((m) => m.getAttribute("aria-label")), ["Card 1", "Card 2", "Card 3"], "one box per card on the picture");
		assert.equal($$("page-body-p004-c01").length, 0, "nothing is opened at first");
	});

	it("offers the gap editor for a whole-figure card and opens it big over the page", async () => {
		await mount();
		await click($("page-row-p004-c01")!.querySelector("button"));
		assert.ok($("page-edit-gaps-p004-c01"), "a gap card of the collection");
		await click($("page-row-p004-c02")!.querySelector("button"));
		assert.equal($("page-edit-gaps-p004-c02"), null, "a picture mask has no gaps");
		await click($("page-edit-gaps-p004-c01"));
		assert.ok($("gap-editor"));
		assert.ok(requests.includes("/api/create/jobs/j1/cards/p004-c01/gaps/edit"));
	});

	it("opening a card of the collection shows the real card; a draft shows its two lines", async () => {
		await mount();
		await click($("page-row-p004-c01")!.querySelector("button"));
		assert.equal($("page-body-p004-c01")!.querySelectorAll("iframe").length, 2, "front and back");
		assert.ok(requests.includes("/api/cards/c2"));
		assert.equal($("page-row-p004-c01")!.dataset.active, "true");

		await click($("page-row-p004-c02")!.querySelector("button"));
		const draft = $("page-body-p004-c02")!.textContent!;
		assert.match(draft, /Name the structure/);
		assert.match(draft, /Aorta/);
		assert.match(draft, /Not in your collection yet/);
		assert.equal($("page-body-p004-c02")!.querySelectorAll("iframe").length, 0);
		assert.equal(markers().length, 4, "the opened picture card also shows the part of the page its picture uses");

		await click($("page-row-p004-c03")!.querySelector("button"));
		assert.match($("page-body-p004-c03")!.textContent!, /has been deleted/);

		await click($("page-row-p004-c02")!.querySelector("button"));
		assert.equal($("page-body-p004-c02"), null, "a second click closes it again");
	});

	it("a box on the picture opens its card", async () => {
		await mount();
		await click(markers().find((m) => m.getAttribute("aria-label") === "Card 3")!);
		assert.ok($("page-body-p004-c03"));
		assert.equal($("page-row-p004-c03")!.dataset.active, "true");
	});

	it("Expand all opens every card, Collapse all closes them again", async () => {
		await mount();
		assert.equal($("page-expand-all")!.textContent, "Expand all");
		await click($("page-expand-all"));
		assert.equal($$("page-body-p004-c01").length + $$("page-body-p004-c02").length + $$("page-body-p004-c03").length, 3);
		assert.equal($("page-expand-all")!.textContent, "Collapse all");
		await click($("page-expand-all"));
		assert.equal($$("page-body-p004-c01").length + $$("page-body-p004-c02").length + $$("page-body-p004-c03").length, 0);
	});

	it("the arrows walk the pages the job has, starting fresh on each", async () => {
		await mount();
		await click($("page-expand-all"));
		assert.equal(($("page-prev") as HTMLButtonElement).disabled, true, "page 4 is the first");
		await click($("page-next"));
		assert.equal(requests.at(-1), "/api/cards/page?job=j1&page=5");
		assert.equal($("page-position")!.textContent, "Page 5 · 2 of 3");
		assert.ok($("page-skipped"), "a page the run skipped says why it has no cards");
		assert.equal($("page-expand-all"), null);
		await pressKey("ArrowRight");
		assert.equal($("page-position")!.textContent, "Page 12 · 3 of 3");
		assert.equal(($("page-next") as HTMLButtonElement).disabled, true);
		assert.equal($$("page-body-p012-c01").length, 0, "nothing carries over from the last page");
		await pressKey("ArrowLeft");
		assert.equal($("page-position")!.textContent, "Page 5 · 2 of 3");
		await click($("page-prev"));
		assert.equal($("page-position")!.textContent, "Page 4 · 1 of 3");
		assert.equal($$("page-body-p004-c01").length, 0, "the list is closed again after a round trip");
	});

	it("says so when a page has no cards, and when the page or the job is unknown", async () => {
		await mount("j1", 12);
		assert.equal($("page-count")!.textContent, "1 card");
		await act(async () => root!.unmount());
		host!.remove();
		await mount("j1", 8);
		assert.equal($("page-count")!.textContent, "No cards");
		assert.match($("page-empty")!.textContent!, /no cards on this page/);
		assert.equal($("page-skipped"), null);
		await act(async () => root!.unmount());
		host!.remove();
		await mount("j1", 99);
		assert.match($("page-view-error")!.textContent!, /Unknown page/);
		assert.equal($("page-cards"), null);
		await act(async () => root!.unmount());
		host!.remove();
		await mount("nope", 4);
		assert.match($("page-view-error")!.textContent!, /Unknown job/);
	});

	it("goes back to the Cards screen", async () => {
		await mount();
		assert.equal($("page-view-back")!.getAttribute("href"), "/cards");
	});

	describe("drawing the masks again", () => {
		it("says how many picture cards are behind, and draws the page or the whole PDF on a click", async () => {
			await mount();
			assert.match($("page-masks-text")!.textContent!, /1 picture card of this PDF was drawn with an older mask version \(1 on this page\)/);
			assert.equal(($("page-redraw") as HTMLButtonElement).disabled, false);

			await click($("page-redraw"));
			assert.deepEqual(posts, [{ path: "/api/cards/redraw", body: { job: "j1", page: 4 } }]);
			assert.match($("page-notice")!.textContent!, /Drew the masks of page 4 again \(1 picture\)\. 1 card in your collection shows the new pictures now\./);
			assert.match($("page-masks-text")!.textContent!, /drawn with the current rules/);
			assert.equal($("page-outdated-p004-c02"), null, "the page was read again");
			assert.equal(requests.filter((r) => r === "/api/cards/page?job=j1&page=4").length, 2);

			redrawn = false;
			redrawAnswer = { ...redrawAnswer, pages: [4, 5, 12], pictures: 6, cards: 0, undo: [] };
			await click($("page-redraw-all"));
			assert.deepEqual(posts.at(-1), { path: "/api/cards/redraw", body: { job: "j1" } });
			assert.match($("page-notice")!.textContent!, /Drew the masks of 3 pages again \(6 pictures\)\. Your cards already showed the same pictures\./);
			assert.equal($("page-undo"), null, "nothing changed in the collection: nothing to put back");
		});

		it("a page without masks cannot be drawn alone, the whole PDF still can", async () => {
			await mount("j1", 12);
			assert.equal(($("page-redraw") as HTMLButtonElement).disabled, true);
			assert.equal(($("page-redraw-all") as HTMLButtonElement).disabled, false);
		});

		it("holds the buttons while it draws, then re-reads a card that is open", async () => {
			await mount();
			await click($("page-row-p004-c01")!.querySelector("button"));
			const reads = () => requests.filter((r) => r === "/api/cards/c2").length;
			assert.equal(reads(), 1);
			let release!: () => void;
			gate = new Promise<void>((r) => (release = r));
			await act(async () => {
				$("page-redraw")!.dispatchEvent(new dom.window.Event("click", { bubbles: true, cancelable: true }));
			});
			assert.equal(($("page-redraw") as HTMLButtonElement).disabled, true);
			assert.equal(($("page-redraw-all") as HTMLButtonElement).disabled, true);
			assert.match($("page-masks-text")!.textContent!, /Drawing the masks/);
			await act(async () => release());
			await settle(80);
			assert.equal(($("page-redraw") as HTMLButtonElement).disabled, false);
			assert.equal(reads(), 2, "the open card was read again");
		});

		it("Undo puts the old pictures back and the page offers the redraw again", async () => {
			await mount();
			await click($("page-redraw"));
			await click($("page-undo"));
			assert.deepEqual(posts.at(-1), { path: "/api/cards/redraw/undo", body: { cards: redrawAnswer.undo } });
			assert.match($("page-notice")!.textContent!, /Put back the old pictures of 1 card\./);
			assert.equal($("page-undo"), null);
			assert.ok($("page-outdated-p004-c02"), "the page is read again: the card is behind once more");
		});

		it("reports a page that was busy and one that failed, and a refusal", async () => {
			await mount();
			redrawAnswer = { ...redrawAnswer, pages: [4], busy: [5], failed: [{ page: 12, error: "The PDF is no longer in the library." }] };
			await click($("page-redraw-all"));
			const text = $("page-notice")!.textContent!;
			assert.match(text, /Page 5 is being worked on and was left alone\./);
			assert.match(text, /Page 12 could not be drawn: The PDF is no longer in the library\./);
			assert.ok($("page-notice")!.className.includes("text-red-400"));
			await click($("page-notice-dismiss"));
			assert.equal($("page-notice"), null);

			const failing = globalThis.fetch;
			globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) =>
				String(input) === "/api/cards/redraw" ? new Response(JSON.stringify({ error: "This page has no picture masks to draw again" }), { status: 400 }) : failing(input, init)) as typeof fetch;
			await click($("page-redraw"));
			assert.match($("page-notice")!.textContent!, /no picture masks to draw again/);
		});

		it("shows no mask bar when the PDF has no mask cards", async () => {
			const real = globalThis.fetch;
			globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
				const res = await real(input, init);
				if (!String(input).startsWith("/api/cards/page")) return res;
				return new Response(JSON.stringify({ ...((await res.json()) as PageView), masks: 0, jobMasks: 0, jobOutdated: 0, outdated: 0 }), { status: 200 });
			}) as typeof fetch;
			await mount();
			assert.equal($("page-masks"), null);
		});
	});

	describe("adding a card on the page", () => {
		const addPanel = () => $("page-add");
		const formInputs = () => [...$("add-card-form")!.querySelectorAll("textarea")] as HTMLTextAreaElement[];
		/** The form's label box has no type attribute (a browser takes "text"; linkedom reports none, and React then ignores its input events). */
		const labelInput = () => {
			const el = $("add-card-form")!.querySelector("input") as HTMLInputElement;
			el.setAttribute("type", "text");
			return el;
		};
		const textOf = (el: HTMLTextAreaElement) => el.value || el.defaultValue;
		async function type(el: Element | null, value: string) {
			await act(async () => {
				Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el), "value")!.set!.call(el, value);
				el!.dispatchEvent(new dom.window.Event("input", { bubbles: true }));
			});
		}
		/** linkedom's select cannot report its value after an option is selected, so the value is pinned on the element. */
		async function choose(el: Element | null, value: string) {
			await act(async () => {
				for (const o of [...(el as HTMLSelectElement).options]) o.selected = o.value === value;
				Object.defineProperty(el, "value", { configurable: true, get: () => value });
				el!.dispatchEvent(new dom.window.Event("change", { bubbles: true }));
			});
			await settle();
		}
		const submit = async () => {
			await act(async () => {
				$("add-card-form")!.dispatchEvent(new dom.window.Event("submit", { bubbles: true, cancelable: true }));
			});
			await settle(80);
		};
		const open = async () => {
			await click($("page-add-toggle"));
			await settle(60);
			assert.ok(addPanel());
		};
		/** Drag a box on the page picture (the picture is 1000 × 1000 px here). */
		async function drag(from: [number, number], to: [number, number]) {
			const layer = $("page-tool-draw")!;
			(layer as unknown as { getBoundingClientRect: () => unknown }).getBoundingClientRect = () => ({ left: 0, top: 0, width: 1000, height: 1000, right: 1000, bottom: 1000 });
			(layer as unknown as { setPointerCapture: () => void }).setPointerCapture = () => undefined;
			const fire = (name: string, [x, y]: [number, number]) =>
				act(async () => {
					layer.dispatchEvent(Object.assign(new dom.window.Event(name, { bubbles: true, cancelable: true }), { clientX: x * 1000, clientY: y * 1000, pointerId: 1 }));
				});
			await fire("pointerdown", from);
			await fire("pointermove", to);
			await fire("pointerup", to);
			await settle();
		}

		it("opens above the list on the course and subdeck the page's cards are in", async () => {
			await mount();
			assert.equal(addPanel(), null);
			await open();
			assert.equal(($("page-add-course") as HTMLSelectElement).value, "anatomy");
			assert.equal(($("page-add-subdeck") as HTMLInputElement).value, "Heart");
			assert.equal(($("page-add-toggle") as HTMLElement).getAttribute("aria-expanded"), "true");
			await click($("page-add-toggle"));
			assert.equal(addPanel(), null, "the button closes it again");
		});

		it("sends a question card with its place, then shows it in the list and keeps the form open and empty", async () => {
			await mount();
			await open();
			const [front, back] = formInputs();
			await type(front!, "What is preload?");
			await type(back!, "The stretch before contraction.");
			await submit();
			assert.deepEqual(posts.at(-1), {
				path: "/api/cards/page/card",
				body: { job: "j1", page: 4, course: "anatomy", subdeck: "Heart", type: "basic", front: "What is preload?", back: "The stretch before contraction.", tier: 2 },
			});
			assert.equal($("page-notice")!.textContent!.replace(/Dismiss$/, ""), "Added 1 card to Anatomy · Heart.");
			assert.equal($("page-count")!.textContent, "4 cards");
			assert.equal($("page-row-p004-c04")!.dataset.active, "true", "the new card is the one shown");
			assert.ok(addPanel(), "the form stays for the next card");
			assert.deepEqual(formInputs().map(textOf), ["", ""]);
			assert.equal($("page-undo"), null);
		});

		it("another course starts without a subdeck, and a subdeck can be left empty", async () => {
			await mount();
			await open();
			await choose($("page-add-course"), "physio");
			assert.equal(($("page-add-subdeck") as HTMLInputElement).value, "");
			await choose($("add-card-type"), "basic_reversed");
			const [front, back] = formInputs();
			await type(front!, "GFR?");
			await type(back!, "120 ml/min");
			await submit();
			assert.deepEqual(posts.at(-1)!.body, { job: "j1", page: 4, course: "physio", subdeck: "", type: "basic_reversed", front: "GFR?", back: "120 ml/min", tier: 2 });
		});

		it("a picture mask: draw the area on the page (Esc stops drawing), see it as a new box, send it, and Undo the pictures that changed with it", async () => {
			await mount();
			await open();
			await choose($("add-card-type"), "image_occlusion");
			await type(labelInput(), "Mitral valve");
			await click($("pick-area"));
			assert.ok($("page-picking") && $("page-tool-draw"));
			await act(async () => {
				document.dispatchEvent(Object.assign(new dom.window.Event("keydown", { bubbles: true, cancelable: true }), { key: "Escape" }));
			});
			assert.equal($("page-picking"), null, "Esc stops drawing");
			assert.equal($("page-tool-draw"), null);

			await click($("pick-area"));
			await drag([0.3, 0.7], [0.4, 0.75]);
			assert.equal($("page-picking"), null);
			assert.ok(markers().some((m) => m.getAttribute("aria-label") === "Card new"), "the drawn area shows on the page");
			assert.match($("add-card-form")!.textContent!, /Area chosen/);

			addAnswer = { ...addAnswer, redrawn: [{ id: "c7", QuestionImage: '<img src="a.png">', AnswerImage: '<img src="b.png">' }] };
			await submit();
			const body = posts.at(-1)!.body as { bbox: number[]; label: string; type: string; figure?: unknown };
			assert.deepEqual([body.type, body.label, body.figure], ["image_occlusion", "Mitral valve", undefined]);
			assert.deepEqual(body.bbox.map((v) => Math.round(v * 100) / 100), [0.3, 0.7, 0.4, 0.75]);
			assert.equal(markers().some((m) => m.getAttribute("aria-label") === "Card new"), false, "the drawn area is a card now");
			assert.match($("page-notice")!.textContent!, /Added 1 card to Anatomy · Heart\. 1 other card of this figure shows the new mask now\./);

			await click($("page-undo"));
			assert.deepEqual(posts.at(-1), { path: "/api/cards/redraw/undo", body: { cards: addAnswer.redrawn } });
		});

		it("a refusal is shown in the form and nothing is added", async () => {
			await mount();
			await open();
			const [front, back] = formInputs();
			await type(front!, "Q?");
			await type(back!, "A");
			addFails = "The PDF is no longer in the library.";
			await submit();
			assert.match($("add-card-form")!.textContent!, /no longer in the library/);
			assert.equal($("page-notice"), null);
			assert.equal(added, false);
			assert.deepEqual(formInputs().map(textOf), ["Q?", "A"], "what was typed is kept");
		});

		it("turning the page closes the form", async () => {
			await mount();
			await open();
			await click($("page-next"));
			assert.equal(addPanel(), null);
		});

		it("with no course it says so and offers no form", async () => {
			const real = globalThis.fetch;
			globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) =>
				String(input) === "/api/cards/facets" ? new Response(JSON.stringify({ ...cardCounters(NOW, deps), courses: [] })) : real(input, init)) as typeof fetch;
			await mount();
			await open();
			assert.ok($("page-add-nocourse"));
			assert.equal($("add-card-form"), null);
		});
	});
});
