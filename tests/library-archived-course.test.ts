/**
 * The Library leaves out the PDFs and drafts of an archived course (2026-12): a filter only — Restore course brings them back, and every other
 * reader (the course page's lists, the plain jobs/library lists) still gets them. A temp data dir is set BEFORE the first import of config.ts.
 */
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { after, before, beforeEach, describe, it } from "node:test";
import { CREATE_SCHEMA, DEFAULT_MCQ_SETTINGS, type CardsJob, type CreateJobSummary, type LectureSource, type McqJob } from "../src/core/contracts.ts";
import { DEFAULT_CARD_SETTINGS } from "../src/core/contracts/create-cards.ts";

const NOW = new Date(2026, 11, 7, 10, 0, 0);

let dir: string;
let stores: typeof import("../src/server/stores.ts");

before(async () => {
	dir = fs.mkdtempSync(path.join(os.tmpdir(), "lb-library-archived-course-"));
	process.env.LH_DATA_DIR = dir;
	stores = await import("../src/server/stores.ts");
});

after(() => {
	delete process.env.LH_DATA_DIR;
	fs.rmSync(dir, { recursive: true, force: true });
});

const bytes = (tag: string) => new TextEncoder().encode(`%PDF-1.4\n%${tag}\n`);
const addPdf = (tag: string, courseId: string | null) => {
	const { source } = stores.stores.libraryStore.add({ fileName: `${tag}.pdf`, data: bytes(tag) });
	return stores.stores.libraryStore.update(source.id, { courseId }) ?? source;
};
const cardsJob = (id: string, lectureId: string, courseId?: string): CardsJob => ({
	v: CREATE_SCHEMA, id, kind: "cards", name: id, lectureId, nPages: 3, settings: { ...DEFAULT_CARD_SETTINGS }, ...(courseId ? { courseId } : {}), state: "done", createdAt: NOW.toISOString(), pages: {},
});
const mcqJob = (id: string, lectureId: string): McqJob => ({
	v: CREATE_SCHEMA, id, kind: "mcq", name: id, lectureId, nPages: 3, settings: { ...DEFAULT_MCQ_SETTINGS }, state: "done", createdAt: NOW.toISOString(), pages: {},
});

let live: LectureSource, gone: LectureSource, loose: LectureSource;

beforeEach(() => {
	for (const sub of ["study", "create", "library"]) fs.rmSync(path.join(dir, sub), { recursive: true, force: true });
	const s = stores.stores.studyStore;
	s.upsertCourse({ id: "live", name: "Live course", bufferDays: 3, createdAt: NOW.toISOString() });
	s.upsertCourse({ id: "old", name: "Old course", bufferDays: 3, createdAt: NOW.toISOString() });
	live = addPdf("live", "live");
	gone = addPdf("gone", "old");
	loose = addPdf("loose", null);
	const c = stores.stores.createStore;
	c.createJob(cardsJob("j-live", live.id, "live"));
	c.createJob(cardsJob("j-gone", gone.id, "old"));
	c.createJob(mcqJob("j-gone-mcq", gone.id)); // no course of its own: it follows its PDF
	c.createJob(cardsJob("j-loose", loose.id));
});

const archive = async (archived: boolean) => {
	const route = await import("../app/api/study/courses/[id]/archive/route.ts");
	const res = await route.PUT(new Request("http://localhost/x", { method: "PUT", body: JSON.stringify({ archived }) }), { params: Promise.resolve({ id: "old" }) });
	assert.equal(res.status, 200);
};
const library = async () => ((await (await (await import("../app/api/library/route.ts")).GET()).json()) as { sources: LectureSource[] }).sources.map((s) => s.id).sort();
const jobs = async (q = "") => {
	const route = await import("../app/api/create/jobs/route.ts");
	return ((await (await route.GET(new Request(`http://localhost/api/create/jobs${q}`))).json()) as { jobs: CreateJobSummary[] }).jobs.map((j) => j.id).sort();
};

describe("the Library's lists while a course is archived", () => {
	it("leaves out the PDF and the drafts of the archived course, and brings them back with Restore course", async () => {
		assert.deepEqual(await library(), [gone.id, live.id, loose.id].sort());
		assert.deepEqual(await jobs("?archived=exclude"), ["j-gone", "j-gone-mcq", "j-live", "j-loose"]);
		await archive(true);
		assert.deepEqual(await library(), [live.id, loose.id].sort(), "the PDF is out");
		assert.deepEqual(await jobs("?archived=exclude"), ["j-live", "j-loose"], "its drafts (a cards job of the course, an MC test on its PDF) are out");
		await archive(false);
		assert.deepEqual(await library(), [gone.id, live.id, loose.id].sort());
		assert.deepEqual(await jobs("?archived=exclude"), ["j-gone", "j-gone-mcq", "j-live", "j-loose"], "back by themselves");
	});

	it("keeps PDFs and jobs of live courses and of no course", async () => {
		await archive(true);
		const ids = await jobs("?archived=exclude");
		assert.ok(ids.includes("j-live") && ids.includes("j-loose"));
		assert.ok((await library()).includes(loose.id));
	});

	it("still lists everything for the other readers: no query, the stores, the course page's lists", async () => {
		await archive(true);
		assert.deepEqual(await jobs(), ["j-gone", "j-gone-mcq", "j-live", "j-loose"], "without ?archived=exclude every job comes");
		assert.equal(stores.stores.libraryStore.list().length, 3, "nothing was moved or rewritten");
		const lectures = await import("../src/server/library-course.ts");
		assert.ok(lectures.listLecturesWithCourses().some((s) => s.id === gone.id && s.courseId === "old"), "the PDF keeps its course");
		const courses = await import("../app/api/create/courses/route.ts");
		const view = ((await (await courses.GET(new Request("http://localhost/api/create/courses?archived=include"))).json()) as { courses: Array<{ id: string; name: string; jobs: number }> }).courses;
		assert.deepEqual(view.find((c) => c.id === "old"), { ...view.find((c) => c.id === "old")!, name: "Old course", jobs: 1 });
	});

	it("hides the jobs of a PDF whose course was never decided but whose cards job names the archived course", async () => {
		const { source } = stores.stores.libraryStore.add({ fileName: "und.pdf", data: bytes("und") });
		stores.stores.createStore.createJob(cardsJob("j-und-cards", source.id, "old"));
		stores.stores.createStore.createJob(mcqJob("j-und-mcq", source.id));
		await archive(true);
		const ids = await jobs("?archived=exclude");
		assert.ok(!ids.includes("j-und-cards") && !ids.includes("j-und-mcq"));
	});
});
