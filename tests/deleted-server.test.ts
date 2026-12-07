/**
 * "Deleted" (2026-12) on the real stores in a temp data dir set BEFORE the first import of config.ts (LH_DATA_DIR is read at module load):
 * which user paths write a deletion entry (and that machine paths write none), soft delete of lessons and PDFs and where they are hidden,
 * the DELETE routes marking things purged, GET /api/deleted and the restore / purge routes.
 */
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { after, before, beforeEach, describe, it } from "node:test";
import { CREATE_SCHEMA, DEFAULT_MCQ_SETTINGS, type McqJob } from "../src/core/contracts/create.ts";
import type { DeletedList } from "../src/core/contracts/deleted.ts";
import type { ChatListItem, LectureSource, StudyCard } from "../src/core/contracts.ts";

const NOW = "2026-12-03T10:00:00.000Z";
let dir: string;
let stores: typeof import("../src/server/stores.ts");
let server: typeof import("../src/server/index.ts");
let turns: typeof import("../src/server/turn-liveness.ts");

before(async () => {
	dir = fs.mkdtempSync(path.join(os.tmpdir(), "lb-deleted-"));
	process.env.LH_DATA_DIR = dir;
	stores = await import("../src/server/stores.ts");
	server = await import("../src/server/index.ts");
	turns = await import("../src/server/turn-liveness.ts");
});

after(() => {
	delete process.env.LH_DATA_DIR;
	fs.rmSync(dir, { recursive: true, force: true });
});

const card = (id: string, over: Partial<StudyCard> = {}): StudyCard => ({
	id,
	courseId: "anat",
	kind: "basic",
	fields: { Front: `<b>Question</b> ${id}`, Back: `A ${id}` },
	tags: [],
	core: false,
	origin: { kind: "manual" },
	createdAt: "2026-10-01T00:00:00.000Z",
	...over,
});
const addPdf = (tag: string) => stores.stores.libraryStore.add({ fileName: `${tag}.pdf`, data: new TextEncoder().encode(`%PDF-1.4\n%${tag}\n`) }).source;
const lesson = (title: string, courseId?: string) => stores.stores.chatStore.createChat(title, undefined, courseId ? { courseId } : undefined).id;

beforeEach(() => {
	const s = stores.stores;
	for (const c of s.studyStore.readCourses()) s.studyStore.removeCourse(c.id);
	for (const c of s.studyStore.readCards()) s.studyStore.removeCard(c.id);
	for (const l of s.libraryStore.list()) s.libraryStore.remove(l.id);
	for (const c of s.chatStore.listChats()) s.chatStore.deleteChat(c.id);
	for (const j of s.createStore.list()) s.createStore.remove(j.id);
	fs.rmSync(path.join(dir, "study", "deletions.jsonl"), { force: true });
	s.studyStore.upsertCourse({ id: "anat", name: "Anatomy", bufferDays: 5, createdAt: "2026-10-01T00:00:00.000Z" });
	s.studyStore.upsertCourse({ id: "phys", name: "Physiology", bufferDays: 5, createdAt: "2026-10-01T00:00:00.000Z" });
});

const log = () => stores.stores.deletionLog.readEntries();
const json = (url: string, method: string, body?: unknown) =>
	new Request(`http://test${url}`, { method, headers: { "Content-Type": "application/json" }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
const params = (id: string) => ({ params: Promise.resolve({ id }) });

describe("cards: which paths write a deletion entry", () => {
	let bulk: typeof import("../app/api/cards/bulk/route.ts");
	before(async () => {
		bulk = await import("../app/api/cards/bulk/route.ts");
	});
	const seed = () => stores.stores.studyStore.upsertCards([card("c1"), card("c2"), card("c3", { courseId: "phys" })]);
	const post = (body: unknown) => bulk.POST(json("/api/cards/bulk", "POST", body));

	it("a bulk delete with a cause writes ONE entry with the cards that were actually deleted", async () => {
		seed();
		const res = await post({ action: "delete", ids: ["c1", "c3", "nope"], cause: "cards-screen" });
		assert.equal(res.status, 200);
		assert.equal(log().length, 1);
		assert.equal(log()[0]!.cause, "cards-screen");
		assert.deepEqual(log()[0]!.cards, [{ id: "c1", courseId: "anat" }, { id: "c3", courseId: "phys" }]);
		await post({ action: "delete", ids: ["c2"], cause: "duplicates" });
		assert.deepEqual(log().map((e) => e.cause), ["duplicates", "cards-screen"], "newest first");
	});

	it("without a cause nothing is logged (machine use); a bad cause is a 400 and deletes nothing", async () => {
		seed();
		assert.equal((await post({ action: "delete", ids: ["c1"] })).status, 200);
		assert.deepEqual(log(), []);
		for (const cause of ["lesson", "nonsense", 3]) {
			const res = await post({ action: "delete", ids: ["c2"], cause });
			assert.equal(res.status, 400);
		}
		assert.equal((await post({ action: "archive", ids: ["c2"], cause: "cards-screen" })).status, 400, "a cause is for delete only");
		assert.ok(stores.stores.studyStore.readCards().some((c) => c.id === "c2"));
		assert.deepEqual(log(), []);
	});

	it("a delete that deletes nothing writes nothing", async () => {
		seed();
		await post({ action: "delete", ids: ["nope"], cause: "cards-screen" });
		assert.deepEqual(log(), []);
	});

	it("the bulk restore (the Undo buttons) takes the cards off the list again", async () => {
		seed();
		await post({ action: "delete", ids: ["c1", "c2"], cause: "cards-screen" });
		await post({ action: "restore", ids: ["c1"] });
		assert.deepEqual(log()[0]!.cards.map((c) => c.id), ["c2"]);
		await post({ action: "restore", ids: ["c2"] });
		assert.deepEqual(log(), []);
	});

	it("Delete selected on the Create page logs its cards once, as create-delete", async () => {
		const route = await import("../app/api/create/jobs/delete/route.ts");
		const job = (id: string): McqJob => ({ v: CREATE_SCHEMA, id, kind: "mcq", name: "Skull", lectureId: "lec1", state: "done", createdAt: NOW, nPages: 1, settings: { ...DEFAULT_MCQ_SETTINGS }, pages: { "1": { status: "done", count: 0, adopted: 0 } } });
		for (const id of ["crt_a", "crt_b"]) stores.stores.createStore.createJob(job(id));
		stores.stores.studyStore.upsertCards([
			card("j1", { origin: { kind: "pdf", jobId: "crt_a" } }),
			card("j2", { origin: { kind: "pdf", jobId: "crt_b" }, courseId: "phys" }),
			card("keep", { origin: { kind: "pdf", jobId: "other" } }),
		]);
		const res = await route.POST(json("/api/create/jobs/delete", "POST", { ids: ["crt_a", "crt_b"] }));
		assert.deepEqual(await res.json(), { jobs: 2, cards: 2 });
		assert.equal(log().length, 1);
		assert.equal(log()[0]!.cause, "create-delete");
		assert.deepEqual(log()[0]!.cards, [{ id: "j1", courseId: "anat" }, { id: "j2", courseId: "phys" }]);
	});

	it("Delete selected over jobs with no cards writes no entry", async () => {
		const route = await import("../app/api/create/jobs/delete/route.ts");
		stores.stores.createStore.createJob({ v: CREATE_SCHEMA, id: "crt_e", kind: "mcq", name: "Empty", lectureId: "lec1", state: "done", createdAt: NOW, nPages: 1, settings: { ...DEFAULT_MCQ_SETTINGS }, pages: { "1": { status: "done", count: 0, adopted: 0 } } });
		await route.POST(json("/api/create/jobs/delete", "POST", { ids: ["crt_e"] }));
		assert.deepEqual(log(), []);
	});

	it("machine deletions (a plain store removal, the undo of a restore) write nothing", () => {
		seed();
		stores.stores.studyStore.removeCard("c1");
		assert.deepEqual(log(), []);
	});
});

describe("lessons: soft delete", () => {
	let chats: typeof import("../app/api/chats/route.ts");
	let deletedRoute: typeof import("../app/api/chats/[id]/deleted/route.ts");
	let chatRoute: typeof import("../app/api/chats/[id]/route.ts");
	before(async () => {
		chats = await import("../app/api/chats/route.ts");
		deletedRoute = await import("../app/api/chats/[id]/deleted/route.ts");
		chatRoute = await import("../app/api/chats/[id]/route.ts");
	});
	const put = (id: string, body: unknown) => deletedRoute.PUT(json(`/api/chats/${id}/deleted`, "PUT", body), params(id));
	const listed = async (q = "") => ((await (await chats.GET(new Request(`http://test/api/chats${q}`))).json()) as { chats: ChatListItem[] }).chats.map((c) => c.id);

	it("hides the lesson from the list and from the archived-lessons list, logs one `lesson` entry with its course, and restore brings it back", async () => {
		const id = lesson("Bones", "anat");
		const other = lesson("Genes");
		stores.stores.chatStore.setChatArchived(other, true);
		const res = await put(id, { deleted: true });
		assert.equal(res.status, 200);
		assert.deepEqual(await listed(), []);
		assert.deepEqual(await listed("?archived=only"), [other]);
		assert.ok(stores.stores.chatStore.getChat(id)!.deletedAt, "the record is kept");
		assert.deepEqual(log().map((e) => [e.cause, e.lessons]), [["lesson", [{ id, courseId: "anat" }]]]);
		// an archived AND deleted lesson is in neither list
		stores.stores.chatStore.setChatArchived(id, true);
		assert.deepEqual(await listed("?archived=only"), [other]);
		stores.stores.chatStore.setChatArchived(id, false);

		assert.equal((await put(id, { deleted: false })).status, 200);
		assert.deepEqual(await listed(), [id]);
		assert.equal(stores.stores.chatStore.getChat(id)!.deletedAt, undefined);
		assert.deepEqual(log(), [], "restored: off the list");
	});

	it("deleting twice keeps the first stamp and logs once; a bad body is a 400, an unknown lesson a 404", async () => {
		const id = lesson("Bones", "anat");
		await put(id, { deleted: true });
		const first = stores.stores.chatStore.getChat(id)!.deletedAt;
		await put(id, { deleted: true });
		assert.equal(stores.stores.chatStore.getChat(id)!.deletedAt, first);
		assert.equal(log().length, 1);
		assert.equal((await put(id, { deleted: "yes" })).status, 400);
		assert.equal((await put("chat_nope", { deleted: true })).status, 404);
	});

	it("answers 409 while a turn runs or a background job is running, and changes nothing", async () => {
		const id = lesson("Bones", "anat");
		assert.ok(turns.beginTurn(id));
		const busy = await put(id, { deleted: true });
		assert.equal(busy.status, 409);
		assert.equal(((await busy.json()) as { code: string }).code, "turn_in_flight");
		turns.endTurn(id);
		const job = stores.stores.jobStore.createJob({ kind: "research", chatId: id, toolCallId: "call-1" });
		const jobs = await put(id, { deleted: true });
		assert.equal(jobs.status, 409);
		assert.equal(((await jobs.json()) as { code: string }).code, "jobs_running");
		assert.equal(stores.stores.chatStore.getChat(id)!.deletedAt, undefined);
		assert.deepEqual(log(), []);
		stores.stores.jobStore.deleteJobsForChat(id);
		void job;
	});

	it("is out of the Today plan and the course page, and back after a restore", async () => {
		const id = lesson("Bones", "anat");
		assert.equal(server.coursePage("anat", new Date(NOW)).lessons.length, 1);
		await put(id, { deleted: true });
		assert.deepEqual(server.coursePage("anat", new Date(NOW)).lessons, []);
		await put(id, { deleted: false });
		assert.equal(server.coursePage("anat", new Date(NOW)).lessons.length, 1);
	});

	it("is not counted or moved by the exam archive", async () => {
		stores.stores.studyStore.upsertCourse({
			id: "anat",
			name: "Anatomy",
			bufferDays: 5,
			createdAt: "2026-10-01T00:00:00.000Z",
			exams: [{ id: "e1", name: "Anatomy exam", date: "2026-12-11", bufferDays: 3, createdAt: "2026-11-01T00:00:00.000Z" }],
		});
		const id = lesson("Bones", "anat");
		const kept = lesson("Muscles", "anat");
		stores.stores.chatStore.setChatExams(id, ["e1"]);
		stores.stores.chatStore.setChatExams(kept, ["e1"]);
		assert.equal(server.examArchivePreview("anat", "e1").lessons, 2);
		await put(id, { deleted: true });
		assert.equal(server.examArchivePreview("anat", "e1").lessons, 1);
		assert.equal(server.archiveExam("anat", "e1").lessons, 1);
		assert.equal(stores.stores.chatStore.getChat(id)!.archivedAt, undefined, "the deleted lesson was not archived with the exam");
		assert.ok(stores.stores.chatStore.getChat(kept)!.archivedAt);
		assert.equal(server.archivedExams().exams[0]!.lessons, 1);
	});

	it("DELETE /api/chats/[id] (delete for good) marks the lesson purged", async () => {
		const id = lesson("Bones", "anat");
		await put(id, { deleted: true });
		assert.equal(log().length, 1);
		const res = await chatRoute.DELETE(json(`/api/chats/${id}?mode=preserve-graph`, "DELETE"), params(id));
		assert.equal(res.status, 200);
		assert.equal(stores.stores.chatStore.getChat(id), null);
		assert.deepEqual(log(), []);
		assert.deepEqual((await (await (await import("../app/api/deleted/route.ts")).GET()).json() as DeletedList).groups, []);
	});
});

describe("PDFs: soft delete", () => {
	let lib: typeof import("../app/api/library/route.ts");
	let libId: typeof import("../app/api/library/[id]/route.ts");
	let deletedRoute: typeof import("../app/api/library/[id]/deleted/route.ts");
	let archivePdfs: typeof import("../app/api/archive/pdfs/route.ts");
	before(async () => {
		lib = await import("../app/api/library/route.ts");
		libId = await import("../app/api/library/[id]/route.ts");
		deletedRoute = await import("../app/api/library/[id]/deleted/route.ts");
		archivePdfs = await import("../app/api/archive/pdfs/route.ts");
	});
	const put = (id: string, body: unknown) => deletedRoute.PUT(json(`/api/library/${id}/deleted`, "PUT", body), params(id));
	const listed = async () => ((await (await lib.GET()).json()) as { sources: LectureSource[] }).sources.map((s) => s.id);

	it("hides the PDF from the library list, the archive's PDFs and the course page; restore brings it back; the log has one `pdf` entry with its course", async () => {
		const a = addPdf("heart");
		const b = addPdf("lungs");
		stores.stores.libraryStore.update(a.id, { courseId: "anat" });
		stores.stores.libraryStore.update(b.id, { courseId: "anat", archivedAt: NOW });
		assert.equal(server.coursePage("anat", new Date(NOW)).lectures.length, 1);
		const res = await put(a.id, { deleted: true });
		assert.equal(res.status, 200);
		assert.ok(((await res.json()) as { source: LectureSource }).source.deletedAt);
		assert.deepEqual(await listed(), []);
		assert.deepEqual(((await (await archivePdfs.GET()).json()) as { sources: LectureSource[] }).sources.map((s) => s.id), [b.id]);
		stores.stores.libraryStore.update(a.id, { archivedAt: NOW });
		assert.deepEqual(((await (await archivePdfs.GET()).json()) as { sources: LectureSource[] }).sources.map((s) => s.id), [b.id], "archived and deleted: only in Deleted");
		stores.stores.libraryStore.update(a.id, { archivedAt: undefined });
		assert.deepEqual(server.coursePage("anat", new Date(NOW)).lectures, []);
		assert.deepEqual(log().map((e) => [e.cause, e.pdfs]), [["pdf", [{ id: a.id, courseId: "anat" }]]]);

		assert.equal((await put(a.id, { deleted: false })).status, 200);
		assert.deepEqual(await listed(), [a.id]);
		assert.equal(server.coursePage("anat", new Date(NOW)).lectures.length, 1);
		assert.deepEqual(log(), []);
	});

	it("answers 404 for an unknown PDF and 400 for a bad body", async () => {
		const a = addPdf("heart");
		assert.equal((await put("lec_nope", { deleted: true })).status, 404);
		assert.equal((await put(a.id, { deleted: 1 })).status, 400);
		assert.equal((await put("../x", { deleted: true })).status, 404);
	});

	it("is not counted or moved by the exam archive", async () => {
		stores.stores.studyStore.upsertCourse({ id: "anat", name: "Anatomy", bufferDays: 5, createdAt: "2026-10-01T00:00:00.000Z", exams: [{ id: "e1", name: "Exam", date: "2026-12-11", bufferDays: 3, createdAt: "2026-11-01T00:00:00.000Z" }] });
		const a = addPdf("heart");
		const b = addPdf("lungs");
		for (const p of [a, b]) stores.stores.libraryStore.update(p.id, { courseId: "anat", exams: ["e1"] });
		await put(a.id, { deleted: true });
		assert.equal(server.examArchivePreview("anat", "e1").pdfs, 1);
		server.archiveExam("anat", "e1");
		assert.equal(stores.stores.libraryStore.get(a.id)!.archivedAt, undefined);
		assert.ok(stores.stores.libraryStore.get(b.id)!.archivedAt);
	});

	it("DELETE /api/library/[id] (delete for good) removes the PDF, keeps its cards and marks it purged", async () => {
		const a = addPdf("heart");
		stores.stores.studyStore.upsertCards([card("k1", { origin: { kind: "pdf", jobId: "crt_x" } })]);
		await put(a.id, { deleted: true });
		assert.equal(log().length, 1);
		assert.equal((await libId.DELETE(json(`/api/library/${a.id}`, "DELETE"), params(a.id))).status, 204);
		assert.equal(stores.stores.libraryStore.get(a.id), null);
		assert.deepEqual(log(), []);
		assert.deepEqual(stores.stores.studyStore.readCards().map((c) => c.id), ["k1"]);
	});

	it("a soft-deleted PDF keeps its cards in studying", async () => {
		const a = addPdf("heart");
		stores.stores.studyStore.upsertCards([card("k1")]);
		await put(a.id, { deleted: true });
		assert.deepEqual(stores.stores.studyStore.readCards().map((c) => c.id), ["k1"]);
	});
});

describe("GET /api/deleted and the restore / purge routes", () => {
	let list: typeof import("../app/api/deleted/route.ts");
	let restore: typeof import("../app/api/deleted/restore/route.ts");
	let purge: typeof import("../app/api/deleted/purge/route.ts");
	let bulk: typeof import("../app/api/cards/bulk/route.ts");
	let lessonDeleted: typeof import("../app/api/chats/[id]/deleted/route.ts");
	let pdfDeleted: typeof import("../app/api/library/[id]/deleted/route.ts");
	before(async () => {
		list = await import("../app/api/deleted/route.ts");
		restore = await import("../app/api/deleted/restore/route.ts");
		purge = await import("../app/api/deleted/purge/route.ts");
		bulk = await import("../app/api/cards/bulk/route.ts");
		lessonDeleted = await import("../app/api/chats/[id]/deleted/route.ts");
		pdfDeleted = await import("../app/api/library/[id]/deleted/route.ts");
	});
	const get = async () => ((await (await list.GET()).json()) as DeletedList).groups;
	const del = (ids: string[], cause = "cards-screen") => bulk.POST(json("/api/cards/bulk", "POST", { action: "delete", ids, cause }));
	const post = (route: { POST: (r: Request) => Promise<Response> }, body: unknown) => route.POST(json("/x", "POST", body));

	it("one group per deletion AND course, newest first, with labels, course names and the one-line question", async () => {
		stores.stores.studyStore.upsertCards([card("c1"), card("c2"), card("c3", { courseId: "phys" }), card("c4", { courseId: "gone" }), card("c5", { courseId: "phys" }), card("c6")]);
		await del(["c1", "c2", "c3", "c4"]);
		await del(["c5"], "duplicates");
		const id = lesson("Bones", "anat");
		await lessonDeleted.PUT(json("/x", "PUT", { deleted: true }), params(id));
		const loose = lesson("Free chat");
		await lessonDeleted.PUT(json("/x", "PUT", { deleted: true }), params(loose));
		const pdf = addPdf("heart");
		await pdfDeleted.PUT(json("/x", "PUT", { deleted: true }), params(pdf.id));
		await del(["c6"]);
		// a card of the first action brought back: gone from its group
		await bulk.POST(json("/x", "POST", { action: "restore", ids: ["c2"] }));

		const groups = await get();
		assert.deepEqual(
			groups.map((g) => [g.causeLabel, g.course, g.courseId, g.cards.map((c) => c.id), g.lessons.map((l) => l.title), g.pdfs.map((p) => p.title)]),
			[
				["Deleted on the Cards screen", "Anatomy", "anat", ["c6"], [], []],
				["PDF deleted", "No course", null, [], [], [pdf.title]],
				["Lesson deleted", "No course", null, [], ["Free chat"], []],
				["Lesson deleted", "Anatomy", "anat", [], ["Bones"], []],
				["Duplicates removed", "Physiology", "phys", ["c5"], [], []],
				["Deleted on the Cards screen", "Anatomy", "anat", ["c1"], [], []],
				["Deleted on the Cards screen", "gone", "gone", ["c4"], [], []],
				["Deleted on the Cards screen", "Physiology", "phys", ["c3"], [], []],
			],
		);
		assert.deepEqual(groups[5]!.cards, [{ id: "c1", question: "Question c1" }]);
		assert.ok(groups.every((g) => g.deletionId && g.at));
		assert.equal(groups[5]!.deletionId, groups[6]!.deletionId, "the same action over three courses: three groups, one deletion");
		assert.notEqual(groups[4]!.deletionId, groups[5]!.deletionId);
	});

	it("leaves out an item that is not deleted any more, and the group with it", async () => {
		stores.stores.studyStore.upsertCards([card("c1")]);
		await del(["c1"]);
		stores.stores.studyStore.restoreCards(["c1"]); // revived behind the log's back
		assert.deepEqual(await get(), []);
		const id = lesson("Bones");
		await lessonDeleted.PUT(json("/x", "PUT", { deleted: true }), params(id));
		stores.stores.chatStore.setChatDeleted(id, false);
		assert.deepEqual(await get(), []);
	});

	it("is empty when nothing was deleted", async () => {
		assert.deepEqual(await get(), []);
	});

	it("restore brings back cards (as they were), lessons and PDFs, and takes them off the list", async () => {
		stores.stores.studyStore.upsertCards([card("c1"), card("c2")]);
		stores.stores.studyStore.appendReview({ cardId: "c1", at: NOW, grade: 3 });
		await del(["c1", "c2"]);
		const id = lesson("Bones", "anat");
		await lessonDeleted.PUT(json("/x", "PUT", { deleted: true }), params(id));
		const pdf = addPdf("heart");
		await pdfDeleted.PUT(json("/x", "PUT", { deleted: true }), params(pdf.id));

		const res = await post(restore, { cards: ["c1"], lessons: [id], pdfs: [pdf.id, "lec_nope"] });
		assert.equal(res.status, 200);
		assert.deepEqual(await res.json(), { cards: 1, lessons: 1, pdfs: 1, quizzes: 0 });
		assert.deepEqual(stores.stores.studyStore.readCards().map((c) => c.id), ["c1"]);
		assert.equal(stores.stores.studyStore.readReviews().length, 1, "its reviews never left");
		assert.equal(stores.stores.chatStore.getChat(id)!.deletedAt, undefined);
		assert.equal(stores.stores.libraryStore.get(pdf.id)!.deletedAt, undefined);
		const left = await get();
		assert.deepEqual(left.map((g) => g.cards.map((c) => c.id)), [["c2"]]);
		assert.deepEqual((await (await post(restore, { cards: ["c2"] })).json()), { cards: 1, lessons: 0, pdfs: 0, quizzes: 0 });
		assert.deepEqual(await get(), []);
	});

	it("restore answers 400 for no ids or ids that are not lists of strings", async () => {
		assert.equal((await post(restore, {})).status, 400);
		assert.equal((await post(restore, { cards: [] })).status, 400);
		assert.equal((await post(restore, { cards: "c1" })).status, 400);
		assert.equal((await post(restore, { lessons: [1] })).status, 400);
		assert.equal((await restore.POST(new Request("http://test/x", { method: "POST", body: "no json" }))).status, 400);
	});

	it("purge: a card's tombstone stays but it leaves the list and the app offers no restore; a PDF is removed, its cards stay", async () => {
		stores.stores.studyStore.upsertCards([card("c1"), card("c2"), card("live")]);
		await del(["c1", "c2"]);
		const pdf = addPdf("heart");
		await pdfDeleted.PUT(json("/x", "PUT", { deleted: true }), params(pdf.id));
		const res = await post(purge, { cards: ["c1", "live", "nope"], pdfs: [pdf.id] });
		assert.equal(res.status, 200);
		assert.deepEqual(await res.json(), { cards: 1, pdfs: 1, quizzes: 0 }, "a live card is not touched");
		assert.ok(stores.stores.studyStore.readCards().some((c) => c.id === "live"));
		assert.equal(stores.stores.libraryStore.get(pdf.id), null);
		assert.deepEqual((await get()).map((g) => g.cards.map((c) => c.id)), [["c2"]]);
		assert.equal(stores.stores.studyStore.readRemovedCards(["c1"]).length, 1, "the tombstone stays in the ledger");
		assert.deepEqual((await (await post(restore, { cards: ["c1"] })).json()), { cards: 1, lessons: 0, pdfs: 0, quizzes: 0 }, "(the ledger could still revive it; the app just never offers it)");
	});

	it("purge never removes a PDF that is not in Deleted", async () => {
		const pdf = addPdf("heart");
		const res = await post(purge, { pdfs: [pdf.id] });
		assert.deepEqual(await res.json(), { cards: 0, pdfs: 0, quizzes: 0 });
		assert.ok(stores.stores.libraryStore.get(pdf.id));
	});

	it("purge answers 400 for lessons (they go through DELETE /api/chats/:id), for no ids and for bad lists", async () => {
		const id = lesson("Bones");
		await lessonDeleted.PUT(json("/x", "PUT", { deleted: true }), params(id));
		assert.equal((await post(purge, { lessons: [id] })).status, 400);
		assert.equal((await post(purge, { cards: ["c1"], lessons: [id] })).status, 400);
		assert.ok(stores.stores.chatStore.getChat(id)!.deletedAt, "nothing happened");
		assert.equal((await post(purge, {})).status, 400);
		assert.equal((await post(purge, { cards: 5 })).status, 400);
	});
});

describe("deleted from the Archive", () => {
	let bulk: typeof import("../app/api/cards/bulk/route.ts");
	let chatsList: typeof import("../app/api/chats/route.ts");
	let deletedChat: typeof import("../app/api/chats/[id]/deleted/route.ts");
	let deletedPdf: typeof import("../app/api/library/[id]/deleted/route.ts");
	let archivePdfs: typeof import("../app/api/archive/pdfs/route.ts");
	let deletedRoute: typeof import("../app/api/deleted/route.ts");
	let restoreRoute: typeof import("../app/api/deleted/restore/route.ts");
	before(async () => {
		bulk = await import("../app/api/cards/bulk/route.ts");
		chatsList = await import("../app/api/chats/route.ts");
		deletedChat = await import("../app/api/chats/[id]/deleted/route.ts");
		deletedPdf = await import("../app/api/library/[id]/deleted/route.ts");
		archivePdfs = await import("../app/api/archive/pdfs/route.ts");
		deletedRoute = await import("../app/api/deleted/route.ts");
		restoreRoute = await import("../app/api/deleted/restore/route.ts");
	});

	it("the cause `archive` is accepted by the bulk delete and labelled; the cards come back from Deleted into the archive", async () => {
		stores.stores.studyStore.upsertCards([card("c1", { archivedAt: NOW }), card("c2", { archivedAt: NOW }), card("c3")]);
		const res = await bulk.POST(json("/api/cards/bulk", "POST", { action: "delete", ids: ["c1", "c2"], cause: "archive" }));
		assert.equal(res.status, 200);
		assert.deepEqual(log().map((e) => [e.cause, e.cards.map((c) => c.id)]), [["archive", ["c1", "c2"]]]);
		const groups = ((await (await deletedRoute.GET()).json()) as DeletedList).groups;
		assert.deepEqual(groups.map((g) => [g.cause, g.causeLabel]), [["archive", "Deleted in the Archive"]]);
		assert.equal(server.archivedCards().cards.length, 0);

		const back = await restoreRoute.POST(json("/api/deleted/restore", "POST", { cards: ["c1", "c2"] }));
		assert.equal(back.status, 200);
		assert.deepEqual(server.archivedCards().cards.map((c) => c.id).sort(), ["c1", "c2"], "back in the archive");
		assert.ok(stores.stores.studyStore.readCards().find((c) => c.id === "c1")!.archivedAt);
		assert.deepEqual(log(), []);
	});

	it("an archived lesson and PDF that are deleted leave the archive lists, and keep their archive state through restore", async () => {
		const id = lesson("Bones", "anat");
		stores.stores.chatStore.setChatArchived(id, true);
		const pdf = addPdf("heart");
		stores.stores.libraryStore.update(pdf.id, { courseId: "anat", archivedAt: NOW });
		const archivedLessons = async () => ((await (await chatsList.GET(new Request("http://test/api/chats?archived=only"))).json()) as { chats: ChatListItem[] }).chats.map((c) => c.id);
		const archivedPdfs = async () => ((await (await archivePdfs.GET()).json()) as { sources: LectureSource[] }).sources.map((s) => s.id);
		assert.deepEqual([await archivedLessons(), await archivedPdfs()], [[id], [pdf.id]]);

		assert.equal((await deletedChat.PUT(json(`/api/chats/${id}/deleted`, "PUT", { deleted: true }), params(id))).status, 200);
		assert.equal((await deletedPdf.PUT(json(`/api/library/${pdf.id}/deleted`, "PUT", { deleted: true }), params(pdf.id))).status, 200);
		assert.deepEqual([await archivedLessons(), await archivedPdfs()], [[], []], "only in Deleted");
		const group = ((await (await deletedRoute.GET()).json()) as DeletedList).groups;
		assert.deepEqual(group.flatMap((g) => [...g.lessons.map((l) => l.id), ...g.pdfs.map((p) => p.id)]).sort(), [id, pdf.id].sort());

		const back = await restoreRoute.POST(json("/api/deleted/restore", "POST", { lessons: [id], pdfs: [pdf.id] }));
		assert.equal(back.status, 200);
		assert.deepEqual([await archivedLessons(), await archivedPdfs()], [[id], [pdf.id]], "back in the archive");
		assert.ok(stores.stores.chatStore.getChat(id)!.archivedAt);
		assert.equal(stores.stores.chatStore.getChat(id)!.deletedAt, undefined);
	});
});
