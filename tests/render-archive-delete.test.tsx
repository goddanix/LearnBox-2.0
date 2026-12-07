/**
 * The Archive screen's Delete buttons (Learnbox 2.0, 2026-12), in a live linkedom page: lessons, PDFs, quizzes and the cards' subdeck rows ask
 * first (a dialog that says it moves to Deleted), then move the thing to Deleted — nothing is removed for good. Cards go through the Cards
 * screen's bulk delete with the cause `archive`; with a search only the matching cards. Exams and whole courses have no Delete.
 * The "server" is the real card functions over an in-memory store; lessons, PDFs and quizzes are small lists that answer the PUTs.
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
import { quizTitle, type ArchivedQuizRow, type ChatListItem, type DeletedGroup, type LectureSource } from "../src/core/index.ts";
import { archivedCards } from "../src/server/archive.ts";
import { bulkCards, type BrowseDeps } from "../src/server/cards.ts";
import { card, COURSES, JOB_NAMES, NOW } from "./helpers/card-fixtures.ts";

const originalFetch = globalThis.fetch;
let root: Root | undefined;
let host: HTMLDivElement | undefined;
let deps: BrowseDeps;
let lessons: ChatListItem[];
let pdfs: LectureSource[];
let quizzes: ArchivedQuizRow[];
let sent: Array<{ call: string; body: Record<string, unknown> }>;
let studyEvents = 0;
/** The answer the next PUT .../deleted gives instead of success. */
let refuse: { status: number; error: string } | null = null;
let deletedLessons: ChatListItem[];

const lesson = (id: string, title: string): ChatListItem => ({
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
	archivedAt: "2026-11-10T10:00:00.000Z",
});
const pdf = (id: string, title: string): LectureSource => ({ v: 1, id, title, fileName: `${title}.pdf`, bytes: 1, sha256: id, pages: 3, addedAt: "2026-11-01T10:00:00.000Z", status: "ready", archivedAt: "2026-11-10T10:00:00.000Z", courseId: "anatomy" });
const quiz = (id: string): ArchivedQuizRow => ({ id, courseId: "anatomy", createdAt: "2026-11-08T10:00:00.000Z", archivedAt: "2026-11-09T10:00:00.000Z", scope: { kind: "weak" }, state: "ready", asked: 10, answered: 10, points: 32, maxPoints: 40, finished: true });
const valve = (n: number) => card(`v${n}`, { topic: "Heart", fields: { Front: `Valve ${n}`, Back: "x" }, archivedAt: "2026-11-09T10:00:00.000Z" });

const onStudyChanged = () => void studyEvents++;

beforeEach(() => {
	sent = [];
	studyEvents = 0;
	refuse = null;
	deletedLessons = [];
	deps = {
		store: createMemoryStudyStore({ courses: COURSES, cards: [valve(1), valve(2), valve(3), card("o1", { topic: "Heart", fields: { Front: "Other", Back: "x" }, archivedAt: "2026-11-09T10:00:00.000Z" }), card("n1", { fields: { Front: "Loose", Back: "x" }, archivedAt: "2026-11-09T10:00:00.000Z" })], reviews: [] }),
		mediaDir: "/nonexistent-media",
		jobNames: () => JOB_NAMES,
	};
	lessons = [lesson("l1", "The heart in one hour")];
	pdfs = [pdf("p1", "Heart notes")];
	quizzes = [quiz("q1")];
	window.addEventListener("lh:study-changed", onStudyChanged);
	globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
		const url = new URL(String(input), "http://test");
		const call = `${init?.method ?? "GET"} ${url.pathname}${url.search}`;
		if (init?.body) sent.push({ call, body: JSON.parse(String(init.body)) as Record<string, unknown> });
		const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
		if (url.pathname === "/api/chats") return json({ chats: lessons });
		if (url.pathname === "/api/archive/courses") return json({ courses: [] });
		if (url.pathname === "/api/archive/exams") return json({ exams: [{ id: "e1", courseId: "anatomy", course: "Anatomy", name: "Anatomy exam", date: "2026-12-11", archivedAt: "2026-12-12T10:00:00.000Z", cards: 1, lessons: 0, pdfs: 0 }] });
		if (url.pathname === "/api/archive/quizzes") return json({ quizzes });
		if (url.pathname === "/api/archive/pdfs") return json({ sources: pdfs });
		if (url.pathname === "/api/archive/cards") return json(archivedCards(NOW, deps, url.searchParams.get("match") ?? ""));
		if (url.pathname === "/api/cards/bulk" && init?.method === "POST") {
			try {
				return json(bulkCards(JSON.parse(String(init.body)), NOW, deps));
			} catch (e) {
				return json({ error: (e as Error).message }, 400);
			}
		}
		if (url.pathname === "/api/study/courses") return json({ courses: studyCourses(NOW, { store: deps.store, resolve: () => null }) });
		if (url.pathname === "/api/deleted") {
			const group: DeletedGroup = {
				deletionId: "d1",
				at: NOW.toISOString(),
				cause: "lesson",
				causeLabel: "Lesson deleted",
				courseId: "anatomy",
				course: "Anatomy",
				cards: [],
				lessons: deletedLessons.map((l) => ({ id: l.id, title: l.title })),
				pdfs: [],
				quizzes: [],
			};
			return json({ groups: deletedLessons.length > 0 ? [group] : [] });
		}
		const put = /^\/api\/(chats|library|study\/quiz)\/([^/]+)\/deleted$/.exec(url.pathname);
		if (put && init?.method === "PUT") {
			if (refuse) {
				const out = refuse;
				refuse = null;
				return json({ error: out.error }, out.status);
			}
			if (put[1] === "chats") deletedLessons.push(...lessons.filter((l) => l.id === put[2]));
			lessons = put[1] === "chats" ? lessons.filter((l) => l.id !== put[2]) : lessons;
			pdfs = put[1] === "library" ? pdfs.filter((p) => p.id !== put[2]) : pdfs;
			quizzes = put[1] === "study/quiz" ? quizzes.filter((q) => q.id !== put[2]) : quizzes;
			return json({ deleted: true });
		}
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
async function typeSearch(value: string) {
	const input = $("archive-search") as HTMLInputElement;
	await act(async () => {
		Object.getOwnPropertyDescriptor(dom.window.HTMLInputElement.prototype, "value")!.set!.call(input, value);
		input.dispatchEvent(new dom.window.Event("input", { bubbles: true }));
	});
	await settle(400);
}
const deleteCalls = () => sent.filter((s) => s.call.includes("/deleted") || s.call.includes("/api/cards/bulk")).map((s) => s.call);
const dialogText = () => ({ title: $("archive-delete-confirm-title")?.textContent, text: $("archive-delete-confirm-dialog")?.textContent });
const TEXT = "It moves to Deleted; you can restore it or delete it for good there.";

describe("the Archive's Delete buttons", () => {
	it("a lesson: asks first, Cancel changes nothing, Delete moves it to Deleted and tells the other screens", async () => {
		await mount();
		await click($("archive-lesson-delete"));
		assert.equal(dialogText().title, "Delete The heart in one hour?");
		assert.ok(dialogText().text!.includes(TEXT));
		assert.equal($("archive-delete-confirm-confirm")!.textContent, "Delete");
		await click($("archive-delete-confirm-cancel"));
		assert.equal($("archive-delete-confirm-dialog"), null);
		assert.deepEqual(deleteCalls(), []);
		assert.equal($$("archive-lesson").length, 1);
		await click($("archive-lesson-delete"));
		await click($("archive-delete-confirm-confirm"));
		assert.deepEqual(deleteCalls(), ["PUT /api/chats/l1/deleted"]);
		assert.deepEqual(sent[0]!.body, { deleted: true });
		assert.equal($("archive-delete-confirm-dialog"), null);
		assert.equal($$("archive-lesson").length, 0);
		assert.deepEqual($$("deleted-lesson").length, 1, "it waits in the Deleted section");
		assert.equal(studyEvents, 1);
	});

	it("a PDF and a quiz: the dialog names them, Delete uses their deleted endpoints", async () => {
		await mount();
		await click($("archive-pdf-delete"));
		assert.equal(dialogText().title, "Delete Heart notes?");
		await click($("archive-delete-confirm-confirm"));
		await click($("archive-quiz-delete"));
		assert.equal(dialogText().title, `Delete ${quizTitle({ kind: "weak" }, "2026-11-08T10:00:00.000Z")}?`);
		await click($("archive-delete-confirm-confirm"));
		assert.deepEqual(deleteCalls(), ["PUT /api/library/p1/deleted", "PUT /api/study/quiz/q1/deleted"]);
		assert.equal($$("archive-pdf").length + $$("archive-quiz").length, 0);
	});

	it("cards without a search: one row's Delete takes all its archived cards, with the cause `archive`; they can be restored from Deleted", async () => {
		await mount();
		const buttons = $$("archive-subdeck-delete");
		assert.deepEqual(buttons.map((b) => b.textContent!.trim()), ["Delete", "Delete"]);
		const names = $$("archive-subdeck-name").map((n) => n.textContent);
		const heart = $$("archive-subdeck-delete")[names.indexOf("Heart")]!;
		await click(heart);
		assert.equal(dialogText().title, "Delete Heart?");
		await click($("archive-delete-confirm-confirm"));
		const bulk = sent.find((s) => s.call === "POST /api/cards/bulk")!.body;
		assert.equal(bulk.action, "delete");
		assert.equal(bulk.cause, "archive");
		assert.deepEqual([...(bulk.ids as string[])].sort(), ["o1", "v1", "v2", "v3"]);
		assert.deepEqual($$("archive-subdeck-name").map((n) => n.textContent), ["No subdeck"]);
		assert.equal(studyEvents, 1);
		assert.equal(deps.store.readCards().length, 1, "the others are tombstones");
	});

	it("the no-subdeck row is named 'No subdeck'", async () => {
		await mount();
		const names = $$("archive-subdeck-name").map((n) => n.textContent);
		await click($$("archive-subdeck-delete")[names.indexOf("No subdeck")]);
		assert.equal(dialogText().title, "Delete No subdeck?");
		await click($("archive-delete-confirm-cancel"));
	});

	it("cards with a search: 'Delete 3', 'Delete 3 cards of Heart?', only the matching cards", async () => {
		await mount();
		await typeSearch("valve");
		assert.equal($("archive-subdeck-delete")!.textContent!.trim(), "Delete 3");
		await click($("archive-subdeck-delete"));
		assert.equal(dialogText().title, "Delete 3 cards of Heart?");
		assert.ok(dialogText().text!.includes(TEXT));
		await click($("archive-delete-confirm-confirm"));
		assert.deepEqual([...(sent.find((s) => s.call === "POST /api/cards/bulk")!.body.ids as string[])].sort(), ["v1", "v2", "v3"]);
		assert.deepEqual(deps.store.readCards().map((c) => c.id).sort(), ["n1", "o1"], "the other archived cards stay");
	});

	it("exams and whole courses have no Delete", async () => {
		await mount();
		assert.equal($$("archive-exam").length, 1);
		assert.equal($$("archive-exam").flatMap((e) => [...e.querySelectorAll("button")]).filter((b) => /delete/i.test(b.textContent ?? "")).length, 0);
		assert.equal($("archive-course-delete"), null);
	});

	it("a refusal shows the server's message in the error line and leaves the dialog closed", async () => {
		await mount();
		refuse = { status: 409, error: "The quiz is still being written." };
		await click($("archive-quiz-delete"));
		await click($("archive-delete-confirm-confirm"));
		assert.equal($("archive-delete-confirm-dialog"), null);
		assert.equal($("archive-error")!.textContent, "The quiz is still being written.");
		assert.equal($$("archive-quiz").length, 1);
		assert.equal(studyEvents, 0);
	});
});
