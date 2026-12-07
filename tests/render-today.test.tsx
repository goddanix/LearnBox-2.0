/**
 * The Today page and the course page (Learnbox 2.0, 2026-11): the course cards with colour, progress and tasks, the task
 * links, "Mark as done", the empty state, and on the course page the settings that save, the colour swatches, the
 * subdecks with their lesson buttons, the lessons and the weak spots. A live linkedom page with the server's answers faked.
 * The graph field is switched off (`rendering={false}`): the canvas needs a real browser.
 */
import { dom } from "./helpers/linkedom-page.ts";
import React, { act } from "react";
(globalThis as Record<string, unknown>).React = React;

import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import { createRoot, type Root } from "react-dom/client";
import { AppRouterContext } from "next/dist/shared/lib/app-router-context.shared-runtime";
import { CourseView } from "../components/course/course-view.tsx";
import { SidebarNav, type SidebarCourse } from "../components/sidebar.tsx";
import { NewCourseForm } from "../components/study/new-course-form.tsx";
import { TodayView } from "../components/today/today-view.tsx";
import { daysLabel, examLabel } from "../components/today/course-style.ts";
import type { CoursePageData, TodayCourse, TodayPlan } from "../src/core/index.ts";

const originalFetch = globalThis.fetch;
let root: Root | undefined;
let host: HTMLDivElement | undefined;

afterEach(async () => {
	globalThis.fetch = originalFetch;
	if (root) await act(async () => root!.unmount());
	host?.remove();
	root = host = undefined;
});

const $ = (testid: string, within: ParentNode = document) => within.querySelector(`[data-testid="${testid}"]`) as HTMLElement | null;
const $$ = (testid: string, within: ParentNode = document) => [...within.querySelectorAll(`[data-testid="${testid}"]`)] as HTMLElement[];
const settle = () => act(async () => { await new Promise((r) => setTimeout(r, 40)); });
const click = async (el: HTMLElement) => { await act(async () => { el.click(); }); await settle(); };
/** Sets a field the way a person would, so React sees the change (the prototype's setter, not the instance's: React tracks the instance's value). */
async function type(el: Element | null, value: string) {
	await act(async () => {
		Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el), "value")!.set!.call(el, value);
		el!.dispatchEvent(new dom.window.Event("input", { bubbles: true }));
		el!.dispatchEvent(new dom.window.Event("change", { bubbles: true }));
	});
	await settle();
}
/** Tick or untick a checkbox: linkedom's click() does not flip it, and React reads `checked` on the click. */
async function tick(el: Element | null | undefined) {
	assert.ok(el, "the checkbox exists");
	await act(async () => {
		const box = el as HTMLInputElement;
		box.checked = !box.checked;
		box.dispatchEvent(new dom.window.Event("click", { bubbles: true }));
	});
	await new Promise((r) => setTimeout(r, 40));
}
/** Submits a form (linkedom does not turn a click on a submit button into a submit). */
async function submit(form: Element | null) {
	await act(async () => {
		form!.dispatchEvent(new dom.window.Event("submit", { bubbles: true, cancelable: true }));
	});
	await settle();
}

async function mount(node: React.ReactNode) {
	const router = { push: () => {}, replace: () => {}, back: () => {}, forward: () => {}, refresh: () => {}, prefetch: () => {} };
	host = document.createElement("div");
	document.body.append(host);
	root = createRoot(host);
	await act(async () => root!.render(<AppRouterContext.Provider value={router as never}>{node}</AppRouterContext.Provider>));
	await settle();
}

const course = (over: Partial<TodayCourse> = {}): TodayCourse => ({
	id: "anat",
	name: "Anatomy",
	color: "orange",
	nextExam: { id: "e1", name: "Anatomy exam", date: "2026-11-12", daysLeft: 2, bufferDays: 0 },
	daysLeft: 2,
	total: 612,
	learned: 306,
	tasks: [{ kind: "cards", due: 40, fresh: 12 }],
	more: 0,
	...over,
});

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });

describe("labels", () => {
	it("says when the exam is", () => {
		assert.equal(daysLabel(0), "today");
		assert.equal(daysLabel(1), "tomorrow");
		assert.equal(daysLabel(5), "in 5 days");
		assert.match(examLabel("2026-11-12"), /Thu.*12.*Nov/);
		assert.equal(examLabel("garbage"), "garbage");
	});
});

describe("TodayView", () => {
	let archiveError: string | null = null;
	function fakeToday(plan: TodayPlan) {
		archiveError = null;
		const calls: Array<{ url: string; method: string; body?: unknown }> = [];
		globalThis.fetch = (async (input: unknown, init?: RequestInit) => {
			const url = String(input);
			calls.push({ url, method: init?.method ?? "GET", ...(init?.body ? { body: JSON.parse(String(init.body)) } : {}) });
			if (url === "/api/today") return json(plan);
			if (url.endsWith("/done")) return json({ done: true });
			if (/^\/api\/study\/courses\/[^/]+\/exams\/[^/]+\/archive$/.test(url) && init?.method === "PUT") {
				return archiveError ? json({ error: archiveError }, 400) : json({ cards: 3, lessons: 1, pdfs: 0 });
			}
			return json({ error: `unexpected ${url}` }, 404);
		}) as typeof fetch;
		return calls;
	}

	it("shows a coloured card per course with exam, progress and the cards task", async () => {
		fakeToday({ courses: [course(), course({ id: "bio", name: "Biology", color: "aqua", nextExam: undefined, daysLeft: null, total: 87, learned: 0 })] });
		await mount(<TodayView rendering={false} />);
		const cards = $$("today-course");
		assert.equal(cards.length, 2);
		assert.equal(cards[0]!.getAttribute("data-color"), "orange");
		assert.equal(cards[1]!.getAttribute("data-color"), "aqua");
		assert.match($("today-course-exam", cards[0]!)!.textContent!, /^Anatomy exam · .*12.* · in 2 days$/);
		assert.equal($("today-course-exam", cards[1]!)!.textContent, "No exam ahead");
		assert.equal($("today-course-learned", cards[0]!)!.textContent, "306 of 612 learned");
		assert.match($("today-course-bar", cards[0]!)!.getAttribute("style")!, /width:\s*50%/);
		assert.match($("today-course-bar", cards[1]!)!.getAttribute("style")!, /width:\s*0%/);
		const task = $("today-task", cards[0]!)!;
		assert.equal(task.getAttribute("data-kind"), "cards");
		assert.match(task.textContent!, /Study cards/);
		assert.match(task.textContent!, /40 due · 12 new/);
		assert.equal($("task-cards-start", task)!.getAttribute("href"), "/study?course=anat");
		assert.equal($("today-course-head", cards[0]!)!.getAttribute("href"), "/course/anat");
	});

	it("says 'Done for today' when no card is due or new", async () => {
		fakeToday({ courses: [course({ tasks: [{ kind: "cards", due: 0, fresh: 0 }] })] });
		await mount(<TodayView rendering={false} />);
		assert.match($("today-task")!.textContent!, /Done for today/);
		assert.equal($("task-cards-start")!.textContent, "Open");
	});

	it("lists lessons, weak spots and drafts with links to where they go", async () => {
		fakeToday({
			courses: [
				course({
					tasks: [
						{ kind: "cards", due: 1, fresh: 0 },
						{ kind: "lesson", chatId: "c1", title: "Brachial plexus", plan: { reached: 2, total: 5 }, waiting: false },
						{ kind: "lesson", chatId: "c2", title: "Hip joint", waiting: true },
						{ kind: "weak", count: 7, cardIds: ["w1", "w2"] },
						{ kind: "drafts", jobId: "j1", name: "Lecture 4.pdf", count: 12 },
					],
					more: 2,
				}),
			],
		});
		await mount(<TodayView rendering={false} />);
		const rows = $$("today-task");
		assert.deepEqual(rows.map((r) => r.getAttribute("data-kind")), ["cards", "lesson", "lesson", "weak", "drafts"]);
		assert.match(rows[1]!.textContent!, /Continue lesson/);
		assert.match(rows[1]!.textContent!, /Brachial plexus · step 2 of 5/);
		assert.match(rows[2]!.textContent!, /Hip joint · a question is waiting/);
		assert.equal($("task-lesson-continue", rows[1]!)!.getAttribute("href"), "/chat/c1");
		assert.match(rows[3]!.textContent!, /7 cards you keep missing/);
		assert.equal($("task-weak-start", rows[3]!)!.getAttribute("href"), "/chat/new?course=anat&cards=w1,w2");
		assert.match(rows[4]!.textContent!, /Lecture 4\.pdf · 12 cards waiting/);
		assert.equal($("task-drafts-review", rows[4]!)!.getAttribute("href"), "/create?job=j1");
		assert.match($("today-course-more")!.textContent!, /\+2 more on the course page/);
	});

	it("offers to make cards from a PDF of the course, with the pages and the subdeck it is for", async () => {
		fakeToday({
			courses: [
				course({
					tasks: [
						{ kind: "cards", due: 1, fresh: 0 },
						{ kind: "makecards", lectureId: "lec 1", title: "Slides 4", pages: 30, subdeck: "Bones" },
						{ kind: "makecards", lectureId: "lec2", title: "Slides 5", pages: null },
					],
				}),
			],
		});
		await mount(<TodayView rendering={false} />);
		const rows = $$("today-task");
		assert.deepEqual(rows.map((r) => r.getAttribute("data-kind")), ["cards", "makecards", "makecards"]);
		assert.match(rows[1]!.textContent!, /Make cards/);
		assert.match(rows[1]!.textContent!, /Slides 4 · 30 pages · Bones/);
		assert.equal($("task-makecards", rows[1]!)!.getAttribute("href"), "/create?lecture=lec%201&course=anat");
		assert.match(rows[2]!.textContent!, /Slides 5/);
		assert.doesNotMatch(rows[2]!.textContent!, /pages/);
	});

	it("offers a practice quiz in the buffer days before the exam, right after the cards", async () => {
		fakeToday({ courses: [course({ daysLeft: 3, tasks: [{ kind: "cards", due: 4, fresh: 0 }, { kind: "exam", daysLeft: 3, exam: "Anatomy exam" }] })] });
		await mount(<TodayView rendering={false} />);
		const rows = $$("today-task");
		assert.deepEqual(rows.map((r) => r.getAttribute("data-kind")), ["cards", "exam"]);
		assert.match(rows[1]!.textContent!, /Exam practice/);
		assert.match(rows[1]!.textContent!, /Anatomy exam is in 3 days — try a practice quiz/);
		assert.equal($("task-exam-start", rows[1]!)!.getAttribute("href"), "/quiz/new?course=anat");
	});

	it("asks to archive an exam that is over, first in the course card; Archive sends the PUT and reads the plan again", async () => {
		const calls = fakeToday({
			courses: [course({ tasks: [{ kind: "examover", examId: "e0", exam: "Anatomy midterm", date: "2026-11-01" }, { kind: "cards", due: 4, fresh: 0 }] })],
		});
		await mount(<TodayView rendering={false} />);
		const rows = $$("today-task");
		assert.deepEqual(rows.map((r) => r.getAttribute("data-kind")), ["examover", "cards"]);
		assert.match(rows[0]!.textContent!, /Anatomy midterm is over\./);
		assert.match(rows[0]!.textContent!, /Archive it\?/);
		assert.equal($("task-examover-archive", rows[0]!)!.textContent, "Archive");
		let events = 0;
		const onChanged = () => void events++;
		window.addEventListener("lh:study-changed", onChanged);
		try {
			await click($("task-examover-archive")!);
		} finally {
			window.removeEventListener("lh:study-changed", onChanged);
		}
		const put = calls.find((c) => c.method === "PUT");
		assert.equal(put?.url, "/api/study/courses/anat/exams/e0/archive");
		assert.deepEqual(put?.body, { archived: true });
		// read again (the page listens to the study-changed event AND onChanged runs, so twice: harmless double reload)
		assert.ok(calls.filter((c) => c.url === "/api/today").length >= 2, "the plan is read again");
		assert.equal(events, 1, "the other screens hear of it");
	});

	it("shows the server's message in the detail line when archiving the exam fails", async () => {
		const calls = fakeToday({ courses: [course({ tasks: [{ kind: "examover", examId: "e0", exam: "Anatomy midterm", date: "2026-11-01" }] })] });
		archiveError = "Anatomy midterm is in the archive already";
		await mount(<TodayView rendering={false} />);
		await click($("task-examover-archive")!);
		assert.match($("today-task")!.textContent!, /in the archive already/);
		assert.doesNotMatch($("today-task")!.textContent!, /Archive it\?/);
		assert.equal(calls.filter((c) => c.url === "/api/today").length, 1, "no reload after a failure");
		assert.equal(($("task-examover-archive") as HTMLButtonElement).disabled, false, "the button is usable again");
	});

	it("marks a lesson as done and reads the plan again", async () => {
		const calls = fakeToday({ courses: [course({ tasks: [{ kind: "cards", due: 1, fresh: 0 }, { kind: "lesson", chatId: "c1", title: "Hip", waiting: false }] })] });
		await mount(<TodayView rendering={false} />);
		await click($("task-lesson-done")!);
		const put = calls.find((c) => c.method === "PUT");
		assert.equal(put?.url, "/api/chats/c1/done");
		assert.deepEqual(put?.body, { done: true });
		assert.equal(calls.filter((c) => c.url === "/api/today").length, 2, "the plan is read again");
	});

	it("shows the empty state with a way to add the first course", async () => {
		fakeToday({ courses: [] });
		await mount(<TodayView rendering={false} />);
		assert.ok($("today-empty"));
		assert.ok($("new-course-name"));
	});

	it("shows the graph field next to the plan, with a link to the full graph", async () => {
		fakeToday({ courses: [course()] });
		await mount(<TodayView rendering={false} />);
		assert.ok($("today-graph"));
		assert.equal($("today-open-graph")!.getAttribute("href"), "/graph");
		assert.match($("today-graph")!.textContent!, /switched off/);
	});

	it("shows the server's message when the plan cannot be read", async () => {
		globalThis.fetch = (async () => json({ error: "disk on fire" }, 500)) as typeof fetch;
		await mount(<TodayView rendering={false} />);
		assert.match(document.body.textContent!, /disk on fire/);
	});
});

describe("CourseView", () => {
	const page = (over: Partial<CoursePageData> = {}): CoursePageData => ({
		course: { id: "anat", name: "Anatomy", color: "orange" },
		exams: [{ id: "e1", name: "Anatomy exam", date: "2026-11-12", bufferDays: 0, daysLeft: 2, cards: 612, pdfs: 1, lessons: 2 }],
		waiting: 0,
		today: course(),
		newQuota: 12,
		subdecks: [
			{ name: "Bones", total: 10, unseen: 2, active: true },
			{ name: "1 Upper limb", total: 20, unseen: 20, active: false },
		],
		weak: [{ id: "w1", front: "Brachial plexus roots", back: "C5-T1", lapses: 4 }],
		lessons: [
			{ id: "c1", title: "Brachial plexus", updatedAt: new Date().toISOString(), open: true, done: false, waiting: false, plan: { reached: 1, total: 4 }, exams: [] },
			{ id: "c2", title: "Hip joint", updatedAt: new Date().toISOString(), open: false, done: true, waiting: false, exams: [] },
		],
		jobs: [
			{ id: "j1", kind: "cards", name: "Lecture 4.pdf", state: "done", running: false, createdAt: "2026-11-01T10:00:00.000Z", nPages: 10, total: 10, counts: { pending: 0, running: 0, done: 10, error: 0 }, drafts: 12, adopted: 2, courseId: "anat" },
		],
		lectures: [],
		quizzes: [],
		...over,
	});

	function fakeCourse(initial: CoursePageData) {
		let data = initial;
		const patches: Array<Record<string, unknown>> = [];
		const dones: Array<{ url: string; done: boolean }> = [];
		const examCalls: Array<{ method: string; url: string; body?: unknown }> = [];
		const libraryPatches: Array<{ url: string; body: unknown }> = [];
		const archiveCalls: Array<{ method: string; url: string; body?: unknown }> = [];
		let preview = { cards: 12, lessons: 1, pdfs: 2 };
		let failWith: string | null = null;
		globalThis.fetch = (async (input: unknown, init?: RequestInit) => {
			const url = String(input);
			if (url === "/api/study/courses/anat" && init?.method === "PATCH") {
				if (failWith) return json({ error: failWith }, 400);
				const body = JSON.parse(String(init.body)) as Record<string, unknown>;
				patches.push(body);
				if (typeof body.name === "string") data = { ...data, course: { ...data.course, name: body.name } };
				if (typeof body.color === "string") data = { ...data, course: { ...data.course, color: body.color as never } };
				return json({ subdecks: data.subdecks });
			}
			if (url === "/api/study/courses/anat/exams" && init?.method === "POST") {
				const body = JSON.parse(String(init.body)) as { name: string; date: string; bufferDays: number };
				examCalls.push({ method: "POST", url, body });
				if (failWith) return json({ error: failWith }, 400);
				const exam = { id: `e${data.exams.length + 1}`, ...body, daysLeft: 10, cards: 0, pdfs: 0, lessons: 0 };
				data = { ...data, exams: [...data.exams, exam] };
				return json({ exam });
			}
			const examUrl = /^\/api\/study\/courses\/anat\/exams\/([^/]+)$/.exec(url);
			if (examUrl && (init?.method === "PATCH" || init?.method === "DELETE")) {
				const body = init.method === "PATCH" ? (JSON.parse(String(init.body)) as Record<string, unknown>) : undefined;
				examCalls.push({ method: init.method, url, body });
				if (failWith) return json({ error: failWith }, 400);
				data = {
					...data,
					exams: init.method === "DELETE" ? data.exams.filter((e) => e.id !== examUrl[1]) : data.exams.map((e) => (e.id === examUrl[1] ? { ...e, ...body } : e)),
				};
				return json(init.method === "DELETE" ? { ok: true } : { exam: data.exams.find((e) => e.id === examUrl[1]) });
			}
			if (/^\/api\/study\/courses\/anat\/exams\/[^/]+\/archive$/.test(url)) {
				archiveCalls.push({ method: init?.method ?? "GET", url, ...(init?.body ? { body: JSON.parse(String(init.body)) } : {}) });
				if (failWith) return json({ error: failWith }, 400);
				return json(preview);
			}
			if (/^\/api\/library\/[^/]+\/archive$/.test(url) && init?.method === "PUT") {
				archiveCalls.push({ method: "PUT", url, body: JSON.parse(String(init.body)) });
				if (failWith) return json({ error: failWith }, 400);
				const id = decodeURIComponent(url.split("/")[3]!);
				data = { ...data, lectures: data.lectures.filter((l) => l.id !== id) };
				return json({ source: {} });
			}
			if (url === "/api/study/courses/anat") return json(data);
			if (url.startsWith("/api/library/") && init?.method === "PATCH") {
				libraryPatches.push({ url, body: JSON.parse(String(init.body)) });
				const id = decodeURIComponent(url.slice("/api/library/".length));
				const body = JSON.parse(String(init.body)) as { exams?: string[] };
				data = { ...data, lectures: data.lectures.map((l) => (l.id === id ? { ...l, exams: body.exams ?? l.exams } : l)) };
				return json({ source: {} });
			}
			if (url === "/api/create/courses") return json({ courses: [] });
			if (url.endsWith("/done")) {
				dones.push({ url, done: JSON.parse(String(init?.body)).done });
				return json({ done: true });
			}
			return json({ error: `unexpected ${url}` }, 404);
		}) as typeof fetch;
		return { patches, dones, examCalls, libraryPatches, archiveCalls, setPreview: (p: typeof preview) => (preview = p), fail: (m: string | null) => (failWith = m) };
	}

	it("shows the head with name, exam, progress and the buttons to learn", async () => {
		fakeCourse(page());
		await mount(<CourseView courseId="anat" />);
		assert.equal($("course-name")!.textContent, "Anatomy");
		assert.equal($("course-head")!.getAttribute("data-color"), "orange");
		assert.match($("course-next-exam")!.textContent!, /Anatomy exam · .*12.* · in 2 days/);
		assert.equal($("course-deadline") === null, true, "a course has no date of its own any more");
		assert.equal($("course-learned")!.textContent, "306 of 612 learned");
		assert.equal(($("course-new-per-day") as HTMLInputElement).getAttribute("placeholder"), "auto (12)");
		assert.equal($("course-study")!.getAttribute("href"), "/study?course=anat");
		assert.match($("course-study")!.textContent!, /52 today/);
		assert.equal($("course-new-lesson")!.getAttribute("href"), "/chat/new?course=anat");
		assert.equal($("course-practice")!.getAttribute("href"), "/quiz/new?course=anat", "practice is the practice quiz, for this course");
		assert.match($("course-practice")!.textContent!, /Practice quiz/);
		assert.equal($("course-add-pdf")!.tagName.toLowerCase(), "button", "uploads on the page, into this course");
	});

	it("saves a colour", async () => {
		const server = fakeCourse(page());
		await mount(<CourseView courseId="anat" />);
		await click($("course-color-violet")!);
		assert.deepEqual(server.patches.at(-1), { color: "violet" });
		assert.equal($("course-head")!.getAttribute("data-color"), "violet");
		assert.equal($("course-color-violet")!.getAttribute("aria-checked"), "true");
	});

	it("lists the course's exams with their day, buffer and what belongs to them", async () => {
		fakeCourse(page({ waiting: 5, waitUntil: { id: "e1", name: "Anatomy exam", date: "2026-11-12", daysLeft: 2, bufferDays: 0 } }));
		await mount(<CourseView courseId="anat" />);
		const rows = $$("course-exam");
		assert.equal(rows.length, 1);
		assert.equal(($("course-exam-name", rows[0]!) as HTMLInputElement).value, "Anatomy exam");
		assert.equal(($("course-exam-date", rows[0]!) as HTMLInputElement).value, "2026-11-12");
		assert.equal(($("course-exam-buffer", rows[0]!) as HTMLInputElement).value, "0");
		assert.equal($("course-exam-summary", rows[0]!)!.textContent, "in 2 days · 612 cards · 1 PDF · 2 lessons");
		assert.match($("course-exams-waiting")!.textContent!, /^5 new cards without an exam wait until after Anatomy exam \(.*12.*\)\.$/);
		assert.equal($("course-exams-empty") === null, true);
	});

	it("says when a course has no exams yet", async () => {
		fakeCourse(page({ exams: [], today: course({ nextExam: undefined, daysLeft: null }) }));
		await mount(<CourseView courseId="anat" />);
		assert.equal($$("course-exam").length, 0);
		assert.match($("course-exams-empty")!.textContent!, /No exams yet/);
		assert.equal($("course-next-exam") === null, true, "no exam ahead, no head line for it");
	});

	it("adds an exam with its name, day and buffer days (3 unless changed)", async () => {
		const server = fakeCourse(page({ exams: [] }));
		await mount(<CourseView courseId="anat" />);
		const submitButton = $("course-exam-add-submit") as HTMLButtonElement;
		assert.equal(submitButton.disabled, true, "a name and a day are needed");
		assert.equal(($("course-exam-add-buffer") as HTMLInputElement).value, "3");
		await type($("course-exam-add-name"), "  Midterm ");
		await type($("course-exam-add-date"), "2027-01-20");
		assert.equal(submitButton.disabled, false);
		await submit($("course-exam-add"));
		assert.deepEqual(server.examCalls.at(-1), { method: "POST", url: "/api/study/courses/anat/exams", body: { name: "Midterm", date: "2027-01-20", bufferDays: 3 } });
		assert.deepEqual($$("course-exam").map((r) => ($("course-exam-name", r) as HTMLInputElement).value), ["Midterm"]);
		assert.equal(($("course-exam-add-name") as HTMLInputElement).value, "", "the form is empty again");
	});

	it("keeps the form filled and shows the error when the exam is refused", async () => {
		const server = fakeCourse(page({ exams: [] }));
		server.fail("An exam named Midterm already exists in this course");
		await mount(<CourseView courseId="anat" />);
		await type($("course-exam-add-name"), "Midterm");
		await type($("course-exam-add-date"), "2027-01-20");
		await submit($("course-exam-add"));
		assert.match($("course-exams-error")!.textContent!, /already exists/);
		assert.equal(($("course-exam-add-name") as HTMLInputElement).value, "Midterm");
	});

	it("changes an exam's day at once and its name and buffer when the field is left", async () => {
		const server = fakeCourse(page());
		await mount(<CourseView courseId="anat" />);
		await type($("course-exam-date"), "2026-12-11");
		assert.deepEqual(server.examCalls.at(-1), { method: "PATCH", url: "/api/study/courses/anat/exams/e1", body: { date: "2026-12-11" } });
		await type($("course-exam-buffer"), "4");
		assert.equal(server.examCalls.length, 1, "nothing is sent while typing");
		await act(async () => { $("course-exam-buffer")!.dispatchEvent(new dom.window.Event("focusout", { bubbles: true })); });
		await settle();
		assert.deepEqual(server.examCalls.at(-1)?.body, { bufferDays: 4 });
		await type($("course-exam-name"), "Anatomy final");
		await act(async () => { $("course-exam-name")!.dispatchEvent(new dom.window.Event("focusout", { bubbles: true })); });
		await settle();
		assert.deepEqual(server.examCalls.at(-1)?.body, { name: "Anatomy final" });
	});

	it("archives an exam that is over at once, without asking", async () => {
		const server = fakeCourse(page({ exams: [{ id: "e1", name: "Anatomy exam", date: "2026-11-01", bufferDays: 0, daysLeft: -3, cards: 5, pdfs: 0, lessons: 0 }] }));
		await mount(<CourseView courseId="anat" />);
		await click($("course-exam-archive")!);
		assert.deepEqual(server.archiveCalls, [{ method: "PUT", url: "/api/study/courses/anat/exams/e1/archive", body: { archived: true } }]);
		assert.equal($("exam-archive-dialog") === null, true, "no dialog for an exam that is over");
	});

	it("asks before archiving an exam that is not over yet, saying how many cards, lessons and PDFs leave studying", async () => {
		const server = fakeCourse(page());
		server.setPreview({ cards: 12, lessons: 1, pdfs: 2 });
		await mount(<CourseView courseId="anat" />);
		await click($("course-exam-archive")!);
		assert.deepEqual(server.archiveCalls, [{ method: "GET", url: "/api/study/courses/anat/exams/e1/archive" }], "only the preview is asked for");
		assert.equal($("exam-archive-title")!.textContent, "Archive Anatomy exam?");
		assert.equal($("exam-archive-counts")!.textContent, "12 cards, 1 lesson and 2 PDFs leave studying. You can restore it from the Archive.");
	});

	it("uses the singular for one card and one PDF and the plural for none", async () => {
		const server = fakeCourse(page());
		server.setPreview({ cards: 1, lessons: 0, pdfs: 1 });
		await mount(<CourseView courseId="anat" />);
		await click($("course-exam-archive")!);
		assert.match($("exam-archive-counts")!.textContent!, /^1 card, 0 lessons and 1 PDF leave studying\./);
	});

	it("sends the PUT when the dialog is confirmed, and closes it", async () => {
		const server = fakeCourse(page());
		await mount(<CourseView courseId="anat" />);
		await click($("course-exam-archive")!);
		await click($("exam-archive-confirm")!);
		assert.deepEqual(server.archiveCalls.at(-1), { method: "PUT", url: "/api/study/courses/anat/exams/e1/archive", body: { archived: true } });
		assert.equal(server.archiveCalls.filter((c) => c.method === "PUT").length, 1);
		assert.equal($("exam-archive-dialog") === null, true);
	});

	it("sends nothing when the dialog is cancelled", async () => {
		const server = fakeCourse(page());
		await mount(<CourseView courseId="anat" />);
		await click($("course-exam-archive")!);
		assert.equal($("exam-archive-dialog") === null, false);
		await click($("exam-archive-cancel")!);
		assert.equal($("exam-archive-dialog") === null, true);
		assert.equal(server.archiveCalls.filter((c) => c.method === "PUT").length, 0);
	});

	it("shows the error and opens no dialog when the preview cannot be read", async () => {
		const server = fakeCourse(page());
		await mount(<CourseView courseId="anat" />);
		server.fail("Unknown exam");
		await click($("course-exam-archive")!);
		assert.match($("course-exams-error")!.textContent!, /Unknown exam/);
		assert.equal($("exam-archive-dialog") === null, true);
	});

	it("deletes an exam only after asking, saying that nothing else goes", async () => {
		const server = fakeCourse(page());
		await mount(<CourseView courseId="anat" />);
		await click($("course-exam-delete")!);
		assert.equal($("exam-delete-title")!.textContent, "Delete Anatomy exam?");
		assert.match($("exam-delete-dialog")!.textContent!, /The cards, PDFs and lessons stay as they are/);
		assert.equal(server.examCalls.length, 0);
		await click($("exam-delete-confirm")!);
		assert.deepEqual(server.examCalls.at(-1), { method: "DELETE", url: "/api/study/courses/anat/exams/e1", body: undefined });
		assert.equal($$("course-exam").length, 0);
		assert.equal($("exam-delete-dialog") === null, true);
	});

	it("shows the study order's defaults and saves a number of its own when the field is left", async () => {
		const server = fakeCourse(page());
		await mount(<CourseView courseId="anat" />);
		const field = (id: string) => $(id) as HTMLInputElement;
		assert.deepEqual([field("course-mix-new").getAttribute("placeholder"), field("course-mix-learning").getAttribute("placeholder")], ["1", "2"]);
		await type(field("course-mix-learning"), "4");
		await act(async () => { field("course-mix-learning").dispatchEvent(new dom.window.Event("focusout", { bubbles: true })); });
		await settle();
		assert.deepEqual(server.patches.at(-1), { mixLearning: 4 });
	});

	it("shows the server's message when a setting is refused", async () => {
		const server = fakeCourse(page());
		await mount(<CourseView courseId="anat" />);
		server.fail("Unknown colour");
		await click($("course-color-red")!);
		assert.equal($("course-settings-error")!.textContent, "Unknown colour");
	});

	it("lists the subdecks with a lesson link each and a field for a new one", async () => {
		const server = fakeCourse(page());
		await mount(<CourseView courseId="anat" />);
		const rows = $$("subdeck-row");
		assert.equal(rows.length, 2);
		assert.equal($("subdeck-lesson", rows[0]!)!.getAttribute("href"), "/chat/new?course=anat&subdeck=Bones");
		assert.equal($("subdeck-lesson", rows[1]!)!.getAttribute("href"), "/chat/new?course=anat&subdeck=1%20Upper%20limb");
		await type($("subdeck-new-name"), "Hip");
		await submit($("subdeck-new"));
		assert.deepEqual(server.patches.at(-1), { addSubdeck: "Hip" });
	});

	it("lists the course's PDFs with the subdeck each is for, and a way to make cards from each", async () => {
		fakeCourse(
			page({
				lectures: [
					{ id: "lec1", title: "Slides 4", pages: 30, subdeck: "Bones", needsCards: true, exams: ["e1"] },
					{ id: "lec 2", title: "Slides 5", pages: null, needsCards: false, exams: [] },
				],
			}),
		);
		await mount(<CourseView courseId="anat" />);
		const rows = $$("course-lecture");
		assert.equal(rows.length, 2);
		assert.match(rows[0]!.textContent!, /Slides 4.*PDF · 30 pages · Bones/);
		assert.equal($("course-lecture-cards", rows[0]!)!.textContent, "Make cards");
		assert.equal($("course-lecture-cards", rows[0]!)!.getAttribute("href"), "/create?lecture=lec1&course=anat");
		assert.equal($("course-lecture-cards", rows[1]!)!.textContent, "Make more cards");
		assert.equal($("course-lecture-cards", rows[1]!)!.getAttribute("href"), "/create?lecture=lec%202&course=anat");
	});

	it("archives a PDF from the course page: the PUT goes out and the PDF leaves the list", async () => {
		const server = fakeCourse(
			page({
				lectures: [
					{ id: "lec1", title: "Slides 4", pages: 30, needsCards: true, exams: [] },
					{ id: "lec 2", title: "Slides 5", pages: null, needsCards: false, exams: [] },
				],
			}),
		);
		await mount(<CourseView courseId="anat" />);
		const rows = $$("course-lecture");
		assert.equal($("course-lecture-archive", rows[1]!)!.textContent, "Archive");
		await click($("course-lecture-archive", rows[1]!)!);
		assert.deepEqual(server.archiveCalls, [{ method: "PUT", url: "/api/library/lec%202/archive", body: { archived: true } }]);
		assert.deepEqual($$("course-lecture").map((r) => r.textContent!.includes("Slides 4")), [true], "only the other PDF is left");
	});

	it("shows which exams each PDF is for and saves a change, so its cards follow", async () => {
		const server = fakeCourse(
			page({
				exams: [
					{ id: "e1", name: "Anatomy exam", date: "2026-12-11", bufferDays: 3, daysLeft: 4, cards: 10, pdfs: 1, lessons: 0 },
					{ id: "e2", name: "Anatomy final", date: "2027-02-01", bufferDays: 3, daysLeft: 56, cards: 0, pdfs: 0, lessons: 0 },
				],
				lectures: [{ id: "lec1", title: "Slides 4", pages: 30, needsCards: true, exams: ["e1"] }],
			}),
		);
		await mount(<CourseView courseId="anat" />);
		const boxes = () => $$("course-lecture-exams-box") as HTMLInputElement[];
		assert.deepEqual(boxes().map((b) => [b.getAttribute("data-exam"), b.checked]), [["e1", true], ["e2", false]]);
		await tick(boxes()[1]);
		await settle();
		assert.deepEqual(server.libraryPatches.at(-1), { url: "/api/library/lec1", body: { exams: ["e1", "e2"] } });
		assert.deepEqual(boxes().map((b) => b.checked), [true, true]);
	});

	it("shows no exam checkboxes for a course without exams", async () => {
		fakeCourse(page({ exams: [], lectures: [{ id: "lec1", title: "Slides 4", pages: 30, needsCards: true, exams: [] }] }));
		await mount(<CourseView courseId="anat" />);
		assert.equal($$("course-lecture-exams").length, 0);
	});

	it("says there are no PDFs only when there are neither PDFs nor jobs", async () => {
		fakeCourse(page({ jobs: [], lectures: [] }));
		await mount(<CourseView courseId="anat" />);
		assert.match($("course-material")!.textContent!, /No PDFs for this course yet/);
	});

	it("lists the material, the lessons and the weak spots", async () => {
		fakeCourse(page());
		await mount(<CourseView courseId="anat" />);
		const job = $("course-job")!;
		assert.equal(job.getAttribute("href"), "/create?job=j1");
		assert.match(job.textContent!, /Flashcards · 10 of 10 pages · 12 drafts · 2 in your cards · 10 waiting/);
		const lessons = $$("course-lesson");
		assert.deepEqual(lessons.map((l) => [l.getAttribute("data-open"), l.getAttribute("data-done")]), [["true", "false"], ["false", "true"]]);
		assert.match(lessons[0]!.textContent!, /Step 1 of 4/);
		assert.match(lessons[1]!.textContent!, /Done/);
		assert.equal($("course-lesson-done", lessons[0]!)!.textContent, "Mark as done");
		assert.equal($("course-lesson-done", lessons[1]!)!.textContent, "Reopen");
		assert.match($("course-weak")!.textContent!, /Weak spots · 1/);
	});

	it("lists the practice quizzes of the course, each linking to its run", async () => {
		fakeCourse(
			page({
				quizzes: [
					{ id: "r2", createdAt: "2026-11-09T10:00:00.000Z", scope: { kind: "course" }, state: "ready", asked: 20, answered: 5, points: 17, maxPoints: 20, finished: false },
					{ id: "r1", createdAt: "2026-11-08T10:00:00.000Z", scope: { kind: "weak" }, state: "ready", asked: 10, answered: 10, points: 34, maxPoints: 40, finished: true },
				],
			}),
		);
		await mount(<CourseView courseId="anat" />);
		assert.deepEqual($$("quiz-run").map((a) => a.getAttribute("href")), ["/quiz/r2", "/quiz/r1"]);
		assert.deepEqual($$("quiz-run-score").map((a) => a.textContent), ["5 of 20 answered", "34 of 40 points"]);
	});

	it("shows no quiz list for a course without runs", async () => {
		fakeCourse(page());
		await mount(<CourseView courseId="anat" />);
		assert.equal($("quiz-runs"), null);
	});

	it("offers to make flashcards from the PDFs just added, with the course pre-filled", async () => {
		fakeCourse(page());
		const base = globalThis.fetch;
		const puts: Array<{ url: string; body: unknown }> = [];
		globalThis.fetch = (async (input: unknown, init?: RequestInit) => {
			const url = String(input);
			if (url === "/api/library" && init?.method === "POST") {
				return json({ results: [{ fileName: "slides.pdf", ok: true, source: { id: "L 1", title: "Slides" } }, { fileName: "bad.pdf", ok: false, error: "Not a PDF" }] });
			}
			if (url.startsWith("/api/library/") && init?.method === "PATCH") {
				puts.push({ url, body: JSON.parse(String(init.body)) });
				return json({});
			}
			return base(input as string, init);
		}) as typeof fetch;
		await mount(<CourseView courseId="anat" />);
		const input = $("course-add-pdf-input")!;
		Object.defineProperty(input, "files", { value: [new File(["%PDF"], "slides.pdf", { type: "application/pdf" })], configurable: true });
		await act(async () => { input.dispatchEvent(new dom.window.Event("change", { bubbles: true })); });
		await settle();
		assert.deepEqual(puts, [{ url: "/api/library/L%201", body: { courseId: "anat" } }], "the PDF is put into this course");
		assert.match($("course-upload-next")!.textContent!, /PDF added to this course/);
		assert.equal($("course-upload-cards")!.getAttribute("href"), "/create?lecture=L%201&course=anat");
		assert.match($("course-upload-error")!.textContent!, /bad\.pdf: Not a PDF/, "a PDF that failed is named, the other one still gets its step");
	});

	it("ticks a lesson off and takes the tick back", async () => {
		const server = fakeCourse(page());
		await mount(<CourseView courseId="anat" />);
		await click($$("course-lesson-done")[0]!);
		assert.deepEqual(server.dones.at(-1), { url: "/api/chats/c1/done", done: true });
		await click($$("course-lesson-done")[1]!);
		assert.deepEqual(server.dones.at(-1), { url: "/api/chats/c2/done", done: false });
	});

	it("says so when the course does not exist", async () => {
		globalThis.fetch = (async () => json({ error: "Unknown course" }, 404)) as typeof fetch;
		await mount(<CourseView courseId="nope" />);
		assert.equal($("course-error")!.textContent, "Unknown course");
	});
});

describe("SidebarNav", () => {
	const courses: SidebarCourse[] = [
		{ id: "anat", name: "Anatomy", color: "orange", daysLeft: 2 },
		{ id: "bio", name: "Biology", color: "aqua", daysLeft: null },
	];
	const nav = (pathname: string, adding = false, onCreated: (c: { id: string }) => void = () => {}) =>
		mount(<SidebarNav courses={courses} pathname={pathname} adding={adding} onToggleAdd={() => {}} onCreated={onCreated} />);

	it("has Today, the courses, the graph and the library — and none of the four old doors", async () => {
		await nav("/");
		assert.deepEqual([$("nav-today"), $("nav-graph"), $("nav-library")].map((a) => a!.getAttribute("href")), ["/", "/graph", "/create"]);
		for (const gone of ["new-session", "new-session-practice", "open-study", "open-create"]) assert.equal($(gone), null, gone);
		assert.equal($("nav-library")!.textContent, "Library");
	});

	it("shows each course with its colour dot and the days to its exam", async () => {
		await nav("/");
		const rows = $$("nav-course");
		assert.deepEqual(rows.map((r) => r.getAttribute("href")), ["/course/anat", "/course/bio"]);
		assert.deepEqual(rows.map((r) => r.getAttribute("data-color")), ["orange", "aqua"]);
		assert.equal($("nav-course-days", rows[0]!)!.textContent, "2d");
		assert.equal($("nav-course-days", rows[1]!), null, "a course without an exam shows no days");
		assert.match(rows[0]!.innerHTML, /bg-orange-400/);
		assert.match(rows[1]!.innerHTML, /bg-cyan-400/);
	});

	it("marks the page that is open", async () => {
		await nav("/course/bio");
		assert.equal($$("nav-course")[1]!.getAttribute("aria-current"), "page");
		assert.equal($$("nav-course")[0]!.getAttribute("aria-current"), null);
		assert.equal($("nav-today")!.getAttribute("aria-current"), null);
	});

	it("opens the new-course form on '+ Course' and hands the made course on", async () => {
		const made: string[] = [];
		globalThis.fetch = (async (input: unknown, init?: RequestInit) => {
			assert.equal(String(input), "/api/study/courses");
			assert.deepEqual(JSON.parse(String(init?.body)), { name: "Cardiology" });
			return json({ course: { id: "cardiology", name: "Cardiology", bufferDays: 5, createdAt: "2026-11-10T00:00:00.000Z" } });
		}) as typeof fetch;
		await nav("/", true, (c) => made.push(c.id));
		await type($("new-course-name"), "Cardiology");
		await submit($("new-course-form"));
		assert.deepEqual(made, ["cardiology"]);
	});
});

describe("NewCourseForm", () => {
	it("shows the server's message when the course cannot be made", async () => {
		globalThis.fetch = (async () => json({ error: 'A course called "Anatomy" already exists' }, 400)) as typeof fetch;
		await mount(<NewCourseForm onCreated={() => assert.fail("no course was made")} />);
		await type($("new-course-name"), "Anatomy");
		await submit($("new-course-form"));
		assert.match($("new-course-error")!.textContent!, /already exists/);
	});

	it("does nothing for an empty name", async () => {
		globalThis.fetch = (async () => assert.fail("nothing is sent")) as unknown as typeof fetch;
		await mount(<NewCourseForm onCreated={() => assert.fail("no course was made")} />);
		await submit($("new-course-form"));
		assert.equal($("new-course-add")!.hasAttribute("disabled"), true);
	});
});
