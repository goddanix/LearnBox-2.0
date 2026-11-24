/**
 * "Prepare first" for flashcards from a PDF (Learnbox 2.0, 2026-11): the form's second button, and — in the job — the pages with a
 * thumbnail each, Skip / Include again, "Create this page", Start, and the same buttons in the page view. A live linkedom page, the server's
 * answers faked.
 */
import { dom } from "./helpers/linkedom-page.ts";
import React, { act } from "react";
(globalThis as Record<string, unknown>).React = React;

import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import { createRoot, type Root } from "react-dom/client";
import { CardsJobDetail } from "../components/create/cards-job-detail.tsx";
import { NewCardsForm } from "../components/create/new-cards-form.tsx";
import { DEFAULT_CARD_SETTINGS } from "../src/core/index.ts";
import type { CardsJobDetail as CardsDetail, CreateJobSummary, LectureSource } from "../src/core/index.ts";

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
const $$ = (testid: string) => [...document.querySelectorAll(`[data-testid="${testid}"]`)] as HTMLElement[];
const settle = () => act(async () => { await new Promise((r) => setTimeout(r, 40)); });
const click = async (el: Element | null | undefined) => {
	assert.ok(el, "the element to click exists");
	await act(async () => { (el as HTMLElement).click(); });
	await settle();
};
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
const noop = () => {};

async function mount(node: React.ReactNode) {
	host = document.createElement("div");
	document.body.append(host);
	root = createRoot(host);
	await act(async () => root!.render(node));
	await settle();
}

interface Sent {
	url: string;
	method: string;
	body: Record<string, unknown> | null;
}
/** Answers per URL pattern (first match wins); records every request. */
function fakeServer(routes: [RegExp, (sent: Sent) => unknown][]): Sent[] {
	const sent: Sent[] = [];
	globalThis.fetch = (async (input: unknown, init?: RequestInit) => {
		const url = String(input);
		const entry: Sent = { url, method: init?.method ?? "GET", body: init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : null };
		sent.push(entry);
		for (const [pattern, answer] of routes) {
			if (!pattern.test(url)) continue;
			const out = answer(entry);
			return out instanceof Response ? out : json(out);
		}
		return json({ error: `unexpected ${url}` }, 404);
	}) as typeof fetch;
	return sent;
}

const lecture: LectureSource = { v: 1, id: "lec1", title: "Skull", fileName: "Skull.pdf", bytes: 1000, sha256: "x", pages: 5, addedAt: "2026-11-04T10:00:00.000Z", status: "stored" };

describe("the flashcard form: Create cards and Prepare first", () => {
	const made = { job: { id: "j1", kind: "cards" } };
	const open = (created: (job: unknown) => void = noop) => mount(<NewCardsForm lecture={lecture} onCreated={created} onCancel={noop} />);
	const submit = () => act(async () => void $("new-cards-form")!.dispatchEvent(new dom.window.Event("submit", { bubbles: true, cancelable: true })));

	it("Create cards starts at once, as before: no autostart in the request", async () => {
		const sent = fakeServer([[/\/api\/create\/jobs$/, () => made]]);
		const created: unknown[] = [];
		await open((job) => created.push(job));
		await submit();
		await settle();
		const post = sent.find((s) => s.method === "POST")!;
		assert.equal(post.url, "/api/create/jobs");
		assert.equal(post.body!.kind, "cards");
		assert.equal(post.body!.lectureId, "lec1");
		assert.equal("autostart" in post.body!, false);
		assert.deepEqual(created, [made.job]);
	});

	it("Prepare first makes the job without starting it, with the same settings", async () => {
		const sent = fakeServer([[/\/api\/create\/jobs$/, () => made]]);
		const created: unknown[] = [];
		await open((job) => created.push(job));
		assert.match($("new-cards-prepare")!.textContent ?? "", /Prepare first/);
		await click($("new-cards-prepare"));
		const post = sent.find((s) => s.method === "POST")!;
		assert.equal(post.body!.autostart, false);
		assert.equal(post.body!.kind, "cards");
		assert.equal(post.body!.lectureId, "lec1");
		assert.equal((post.body!.settings as Record<string, unknown>).density, "normal");
		assert.deepEqual(created, [made.job], "the job opens, like after Create cards");
	});

	it("shows a refusal and lets the learner try again", async () => {
		fakeServer([[/\/api\/create\/jobs$/, () => json({ error: "Unknown PDF — add it to the library first" }, 404)]]);
		await open();
		await click($("new-cards-prepare"));
		assert.match(document.body.textContent ?? "", /Unknown PDF/);
		assert.equal(($("new-cards-prepare") as HTMLButtonElement).disabled, false);
	});
});

const job = (over: Partial<CreateJobSummary> = {}): CreateJobSummary => ({
	id: "j1",
	kind: "cards",
	name: "Skull",
	state: "queued",
	running: false,
	createdAt: "2026-11-20T10:00:00.000Z",
	nPages: 3,
	total: 3,
	counts: { pending: 3, running: 0, done: 0, error: 0 },
	drafts: 0,
	adopted: 0,
	...over,
});
type PageStatus = "pending" | "running" | "done" | "error";
const page = (n: number, status: PageStatus = "pending", over: Partial<CardsDetail["pages"][number]> = {}): CardsDetail["pages"][number] => ({
	page: n,
	status,
	topic: status === "done" ? `Topic ${n}` : "",
	skipped: false,
	skipReason: "",
	cards: [],
	dropped: 0,
	...over,
});

describe("a job that has not started: the pages", () => {
	const courses = [{ id: "anat", name: "Anatomy" }];
	const detail = (pages = [page(1), page(2), page(3)], jobOver: Partial<CreateJobSummary> = {}): CardsDetail => ({ job: job(jobOver), settings: DEFAULT_CARD_SETTINGS, pages });
	const server = (d: CardsDetail) =>
		fakeServer([
			[/\/start$/, () => ({ started: true })],
			[/\/pages\/\d+$/, (s) => ({ page: Number(/pages\/(\d+)$/.exec(s.url)![1]), excluded: s.body?.skip === true })],
			[/\/pages\/\d+\/(image|thumb)$/, () => json({ error: "no picture in this test" }, 404)],
			[/^\/api\/create\/jobs\/j1$/, () => d],
		]);
	const open = () => mount(<CardsJobDetail jobId="j1" courses={courses} onBack={noop} onChanged={noop} onCourseAdded={noop} />);
	const rowOf = (n: number) => $$("job-page")[n - 1]!;
	const inRow = (n: number, testid: string) => rowOf(n).querySelector(`[data-testid="${testid}"]`) as HTMLButtonElement | null;
	const posts = (sent: Sent[]) => sent.filter((s) => s.method !== "GET");

	it("says it has not started, and offers Start (not Continue)", async () => {
		const sent = server(detail());
		await open();
		assert.match($("job-progress")!.textContent ?? "", /Not started yet/);
		assert.match($("job-progress")!.textContent ?? "", /0 of 3 pages/);
		assert.match($("job-resume")!.textContent ?? "", /^Start$/);
		await click($("job-resume"));
		assert.deepEqual(posts(sent).map((s) => [s.url, s.body]), [["/api/create/jobs/j1/start", {}]]);
	});

	it("a job that never ran has no “Run all pages again” next to Start", async () => {
		server(detail());
		await open();
		assert.ok($("job-resume"));
		assert.equal($("job-rerun-all"), null);
	});

	it("a paused job (stopped) still says Continue", async () => {
		server(detail([page(1, "done"), page(2)], { state: "stopped", counts: { pending: 1, running: 0, done: 1, error: 0 }, total: 2 }));
		await open();
		assert.match($("job-resume")!.textContent ?? "", /Continue/);
		assert.match($("job-progress")!.textContent ?? "", /Paused/);
	});

	it("every page has a thumbnail from its own route that opens the page", async () => {
		server(detail());
		await open();
		const thumbs = $$("page-thumb").map((b) => b.querySelector("img")!);
		assert.deepEqual(thumbs.map((i) => i.getAttribute("src")), [1, 2, 3].map((n) => `/api/create/jobs/j1/pages/${n}/thumb`));
		assert.ok(thumbs.every((i) => i.getAttribute("loading") === "lazy"), "loaded when scrolled into view");
		assert.equal($$("page-thumb")[1]!.getAttribute("aria-label"), "Look at page 2");
		await click($$("page-thumb")[1]);
		assert.match($("focus-page")!.textContent ?? "", /Page 2 of 3/);
		assert.equal(document.querySelector('[data-testid="cards-focus"] img')?.getAttribute("src"), "/api/create/jobs/j1/pages/2/image", "the page picture, made on the spot");
	});

	it("makes just one page: only that page goes to the start route", async () => {
		const sent = server(detail());
		await open();
		await click(inRow(2, "page-create"));
		assert.deepEqual(posts(sent).map((s) => [s.url, s.body]), [["/api/create/jobs/j1/start", { pages: [2] }]]);
	});

	it("Skip leaves a page out through the page route", async () => {
		const sent = server(detail());
		await open();
		await click(inRow(3, "page-skip"));
		const patch = posts(sent)[0]!;
		assert.deepEqual([patch.method, patch.url, patch.body], ["PATCH", "/api/create/jobs/j1/pages/3", { skip: true }]);
	});

	it("a page left out says so, can be taken back in, or made at once; it is not counted", async () => {
		const sent = server(detail([page(1), page(2, "pending", { excluded: true }), page(3)], { total: 2, counts: { pending: 2, running: 0, done: 0, error: 0 }, skippedByYou: 1 }));
		await open();
		assert.match($("job-progress")!.textContent ?? "", /0 of 2 pages · 0 drafts · 0 in your cards · 1 skipped by you/);
		assert.equal(rowOf(2).getAttribute("data-excluded"), "");
		assert.match(rowOf(2).textContent ?? "", /skipped by you/);
		assert.doesNotMatch(rowOf(2).textContent ?? "", /waiting/);
		assert.equal(rowOf(1).getAttribute("data-excluded"), null);
		assert.equal(inRow(2, "page-skip"), null, "it is out already");
		assert.match(inRow(2, "page-include")!.textContent ?? "", /Include again/);
		assert.ok(inRow(2, "page-create"), "naming it makes it");
		await click(inRow(2, "page-include"));
		assert.deepEqual([posts(sent)[0]!.method, posts(sent)[0]!.url, posts(sent)[0]!.body], ["PATCH", "/api/create/jobs/j1/pages/2", { skip: false }]);
		await click(inRow(2, "page-create"));
		assert.deepEqual(posts(sent).at(-1)!.body, { pages: [2] });
	});

	it("a page that is made has neither Skip nor Create this page; a failed one can be skipped", async () => {
		server(detail([page(1, "done"), page(2, "error", { }), page(3)], { state: "stopped", counts: { pending: 1, running: 0, done: 1, error: 1 }, total: 3 }));
		await open();
		assert.equal(inRow(1, "page-skip"), null);
		assert.equal(inRow(1, "page-create"), null);
		assert.ok(inRow(2, "page-skip"), "a failed page can be left out");
		assert.equal(inRow(2, "page-create"), null, "it has Try again instead");
		assert.match(rowOf(2).textContent ?? "", /Try again/);
	});

	it("while a run is going: a waiting page can still be skipped, but nothing can be started", async () => {
		server(detail([page(1, "running"), page(2), page(3, "done")], { state: "running", running: true, total: 3, counts: { pending: 1, running: 1, done: 1, error: 0 } }));
		await open();
		assert.ok($("job-stop"));
		assert.equal(inRow(1, "page-skip"), null, "the page Claude works on stays");
		assert.equal(inRow(1, "page-create"), null);
		assert.equal(inRow(2, "page-skip")!.disabled, false);
		assert.equal(inRow(2, "page-create")!.disabled, true, "one page on its own only when nothing runs");
		assert.equal(inRow(3, "page-skip"), null);
	});

	it("Run all pages again leaves the pages out alone", async () => {
		const sent = server(
			detail([page(1, "done"), page(2, "pending", { excluded: true }), page(3, "done")], { state: "done", total: 2, counts: { pending: 0, running: 0, done: 2, error: 0 }, skippedByYou: 1 }),
		);
		await open();
		await click($("job-rerun-all"));
		assert.match($("job-rerun-all-title")!.textContent ?? "", /Make all 2 pages again\?/);
		await click($("job-rerun-all-confirm"));
		assert.deepEqual(posts(sent).at(-1)!.body, { pages: [1, 3] });
	});

	it("nothing to start when every page is left out", async () => {
		server(detail([page(1, "pending", { excluded: true })], { total: 0, nPages: 1, counts: { pending: 0, running: 0, done: 0, error: 0 }, skippedByYou: 1 }));
		await open();
		assert.equal($("job-resume"), null);
		assert.equal($("job-rerun-all"), null);
	});

	it("shows the server's refusal when a page cannot be left out", async () => {
		fakeServer([
			[/\/pages\/\d+$/, () => json({ error: "Claude is working on this page right now" }, 409)],
			[/^\/api\/create\/jobs\/j1$/, () => detail()],
		]);
		await open();
		await click(inRow(1, "page-skip"));
		assert.match(document.body.textContent ?? "", /Claude is working on this page right now/);
	});
});

describe("the page view of a page that is not made yet", () => {
	const courses = [{ id: "anat", name: "Anatomy" }];
	const detail = (pages: CardsDetail["pages"], jobOver: Partial<CreateJobSummary> = {}): CardsDetail => ({ job: job(jobOver), settings: DEFAULT_CARD_SETTINGS, pages });
	const open = async (d: CardsDetail, n: number) => {
		const sent = fakeServer([
			[/\/start$/, () => ({ started: true })],
			[/\/pages\/\d+$/, () => ({ page: n, excluded: true })],
			[/^\/api\/create\/jobs\/j1$/, () => d],
		]);
		await mount(<CardsJobDetail jobId="j1" courses={courses} onBack={noop} onChanged={noop} onCourseAdded={noop} />);
		await click($$("page-thumb")[n - 1]);
		return sent;
	};
	const bodies = (sent: Sent[]) => sent.filter((s) => s.method !== "GET").map((s) => [s.method, s.url, s.body]);

	it("shows the page and offers Create this page and Skip this page", async () => {
		const sent = await open(detail([page(1), page(2)]), 2);
		assert.match($("cards-focus")!.textContent ?? "", /This page has not been processed yet/);
		assert.match($("focus-create")!.textContent ?? "", /Create this page/);
		assert.match($("focus-skip")!.textContent ?? "", /Skip this page/);
		await click($("focus-create"));
		assert.deepEqual(bodies(sent), [["POST", "/api/create/jobs/j1/start", { pages: [2] }]]);
	});

	it("Skip this page leaves it out", async () => {
		const sent = await open(detail([page(1), page(2)]), 1);
		await click($("focus-skip"));
		assert.deepEqual(bodies(sent), [["PATCH", "/api/create/jobs/j1/pages/1", { skip: true }]]);
	});

	it("a page left out says so, and offers Include again and Create this page instead of Skip", async () => {
		await open(detail([page(1, "pending", { excluded: true })], { total: 0, nPages: 1, skippedByYou: 1, counts: { pending: 0, running: 0, done: 0, error: 0 } }), 1);
		assert.match($("cards-focus")!.textContent ?? "", /You skipped this page/);
		assert.equal($("focus-skip"), null);
		assert.ok($("focus-include"));
		assert.ok($("focus-create"));
	});

	it("while a run is going: Create this page is off, Skip stays for a waiting page", async () => {
		await open(detail([page(1, "running"), page(2)], { state: "running", running: true, total: 2, counts: { pending: 1, running: 1, done: 0, error: 0 } }), 2);
		assert.equal(($("focus-create") as HTMLButtonElement).disabled, true);
		assert.equal(($("focus-skip") as HTMLButtonElement).disabled ?? false, false);
	});

	it("a made page has Run again, not Create this page or Skip", async () => {
		await open(detail([page(1, "done")], { state: "done", total: 1, nPages: 1, counts: { pending: 0, running: 0, done: 1, error: 0 } }), 1);
		assert.equal($("focus-create"), null);
		assert.equal($("focus-skip"), null);
		assert.match($("cards-focus")!.textContent ?? "", /Run again/);
	});
});
