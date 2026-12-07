/**
 * The guided next steps (Learnbox 2.0, 2026-11, workflow slice 3) in a live linkedom page with the server's answers faked:
 * the end of a study session (a lesson on the cards missed, the next course with cards waiting, back to Today, undo takes a
 * miss back) and the strip after a finished lesson ("Make cards from this lesson" once it has statements, back to the course).
 */
import { dom } from "./helpers/linkedom-page.ts";
import React, { act } from "react";
(globalThis as Record<string, unknown>).React = React;

import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import { createRoot, type Root } from "react-dom/client";
import { AppRouterContext } from "next/dist/shared/lib/app-router-context.shared-runtime";
import { LessonNextSteps } from "../components/lesson-next-steps.tsx";
import { StudyView } from "../components/study/study-view.tsx";
import type { StudyCardView, StudyCourseSummary, StudyNextResult } from "../src/core/index.ts";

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
const press = (key: string) => act(async () => { window.dispatchEvent(Object.assign(new dom.window.Event("keydown", { bubbles: true }), { key })); });
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

async function mount(node: React.ReactNode) {
	const router = { push: () => {}, replace: () => {}, back: () => {}, forward: () => {}, refresh: () => {}, prefetch: () => {} };
	host = document.createElement("div");
	document.body.append(host);
	root = createRoot(host);
	await act(async () => root!.render(<AppRouterContext.Provider value={router as never}>{node}</AppRouterContext.Provider>));
	await settle();
}

// ─── the end of a study session ──────────────────────────────────────────────

const course = (id: string, over: Partial<StudyCourseSummary> = {}): StudyCourseSummary => ({
	id,
	name: id === "anat" ? "Anatomy" : id === "bio" ? "Biology" : "Physics",
	daysLeft: null,
	total: 50,
	counts: { new: 1, learning: 0, review: 2 },
	newQuota: 20,
	...over,
});

const cardView = (id: string): StudyCardView => ({
	id,
	kind: "basic",
	bucket: "review",
	core: false,
	front: `<p>Front of ${id}</p>`,
	back: `<p>Back of ${id}</p>`,
	fields: { Front: `Front of ${id}`, Back: `Back of ${id}` },
	siblings: 0,
	split: false,
	intervals: { 1: "1m", 2: "6m", 3: "1d", 4: "4d" },
});

/** A queue of cards per course: answering moves on (the answer is remembered), undo steps back and takes the answer out. */
function fakeSession(ids: string[], courses: StudyCourseSummary[]) {
	const position: Record<string, number> = {};
	const queue = (courseId: string) => (courseId === "anat" ? ids : [`${courseId}-1`]);
	const answered: Array<{ cardId: string; grade: number }> = [];
	const result = (courseId: string): StudyNextResult => {
		const at = position[courseId] ?? 0;
		const q = queue(courseId);
		return { courseId, counts: { new: 0, learning: 0, review: q.length - at }, step: at, card: at < q.length ? cardView(q[at]!) : null };
	};
	globalThis.fetch = (async (input: unknown, init?: RequestInit) => {
		const url = String(input);
		const body = init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : {};
		if (url === "/api/study/courses") return json({ courses });
		if (url === "/api/chats") return json({ chats: [] });
		if (url.startsWith("/api/study/weak")) return json({ courseId: "anat", cards: [] });
		const next = /^\/api\/study\/next\?course=([^&]+)/.exec(url);
		if (next) return json(result(decodeURIComponent(next[1]!)));
		if (url === "/api/study/answer") {
			const id = String(body.courseId);
			answered.push({ cardId: String(body.cardId), grade: Number(body.grade) });
			position[id] = (position[id] ?? 0) + 1;
			return json(result(id));
		}
		if (url === "/api/study/undo") {
			const id = String(body.courseId);
			position[id] = Math.max(0, (position[id] ?? 0) - 1);
			answered.pop();
			return json(result(id));
		}
		return json({ error: `unexpected ${url}` }, 404);
	}) as typeof fetch;
	return answered;
}

/** Reveals the card and answers it with the key of the grade. */
const grade = async (n: 1 | 2 | 3 | 4) => {
	await click("study-reveal");
	await click(`study-grade-${n}`);
};

describe("the end of a study session", () => {
	const courses = [course("anat", { daysLeft: 2 }), course("bio", { daysLeft: 9 }), course("phys", { daysLeft: 4 })];

	it("offers a lesson on the cards answered Again, with the course and the card ids", async () => {
		fakeSession(["c1", "c2", "c3"], courses);
		await mount(<StudyView initialCourseId="anat" />);
		await grade(1);
		await grade(3);
		await grade(1);
		assert.ok($("study-done"));
		assert.equal($("study-next-lesson")!.getAttribute("href"), "/chat/new?course=anat&cards=c1,c3");
		assert.match($("study-next-lesson")!.textContent!, /Lesson on your mistakes/);
	});

	it("has no lesson link when nothing was missed", async () => {
		fakeSession(["c1", "c2"], courses);
		await mount(<StudyView initialCourseId="anat" />);
		await grade(3);
		await grade(4);
		assert.equal($("study-next-lesson"), null);
		assert.equal($("study-next-today")!.getAttribute("href"), "/");
	});

	it("takes a miss back with undo: no lesson link once the card is answered well", async () => {
		const answered = fakeSession(["c1"], courses);
		await mount(<StudyView initialCourseId="anat" />);
		await grade(1);
		assert.ok($("study-next-lesson"));
		await press("z");
		await settle();
		assert.deepEqual(answered, [], "the answer is undone");
		await grade(3);
		assert.ok($("study-done"));
		assert.equal($("study-next-lesson"), null, "the undone Again is not a miss any more");
	});

	it("offers the other course whose exam is nearest, and goes into it", async () => {
		fakeSession(["c1"], courses);
		await mount(<StudyView initialCourseId="anat" />);
		await grade(3);
		assert.match($("study-next-course")!.textContent!, /Next: Physics/, "Physics (4 days) before Biology (9 days)");
		await click("study-next-course");
		assert.ok(!$("study-done"), "a new session of that course started");
		assert.match($("study-view")?.textContent ?? document.body.textContent!, /Physics/);
		assert.ok($("study-reveal"), "with its first card");
	});

	it("offers no next course when the others have nothing waiting", async () => {
		const quiet = [course("anat", { daysLeft: 2 }), course("bio", { daysLeft: 9, counts: { new: 0, learning: 0, review: 0 } })];
		fakeSession(["c1"], quiet);
		await mount(<StudyView initialCourseId="anat" />);
		await grade(3);
		assert.equal($("study-next-course"), null);
		assert.ok($("study-next-today"), "Today is always there");
	});
});

// ─── after a finished lesson ─────────────────────────────────────────────────

function fakeLesson(opts: { statements: number; courses?: Array<{ id: string; name: string }>; failSource?: boolean }) {
	globalThis.fetch = (async (input: unknown) => {
		const url = String(input);
		if (url === "/api/create/lesson-source?chat=chat%201") {
			if (opts.failSource) return json({ error: "no" }, 404);
			return json({ chatId: "chat 1", title: "T", statements: Array.from({ length: opts.statements }, (_, i) => ({ id: `s${i}`, text: `s${i}` })) });
		}
		if (url === "/api/study/courses?archived=include") return json({ courses: opts.courses ?? [{ id: "anat", name: "Anatomy" }] });
		return json({ error: `unexpected ${url}` }, 404);
	}) as typeof fetch;
}

describe("LessonNextSteps", () => {
	it("offers cards from the lesson once it has statements, and the way back to the course by name", async () => {
		fakeLesson({ statements: 6 });
		await mount(<LessonNextSteps chatId="chat 1" courseId="anat" />);
		assert.equal($("lesson-next-cards")!.getAttribute("href"), "/create?lesson=chat%201");
		assert.equal($("lesson-next-course")!.getAttribute("href"), "/course/anat");
		assert.match($("lesson-next-course")!.textContent!, /Back to Anatomy/);
	});

	it("leaves the cards button out when the lesson has no statements yet or cannot be read", async () => {
		fakeLesson({ statements: 0 });
		await mount(<LessonNextSteps chatId="chat 1" courseId="anat" />);
		assert.equal($("lesson-next-cards"), null);
		assert.ok($("lesson-next-course"));
		await act(async () => root!.unmount());
		host!.remove();
		fakeLesson({ statements: 3, failSource: true });
		await mount(<LessonNextSteps chatId="chat 1" courseId="anat" />);
		assert.equal($("lesson-next-cards"), null);
	});

	it("says 'the course' when the course name is not known", async () => {
		fakeLesson({ statements: 1, courses: [] });
		await mount(<LessonNextSteps chatId="chat 1" courseId="gone" />);
		assert.match($("lesson-next-course")!.textContent!, /Back to the course/);
	});
});
