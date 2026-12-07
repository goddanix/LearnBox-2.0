/** The routes of the course archive (2026-12) with the real stores on a temp data dir set BEFORE the first import of config.ts:
 * the preview, the archive/restore round trip, the 400/404 answers, /api/archive/courses, and the course lists with and without
 * `?archived=include`. */
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { after, before, beforeEach, describe, it } from "node:test";

let dir: string;
let stores: typeof import("../src/server/stores.ts");

before(async () => {
	dir = fs.mkdtempSync(path.join(os.tmpdir(), "lb-course-archive-routes-"));
	process.env.LH_DATA_DIR = dir;
	stores = await import("../src/server/stores.ts");
});

after(() => {
	delete process.env.LH_DATA_DIR;
	fs.rmSync(dir, { recursive: true, force: true });
});

beforeEach(() => {
	const s = stores.stores;
	for (const c of s.studyStore.readCourses()) s.studyStore.removeCourse(c.id);
	for (const c of s.studyStore.readCards()) s.studyStore.removeCard(c.id);
	for (const id of ["a", "b"]) s.studyStore.upsertCourse({ id, name: id === "a" ? "Alpha" : "Beta", bufferDays: 5, createdAt: "2026-10-01T00:00:00.000Z" });
	s.studyStore.upsertCards([{ id: "a1", courseId: "a", kind: "basic", fields: { Front: "Q", Back: "A" }, tags: [], core: false, origin: { kind: "manual" }, createdAt: "2026-10-01T00:00:00.000Z" }]);
});

const url = (id: string) => `http://localhost/api/study/courses/${id}/archive`;
const get = async (id: string) => (await import("../app/api/study/courses/[id]/archive/route.ts")).GET(new Request(url(id)), { params: Promise.resolve({ id }) });
const put = async (id: string, body: unknown) =>
	(await import("../app/api/study/courses/[id]/archive/route.ts")).PUT(new Request(url(id), { method: "PUT", body: typeof body === "string" ? body : JSON.stringify(body) }), { params: Promise.resolve({ id }) });
const courseIds = async (q = "") => {
	const route = await import("../app/api/study/courses/route.ts");
	return ((await (await route.GET(new Request(`http://localhost/api/study/courses${q}`))).json()) as { courses: Array<{ id: string; archivedAt?: string }> }).courses;
};

describe("GET and PUT /api/study/courses/[id]/archive", () => {
	it("previews, archives, and restores", async () => {
		assert.deepEqual(await (await get("a")).json(), { cards: 1, lessons: 0, pdfs: 0, running: false });
		const res = await put("a", { archived: true });
		assert.equal(res.status, 200);
		assert.deepEqual(await res.json(), { cards: 1, lessons: 0, pdfs: 0, running: false });
		assert.ok(stores.stores.studyStore.readCourses().find((c) => c.id === "a")!.archivedAt);
		const back = await put("a", { archived: false });
		assert.equal(back.status, 200);
		assert.equal(stores.stores.studyStore.readCourses().find((c) => c.id === "a")!.archivedAt, undefined);
	});

	it("answers 400 for a bad body, a course that is archived already or not archived; 404 for an unknown course", async () => {
		assert.equal((await put("a", { archived: "yes" })).status, 400);
		assert.equal((await put("a", "not json")).status, 400);
		assert.equal((await put("a", { archived: false })).status, 400);
		await put("a", { archived: true });
		const twice = await put("a", { archived: true });
		assert.equal(twice.status, 400);
		assert.match(((await twice.json()) as { error: string }).error, /in the archive already/);
		assert.equal((await get("zzz")).status, 404);
		assert.equal((await put("zzz", { archived: true })).status, 404);
	});
});

describe("the lists", () => {
	it("/api/study/courses hides an archived course by default and includes it with ?archived=include", async () => {
		await put("a", { archived: true });
		assert.deepEqual((await courseIds()).map((c) => c.id), ["b"]);
		const all = await courseIds("?archived=include");
		assert.deepEqual(all.map((c) => c.id), ["a", "b"]);
		assert.ok(all[0]!.archivedAt);
	});

	it("/api/create/courses does the same", async () => {
		await put("a", { archived: true });
		const route = await import("../app/api/create/courses/route.ts");
		const ids = async (q = "") => ((await (await route.GET(new Request(`http://localhost/api/create/courses${q}`))).json()) as { courses: Array<{ id: string }> }).courses.map((c) => c.id);
		assert.deepEqual(await ids(), ["b"]);
		assert.deepEqual(await ids("?archived=include"), ["a", "b"]);
	});

	it("/api/archive/courses lists the archived courses with their counts", async () => {
		await put("a", { archived: true });
		const route = await import("../app/api/archive/courses/route.ts");
		const body = (await (await route.GET()).json()) as { courses: Array<{ id: string; name: string; cards: number; lessons: number; pdfs: number; archivedAt: string; color: string }> };
		assert.equal(body.courses.length, 1);
		assert.deepEqual([body.courses[0]!.id, body.courses[0]!.name, body.courses[0]!.cards, body.courses[0]!.lessons, body.courses[0]!.pdfs], ["a", "Alpha", 1, 0, 0]);
		assert.ok(body.courses[0]!.archivedAt && body.courses[0]!.color);
	});
});
