/**
 * Archiving a course (Learnbox 2.0, 2026-12), in a live linkedom page: the Archive course button and its question on the course page
 * (and the "still running" notice), the archived page (the bar, Restore course, the switched-off buttons and links), and the
 * sidebar's right-click menu on a course row. The server's answers are faked.
 */
import { dom } from "./helpers/linkedom-page.ts";
import React, { act } from "react";
(globalThis as Record<string, unknown>).React = React;

import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, it } from "node:test";
import { createRoot, type Root } from "react-dom/client";
import { AppRouterContext } from "next/dist/shared/lib/app-router-context.shared-runtime";
import { CourseView } from "../components/course/course-view.tsx";
import { useCourseContextMenu } from "../components/course/course-context-menu.tsx";
import { SidebarNav, type SidebarCourse } from "../components/sidebar.tsx";
import type { CoursePageData, CourseArchiveCounts } from "../src/core/index.ts";

// MenuShell places itself on animation frames; linkedom has none
Object.assign(globalThis, {
	requestAnimationFrame: (cb: FrameRequestCallback) => setTimeout(() => cb(0), 0) as unknown as number,
	cancelAnimationFrame: (id: number) => clearTimeout(id),
});

const originalFetch = globalThis.fetch;
let root: Root | undefined;
let host: HTMLDivElement | undefined;
let studyEvents = 0;
const onStudyChanged = () => void studyEvents++;

beforeEach(() => {
	studyEvents = 0;
	window.addEventListener("lh:study-changed", onStudyChanged);
});
afterEach(async () => {
	globalThis.fetch = originalFetch;
	window.removeEventListener("lh:study-changed", onStudyChanged);
	if (root) await act(async () => root!.unmount());
	host?.remove();
	root = host = undefined;
	for (const stray of document.querySelectorAll("[data-testid='archive-course-dialog']")) stray.remove();
});

const $ = (testid: string, within: ParentNode = document) => within.querySelector(`[data-testid="${testid}"]`) as HTMLElement | null;
const $$ = (testid: string, within: ParentNode = document) => [...within.querySelectorAll(`[data-testid="${testid}"]`)] as HTMLElement[];
const settle = () => act(async () => { await new Promise((r) => setTimeout(r, 40)); });
const click = async (el: HTMLElement | null) => {
	assert.ok(el, "the element to click exists");
	await act(async () => { el.click(); });
	await settle();
};
async function mount(node: React.ReactNode) {
	const router = { push: () => {}, replace: () => {}, back: () => {}, forward: () => {}, refresh: () => {}, prefetch: () => {} };
	host = document.createElement("div");
	document.body.append(host);
	root = createRoot(host);
	await act(async () => root!.render(<AppRouterContext.Provider value={router as never}>{node}</AppRouterContext.Provider>));
	await settle();
}
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });

const page = (over: Partial<CoursePageData> = {}): CoursePageData => ({
	course: { id: "anat", name: "Anatomy", color: "orange" },
	exams: [],
	waiting: 0,
	today: { id: "anat", name: "Anatomy", color: "orange", daysLeft: null, total: 10, learned: 4, tasks: [{ kind: "cards", due: 3, fresh: 2 }], more: 0 },
	newQuota: 5,
	subdecks: [{ name: "Bones", total: 10, unseen: 2, active: true }],
	weak: [],
	lessons: [],
	jobs: [],
	lectures: [{ id: "p1", title: "Heart.pdf", pages: 12, needsCards: true, exams: [] }],
	quizzes: [],
	...over,
});

function fakeCourse(initial: CoursePageData, preview: CourseArchiveCounts = { cards: 1, lessons: 3, pdfs: 2, running: false }) {
	let data = initial;
	const calls: Array<{ method: string; url: string; body?: unknown }> = [];
	let failPut: string | null = null;
	globalThis.fetch = (async (input: unknown, init?: RequestInit) => {
		const url = String(input);
		const method = init?.method ?? "GET";
		calls.push({ method, url, ...(init?.body ? { body: JSON.parse(String(init.body)) } : {}) });
		if (url === "/api/study/courses/anat/archive") {
			if (method === "GET") return json(preview);
			if (failPut) return json({ error: failPut }, 409);
			const archived = (JSON.parse(String(init!.body)) as { archived: boolean }).archived;
			data = { ...data, course: { ...data.course, ...(archived ? { archivedAt: "2026-12-07T10:00:00.000Z" } : { archivedAt: undefined }) } };
			return json(archived ? preview : { ok: true });
		}
		if (url === "/api/study/courses/anat") return json(data);
		if (url.startsWith("/api/create/courses")) return json({ courses: [] });
		return json({ error: `unexpected ${url}` }, 404);
	}) as typeof fetch;
	return { calls, failPut: (m: string | null) => (failPut = m) };
}

describe("the course page: Archive course", () => {
	it("has the button next to the pencil; it asks with the counts, and Archive course puts the course away and tells the sidebar", async () => {
		const fake = fakeCourse(page());
		await mount(<CourseView courseId="anat" />);
		assert.ok($("course-archive"), "the button");
		assert.equal($("course-archived-bar"), null);
		await click($("course-archive"));
		assert.equal($("archive-course-title")!.textContent, "Archive Anatomy?");
		assert.equal(
			$("archive-course-text")!.textContent,
			"The course leaves the sidebar, Today, studying and your phone, with its 1 card, 3 lessons and 2 PDFs. Nothing is deleted; you can restore it from the Archive.",
		);
		assert.equal($("archive-course-confirm")!.textContent, "Archive course");
		assert.equal($("archive-course-cancel")!.textContent, "Cancel");
		assert.ok(fake.calls.some((c) => c.method === "GET" && c.url === "/api/study/courses/anat/archive"));
		await click($("archive-course-confirm"));
		const put = fake.calls.find((c) => c.method === "PUT")!;
		assert.deepEqual(put.body, { archived: true });
		assert.equal($("archive-course-dialog"), null, "the dialog is gone");
		assert.equal(studyEvents, 1);
		assert.ok($("course-archived-bar"), "the page reloaded as an archived course");
	});

	it("Cancel changes nothing", async () => {
		const fake = fakeCourse(page());
		await mount(<CourseView courseId="anat" />);
		await click($("course-archive"));
		await click($("archive-course-cancel"));
		assert.equal($("archive-course-dialog"), null);
		assert.equal(fake.calls.some((c) => c.method === "PUT"), false);
		assert.equal(studyEvents, 0);
	});

	it("says it plainly when a card run or a quiz is still running: only OK, nothing to confirm", async () => {
		const fake = fakeCourse(page(), { cards: 1, lessons: 0, pdfs: 0, running: true });
		await mount(<CourseView courseId="anat" />);
		await click($("course-archive"));
		assert.equal($("archive-course-running")!.textContent, "A card run or a practice quiz of Anatomy is still running. Archive the course when it is done.");
		assert.equal($("archive-course-confirm"), null);
		assert.equal($("archive-course-cancel"), null);
		await click($("archive-course-ok"));
		assert.equal($("archive-course-dialog"), null);
		assert.equal(fake.calls.some((c) => c.method === "PUT"), false);
	});

	it("shows the server's refusal inside the question and keeps the dialog open", async () => {
		const fake = fakeCourse(page());
		await mount(<CourseView courseId="anat" />);
		await click($("course-archive"));
		fake.failPut("A card run or a practice quiz of Anatomy is still running. Archive the course when it is done.");
		await click($("archive-course-confirm"));
		assert.match($("archive-course-error")!.textContent!, /still running/);
		assert.ok($("archive-course-dialog"));
	});

	it("uses the singular for exactly one", async () => {
		fakeCourse(page(), { cards: 1, lessons: 1, pdfs: 1, running: false });
		await mount(<CourseView courseId="anat" />);
		await click($("course-archive"));
		assert.match($("archive-course-text")!.textContent!, /with its 1 card, 1 lesson and 1 PDF\./);
	});
});

describe("the page of an archived course", () => {
	const archived = () => page({ course: { id: "anat", name: "Anatomy", color: "orange", archivedAt: "2026-12-07T10:00:00.000Z" } });

	it("shows the bar, no Archive button, and switches off studying and new content", async () => {
		fakeCourse(archived());
		await mount(<CourseView courseId="anat" />);
		assert.equal($("course-archived-bar")!.textContent!.includes("This course is in the archive."), true);
		assert.equal($("course-archive"), null);
		for (const id of ["course-study", "course-new-lesson", "course-practice", "course-add-pdf"]) {
			const el = $(id)!;
			assert.ok(el, id);
			assert.equal(el.tagName.toLowerCase(), "button", `${id} is not a link any more`);
			assert.equal((el as HTMLButtonElement).disabled, true, `${id} is disabled`);
			assert.equal(el.getAttribute("href"), null, id);
		}
		const make = $("course-lecture-cards")!;
		assert.equal(make.getAttribute("aria-disabled"), "true");
		assert.equal(make.getAttribute("href"), null, "Make cards is no link");
		assert.equal($$("subdeck-lesson").length, 0, "no per-subdeck Lesson links");
	});

	it("Restore course puts it back, reloads the page into the normal one and tells the sidebar", async () => {
		const fake = fakeCourse(archived());
		await mount(<CourseView courseId="anat" />);
		await click($("course-restore"));
		assert.deepEqual(fake.calls.find((c) => c.method === "PUT")!.body, { archived: false });
		assert.equal(studyEvents, 1);
		assert.equal($("course-archived-bar"), null);
		assert.ok($("course-archive"), "the Archive button is back");
		assert.equal($("course-study")!.getAttribute("href"), "/study?course=anat");
		assert.equal($$("subdeck-lesson").length, 1);
	});

	it("a normal page has live buttons and links", async () => {
		fakeCourse(page());
		await mount(<CourseView courseId="anat" />);
		assert.equal($("course-study")!.getAttribute("href"), "/study?course=anat");
		assert.equal($("course-lecture-cards")!.getAttribute("href"), "/create?lecture=p1&course=anat");
		assert.equal($$("subdeck-lesson").length, 1);
	});
});

describe("the sidebar's menu on a course row", () => {
	const courses: SidebarCourse[] = [
		{ id: "anat", name: "Anatomy", color: "orange", daysLeft: 2 },
		{ id: "bio", name: "Biology", color: "aqua", daysLeft: null },
	];
	function Harness() {
		const menu = useCourseContextMenu<SidebarCourse>();
		return (
			<>
				<SidebarNav courses={courses} pathname="/" adding={false} onToggleAdd={() => {}} onCreated={() => {}} onCourseContext={menu.open} />
				{menu.element}
			</>
		);
	}
	const rightClick = async (el: HTMLElement) => {
		await act(async () => {
			el.dispatchEvent(new dom.window.Event("contextmenu", { bubbles: true, cancelable: true }));
		});
		await settle();
	};
	const fakeArchive = () => {
		const calls: Array<{ method: string; url: string; body?: unknown }> = [];
		globalThis.fetch = (async (input: unknown, init?: RequestInit) => {
			const url = String(input);
			calls.push({ method: init?.method ?? "GET", url, ...(init?.body ? { body: JSON.parse(String(init.body)) } : {}) });
			if (/^\/api\/study\/courses\/[^/]+\/archive$/.test(url)) return json(init?.method === "PUT" ? { cards: 5, lessons: 0, pdfs: 0, running: false } : { cards: 5, lessons: 0, pdfs: 0, running: false });
			return json({ error: `unexpected ${url}` }, 404);
		}) as typeof fetch;
		return calls;
	};

	it("right-click opens a menu with one item, Archive course…, which asks and then archives that course", async () => {
		const calls = fakeArchive();
		await mount(<Harness />);
		assert.equal($("course-context-menu"), null);
		await rightClick($$("nav-course")[1]!);
		const menu = $("course-context-menu")!;
		assert.ok(menu);
		assert.equal($$("ctx-course-archive").length, 1);
		assert.equal($("ctx-course-archive")!.textContent, "Archive course…");
		await click($("ctx-course-archive"));
		assert.equal($("course-context-menu"), null, "the menu closes");
		assert.equal($("archive-course-title")!.textContent, "Archive Biology?");
		assert.match($("archive-course-text")!.textContent!, /with its 5 cards, 0 lessons and 0 PDFs/);
		await click($("archive-course-confirm"));
		assert.deepEqual(calls.find((c) => c.method === "PUT"), { method: "PUT", url: "/api/study/courses/bio/archive", body: { archived: true } });
		assert.equal(studyEvents, 1);
		assert.equal($("archive-course-dialog"), null);
	});

	it("a plain click on the row still just navigates (no menu)", async () => {
		fakeArchive();
		await mount(<Harness />);
		await click($$("nav-course")[0]!);
		assert.equal($("course-context-menu"), null);
	});
});
