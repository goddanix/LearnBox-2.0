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
import type { CardPageRow, CardPageView as PageView, CardRedrawResult } from "../src/core/contracts/cards.ts";
import { createMemoryStudyStore } from "../src/core/memory-study-store.ts";
import { StudyInputError } from "../src/core/study-engine.ts";
import { readCard, type BrowseDeps } from "../src/server/cards.ts";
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
	};
	if (n === 4) {
		const cards = [
			row({ id: "p004-c01", number: 1, tier: 1, fate: "mine", studyCardId: "c2", question: "The aorta leaves the …", sourceBox: [0.1, 0.2, 0.9, 0.3] }),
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
});
