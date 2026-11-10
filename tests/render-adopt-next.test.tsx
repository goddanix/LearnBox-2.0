/**
 * The step after adopting drafts (Learnbox 2.0, 2026-11, workflow slice 3): once cards (PDF flashcards) or questions (MC test) went
 * into a course, the screen offers "Study them now" for that course — and only then. A live linkedom page, the server's answers faked.
 */
import { dom } from "./helpers/linkedom-page.ts";
import React, { act } from "react";
(globalThis as Record<string, unknown>).React = React;

import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import { createRoot, type Root } from "react-dom/client";
import { CardsJobDetail } from "../components/create/cards-job-detail.tsx";
import { JobDetail } from "../components/create/job-detail.tsx";
import { DEFAULT_CARD_SETTINGS, DEFAULT_MCQ_SETTINGS } from "../src/core/index.ts";
import type { CardsJobDetail as CardsDetail, CreateJobDetail, CreateJobSummary, FrontBackCard, McqQuestion } from "../src/core/index.ts";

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
const click = async (testid: string) => { await act(async () => { $(testid)!.click(); }); await settle(); };
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
const noop = () => {};

async function mount(node: React.ReactNode) {
	host = document.createElement("div");
	document.body.append(host);
	root = createRoot(host);
	await act(async () => root!.render(node));
	await settle();
}

const job = (kind: "cards" | "test", over: Partial<CreateJobSummary> = {}): CreateJobSummary => ({
	id: "j1",
	kind: kind === "cards" ? "cards" : "mcq",
	name: "Lecture 4.pdf",
	state: "done",
	running: false,
	createdAt: "2026-11-01T10:00:00.000Z",
	nPages: 2,
	total: 2,
	counts: { pending: 0, running: 0, done: 2, error: 0 },
	drafts: 2,
	adopted: 0,
	...over,
});

const card = (n: number): FrontBackCard => ({
	id: `p001-c0${n}`,
	page: 1,
	tier: 2,
	whyType: "",
	extra: "",
	evidence: "",
	tags: [],
	warnings: [],
	deleted: false,
	include: true,
	manual: false,
	sourceIds: [],
	sourceBbox: null,
	image: null,
	type: "basic",
	front: `Question ${n}?`,
	back: `Answer ${n}`,
});

const question = (n: number): McqQuestion => ({
	id: `q${n}`,
	page: 1,
	question: `Question ${n}?`,
	options: { A: "a", B: "b", C: "c", D: "d" },
	correct: ["A"],
	explanation: "A: yes",
	deleted: false,
});

/** A server holding one job; adopting answers with `adopted` and marks nothing (the next read is the same). */
function fake(detail: CardsDetail | CreateJobDetail, adopted: number) {
	const posts: Array<{ url: string; body: unknown }> = [];
	globalThis.fetch = (async (input: unknown, init?: RequestInit) => {
		const url = String(input);
		if (url === "/api/create/jobs/j1" && !init?.method) return json(detail);
		if (init?.method === "POST") posts.push({ url, body: init.body ? JSON.parse(String(init.body)) : {} });
		if (url === "/api/create/jobs/j1/adopt") return json({ adopted });
		return json({ error: `unexpected ${url}` }, 404);
	}) as typeof fetch;
	return posts;
}

const courses = [{ id: "anat", name: "Anatomy" }, { id: "bio", name: "Biology" }];

describe("Study them now — after PDF flashcards were adopted", () => {
	const detail = (): CardsDetail => ({ job: job("cards"), settings: DEFAULT_CARD_SETTINGS, pages: [{ page: 1, status: "done", topic: "Bones", skipped: false, skipReason: "", cards: [card(1), card(2)], dropped: 0 }] });
	const open = () => mount(<CardsJobDetail jobId="j1" courses={courses} onBack={noop} onChanged={noop} onCourseAdded={noop} />);

	it("offers it for the course the cards went to — and not before", async () => {
		const posts = fake(detail(), 2);
		await open();
		assert.equal($("adopt-study"), null, "nothing adopted yet");
		await click("adopt-button");
		assert.deepEqual(posts.at(-1), { url: "/api/create/jobs/j1/adopt", body: { courseId: "anat" } });
		assert.match($("adopt-note")!.textContent!, /2 drafts added to your cards/);
		assert.equal($("adopt-study")!.getAttribute("href"), "/study?course=anat");
		assert.match($("adopt-study")!.textContent!, /Study them now/);
	});

	it("goes to the course that was picked in the bar", async () => {
		fake(detail(), 2);
		await open();
		const select = $("adopt-course") as HTMLSelectElement;
		await act(async () => {
			for (const o of [...select.options]) o.selected = o.value === "bio";
			select.dispatchEvent(new dom.window.Event("change", { bubbles: true }));
		});
		await click("adopt-button");
		assert.equal($("adopt-study")!.getAttribute("href"), "/study?course=bio");
	});

	it("does not offer it when nothing was added", async () => {
		fake(detail(), 0);
		await open();
		await click("adopt-button");
		assert.match($("adopt-note")!.textContent!, /0 drafts added/);
		assert.equal($("adopt-study"), null);
	});
});

describe("Study them now — after MC test questions were adopted", () => {
	const detail = (): CreateJobDetail => ({ job: job("test"), settings: DEFAULT_MCQ_SETTINGS, pages: [{ page: 1, status: "done", questions: [question(1), question(2)] }] });
	const open = () => mount(<JobDetail jobId="j1" courses={courses} onBack={noop} onChanged={noop} onCourseAdded={noop} />);

	it("offers it for the course the questions went to — and not before", async () => {
		const posts = fake(detail(), 2);
		await open();
		assert.equal($("adopt-study"), null);
		await click("adopt-button");
		assert.deepEqual(posts.at(-1), { url: "/api/create/jobs/j1/adopt", body: { courseId: "anat" } });
		assert.match($("adopt-note")!.textContent!, /2 questions added to your cards/);
		assert.equal($("adopt-study")!.getAttribute("href"), "/study?course=anat");
	});

	it("does not offer it when nothing was added", async () => {
		fake(detail(), 0);
		await open();
		await click("adopt-button");
		assert.equal($("adopt-study"), null);
	});
});
