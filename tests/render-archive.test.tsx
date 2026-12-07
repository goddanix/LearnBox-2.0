/**
 * The Archive screen (Learnbox 2.0; reworked 2026-12), in a live linkedom page: a search on top and one block per course — the courses in
 * the sidebar's order, then the courses in the archive, then "No course" — each with its exams, lessons, PDFs and cards (by subdeck) in the
 * archive, and "Restore". The "server" is the real card functions over an in-memory store (what the screen shows is what the ledgers hold),
 * plus small lists of lessons, exams, PDFs and archived courses that answer the PUTs like the routes do. Deleted has its own tests
 * (render-deleted.test.tsx).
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
import { quizTitle, type ArchivedCourseRow, type ArchivedExamRow, type ArchivedQuizRow, type ChatListItem, type LectureSource, type RestorePreview } from "../src/core/index.ts";
import { archivedCards, restorePreview } from "../src/server/archive.ts";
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
let quizRows: ArchivedQuizRow[];
let calls: string[];
/** The bodies the screen sent, with the call they went with. */
let sent: Array<{ call: string; body: Record<string, unknown> }>;
/** What the preview says for a course or an exam (cards are answered by the real server function). None studied = no question. */
let wholePreview: RestorePreview;
/** The card ids a course/exam restore reports as started over, when asked for `progress: "reset"`. */
let resetIds: string[];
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

const quizRow = (id: string, over: Partial<ArchivedQuizRow> = {}): ArchivedQuizRow => ({
	id,
	courseId: "anatomy",
	createdAt: "2026-11-08T10:00:00.000Z",
	archivedAt: "2026-11-09T10:00:00.000Z",
	scope: { kind: "weak" },
	state: "ready",
	asked: 10,
	answered: 10,
	points: 32,
	maxPoints: 40,
	finished: true,
	...over,
});

const onStudyChanged = () => void studyEvents++;

beforeEach(() => {
	calls = [];
	sent = [];
	wholePreview = { cards: 12, withProgress: 0, dueToday: 0 };
	resetIds = ["g1", "g2", "g3"];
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
	quizRows = [];
	pdfRows = [pdf("p1", "Heart notes", { courseId: "anatomy" }), pdf("p2", "Loose PDF", { archivedAt: "2026-11-12T10:00:00.000Z" })];
	window.addEventListener("lh:study-changed", onStudyChanged);
	globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
		const url = new URL(String(input), "http://test");
		calls.push(`${init?.method ?? "GET"} ${url.pathname}${url.search}`);
		if (init?.body) sent.push({ call: calls.at(-1)!, body: JSON.parse(String(init.body)) as Record<string, unknown> });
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
			return json((JSON.parse(String(init.body)) as { progress?: string }).progress === "reset" ? { ok: true, reset: resetIds } : { ok: true });
		}
		if (url.pathname === "/api/archive/restore-preview" && init?.method === "POST") {
			const body = JSON.parse(String(init.body)) as Record<string, unknown>;
			return json(body.cardIds ? restorePreview(body, NOW, deps) : wholePreview);
		}
		if (url.pathname === "/api/deleted") return json({ groups: [] }); // Deleted has its own tests (render-deleted.test.tsx)
		if (url.pathname === "/api/archive/exams") return json({ exams: examRows });
		if (url.pathname === "/api/archive/quizzes") return json({ quizzes: quizRows });
		const putQuiz = /^\/api\/study\/quiz\/([^/]+)\/archive$/.exec(url.pathname);
		if (putQuiz && init?.method === "PUT") {
			quizRows = quizRows.filter((q) => q.id !== putQuiz[1]);
			return json({ archived: false });
		}
		if (url.pathname === "/api/archive/pdfs") return json({ sources: pdfRows });
		const putExam = /^\/api\/study\/courses\/([^/]+)\/exams\/([^/]+)\/archive$/.exec(url.pathname);
		if (putExam && init?.method === "PUT") {
			examRows = examRows.filter((e) => e.id !== putExam[2]);
			return json({ cards: 0, lessons: 0, pdfs: 0, ...((JSON.parse(String(init.body)) as { progress?: string }).progress === "reset" ? { reset: resetIds } : {}) });
		}
		const putPdf = /^\/api\/library\/([^/]+)\/archive$/.exec(url.pathname);
		if (putPdf && init?.method === "PUT") {
			pdfRows = pdfRows.filter((p) => p.id !== putPdf[1]);
			return json({ source: {} });
		}
		if (url.pathname === "/api/archive/cards") return json(archivedCards(NOW, deps, url.searchParams.get("match") ?? ""));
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
const archiveCards = (...ids: string[]) => bulkCards({ action: "archive", ids }, NOW, deps);
/** The blocks on screen: the name, and which kinds each shows. */
const blocks = () => $$("archive-block").map((b) => [b.querySelector('[data-testid="archive-block-name"]')!.textContent, [...b.querySelectorAll('[data-testid="archive-section"]')].map((x) => x.getAttribute("data-kind"))]);
const block = (name: string) => $$("archive-block").find((b) => b.querySelector('[data-testid="archive-block-name"]')!.textContent === name) ?? null;
const within = (el: Element | null, testid: string) => [...(el?.querySelectorAll(`[data-testid="${testid}"]`) ?? [])] as HTMLElement[];
const typeSearch = async (text: string) => {
	const input = $("archive-search") as HTMLInputElement;
	await act(async () => {
		const setter = Object.getOwnPropertyDescriptor(dom.window.HTMLInputElement.prototype, "value")!.set!;
		setter.call(input, text);
		input.dispatchEvent(new dom.window.Event("input", { bubbles: true }));
	});
	await settle(350);
};
const cardsQuery = (href: string | null) => decodeURIComponent((href ?? "").replace(/^\/cards\?q=/, ""));

describe("the Archive screen: blocks per course", () => {
	it("has no tabs: the courses in the sidebar's order, then the archived courses (newest first), then No course", async () => {
		await mount();
		assert.equal(document.querySelector('[role="tab"]'), null);
		assert.deepEqual(blocks(), [
			["Anatomy", ["exams", "lessons", "pdfs"]],
			["Physiology", ["exams", "lessons"]],
			["Genetics", []],
			["Chemistry", []],
			["No course", ["pdfs"]],
		]);
		assert.ok(calls.includes("GET /api/chats?archived=only"));
		assert.ok(calls.includes("GET /api/study/courses?archived=include"));
	});

	it("leaves out a course with nothing in the archive, and an empty kind", async () => {
		lessons = [lesson("l1", "The heart in one hour", { archivedAt: "2026-11-10T10:00:00.000Z" })];
		examRows = [];
		pdfRows = [];
		courseRows = [];
		await mount();
		assert.deepEqual(blocks(), [["Anatomy", ["lessons"]]]);
	});

	it("says the archive is empty when nothing is in it", async () => {
		lessons = [lesson("l3", "Still in the sidebar")];
		examRows = [];
		pdfRows = [];
		courseRows = [];
		await mount();
		assert.match($("archive-empty")!.textContent!, /The archive is empty/);
		assert.equal($("archive-block"), null);
	});

	it("the course's name links to its page", async () => {
		await mount();
		assert.equal(within(block("Anatomy"), "archive-block-name")[0]!.getAttribute("href"), "/course/anatomy");
	});
});

describe("the Archive screen: lessons, exams and PDFs", () => {
	it("lists the archived lessons only, in their course's block, with the day; Open links to the lesson", async () => {
		await mount();
		assert.deepEqual(within(block("Anatomy"), "archive-lesson-title").map((t) => t.textContent), ["The heart in one hour"]);
		assert.deepEqual(within(block("Physiology"), "archive-lesson-title").map((t) => t.textContent), ["Kidney basics"]);
		assert.ok(!titles().includes("Still in the sidebar"));
		assert.match(within(block("Anatomy"), "archive-lesson")[0]!.textContent!, /Archived/);
		assert.equal(within(block("Anatomy"), "archive-lesson-open")[0]!.getAttribute("href"), "/chat/l1");
	});

	it("Restore brings a lesson back: it leaves the list, the server has it again, the other screens hear of it", async () => {
		await mount();
		await click(within(block("Anatomy"), "archive-lesson-restore")[0]);
		assert.ok(calls.includes("PUT /api/chats/l1/archive"));
		assert.equal(lessons.find((l) => l.id === "l1")!.archivedAt, undefined);
		assert.deepEqual(titles(), ["Kidney basics"]);
		assert.equal(studyEvents, 1);
	});

	it("an exam: the exam day, when it went in and what went with it; Restore sends PUT archived:false", async () => {
		await mount();
		const detail = within(block("Anatomy"), "archive-exam-detail")[0]!.textContent!;
		assert.match(detail, /^Fri 11 Dec · Archived .+ · with 1 card, 2 lessons and 3 PDFs$/);
		assert.match(within(block("Physiology"), "archive-exam-detail")[0]!.textContent!, /with 0 cards, 0 lessons and 0 PDFs$/);
		await click(within(block("Anatomy"), "archive-exam-restore")[0]);
		const put = calls.find((c) => c.startsWith("PUT /api/study/courses/anatomy/exams/e1/archive"));
		assert.ok(put);
		assert.equal(within(block("Anatomy"), "archive-exam").length, 0);
		assert.equal(studyEvents, 1);
	});

	it("a PDF: in its course's block, or under No course; Restore sends PUT /api/library/:id/archive", async () => {
		await mount();
		assert.deepEqual(within(block("Anatomy"), "archive-pdf-title").map((t) => t.textContent), ["Heart notes"]);
		assert.deepEqual(within(block("No course"), "archive-pdf-title").map((t) => t.textContent), ["Loose PDF"]);
		await click(within(block("No course"), "archive-pdf-restore")[0]);
		assert.ok(calls.includes("PUT /api/library/p2/archive"));
		assert.equal(block("No course"), null, "the block goes with its last thing");
	});
});

describe("the Archive screen: Keep progress / Start as new", () => {
	const sentTo = (call: string) => sent.filter((x) => x.call === call).map((x) => x.body);
	const studied = (cards: number, withProgress: number, dueToday: number): RestorePreview => ({ cards, withProgress, dueToday });
	const live = (id: string) => deps.store.readCards().find((c) => c.id === id)!;
	/** The dialog's paragraphs, one entry each. */
	const lines = () => [...$("restore-progress-text")!.querySelectorAll("p")].map((p) => p.textContent);

	it("Restore course asks when cards were studied: the title names the course, the text says how many are due with the progress", async () => {
		wholePreview = studied(12, 9, 4);
		await mount();
		await click(within(block("Genetics"), "archive-course-restore")[0]);
		assert.equal($("restore-progress-title")!.textContent, "Restore Genetics?");
		assert.deepEqual(lines().slice(0, 2), ["12 cards come back. With their progress, 4 of them are due today.", "Only 9 of them have been studied before."]);
		assert.match(lines()[2]!, /^Start as new lets them begin again/);
		assert.deepEqual(sentTo("POST /api/archive/restore-preview"), [{ courseId: "new" }]);
		assert.equal(calls.includes("PUT /api/study/courses/new/archive"), false, "nothing is restored before the answer");
		assert.ok(block("Genetics"), "the course is still in the archive");
		await click($("restore-progress-keep"));
		assert.deepEqual(sentTo("PUT /api/study/courses/new/archive"), [{ archived: false, progress: "keep" }]);
		assert.equal(block("Genetics"), null);
		assert.equal($("archive-notice"), null, "kept: no notice");
		assert.equal(studyEvents, 1);
	});

	it("says 'none of them is due today' and the singular, and leaves out the 'studied before' line when all were studied", async () => {
		wholePreview = studied(1, 1, 0);
		await mount();
		await click(within(block("Genetics"), "archive-course-restore")[0]);
		assert.equal($("restore-progress-title")!.textContent, "Restore Genetics?");
		assert.equal(lines()[0], "1 card comes back. With their progress, none of them is due today.");
		assert.doesNotMatch(lines().join(" "), /studied before/, "all of them were studied: nothing to add");
	});

	it("Start as new sends progress:reset, shows 'Brought back 3 cards as new.' and its Undo gives the progress back (unreset)", async () => {
		wholePreview = studied(3, 3, 2);
		await mount();
		await click(within(block("Genetics"), "archive-course-restore")[0]);
		await click($("restore-progress-new"));
		assert.deepEqual(sentTo("PUT /api/study/courses/new/archive"), [{ archived: false, progress: "reset" }]);
		assert.equal($("archive-notice-text")!.textContent, "Brought back 3 cards as new.");
		assert.equal(block("Genetics"), null);
		await click($("archive-notice-undo"));
		assert.deepEqual(sentTo("POST /api/cards/bulk"), [{ action: "unreset", ids: ["g1", "g2", "g3"] }]);
		assert.equal($("archive-notice-text")!.textContent, "Gave 0 cards their progress back.", "the fake store has none of these ids: nothing changed");
		assert.equal($("archive-notice-undo"), null);
		await click($("archive-notice-dismiss"));
		assert.equal($("archive-notice"), null);
	});

	it("Cancel (and Esc, and a click beside the dialog) restores nothing and leaves the screen as it was", async () => {
		wholePreview = studied(3, 3, 2);
		await mount();
		await click(within(block("Genetics"), "archive-course-restore")[0]);
		await click($("restore-progress-cancel"));
		assert.equal($("restore-progress-dialog"), null);
		assert.equal(calls.some((c) => c.startsWith("PUT ")), false);
		assert.ok(block("Genetics"));
		assert.equal(studyEvents, 0);
		await click(within(block("Genetics"), "archive-course-restore")[0]);
		await act(async () => {
			document.dispatchEvent(Object.assign(new dom.window.Event("keydown", { bubbles: true, cancelable: true }), { key: "Escape" }));
		});
		await settle();
		assert.equal($("restore-progress-dialog"), null);
		assert.equal(calls.some((c) => c.startsWith("PUT ")), false);
		assert.equal((within(block("Genetics"), "archive-course-restore")[0] as HTMLButtonElement).disabled, false, "the button is free again");
	});

	it("an exam asks the same way, named after the exam, and Start as new reports the cards that began again", async () => {
		wholePreview = studied(1, 1, 1);
		resetIds = ["c3"];
		await mount();
		await click(within(block("Anatomy"), "archive-exam-restore")[0]);
		assert.equal($("restore-progress-title")!.textContent, "Restore Anatomy exam?");
		assert.deepEqual(sentTo("POST /api/archive/restore-preview"), [{ courseId: "anatomy", examId: "e1" }]);
		await click($("restore-progress-new"));
		assert.deepEqual(sentTo("PUT /api/study/courses/anatomy/exams/e1/archive"), [{ archived: false, progress: "reset" }]);
		assert.equal($("archive-notice-text")!.textContent, "Brought back 1 card as new.");
	});

	it("cards: the preview is about the cards of the subdeck; Start as new makes them new on the server and the Undo gives the history back", async () => {
		archiveCards("c1", "c2", "c4");
		await mount();
		await click(within(block("Anatomy"), "archive-subdeck-restore")[0]); // Heart: c1 (studied) and c2 (learning)
		assert.deepEqual(sentTo("POST /api/archive/restore-preview"), [{ cardIds: ["c1", "c2"] }]);
		assert.match($("restore-progress-title")!.textContent!, /^Bring back 2 cards\?$/);
		assert.match(lines()[0]!, /^With their progress, (none of them is|1 of them is|\d+ of them are) due today\.$/);
		await click($("restore-progress-new"));
		assert.deepEqual(sentTo("POST /api/cards/bulk"), [{ action: "unarchive", ids: ["c1", "c2"], progress: "reset" }]);
		assert.equal(live("c1").archivedAt, undefined);
		assert.ok(live("c1").resetAt && live("c2").resetAt, "both begin again");
		assert.equal($("archive-notice-text")!.textContent, "Brought back 2 cards as new.");
		await click($("archive-notice-undo"));
		assert.equal(sentTo("POST /api/cards/bulk").at(-1)!.action, "unreset");
		assert.equal(live("c1").resetAt, undefined);
		assert.equal(live("c2").resetAt, undefined);
		assert.equal($("archive-notice-text")!.textContent, "Gave 2 cards their progress back.");
		assert.ok(live("c4").archivedAt, "Lungs stays in the archive");
	});

	it("a subdeck whose cards were never studied is restored without a question", async () => {
		archiveCards("c4");
		await mount();
		await click(within(block("Anatomy"), "archive-subdeck-restore")[0]);
		assert.equal($("restore-progress-dialog"), null);
		assert.deepEqual(sentTo("POST /api/cards/bulk"), [{ action: "unarchive", ids: ["c4"], progress: "keep" }]);
		assert.equal(live("c4").archivedAt, undefined);
	});

	it("a failing preview shows the error and restores nothing", async () => {
		await mount();
		failNext = "/api/archive/restore-preview";
		await click(within(block("Genetics"), "archive-course-restore")[0]);
		assert.equal($("archive-error")!.textContent, "Something broke");
		assert.equal(calls.some((c) => c.startsWith("PUT ")), false);
		assert.ok(block("Genetics"));
	});
});

describe("the Archive screen: practice quizzes", () => {
	beforeEach(() => {
		quizRows = [
			quizRow("r1", { scope: { kind: "subdeck", subdeck: "Bones" }, archivedAt: "2026-11-12T10:00:00.000Z" }),
			quizRow("r2", { courseId: "physio", scope: { kind: "course" }, finished: false, answered: 4, points: 12, maxPoints: 16 }),
		];
	});

	it("has a Quizzes section right after Lessons, with one row per archived run: its scope and day, its points, when it went in; Open links to the quiz", async () => {
		await mount();
		const anatomy = block("Anatomy");
		const kinds = within(anatomy, "archive-section").map((x) => x.getAttribute("data-kind"));
		assert.ok(kinds.indexOf("quizzes") === kinds.indexOf("lessons") + 1, `quizzes follow lessons: ${kinds.join(",")}`);
		assert.deepEqual(within(anatomy, "archive-quiz-title").map((t) => t.textContent), [quizTitle({ kind: "subdeck", subdeck: "Bones" }, "2026-11-08T10:00:00.000Z")]);
		assert.match(within(anatomy, "archive-quiz-detail")[0]!.textContent!, /^32 of 40 points · Archived /);
		assert.equal(within(anatomy, "archive-quiz-open")[0]!.getAttribute("href"), "/quiz/r1");
		assert.match(within(block("Physiology"), "archive-quiz-detail")[0]!.textContent!, /^4 of 10 answered · Archived /);
	});

	it("Restore sends PUT archived:false, the row leaves, the other screens hear of it", async () => {
		await mount();
		await click(within(block("Anatomy"), "archive-quiz-restore")[0]);
		assert.ok(calls.includes("PUT /api/study/quiz/r1/archive"));
		assert.deepEqual($$("archive-quiz-title").length, 1);
		assert.equal(studyEvents, 1);
	});

	it("the search matches a quiz by its title text, and the summary counts quizzes", async () => {
		await mount();
		await typeSearch("subdeck: bones");
		assert.deepEqual(blocks(), [["Anatomy", ["quizzes"]]]);
		assert.equal($("archive-summary")!.textContent, "1 course · 1 quiz");
		await typeSearch("weak");
		assert.deepEqual(blocks(), []);
		await typeSearch("whole course");
		assert.deepEqual(blocks(), [["Physiology", ["quizzes"]]]);
		await typeSearch("anatomy");
		assert.ok(within(block("Anatomy"), "archive-quiz").length === 1, "a course-name match keeps the whole block");
		assert.match($("archive-summary")!.textContent!, / 1 quiz /);
	});

	it("says quizzes for more than one", async () => {
		quizRows.push(quizRow("r3"));
		await mount();
		await typeSearch("anatomy");
		assert.match($("archive-summary")!.textContent!, /2 quizzes/);
	});
});

describe("the Archive screen: cards by subdeck", () => {
	it("groups the archived cards by subdeck (No subdeck last) with the count, Open in Cards and Restore", async () => {
		archiveCards("c1", "c2", "c4", "c5");
		await mount();
		assert.deepEqual(blocks()[0], ["Anatomy", ["exams", "lessons", "pdfs", "cards"]]);
		const anatomy = block("Anatomy");
		assert.deepEqual(within(anatomy, "archive-subdeck-name").map((n) => n.textContent), ["Heart", "Lungs"]);
		assert.deepEqual(within(anatomy, "archive-subdeck-detail").map((n) => n.textContent), ["2 cards", "1 card"]);
		assert.deepEqual(within(block("Physiology"), "archive-subdeck-name").map((n) => n.textContent), ["No subdeck"]);
		assert.equal(cardsQuery(within(anatomy, "archive-subdeck-open")[0]!.getAttribute("href")), "is:archived deck:Anatomy::Heart");
		assert.equal(cardsQuery(within(block("Physiology"), "archive-subdeck-open")[0]!.getAttribute("href")), "is:archived deck:Physiology -deck:Physiology::*");
	});

	it("Restore brings the subdeck's archived cards back", async () => {
		archiveCards("c1", "c2", "c4");
		await mount();
		await click(within(block("Anatomy"), "archive-subdeck-restore")[0]);
		await click($("restore-progress-keep")); // c1 was studied: the screen asks first
		const posted = deps.store.readCards().filter((c) => c.archivedAt).map((c) => c.id);
		assert.deepEqual(posted, ["c4"], "Heart's two are back, Lungs' card still in the archive");
		assert.deepEqual(within(block("Anatomy"), "archive-subdeck-name").map((n) => n.textContent), ["Lungs"]);
		assert.equal(studyEvents, 1);
	});
});

describe("the Archive screen: a course in the archive", () => {
	it("its block says when it went in and what it holds, with Open and Restore course", async () => {
		await mount();
		const genetics = block("Genetics")!;
		assert.match(within(genetics, "archive-course-archived")[0]!.textContent!, /^Archived /);
		assert.equal(within(genetics, "archive-course-detail")[0]!.textContent, "12 cards · 3 lessons · 2 PDFs");
		assert.equal(within(block("Chemistry"), "archive-course-detail")[0]!.textContent, "1 card · 0 lessons · 0 PDFs", "the singular");
		assert.equal(within(genetics, "archive-course-open")[0]!.getAttribute("href"), "/course/new");
		assert.equal(within(block("Anatomy"), "archive-course-restore").length, 0, "a live course has no Restore course");
	});

	it("Restore course puts it back: the server is asked, the block leaves, the other screens hear of it", async () => {
		await mount();
		await click(within(block("Genetics"), "archive-course-restore")[0]);
		assert.ok(calls.includes("PUT /api/study/courses/new/archive"));
		assert.deepEqual(sent.find((x) => x.call === "PUT /api/study/courses/new/archive")!.body, { archived: false, progress: "keep" }, "nothing studied: no question");
		assert.equal($("restore-progress-dialog"), null);
		assert.equal(block("Genetics"), null);
		assert.ok(block("Chemistry"));
		assert.equal(studyEvents, 1);
	});

	it("an archived course keeps its own archived things in its block", async () => {
		lessons.push(lesson("l9", "Genes 101", { courseId: "new", archivedAt: "2026-12-01T10:00:00.000Z" }));
		await mount();
		assert.deepEqual(within(block("Genetics"), "archive-lesson-title").map((t) => t.textContent), ["Genes 101"]);
	});
});

describe("the Archive screen: the search", () => {
	it("a course's name keeps its whole block; nothing else stays", async () => {
		await mount();
		await typeSearch("physio");
		assert.deepEqual(blocks(), [["Physiology", ["exams", "lessons"]]]);
		assert.equal($("archive-summary")!.textContent, "1 course · 1 exam · 1 lesson");
	});

	it("otherwise keeps the exams, lessons and PDFs whose names hold the text (any case)", async () => {
		await mount();
		await typeSearch("HEART");
		assert.deepEqual(blocks(), [["Anatomy", ["lessons", "pdfs"]]]);
		assert.deepEqual(titles(), ["The heart in one hour"]);
	});

	it("cards: 'N of M cards match' by the card's text, Open in Cards with exactly that search, Restore N brings back only those", async () => {
		archiveCards("c1", "c2", "c4");
		await mount();
		await typeSearch("pumps");
		assert.deepEqual(blocks(), [["Anatomy", ["cards"]]]);
		const anatomy = block("Anatomy");
		assert.deepEqual(within(anatomy, "archive-subdeck-detail").map((n) => n.textContent), ["1 of 2 cards matches"]);
		assert.equal(cardsQuery(within(anatomy, "archive-subdeck-open")[0]!.getAttribute("href")), 'is:archived deck:Anatomy::Heart "pumps"');
		assert.equal(within(anatomy, "archive-subdeck-restore")[0]!.textContent!.trim(), "Restore 1");
		assert.ok(calls.some((c) => c === "GET /api/archive/cards?match=pumps"));
		await click(within(anatomy, "archive-subdeck-restore")[0]);
		await click($("restore-progress-keep")); // c1 was studied: the screen asks first
		assert.deepEqual(deps.store.readCards().filter((c) => c.archivedAt).map((c) => c.id).sort(), ["c2", "c4"], "only c1 came back");
	});

	it("says so when nothing matches, and Escape clears the search", async () => {
		await mount();
		await typeSearch("zzz");
		assert.equal($("archive-no-match")!.textContent, "Nothing in the archive matches “zzz”.");
		await act(async () => {
			$("archive-search")!.dispatchEvent(Object.assign(new dom.window.Event("keydown", { bubbles: true, cancelable: true }), { key: "Escape" }));
		});
		await settle(80);
		assert.equal(($("archive-search") as HTMLInputElement).value, "");
		assert.equal(blocks().length, 5);
	});
});

describe("the Archive screen: when something goes wrong", () => {
	it("shows the error and keeps the lesson in the list", async () => {
		await mount();
		failNext = "/api/chats/l1/archive";
		await click(within(block("Anatomy"), "archive-lesson-restore")[0]);
		assert.match($("archive-error")!.textContent!, /Something broke/);
		assert.deepEqual(titles(), ["The heart in one hour", "Kidney basics"]);
		assert.equal(studyEvents, 0);
	});

	it("shows the error when the lists cannot be read", async () => {
		failNext = "/api/archive/cards";
		await mount();
		assert.match($("archive-error")!.textContent!, /Something broke/);
	});
});
