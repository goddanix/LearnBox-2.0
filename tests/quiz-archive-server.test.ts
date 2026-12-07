/**
 * Practice quizzes: archive and delete them (2026-12) on the real stores in a temp data dir set BEFORE the first import of config.ts
 * (LH_DATA_DIR is read at module load): archiving and bringing back, the lists that leave archived and deleted runs out, the refusal
 * for a run still being written, Deleted (log, list, restore, purge) and the routes. Cards adopted from a quiz are never touched.
 */
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { after, before, beforeEach, describe, it } from "node:test";
import { quizTitle } from "../src/core/quiz.ts";
import { QUIZ_SCHEMA, type QuizRun } from "../src/core/contracts/create-quiz.ts";
import type { DeletedList } from "../src/core/contracts/deleted.ts";
import type { StudyCard } from "../src/core/contracts.ts";

let dir: string;
let stores: typeof import("../src/server/stores.ts");
let server: typeof import("../src/server/index.ts");
let quizzes: typeof import("../src/store/quizzes.ts");

before(async () => {
	dir = fs.mkdtempSync(path.join(os.tmpdir(), "lb-quiz-archive-"));
	process.env.LH_DATA_DIR = dir;
	stores = await import("../src/server/stores.ts");
	server = await import("../src/server/index.ts");
	quizzes = await import("../src/store/quizzes.ts");
});

after(() => {
	delete process.env.LH_DATA_DIR;
	fs.rmSync(dir, { recursive: true, force: true });
});

const run = (id: string, over: Partial<QuizRun> = {}): QuizRun => ({
	v: QUIZ_SCHEMA,
	id,
	courseId: "anat",
	scope: { kind: "weak" },
	length: 10,
	planned: 1,
	state: "ready",
	batches: { total: 1, done: 1 },
	questions: [
		{
			id: "q01",
			question: "Which statements about the heart are correct?",
			options: { A: "a", B: "b", C: "c", D: "d" },
			correct: ["A", "C"],
			explanation: "x",
			cardIds: [],
			answer: { picked: ["A"], right: false, at: "2026-12-03T10:00:00.000Z" },
		},
	],
	createdAt: "2026-12-01T10:00:00.000Z",
	...over,
});
const NOW = new Date("2026-12-04T09:00:00.000Z");
const card = (id: string, over: Partial<StudyCard> = {}): StudyCard => ({
	id,
	courseId: "anat",
	kind: "basic",
	fields: { Front: `Question ${id}`, Back: `A ${id}` },
	tags: [],
	core: false,
	origin: { kind: "manual" },
	createdAt: "2026-10-01T00:00:00.000Z",
	...over,
});

beforeEach(() => {
	for (const r of quizzes.quizStore.list()) quizzes.quizStore.remove(r.id);
	const s = stores.stores;
	for (const c of s.studyStore.readCourses()) s.studyStore.removeCourse(c.id);
	for (const c of s.studyStore.readCards()) s.studyStore.removeCard(c.id);
	fs.rmSync(path.join(dir, "study", "deletions.jsonl"), { force: true });
	s.studyStore.upsertCourse({ id: "anat", name: "Anatomy", bufferDays: 5, createdAt: "2026-10-01T00:00:00.000Z" });
	s.studyStore.upsertCourse({ id: "phys", name: "Physiology", bufferDays: 5, createdAt: "2026-10-01T00:00:00.000Z" });
});

const json = (url: string, method: string, body?: unknown) =>
	new Request(`http://test${url}`, { method, headers: { "Content-Type": "application/json" }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
const params = (id: string) => ({ params: Promise.resolve({ id }) });
const listed = (courseId = "anat") => server.quizRuns(courseId, { quizzes: quizzes.quizStore }).map((r) => r.id);
const deleted = () => server.deletedList();
const stored = (id: string) => quizzes.quizStore.read(id);

describe("archiving a practice quiz", () => {
	it("puts the run in the archive: it leaves the course's list and shows in the archive list, the file keeps everything else", () => {
		quizzes.quizStore.write(run("r1"));
		quizzes.quizStore.write(run("r2", { createdAt: "2026-12-02T10:00:00.000Z" }));
		assert.deepEqual(listed(), ["r2", "r1"]);
		assert.deepEqual(server.setQuizArchived("r1", true, { quizzes: quizzes.quizStore, now: () => NOW }), { archived: true });
		assert.deepEqual(listed(), ["r2"]);
		assert.equal(stored("r1")!.archivedAt, NOW.toISOString());
		assert.deepEqual(stored("r1")!.questions, run("r1").questions);
		const archived = server.archivedQuizzes({ quizzes: quizzes.quizStore });
		assert.deepEqual(archived.map((q) => [q.id, q.courseId, q.archivedAt, q.points, q.maxPoints]), [["r1", "anat", NOW.toISOString(), 3, 4]]);
	});

	it("lists the archive with the run put away last first", () => {
		quizzes.quizStore.write(run("r1", { archivedAt: "2026-12-02T10:00:00.000Z" }));
		quizzes.quizStore.write(run("r2", { archivedAt: "2026-12-03T10:00:00.000Z" }));
		assert.deepEqual(server.archivedQuizzes({ quizzes: quizzes.quizStore }).map((q) => q.id), ["r2", "r1"]);
	});

	it("brings a run back, and archiving twice keeps the first stamp", () => {
		quizzes.quizStore.write(run("r1"));
		const deps = { quizzes: quizzes.quizStore, now: () => NOW };
		server.setQuizArchived("r1", true, deps);
		server.setQuizArchived("r1", true, { ...deps, now: () => new Date("2026-12-09T00:00:00Z") });
		assert.equal(stored("r1")!.archivedAt, NOW.toISOString());
		assert.deepEqual(server.setQuizArchived("r1", false, deps), { archived: false });
		assert.equal(stored("r1")!.archivedAt, undefined);
		assert.deepEqual(listed(), ["r1"]);
		assert.deepEqual(server.archivedQuizzes({ quizzes: quizzes.quizStore }), []);
	});

	it("is refused for a run still being written (409) and for an unknown one (404)", () => {
		quizzes.quizStore.write(run("w1", { state: "writing" }));
		// a writing run with no live process is settled first (the app was closed), so it IS archivable afterwards;
		// one that is really being written is refused — simulate it with the live table the writer keeps
		const live = globalThis as typeof globalThis & { __lbQuizRuns?: Map<string, AbortController> };
		(live.__lbQuizRuns ??= new Map()).set("w1", new AbortController());
		try {
			assert.throws(() => server.setQuizArchived("w1", true, { quizzes: quizzes.quizStore, now: () => NOW }), (e: unknown) => (e as { status?: number }).status === 409 && /still being written/.test((e as Error).message));
			assert.throws(() => server.setQuizDeleted("w1", true), (e: unknown) => (e as { status?: number }).status === 409);
			assert.equal(stored("w1")!.archivedAt, undefined);
			assert.equal(stored("w1")!.deletedAt, undefined);
		} finally {
			live.__lbQuizRuns!.delete("w1");
		}
		assert.throws(() => server.setQuizArchived("nope", true, { quizzes: quizzes.quizStore, now: () => NOW }), (e: unknown) => (e as { status?: number }).status === 404);
	});

	it("leaves the cards adopted from the run alone", () => {
		stores.stores.studyStore.upsertCards([card("quiz_r1_q01")]);
		quizzes.quizStore.write(run("r1"));
		server.setQuizArchived("r1", true, { quizzes: quizzes.quizStore, now: () => NOW });
		assert.deepEqual(stores.stores.studyStore.readCards().map((c) => c.id), ["quiz_r1_q01"]);
	});
});

describe("deleting a practice quiz", () => {
	it("moves the run to Deleted: out of every list, logged as a quiz deletion of its course, titled like the Archive names it", () => {
		quizzes.quizStore.write(run("r1"));
		quizzes.quizStore.write(run("r2", { courseId: "phys", scope: { kind: "subdeck", subdeck: "Bones" } }));
		assert.deepEqual(server.setQuizDeleted("r1", true, NOW), { deleted: true });
		assert.deepEqual(listed(), []);
		assert.equal(stored("r1")!.deletedAt, NOW.toISOString());
		const log = stores.stores.deletionLog.readEntries();
		assert.equal(log.length, 1);
		assert.equal(log[0]!.cause, "quiz");
		assert.deepEqual(log[0]!.quizzes, [{ id: "r1", courseId: "anat" }]);
		const { groups } = deleted();
		assert.equal(groups.length, 1);
		assert.equal(groups[0]!.causeLabel, "Practice quiz deleted");
		assert.equal(groups[0]!.course, "Anatomy");
		assert.deepEqual(groups[0]!.quizzes, [{ id: "r1", title: quizTitle({ kind: "weak" }, "2026-12-01T10:00:00.000Z") }]);
		assert.match(groups[0]!.quizzes[0]!.title, /^Weak spots · /);
		assert.equal(server.quizRuns("phys", { quizzes: quizzes.quizStore }).length, 1, "another course's run is not touched");
	});

	it("an archived run that is deleted leaves the archive list too, and deleting twice logs once", () => {
		quizzes.quizStore.write(run("r1"));
		server.setQuizArchived("r1", true, { quizzes: quizzes.quizStore, now: () => NOW });
		server.setQuizDeleted("r1", true, NOW);
		server.setQuizDeleted("r1", true, new Date(NOW.getTime() + 1000));
		assert.deepEqual(server.archivedQuizzes({ quizzes: quizzes.quizStore }), []);
		assert.equal(stores.stores.deletionLog.readEntries().length, 1);
		assert.equal(stored("r1")!.deletedAt, NOW.toISOString());
	});

	it("restoring from Deleted brings the run back exactly as it was — an archived run back into the archive", () => {
		quizzes.quizStore.write(run("r1"));
		quizzes.quizStore.write(run("r2"));
		server.setQuizArchived("r2", true, { quizzes: quizzes.quizStore, now: () => NOW });
		const before = { r1: stored("r1"), r2: stored("r2") };
		server.setQuizDeleted("r1", true, NOW);
		server.setQuizDeleted("r2", true, NOW);
		assert.deepEqual(server.restoreDeleted({ quizzes: ["r1", "r2", "nope"] }), { cards: 0, lessons: 0, pdfs: 0, quizzes: 2 });
		assert.deepEqual(stored("r1"), before.r1, "a live run is as it was");
		assert.deepEqual(stored("r2"), before.r2, "an archived run keeps its archive stamp");
		assert.deepEqual(listed(), ["r1"]);
		assert.deepEqual(server.archivedQuizzes({ quizzes: quizzes.quizStore }).map((q) => q.id), ["r2"]);
		assert.deepEqual(deleted().groups, []);
	});

	it("deleted:false on the run itself brings it back too", () => {
		quizzes.quizStore.write(run("r1"));
		server.setQuizDeleted("r1", true, NOW);
		assert.deepEqual(server.setQuizDeleted("r1", false, NOW), { deleted: false });
		assert.deepEqual(listed(), ["r1"]);
		assert.deepEqual(deleted().groups, []);
	});

	it("delete for good removes the run's file but not the cards adopted from it; a live run is skipped", () => {
		stores.stores.studyStore.upsertCards([card("quiz_r1_q01")]);
		quizzes.quizStore.write(run("r1"));
		quizzes.quizStore.write(run("live"));
		server.setQuizDeleted("r1", true, NOW);
		assert.deepEqual(server.purgeDeleted({ quizzes: ["r1", "live", "nope"] }), { cards: 0, pdfs: 0, quizzes: 1 });
		assert.equal(stored("r1"), null);
		assert.ok(stored("live"));
		assert.deepEqual(deleted().groups, []);
		assert.deepEqual(stores.stores.studyStore.readCards().map((c) => c.id), ["quiz_r1_q01"]);
		assert.deepEqual(server.restoreDeleted({ quizzes: ["r1"] }).quizzes, 0, "nothing left to restore");
	});

	it("asks for something to restore or purge", () => {
		assert.throws(() => server.restoreDeleted({}), (e: unknown) => (e as { status?: number }).status === 400);
		assert.throws(() => server.purgeDeleted({}), (e: unknown) => (e as { status?: number }).status === 400);
		assert.throws(() => server.purgeDeleted({ quizzes: "r1" }), (e: unknown) => (e as { status?: number }).status === 400);
	});

	it("a deletion log from before quizzes (lines without a quizzes list) still reads", () => {
		fs.mkdirSync(path.join(dir, "study"), { recursive: true });
		fs.writeFileSync(
			path.join(dir, "study", "deletions.jsonl"),
			`${JSON.stringify({ v: 1, kind: "deleted", id: "del_old", at: "2026-12-01T10:00:00.000Z", cause: "pdf", cards: [], lessons: [], pdfs: [{ id: "lec_x" }] })}\n`,
		);
		const entries = stores.stores.deletionLog.readEntries();
		assert.equal(entries.length, 1);
		assert.deepEqual(entries[0]!.quizzes, []);
		assert.deepEqual(entries[0]!.pdfs, [{ id: "lec_x" }]);
	});
});

describe("the routes", () => {
	it("PUT /api/study/quiz/:id/archive archives and brings back; a bad body is 400, an unknown run 404, a run being written 409", async () => {
		const route = await import("../app/api/study/quiz/[id]/archive/route.ts");
		quizzes.quizStore.write(run("r1"));
		let res = await route.PUT(json("/api/study/quiz/r1/archive", "PUT", { archived: true }), params("r1"));
		assert.equal(res.status, 200);
		assert.deepEqual(await res.json(), { archived: true });
		assert.ok(stored("r1")!.archivedAt);
		res = await route.PUT(json("/api/study/quiz/r1/archive", "PUT", { archived: false }), params("r1"));
		assert.deepEqual(await res.json(), { archived: false });
		assert.equal(stored("r1")!.archivedAt, undefined);
		assert.equal((await route.PUT(json("/api/study/quiz/r1/archive", "PUT", { archived: "yes" }), params("r1"))).status, 400);
		assert.equal((await route.PUT(json("/api/study/quiz/nope/archive", "PUT", { archived: true }), params("nope"))).status, 404);
		quizzes.quizStore.write(run("w1", { state: "writing" }));
		const live = globalThis as typeof globalThis & { __lbQuizRuns?: Map<string, AbortController> };
		(live.__lbQuizRuns ??= new Map()).set("w1", new AbortController());
		try {
			res = await route.PUT(json("/api/study/quiz/w1/archive", "PUT", { archived: true }), params("w1"));
			assert.equal(res.status, 409);
			assert.match(((await res.json()) as { error: string }).error, /still being written/);
		} finally {
			live.__lbQuizRuns!.delete("w1");
		}
	});

	it("PUT /api/study/quiz/:id/deleted deletes and restores; GET /api/deleted lists it; the restore and purge routes take quizzes", async () => {
		const route = await import("../app/api/study/quiz/[id]/deleted/route.ts");
		const list = await import("../app/api/deleted/route.ts");
		const restore = await import("../app/api/deleted/restore/route.ts");
		const purge = await import("../app/api/deleted/purge/route.ts");
		quizzes.quizStore.write(run("r1"));
		quizzes.quizStore.write(run("r2"));
		assert.deepEqual(await (await route.PUT(json("/api/study/quiz/r1/deleted", "PUT", { deleted: true }), params("r1"))).json(), { deleted: true });
		assert.equal((await route.PUT(json("/api/study/quiz/r1/deleted", "PUT", { deleted: 1 }), params("r1"))).status, 400);
		assert.equal((await route.PUT(json("/api/study/quiz/nope/deleted", "PUT", { deleted: true }), params("nope"))).status, 404);
		let groups = ((await (await list.GET()).json()) as DeletedList).groups;
		assert.deepEqual(groups.map((g) => g.quizzes.map((q) => q.id)), [["r1"]]);
		let res = await restore.POST(json("/api/deleted/restore", "POST", { quizzes: ["r1"] }));
		assert.deepEqual(await res.json(), { cards: 0, lessons: 0, pdfs: 0, quizzes: 1 });
		assert.equal(stored("r1")!.deletedAt, undefined);
		await route.PUT(json("/api/study/quiz/r2/deleted", "PUT", { deleted: true }), params("r2"));
		res = await purge.POST(json("/api/deleted/purge", "POST", { quizzes: ["r2"] }));
		assert.deepEqual(await res.json(), { cards: 0, pdfs: 0, quizzes: 1 });
		assert.equal(stored("r2"), null);
		groups = ((await (await list.GET()).json()) as DeletedList).groups;
		assert.deepEqual(groups, []);
	});

	it("GET /api/archive/quizzes lists the archived runs, not the deleted ones", async () => {
		const route = await import("../app/api/archive/quizzes/route.ts");
		quizzes.quizStore.write(run("r1", { archivedAt: "2026-12-02T10:00:00.000Z" }));
		quizzes.quizStore.write(run("r2", { archivedAt: "2026-12-03T10:00:00.000Z", deletedAt: "2026-12-04T10:00:00.000Z" }));
		quizzes.quizStore.write(run("r3"));
		const out = (await (await route.GET()).json()) as { quizzes: Array<{ id: string }> };
		assert.deepEqual(out.quizzes.map((q) => q.id), ["r1"]);
	});

	it("the course page's data and the start panel leave archived and deleted runs out", () => {
		quizzes.quizStore.write(run("r1", { archivedAt: "2026-12-02T10:00:00.000Z" }));
		quizzes.quizStore.write(run("r2", { deletedAt: "2026-12-02T10:00:00.000Z" }));
		quizzes.quizStore.write(run("r3"));
		assert.deepEqual(server.quizStartInfo("anat", { ...server.defaultQuizDeps(), now: () => NOW }).runs.map((r) => r.id), ["r3"]);
	});
});
