/** The routes behind "Keep progress / Start as new" (2026-12), with the real stores on a temp data dir set BEFORE the first import of config.ts:
 * POST /api/archive/restore-preview, the `progress` of the course and exam restores (PUT .../archive), and POST /api/cards/bulk `unreset`. */
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { after, before, beforeEach, describe, it } from "node:test";
import type { StudyCard } from "../src/core/contracts.ts";

let dir: string;
let stores: typeof import("../src/server/stores.ts");

before(async () => {
	dir = fs.mkdtempSync(path.join(os.tmpdir(), "lb-restore-progress-routes-"));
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

beforeEach(() => {
	const s = stores.stores;
	for (const c of s.studyStore.readCourses()) s.studyStore.removeCourse(c.id);
	for (const c of s.studyStore.readCards()) s.studyStore.removeCard(c.id);
	s.studyStore.upsertCourse({
		id: "anat",
		name: "Anatomy",
		bufferDays: 5,
		createdAt: "2026-10-01T00:00:00.000Z",
		exams: [{ id: "e1", name: "Anatomy exam", date: "2026-12-11", bufferDays: 3, createdAt: "2026-11-01T00:00:00.000Z" }],
	});
	s.studyStore.upsertCards([card("a1", { exams: ["e1"] }), card("a2", { exams: ["e1"] }), card("a3")]);
	// a1 was studied a while ago; a2 and a3 never
	s.studyStore.appendReview({ cardId: "a1", at: "2026-11-01T10:00:00.000Z", grade: 3 });
});

const json = async (res: Response) => ({ status: res.status, body: (await res.json()) as Record<string, unknown> });
const preview = async (body: unknown) => {
	const route = await import("../app/api/archive/restore-preview/route.ts");
	return json(await route.POST(new Request("http://localhost/api/archive/restore-preview", { method: "POST", body: typeof body === "string" ? body : JSON.stringify(body) })));
};
const coursePut = async (body: unknown) => {
	const route = await import("../app/api/study/courses/[id]/archive/route.ts");
	return json(await route.PUT(new Request("http://localhost/api/study/courses/anat/archive", { method: "PUT", body: JSON.stringify(body) }), { params: Promise.resolve({ id: "anat" }) }));
};
const examPut = async (body: unknown) => {
	const route = await import("../app/api/study/courses/[id]/exams/[examId]/archive/route.ts");
	return json(await route.PUT(new Request("http://localhost/api/study/courses/anat/exams/e1/archive", { method: "PUT", body: JSON.stringify(body) }), { params: Promise.resolve({ id: "anat", examId: "e1" }) }));
};
const bulk = async (body: unknown) => {
	const route = await import("../app/api/cards/bulk/route.ts");
	return json(await route.POST(new Request("http://localhost/api/cards/bulk", { method: "POST", body: JSON.stringify(body) })));
};
const stored = (id: string) => stores.stores.studyStore.readCards().find((c) => c.id === id)!;

describe("POST /api/archive/restore-preview", () => {
	it("answers for a course, an exam and a list of archived cards", async () => {
		assert.deepEqual(await preview({ courseId: "anat" }), { status: 200, body: { cards: 3, withProgress: 1, dueToday: 1 } });
		await examPut({ archived: true });
		assert.deepEqual(await preview({ courseId: "anat", examId: "e1" }), { status: 200, body: { cards: 2, withProgress: 1, dueToday: 1 } });
		assert.deepEqual(await preview({ cardIds: ["a1", "a3"] }), { status: 200, body: { cards: 1, withProgress: 1, dueToday: 1 } }, "a3 is not in the archive");
	});

	it("refuses with 400 and 404, in the shape of the other routes", async () => {
		assert.equal((await preview({})).status, 400);
		assert.equal((await preview("not json")).status, 400);
		assert.equal((await preview({ courseId: "nope" })).status, 404);
		assert.equal((await preview({ courseId: "anat", examId: "nope" })).status, 404);
		assert.match(String((await preview({})).body.error), /courseId or cardIds/);
	});
});

describe("the course restore with a progress choice", () => {
	it("progress:reset starts the course's cards as new and names them; keep and no choice answer plain { ok: true }", async () => {
		const reviews = stores.stores.studyStore.readReviews().length;
		await coursePut({ archived: true });
		assert.deepEqual(await coursePut({ archived: false, progress: "keep" }), { status: 200, body: { ok: true } });
		assert.equal(stored("a1").resetAt, undefined);
		await coursePut({ archived: true });
		const out = await coursePut({ archived: false, progress: "reset" });
		assert.equal(out.status, 200);
		assert.deepEqual([...(out.body.reset as string[])].sort(), ["a1", "a2", "a3"]);
		assert.ok(stored("a1").resetAt);
		assert.equal(stores.stores.studyStore.readCourses().find((c) => c.id === "anat")!.archivedAt, undefined);
		assert.equal(stores.stores.studyStore.readReviews().length, reviews, "the ledger is untouched");
	});

	it("refuses a progress that is none (400) before it changes anything", async () => {
		await coursePut({ archived: true });
		const out = await coursePut({ archived: false, progress: "maybe" });
		assert.equal(out.status, 400);
		assert.ok(stores.stores.studyStore.readCourses().find((c) => c.id === "anat")!.archivedAt, "still archived");
	});
});

describe("the exam restore with a progress choice", () => {
	it("progress:reset starts the cards that came with the exam as new and returns their ids", async () => {
		await examPut({ archived: true });
		const out = await examPut({ archived: false, progress: "reset" });
		assert.equal(out.status, 200);
		assert.equal(out.body.cards, 2);
		assert.deepEqual([...(out.body.reset as string[])].sort(), ["a1", "a2"]);
		assert.ok(stored("a1").resetAt);
		assert.equal(stored("a3").resetAt, undefined);
	});

	it("keep leaves the progress and has no `reset`; a progress that is none is a 400", async () => {
		await examPut({ archived: true });
		assert.equal((await examPut({ archived: false, progress: "maybe" })).status, 400);
		const out = await examPut({ archived: false, progress: "keep" });
		assert.equal(out.body.reset, undefined);
		assert.equal(stored("a1").resetAt, undefined);
	});
});

describe("POST /api/cards/bulk unreset", () => {
	it("gives the progress back after Start as new", async () => {
		await bulk({ action: "archive", ids: ["a1"] });
		assert.deepEqual(await bulk({ action: "unarchive", ids: ["a1"], progress: "reset" }), { status: 200, body: { action: "unarchive", changed: 1, unchanged: 0, missing: 0, reset: true } });
		assert.deepEqual(await bulk({ action: "unreset", ids: ["a1"] }), { status: 200, body: { action: "unreset", changed: 1, unchanged: 0, missing: 0 } });
		assert.equal(stored("a1").resetAt, undefined);
	});
});
