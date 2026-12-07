/** The exam routes of a course (2026-12): POST /api/study/courses/[id]/exams, PATCH and DELETE …/exams/[examId], on a temp data
 * dir set BEFORE the first import of config.ts (LH_DATA_DIR is read at module load). */
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { after, before, beforeEach, describe, it } from "node:test";

let dir: string;
let stores: typeof import("../src/server/stores.ts");

before(async () => {
	dir = fs.mkdtempSync(path.join(os.tmpdir(), "lb-exam-routes-"));
	process.env.LH_DATA_DIR = dir;
	stores = await import("../src/server/stores.ts");
});

after(() => {
	delete process.env.LH_DATA_DIR;
	fs.rmSync(dir, { recursive: true, force: true });
});

beforeEach(() => {
	for (const c of stores.stores.studyStore.readCourses()) stores.stores.studyStore.removeCourse(c.id);
	stores.stores.studyStore.upsertCourse({ id: "anat", name: "Anatomy", bufferDays: 5, createdAt: "2026-10-01T00:00:00.000Z" });
});

const post = async (id: string, body: unknown) => {
	const route = await import("../app/api/study/courses/[id]/exams/route.ts");
	return route.POST(new Request(`http://localhost/api/study/courses/${id}/exams`, { method: "POST", body: typeof body === "string" ? body : JSON.stringify(body) }), { params: Promise.resolve({ id }) });
};
const one = async (method: "PATCH" | "DELETE", id: string, examId: string, body?: unknown) => {
	const route = await import("../app/api/study/courses/[id]/exams/[examId]/route.ts");
	const req = new Request(`http://localhost/api/study/courses/${id}/exams/${examId}`, { method, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
	return route[method](req, { params: Promise.resolve({ id, examId }) });
};

describe("exam routes", () => {
	it("adds an exam and returns it", async () => {
		const res = await post("anat", { name: "Anatomy exam", date: "2026-12-11" });
		assert.equal(res.status, 200);
		const { exam } = (await res.json()) as { exam: { id: string; name: string; date: string; bufferDays: number } };
		assert.deepEqual({ name: exam.name, date: exam.date, bufferDays: exam.bufferDays }, { name: "Anatomy exam", date: "2026-12-11", bufferDays: 3 });
		assert.deepEqual(stores.stores.studyStore.readCourses()[0]!.exams!.map((e) => e.id), [exam.id]);
	});

	it("answers a bad body with 400 and an unknown course with 404", async () => {
		assert.equal((await post("anat", "not json")).status, 400);
		const bad = await post("anat", { name: "X", date: "soon" });
		assert.equal(bad.status, 400);
		assert.match(((await bad.json()) as { error: string }).error, /day/i);
		assert.equal((await post("nope", { name: "X", date: "2026-12-11" })).status, 404);
	});

	it("changes and deletes an exam; an unknown exam is a 404", async () => {
		const { exam } = (await (await post("anat", { name: "Anatomy exam", date: "2026-12-11" })).json()) as { exam: { id: string } };
		const changed = await one("PATCH", "anat", exam.id, { date: "2026-12-14", bufferDays: 2 });
		assert.equal(changed.status, 200);
		const saved = ((await changed.json()) as { exam: { id: string; name: string; date: string; bufferDays: number } }).exam;
		assert.deepEqual([saved.id, saved.name, saved.date, saved.bufferDays], [exam.id, "Anatomy exam", "2026-12-14", 2]);
		assert.deepEqual(stores.stores.studyStore.readCourses()[0]!.exams![0], saved);
		assert.equal((await one("PATCH", "anat", "exam_gone", { name: "X" })).status, 404);
		const gone = await one("DELETE", "anat", exam.id);
		assert.equal(gone.status, 200);
		assert.deepEqual(await gone.json(), { ok: true });
		assert.equal(stores.stores.studyStore.readCourses()[0]!.exams, undefined);
		assert.equal((await one("DELETE", "anat", exam.id)).status, 404);
	});
});
