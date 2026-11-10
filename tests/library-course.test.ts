/**
 * Library PDFs per course and subdeck (2026-11): the PATCH route, the one-time migration from the cards jobs, and the
 * PDF a cards job is made for. A temp data dir is set BEFORE the first import of config.ts (LH_DATA_DIR is read at module load).
 */
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { after, before, beforeEach, describe, it } from "node:test";
import { courseFromJobs, needsCards } from "../src/core/library-course.ts";
import { CREATE_SCHEMA, type CardsJob, type CreateJob, type LectureSource } from "../src/core/contracts.ts";
import { DEFAULT_CARD_SETTINGS } from "../src/core/contracts/create-cards.ts";

const NOW = new Date(2026, 10, 10, 10, 0, 0);

let dir: string;
let stores: typeof import("../src/server/stores.ts");

before(async () => {
	dir = fs.mkdtempSync(path.join(os.tmpdir(), "lb-library-course-"));
	process.env.LH_DATA_DIR = dir;
	stores = await import("../src/server/stores.ts");
});

after(() => {
	delete process.env.LH_DATA_DIR;
	fs.rmSync(dir, { recursive: true, force: true });
});

const bytes = (tag: string) => new TextEncoder().encode(`%PDF-1.4\n%${tag}\n`);
const addPdf = (tag: string) => stores.stores.libraryStore.add({ fileName: `${tag}.pdf`, data: bytes(tag) }).source;

const cardsJob = (id: string, lectureId: string, courseId: string | undefined, at: string): CardsJob => ({
	v: CREATE_SCHEMA,
	id,
	kind: "cards",
	name: id,
	lectureId,
	nPages: 3,
	settings: { ...DEFAULT_CARD_SETTINGS },
	...(courseId ? { courseId } : {}),
	state: "done",
	createdAt: at,
	pages: {},
});

beforeEach(() => {
	for (const sub of ["study", "create", "library"]) fs.rmSync(path.join(dir, sub), { recursive: true, force: true });
	const s = stores.stores.studyStore;
	s.upsertCourse({ id: "anat", name: "Anatomy", bufferDays: 3, createdAt: NOW.toISOString(), subdecks: ["Bones"] });
	s.upsertCourse({ id: "bio", name: "Biology", bufferDays: 5, createdAt: NOW.toISOString() });
});

const patch = async (id: string, body: unknown) => {
	const route = await import("../app/api/library/[id]/route.ts");
	return route.PATCH(new Request(`http://localhost/api/library/${id}`, { method: "PATCH", body: JSON.stringify(body) }), { params: Promise.resolve({ id }) });
};
const list = async () => {
	const route = await import("../app/api/library/route.ts");
	return ((await (await route.GET()).json()) as { sources: LectureSource[] }).sources;
};
const record = (id: string) => stores.stores.libraryStore.get(id)!;

describe("courseFromJobs and needsCards", () => {
	it("takes the course of the newest cards job that has one", () => {
		const jobs: CreateJob[] = [cardsJob("a", "l1", "bio", "2026-11-01"), cardsJob("b", "l1", "anat", "2026-11-05"), cardsJob("c", "l1", undefined, "2026-11-09"), cardsJob("d", "l2", "bio", "2026-11-09")];
		assert.equal(courseFromJobs("l1", jobs), "anat");
		assert.equal(courseFromJobs("nope", jobs), undefined);
	});
	it("a PDF needs cards until a cards job was made from it", () => {
		assert.equal(needsCards("l1", []), true);
		assert.equal(needsCards("l1", [cardsJob("a", "l2", "bio", "2026-11-01")] as never), true);
		assert.equal(needsCards("l1", [cardsJob("a", "l1", undefined, "2026-11-01")] as never), false);
	});
});

describe("PATCH /api/library/[id]", () => {
	it("puts a PDF into a course and one of its subdecks, and takes it out again", async () => {
		const pdf = addPdf("one");
		let res = await patch(pdf.id, { courseId: "anat", subdeck: "bones" });
		assert.equal(res.status, 200);
		assert.deepEqual([record(pdf.id).courseId, record(pdf.id).subdeck], ["anat", "Bones"], "the subdeck in its stored spelling");
		res = await patch(pdf.id, { courseId: null });
		assert.equal(res.status, 200);
		assert.deepEqual([record(pdf.id).courseId, "subdeck" in record(pdf.id)], [null, false], "no course: no subdeck either");
	});

	it("keeps the subdeck when only the same course is named again, and drops it for another course", async () => {
		const pdf = addPdf("one");
		await patch(pdf.id, { courseId: "anat", subdeck: "Bones" });
		await patch(pdf.id, { courseId: "anat" });
		assert.equal(record(pdf.id).subdeck, "Bones");
		await patch(pdf.id, { courseId: "bio" });
		assert.deepEqual([record(pdf.id).courseId, record(pdf.id).subdeck], ["bio", undefined]);
	});

	it("changes only the subdeck of the PDF's course", async () => {
		const pdf = addPdf("one");
		await patch(pdf.id, { courseId: "anat" });
		await patch(pdf.id, { subdeck: "Bones" });
		assert.equal(record(pdf.id).subdeck, "Bones");
		await patch(pdf.id, { subdeck: null });
		assert.equal("subdeck" in record(pdf.id), false);
	});

	it("refuses an unknown subdeck, a subdeck without a course, an unknown course and PDF, and bad shapes", async () => {
		const pdf = addPdf("one");
		assert.equal((await patch(pdf.id, { courseId: "anat", subdeck: "Nope" })).status, 400);
		assert.equal((await patch(pdf.id, { subdeck: "Bones" })).status, 400, "the PDF has no course");
		assert.equal((await patch(pdf.id, { courseId: "nope" })).status, 404);
		assert.equal((await patch("lec_missing", { courseId: "anat" })).status, 404);
		assert.equal((await patch(pdf.id, {})).status, 400);
		assert.equal((await patch(pdf.id, { courseId: 7 })).status, 400);
		assert.equal((await patch("../x", { courseId: "anat" })).status, 404);
		assert.equal(record(pdf.id).courseId, undefined, "nothing was saved by the refusals");
	});
});

describe("the listing's one-time migration", () => {
	it("settles a PDF from its newest cards job with a course, saves it, and leaves the rest without", async () => {
		const a = addPdf("a");
		const b = addPdf("b");
		const c = addPdf("c");
		const create = stores.stores.createStore;
		create.createJob(cardsJob("j1", a.id, "bio", "2026-11-01T00:00:00.000Z"));
		create.createJob(cardsJob("j2", a.id, "anat", "2026-11-05T00:00:00.000Z"));
		create.createJob(cardsJob("j3", b.id, undefined, "2026-11-05T00:00:00.000Z"));
		const byId = new Map((await list()).map((s) => [s.id, s]));
		assert.equal(byId.get(a.id)!.courseId, "anat");
		assert.equal(byId.get(b.id)!.courseId, undefined);
		assert.equal(byId.get(c.id)!.courseId, undefined);
		assert.equal(record(a.id).courseId, "anat", "saved, not just computed");
	});

	it("never overrides what the learner chose, 'no course' included", async () => {
		const a = addPdf("a");
		stores.stores.createStore.createJob(cardsJob("j1", a.id, "anat", "2026-11-05T00:00:00.000Z"));
		await patch(a.id, { courseId: null });
		assert.equal((await list()).find((s) => s.id === a.id)!.courseId, null);
	});

	it("ignores a job's course that no longer exists", async () => {
		const a = addPdf("a");
		stores.stores.createStore.createJob(cardsJob("j1", a.id, "gone", "2026-11-05T00:00:00.000Z"));
		assert.equal((await list()).find((s) => s.id === a.id)!.courseId, undefined);
	});
});
