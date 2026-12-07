/** The archive routes of an exam and of a PDF (2026-12), with the real stores on a temp data dir set BEFORE the first import of
 * config.ts (LH_DATA_DIR is read at module load): the preview, the archive/restore round trip, the 400/404 answers, /api/archive/exams,
 * PUT /api/library/[id]/archive, and the library lists leaving archived PDFs out. */
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { after, before, beforeEach, describe, it } from "node:test";
import type { LectureSource, StudyCard } from "../src/core/contracts.ts";

let dir: string;
let stores: typeof import("../src/server/stores.ts");

before(async () => {
	dir = fs.mkdtempSync(path.join(os.tmpdir(), "lb-exam-archive-routes-"));
	process.env.LH_DATA_DIR = dir;
	stores = await import("../src/server/stores.ts");
});

after(() => {
	delete process.env.LH_DATA_DIR;
	fs.rmSync(dir, { recursive: true, force: true });
});

const card = (id: string, over: Partial<StudyCard> = {}): StudyCard => ({
	id,
	courseId: "anat",
	kind: "basic",
	fields: { Front: `Q ${id}`, Back: `A ${id}` },
	tags: [],
	core: false,
	origin: { kind: "manual" },
	createdAt: "2026-10-01T00:00:00.000Z",
	...over,
});
const addPdf = (tag: string) => stores.stores.libraryStore.add({ fileName: `${tag}.pdf`, data: new TextEncoder().encode(`%PDF-1.4\n%${tag}\n`) }).source;

beforeEach(() => {
	const s = stores.stores;
	for (const c of s.studyStore.readCourses()) s.studyStore.removeCourse(c.id);
	for (const c of s.studyStore.readCards()) s.studyStore.removeCard(c.id);
	for (const l of s.libraryStore.list()) s.libraryStore.remove(l.id);
	for (const c of s.chatStore.listChats()) s.chatStore.deleteChat(c.id);
	s.studyStore.upsertCourse({
		id: "anat",
		name: "Anatomy",
		bufferDays: 5,
		createdAt: "2026-10-01T00:00:00.000Z",
		exams: [
			{ id: "e1", name: "Anatomy exam", date: "2026-12-11", bufferDays: 3, createdAt: "2026-11-01T00:00:00.000Z" },
			{ id: "e2", name: "Anatomy retake", date: "2027-02-01", bufferDays: 3, createdAt: "2026-11-01T00:00:00.000Z" },
		],
	});
});

const archiveUrl = (id: string, examId: string) => `http://localhost/api/study/courses/${id}/exams/${examId}/archive`;
const examGet = async (id: string, examId: string) => {
	const route = await import("../app/api/study/courses/[id]/exams/[examId]/archive/route.ts");
	return route.GET(new Request(archiveUrl(id, examId)), { params: Promise.resolve({ id, examId }) });
};
const examPut = async (id: string, examId: string, body: unknown) => {
	const route = await import("../app/api/study/courses/[id]/exams/[examId]/archive/route.ts");
	return route.PUT(new Request(archiveUrl(id, examId), { method: "PUT", body: typeof body === "string" ? body : JSON.stringify(body) }), { params: Promise.resolve({ id, examId }) });
};
const archivedExams = async () => {
	const route = await import("../app/api/archive/exams/route.ts");
	return (await (await route.GET()).json()) as { exams: Array<{ id: string; courseId: string; name: string; cards: number; lessons: number; pdfs: number }> };
};
const pdfPut = async (id: string, body: unknown) => {
	const route = await import("../app/api/library/[id]/archive/route.ts");
	return route.PUT(new Request(`http://localhost/api/library/${id}/archive`, { method: "PUT", body: typeof body === "string" ? body : JSON.stringify(body) }), { params: Promise.resolve({ id }) });
};
const libraryList = async () => {
	const route = await import("../app/api/library/route.ts");
	return ((await (await route.GET()).json()) as { sources: LectureSource[] }).sources;
};
const archivedPdfs = async () => {
	const route = await import("../app/api/archive/pdfs/route.ts");
	return ((await (await route.GET()).json()) as { sources: LectureSource[] }).sources;
};
const storedCard = (id: string) => stores.stores.studyStore.readCards().find((c) => c.id === id)!;
const exam = (id: string) => stores.stores.studyStore.readCourses()[0]!.exams!.find((e) => e.id === id)!;

describe("GET .../exams/[examId]/archive (the preview)", () => {
	it("counts what would go with the exam and changes nothing", async () => {
		stores.stores.studyStore.upsertCards([card("c1", { exams: ["e1"] }), card("c2", { exams: ["e1", "e2"] }), card("c3")]);
		const pdf = addPdf("one");
		stores.stores.libraryStore.update(pdf.id, { courseId: "anat", exams: ["e1"] });
		const lesson = stores.stores.chatStore.createChat("Heart", undefined, { courseId: "anat" });
		stores.stores.chatStore.setChatExams(lesson.id, ["e1"]);
		const res = await examGet("anat", "e1");
		assert.equal(res.status, 200);
		assert.deepEqual(await res.json(), { cards: 1, lessons: 1, pdfs: 1 }, "c2 still belongs to the retake, c3 to no exam");
		assert.equal(exam("e1").archivedAt, undefined);
		assert.equal(storedCard("c1").archivedAt, undefined);
	});

	it("answers 404 for an unknown course or exam", async () => {
		assert.equal((await examGet("nope", "e1")).status, 404);
		assert.equal((await examGet("anat", "nope")).status, 404);
	});
});

describe("PUT .../exams/[examId]/archive", () => {
	it("archives an exam with its cards, lessons and PDFs and restores exactly them again", async () => {
		stores.stores.studyStore.upsertCards([card("c1", { exams: ["e1"] }), card("c2", { exams: ["e1"], archivedAt: "2026-11-01T00:00:00.000Z" }), card("c3", { exams: ["e2"] })]);
		const pdf = addPdf("one");
		stores.stores.libraryStore.update(pdf.id, { courseId: "anat", exams: ["e1"] });
		const lesson = stores.stores.chatStore.createChat("Heart", undefined, { courseId: "anat" });
		stores.stores.chatStore.setChatExams(lesson.id, ["e1"]);

		let res = await examPut("anat", "e1", { archived: true });
		assert.equal(res.status, 200);
		assert.deepEqual(await res.json(), { cards: 1, lessons: 1, pdfs: 1 }, "the card put away by hand earlier is not counted");
		assert.equal(typeof exam("e1").archivedAt, "string");
		assert.equal(typeof storedCard("c1").archivedAt, "string");
		assert.equal(storedCard("c1").archivedByExam, "e1");
		assert.equal(storedCard("c3").archivedAt, undefined);
		assert.equal(stores.stores.chatStore.listChats().find((l) => l.id === lesson.id)!.archivedByExam, "e1");
		assert.equal(stores.stores.libraryStore.get(pdf.id)!.archivedByExam, "e1");

		const listed = (await archivedExams()).exams;
		assert.deepEqual(listed.map((e) => [e.id, e.courseId, e.name, e.cards, e.lessons, e.pdfs]), [["e1", "anat", "Anatomy exam", 1, 1, 1]]);

		res = await examPut("anat", "e1", { archived: false });
		assert.equal(res.status, 200);
		assert.deepEqual(await res.json(), { cards: 1, lessons: 1, pdfs: 1 });
		assert.equal(exam("e1").archivedAt, undefined);
		assert.equal(storedCard("c1").archivedAt, undefined);
		assert.equal(storedCard("c1").archivedByExam, undefined);
		assert.equal(typeof storedCard("c2").archivedAt, "string", "what was put away by hand stays in the archive");
		assert.equal(stores.stores.chatStore.listChats().find((l) => l.id === lesson.id)!.archivedAt, undefined);
		assert.equal(stores.stores.libraryStore.get(pdf.id)!.archivedAt, undefined);
		assert.deepEqual((await archivedExams()).exams, []);
	});

	it("answers 400 for a bad body, an exam that is archived already and one that is not archived", async () => {
		assert.equal((await examPut("anat", "e1", "not json")).status, 400);
		assert.equal((await examPut("anat", "e1", {})).status, 400);
		assert.equal((await examPut("anat", "e1", { archived: "yes" })).status, 400);
		const notArchived = await examPut("anat", "e1", { archived: false });
		assert.equal(notArchived.status, 400);
		assert.match(((await notArchived.json()) as { error: string }).error, /not in the archive/);
		assert.equal((await examPut("anat", "e1", { archived: true })).status, 200);
		const twice = await examPut("anat", "e1", { archived: true });
		assert.equal(twice.status, 400);
		assert.match(((await twice.json()) as { error: string }).error, /already/);
	});

	it("answers 404 for an unknown course or exam", async () => {
		assert.equal((await examPut("nope", "e1", { archived: true })).status, 404);
		assert.equal((await examPut("anat", "nope", { archived: true })).status, 404);
	});
});

describe("GET /api/archive/exams", () => {
	it("is empty without archived exams and lists the newest archived first", async () => {
		assert.deepEqual(await archivedExams(), { exams: [] });
		await examPut("anat", "e1", { archived: true });
		await new Promise((r) => setTimeout(r, 5));
		await examPut("anat", "e2", { archived: true });
		assert.deepEqual((await archivedExams()).exams.map((e) => e.id), ["e2", "e1"]);
	});
});

describe("PUT /api/library/[id]/archive, GET /api/library and GET /api/archive/pdfs", () => {
	it("archives a PDF out of the library list into the archive list, and restores it", async () => {
		const a = addPdf("a");
		const b = addPdf("b");
		assert.equal((await libraryList()).length, 2);
		assert.deepEqual(await archivedPdfs(), []);

		let res = await pdfPut(a.id, { archived: true });
		assert.equal(res.status, 200);
		const { source } = (await res.json()) as { source: LectureSource };
		assert.equal(source.id, a.id);
		assert.equal(typeof source.archivedAt, "string");
		assert.deepEqual((await libraryList()).map((s) => s.id), [b.id], "archived PDFs are left out of the library list");
		assert.deepEqual((await archivedPdfs()).map((s) => s.id), [a.id]);
		assert.equal(stores.stores.libraryStore.get(a.id)!.title, a.title, "nothing else of the record changed");

		res = await pdfPut(a.id, { archived: false });
		assert.equal(res.status, 200);
		assert.equal(((await res.json()) as { source: LectureSource }).source.archivedAt, undefined);
		assert.equal((await libraryList()).length, 2);
		assert.deepEqual(await archivedPdfs(), []);
	});

	it("restoring a PDF that went with an exam clears its stamp", async () => {
		const a = addPdf("a");
		stores.stores.libraryStore.update(a.id, { courseId: "anat", exams: ["e1"] });
		await examPut("anat", "e1", { archived: true });
		assert.equal(stores.stores.libraryStore.get(a.id)!.archivedByExam, "e1");
		assert.equal((await pdfPut(a.id, { archived: false })).status, 200);
		const back = stores.stores.libraryStore.get(a.id)!;
		assert.deepEqual([back.archivedAt, back.archivedByExam], [undefined, undefined]);
	});

	it("answers 400 for a bad body and 404 for an unknown or invalid id", async () => {
		const a = addPdf("a");
		assert.equal((await pdfPut(a.id, "not json")).status, 400);
		assert.equal((await pdfPut(a.id, {})).status, 400);
		assert.equal((await pdfPut(a.id, { archived: 1 })).status, 400);
		assert.equal((await pdfPut("lec_missing", { archived: true })).status, 404);
		assert.equal((await pdfPut("../x", { archived: true })).status, 404);
		assert.equal(stores.stores.libraryStore.get(a.id)!.archivedAt, undefined, "nothing was saved by the refusals");
	});
});
