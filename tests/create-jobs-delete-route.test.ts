/**
 * POST /api/create/jobs/delete — whole jobs and their cards, through the route with the real stores in a temp data dir.
 * The data dir is a temp dir set BEFORE the first import of config.ts (LH_DATA_DIR is read at module load).
 */
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { after, before, beforeEach, describe, it } from "node:test";
import { CREATE_SCHEMA, DEFAULT_MCQ_SETTINGS, type McqJob } from "../src/core/contracts/create.ts";

const NOW = new Date(2026, 10, 21, 10, 0, 0).toISOString();

let dir = "";
let stores: typeof import("../src/server/stores.ts");
let route: typeof import("../app/api/create/jobs/delete/route.ts");
let list: typeof import("../app/api/create/jobs/route.ts");

const job = (id: string): McqJob => ({
	v: CREATE_SCHEMA,
	id,
	kind: "mcq",
	name: "Skull",
	lectureId: "lec1",
	state: "done",
	createdAt: NOW,
	nPages: 1,
	settings: { ...DEFAULT_MCQ_SETTINGS },
	pages: { "1": { status: "done", count: 0, adopted: 0 } },
});

const post = (body: unknown) => route.POST(new Request("http://test/api/create/jobs/delete", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }));

before(async () => {
	dir = fs.mkdtempSync(path.join(os.tmpdir(), "create-jobs-delete-"));
	process.env.LH_DATA_DIR = dir;
	stores = await import("../src/server/stores.ts");
	route = await import("../app/api/create/jobs/delete/route.ts");
	list = await import("../app/api/create/jobs/route.ts");
});

after(() => {
	delete process.env.LH_DATA_DIR;
	fs.rmSync(dir, { recursive: true, force: true });
});

beforeEach(() => {
	for (const sub of ["study", "create"]) fs.rmSync(path.join(dir, sub), { recursive: true, force: true });
	stores.stores.studyStore.upsertCourse({ id: "anat", name: "Anatomy", bufferDays: 5, createdAt: NOW });
	for (const id of ["crt_a", "crt_b"]) stores.stores.createStore.createJob(job(id));
	stores.stores.studyStore.upsertCards(
		["crt_a", "crt_a", "crt_b"].map((jobId, i) => ({ id: `c${i}`, courseId: "anat", kind: "basic" as const, fields: { Front: "Q", Back: "A" }, tags: [], core: false, origin: { kind: "pdf" as const, jobId }, createdAt: NOW })),
	);
});

describe("/api/create/jobs/delete", () => {
	it("deletes the jobs and their cards and says how many", async () => {
		const res = await post({ ids: ["crt_a"] });
		assert.equal(res.status, 200);
		assert.deepEqual(await res.json(), { jobs: 1, cards: 2 });
		assert.equal(stores.stores.createStore.get("crt_a"), null);
		assert.deepEqual(stores.stores.studyStore.readCards().map((c) => c.id), ["c2"]);
	});

	it("the job list counts the cards of each job", async () => {
		const { jobs } = (await (await list.GET()).json()) as { jobs: { id: string; cards: number }[] };
		assert.deepEqual(Object.fromEntries(jobs.map((j) => [j.id, j.cards])), { crt_a: 2, crt_b: 1 });
	});

	it("answers 404 for an unknown job and 400 for no list, and changes nothing", async () => {
		const unknown = await post({ ids: ["crt_a", "crt_nope"] });
		assert.equal(unknown.status, 404);
		assert.equal(((await unknown.json()) as { error: string }).error, "Unknown job");
		assert.equal((await post({})).status, 400);
		assert.equal((await route.POST(new Request("http://test/x", { method: "POST", body: "not json" }))).status, 400);
		assert.ok(stores.stores.createStore.get("crt_a"));
		assert.equal(stores.stores.studyStore.readCards().length, 3);
	});
});
