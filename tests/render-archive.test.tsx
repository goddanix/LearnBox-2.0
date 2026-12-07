/**
 * The Archive screen (Learnbox 2.0, 2026-11), in a live linkedom page: two tabs, lessons and cards, each newest first with the course
 * and the day it went in, and "Restore". The "server" is the real card functions over an in-memory store (what the screen shows is what
 * the ledgers hold) and a small list of lessons that answers PUT /api/chats/:id/archive like the route does.
 */
import { dom } from "./helpers/linkedom-page.ts";
import React, { act } from "react";
(globalThis as Record<string, unknown>).React = React;

import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, it } from "node:test";
import { createRoot, type Root } from "react-dom/client";
import { ArchiveView } from "../components/archive/archive-view.tsx";
import { createMemoryStudyStore } from "../src/core/memory-study-store.ts";
import { studyCourses } from "../src/core/study-engine.ts";
import type { ArchivedCourseRow, ArchivedExamRow, ChatListItem, LectureSource } from "../src/core/index.ts";
import { archivedCards } from "../src/server/archive.ts";
import { bulkCards, type BrowseDeps } from "../src/server/cards.ts";
import { CARDS, COURSES, JOB_NAMES, NOW, REVIEWS } from "./helpers/card-fixtures.ts";

const originalFetch = globalThis.fetch;
let root: Root | undefined;
let host: HTMLDivElement | undefined;
let deps: BrowseDeps;
let lessons: ChatListItem[];
let examRows: ArchivedExamRow[];
let pdfRows: LectureSource[];
let courseRows: ArchivedCourseRow[];
let calls: string[];
let studyEvents = 0;
let failNext: string | null = null;

const lesson = (id: string, title: string, over: Partial<ChatListItem> = {}): ChatListItem => ({
	id,
	title,
	kind: "teach",
	createdAt: "2026-11-01T10:00:00.000Z",
	updatedAt: "2026-11-02T10:00:00.000Z",
	messageCount: 4,
	phase: "teach",
	pendingQuestion: false,
	pendingProblem: false,
	busy: false,
	compacting: false,
	courseId: "anatomy",
	...over,
});

const pdf = (id: string, title: string, over: Partial<LectureSource> = {}): LectureSource => ({
	v: 1,
	id,
	title,
	fileName: `${title}.pdf`,
	bytes: 100,
	sha256: `sha-${id}`,
	pages: 3,
	addedAt: "2026-11-01T10:00:00.000Z",
	status: "ready",
	archivedAt: "2026-11-10T10:00:00.000Z",
	...over,
});

const onStudyChanged = () => void studyEvents++;

beforeEach(() => {
	calls = [];
	studyEvents = 0;
	failNext = null;
	deps = { store: createMemoryStudyStore({ courses: COURSES, cards: CARDS, reviews: REVIEWS }), mediaDir: "/nonexistent-media", jobNames: () => JOB_NAMES };
	lessons = [
		lesson("l1", "The heart in one hour", { archivedAt: "2026-11-10T10:00:00.000Z" }),
		lesson("l2", "Kidney basics", { courseId: "physio", archivedAt: "2026-11-12T10:00:00.000Z" }),
		lesson("l3", "Still in the sidebar"),
	];
	examRows = [
		{ id: "e1", courseId: "anatomy", course: "Anatomy", name: "Anatomy exam", date: "2026-12-11", archivedAt: "2026-12-12T10:00:00.000Z", cards: 1, lessons: 2, pdfs: 3 },
		{ id: "e2", courseId: "physio", course: "Physiology", name: "Quiz", date: "2026-11-20", archivedAt: "2026-11-21T10:00:00.000Z", cards: 0, lessons: 0, pdfs: 0 },
	];
	courseRows = [
		// as the route answers: the one put away last first
		{ id: "new", name: "Genetics", color: "violet", archivedAt: "2026-12-05T10:00:00.000Z", cards: 12, lessons: 3, pdfs: 2 },
		{ id: "old", name: "Chemistry", color: "aqua", archivedAt: "2026-11-20T10:00:00.000Z", cards: 1, lessons: 0, pdfs: 0 },
	];
	pdfRows = [pdf("p1", "Heart notes", { courseId: "anatomy" }), pdf("p2", "Loose PDF", { archivedAt: "2026-11-12T10:00:00.000Z" })];
	window.addEventListener("lh:study-changed", onStudyChanged);
	globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
		const url = new URL(String(input), "http://test");
		calls.push(`${init?.method ?? "GET"} ${url.pathname}${url.search}`);
		const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
		if (failNext && url.pathname.startsWith(failNext)) {
			failNext = null;
			return json({ error: "Something broke" }, 500);
		}
		if (url.pathname === "/api/chats") return json({ chats: lessons.filter((l) => Boolean(l.archivedAt) === (url.searchParams.get("archived") === "only")) });
		const put = /^\/api\/chats\/([^/]+)\/archive$/.exec(url.pathname);
		if (put && init?.method === "PUT") {
			const body = JSON.parse(String(init.body)) as { archived: boolean };
			const at = lessons.find((l) => l.id === put[1]);
			if (!at) return json({ error: "Not found" }, 404);
			if (body.archived) at.archivedAt = NOW.toISOString();
			else at.archivedAt = undefined;
			return json({ archived: body.archived });
		}
		if (url.pathname === "/api/archive/courses") return json({ courses: courseRows });
		const putCourse = /^\/api\/study\/courses\/([^/]+)\/archive$/.exec(url.pathname);
		if (putCourse && init?.method === "PUT") {
			courseRows = courseRows.filter((c) => c.id !== putCourse[1]);
			return json({ ok: true });
		}
		if (url.pathname === "/api/deleted") return json({ groups: [] }); // the Deleted tab has its own tests (render-deleted.test.tsx)
		if (url.pathname === "/api/archive/exams") return json({ exams: examRows });
		if (url.pathname === "/api/archive/pdfs") return json({ sources: pdfRows });
		const putExam = /^\/api\/study\/courses\/([^/]+)\/exams\/([^/]+)\/archive$/.exec(url.pathname);
		if (putExam && init?.method === "PUT") {
			examRows = examRows.filter((e) => e.id !== putExam[2]);
			return json({ cards: 0, lessons: 0, pdfs: 0 });
		}
		const putPdf = /^\/api\/library\/([^/]+)\/archive$/.exec(url.pathname);
		if (putPdf && init?.method === "PUT") {
			pdfRows = pdfRows.filter((p) => p.id !== putPdf[1]);
			return json({ source: {} });
		}
		if (url.pathname === "/api/archive/cards") return json(archivedCards(NOW, deps));
		if (url.pathname === "/api/cards/bulk" && init?.method === "POST") return json(bulkCards(JSON.parse(String(init.body)), NOW, deps));
		if (url.pathname === "/api/study/courses") return json({ courses: studyCourses(NOW, { store: deps.store, resolve: () => null }) });
		return json({ error: "not faked" }, 404);
	}) as typeof fetch;
});

afterEach(async () => {
	globalThis.fetch = originalFetch;
	window.removeEventListener("lh:study-changed", onStudyChanged);
	if (root) await act(async () => root!.unmount());
	host?.remove();
	root = host = undefined;
});

const $ = (testid: string) => document.querySelector(`[data-testid="${testid}"]`) as HTMLElement | null;
const $$ = (testid: string) => [...document.querySelectorAll(`[data-testid="${testid}"]`)] as HTMLElement[];
const settle = (ms = 40) => act(async () => { await new Promise((r) => setTimeout(r, ms)); });
const click = async (el: Element | null | undefined) => {
	assert.ok(el, "the element to click exists");
	await act(async () => {
		(el as HTMLElement).dispatchEvent(new dom.window.Event("click", { bubbles: true, cancelable: true }));
	});
	await settle(60);
};

async function mount() {
	host = document.createElement("div");
	document.body.append(host);
	root = createRoot(host);
	await act(async () => root!.render(<ArchiveView />));
	await settle(80);
}
const titles = () => $$("archive-lesson-title").map((t) => t.textContent);
const questions = () => $$("archive-card-question").map((t) => t.textContent);

describe("the Archive screen: lessons", () => {
	it("opens on the lessons tab with the archived lessons only, the newest archived first, each with its course", async () => {
		await mount();
		assert.equal($("archive-tab-lessons")!.getAttribute("aria-selected"), "true");
		assert.deepEqual(titles(), ["Kidney basics", "The heart in one hour"], "not the lesson that is still in the sidebar");
		const first = $$("archive-lesson")[0]!.textContent!;
		assert.match(first, /Physiology/);
		assert.match(first, /Archived/);
		assert.match($$("archive-lesson")[1]!.textContent!, /Anatomy/);
		assert.ok(calls.includes("GET /api/chats?archived=only"));
	});

	it("Open links to the lesson", async () => {
		await mount();
		assert.equal($$("archive-lesson-open")[1]!.getAttribute("href"), "/chat/l1");
	});

	it("Restore brings the lesson back: it leaves the list, the server has it again, the other screens hear of it", async () => {
		await mount();
		await click($$("archive-lesson-restore")[1]);
		assert.ok(calls.includes("PUT /api/chats/l1/archive"));
		assert.equal(lessons.find((l) => l.id === "l1")!.archivedAt, undefined);
		assert.deepEqual(titles(), ["Kidney basics"]);
		assert.equal(studyEvents, 1);
		assert.match($("archive-tab-lessons")!.textContent!, /1/, "the tab's count follows");
	});

	it("says what to do when nothing is archived", async () => {
		lessons = [lesson("l3", "Still in the sidebar")];
		await mount();
		assert.match($("archive-empty-lessons")!.textContent!, /Right-click a lesson/);
		assert.equal($("archive-lessons"), null);
	});
});

describe("the Archive screen: cards", () => {
	const archiveCards = (...ids: string[]) => bulkCards({ action: "archive", ids }, NOW, deps);

	it("lists the archived cards with the question, the course and the subdeck; the other tab's list is not shown", async () => {
		archiveCards("c1", "c5");
		await mount();
		assert.equal($("archive-cards"), null, "the lessons tab is open");
		await click($("archive-tab-cards"));
		assert.equal($("archive-tab-cards")!.getAttribute("aria-selected"), "true");
		assert.deepEqual(questions().sort(), ["What is the GFR?", "What pumps blood?"]);
		const row = $$("archive-card").find((r) => /pumps blood/.test(r.textContent!))!;
		assert.match(row.textContent!, /Anatomy · Heart · Archived/);
		assert.equal($("archive-lessons"), null);
	});

	it("Restore brings the card back to the collection and out of the list", async () => {
		archiveCards("c1", "c5");
		await mount();
		await click($("archive-tab-cards"));
		await click($$("archive-card-restore")[0]);
		assert.ok(calls.some((c) => c === "POST /api/cards/bulk"));
		assert.equal(questions().length, 1);
		assert.equal(deps.store.readCards().filter((c) => c.archivedAt).length, 1);
		assert.equal(studyEvents, 1);
		await click($$("archive-card-restore")[0]);
		assert.equal(deps.store.readCards().filter((c) => c.archivedAt).length, 0);
		assert.match($("archive-empty-cards")!.textContent!, /choose Archive/);
	});

	it("shows the count on each tab", async () => {
		archiveCards("c1", "c2", "c5");
		await mount();
		assert.match($("archive-tab-lessons")!.textContent!, /2/);
		assert.match($("archive-tab-cards")!.textContent!, /3/);
	});
});

describe("the Archive screen: exams", () => {
	it("lists the exams newest archived first, with the course, the exam day and what went with each", async () => {
		await mount();
		assert.match($("archive-tab-exams")!.textContent!, /2/);
		await click($("archive-tab-exams"));
		assert.equal($("archive-tab-exams")!.getAttribute("aria-selected"), "true");
		assert.deepEqual($$("archive-exam-name").map((n) => n.textContent), ["Anatomy exam", "Quiz"]);
		const detail = $$("archive-exam-detail")[0]!.textContent!;
		assert.match(detail, /^Anatomy · /);
		assert.match(detail, /Archived /);
		assert.match(detail, /with 1 card, 2 lessons and 3 PDFs$/);
		assert.match($$("archive-exam-detail")[1]!.textContent!, /with 0 cards, 0 lessons and 0 PDFs$/);
		assert.equal($("archive-lessons") === null, true, "the lessons list is not shown");
	});

	it("Restore sends PUT archived:false for that exam, the list is read again and the other screens hear of it", async () => {
		const bodies: string[] = [];
		const inner = globalThis.fetch;
		globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
			if (init?.method === "PUT" && String(input).includes("/exams/")) bodies.push(String(init.body));
			return inner(input, init);
		}) as typeof fetch;
		await mount();
		await click($("archive-tab-exams"));
		await click($$("archive-exam-restore")[0]);
		assert.ok(calls.includes("PUT /api/study/courses/anatomy/exams/e1/archive"));
		assert.deepEqual(bodies.map((b) => JSON.parse(b)), [{ archived: false }]);
		assert.deepEqual($$("archive-exam-name").map((n) => n.textContent), ["Quiz"]);
		assert.equal(studyEvents, 1);
	});

	it("says what to do when no exam is archived", async () => {
		examRows = [];
		await mount();
		await click($("archive-tab-exams"));
		assert.match($("archive-empty-exams")!.textContent!, /No exams in the archive/);
		assert.equal($("archive-exams") === null, true);
	});
});

describe("the Archive screen: PDFs", () => {
	it("lists the archived PDFs with the course name where there is one", async () => {
		await mount();
		assert.match($("archive-tab-pdfs")!.textContent!, /2/);
		await click($("archive-tab-pdfs"));
		assert.deepEqual($$("archive-pdf-title").map((n) => n.textContent), ["Heart notes", "Loose PDF"]);
		const first = $$("archive-pdf")[0]!.textContent!;
		assert.match(first, /Anatomy/);
		assert.match(first, /Archived/);
		assert.equal(/Anatomy/.test($$("archive-pdf")[1]!.textContent!), false);
	});

	it("Restore sends PUT /api/library/:id/archive with archived:false and the PDF leaves the list", async () => {
		const bodies: string[] = [];
		const inner = globalThis.fetch;
		globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
			if (init?.method === "PUT" && String(input).startsWith("/api/library/")) bodies.push(String(init.body));
			return inner(input, init);
		}) as typeof fetch;
		await mount();
		await click($("archive-tab-pdfs"));
		await click($$("archive-pdf-restore")[0]);
		assert.ok(calls.includes("PUT /api/library/p1/archive"));
		assert.deepEqual(bodies.map((b) => JSON.parse(b)), [{ archived: false }]);
		assert.deepEqual($$("archive-pdf-title").map((n) => n.textContent), ["Loose PDF"]);
		assert.equal(studyEvents, 1);
	});

	it("says what to do when no PDF is archived", async () => {
		pdfRows = [];
		await mount();
		await click($("archive-tab-pdfs"));
		assert.equal($("archive-empty-pdfs") === null, false);
		assert.equal($("archive-pdfs") === null, true);
	});
});

describe("the Archive screen: when something goes wrong", () => {
	it("shows the error and keeps the lesson in the list", async () => {
		await mount();
		failNext = "/api/chats/l1/archive";
		await click($$("archive-lesson-restore")[1]);
		assert.match($("archive-error")!.textContent!, /Something broke/);
		assert.deepEqual(titles(), ["Kidney basics", "The heart in one hour"]);
		assert.equal(studyEvents, 0);
	});

	it("shows the error when the lists cannot be read", async () => {
		failNext = "/api/archive/cards";
		await mount();
		assert.match($("archive-error")!.textContent!, /Something broke/);
	});
});

describe("the Archive screen: courses (2026-12)", () => {
	it("has Courses as the first tab, and still opens on lessons", async () => {
		await mount();
		assert.equal($("archive-tab-lessons")!.getAttribute("aria-selected"), "true");
		const tabs = [...document.querySelectorAll('[role="tab"]')].map((t) => t.getAttribute("data-testid"));
		assert.equal(tabs[0], "archive-tab-courses");
		assert.match($("archive-tab-courses")!.textContent!, /2/, "the count");
	});

	it("lists the archived courses newest first with the day and what each holds, Open and Restore course", async () => {
		await mount();
		await click($("archive-tab-courses"));
		assert.deepEqual($$("archive-course-name").map((n) => n.textContent), ["Genetics", "Chemistry"]);
		assert.match($$("archive-course-detail")[0]!.textContent!, /^Archived .+ · 12 cards · 3 lessons · 2 PDFs$/);
		assert.match($$("archive-course-detail")[1]!.textContent!, / · 1 card · 0 lessons · 0 PDFs$/, "the singular");
		assert.equal($$("archive-course-open")[0]!.getAttribute("href"), "/course/new");
		assert.equal($$("archive-course").length, 2);
	});

	it("Restore course puts it back: the server is asked, the row leaves, the other screens hear of it", async () => {
		await mount();
		await click($("archive-tab-courses"));
		await click($$("archive-course-restore")[0]);
		assert.ok(calls.includes("PUT /api/study/courses/new/archive"));
		assert.deepEqual($$("archive-course-name").map((n) => n.textContent), ["Chemistry"]);
		assert.equal(studyEvents, 1);
	});

	it("says what to do when no course is archived", async () => {
		courseRows = [];
		await mount();
		await click($("archive-tab-courses"));
		assert.equal($("archive-empty-courses")!.textContent, "No courses in the archive. Archive a course from its page or by right-clicking it in the sidebar.");
		assert.equal($("archive-courses"), null);
	});

	it("asks for the course names including the archived ones (lessons and PDFs of an archived course still name it)", async () => {
		await mount();
		assert.ok(calls.includes("GET /api/study/courses?archived=include"));
	});
});
