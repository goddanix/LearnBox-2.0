/**
 * The page routes of a cards job (Learnbox 2.0, 2026-11, "prepare first"): the page picture and its thumbnail drawn on the spot for a page
 * that is not made yet, and leaving a page out (PATCH). Real stores and the real PDF engine in a temp data dir, a real (tiny) PDF.
 * The data dir is set BEFORE the first import of config.ts (LH_DATA_DIR is read at module load).
 */
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { after, before, describe, it } from "node:test";
import { textPdf, words } from "./fixtures/text-pdf.ts";

let dir = "";
let jobId = "";
let workDir = "";
let routes: {
	skip: typeof import("../app/api/create/jobs/[id]/pages/[page]/route.ts");
	image: typeof import("../app/api/create/jobs/[id]/pages/[page]/image/route.ts");
	thumb: typeof import("../app/api/create/jobs/[id]/pages/[page]/thumb/route.ts");
	job: typeof import("../app/api/create/jobs/[id]/route.ts");
};

const PNG = [0x89, 0x50, 0x4e, 0x47];
const ctx = (page: string, id = jobId) => ({ params: Promise.resolve({ id, page }) });
const patch = (page: string, body: unknown, id = jobId) =>
	routes.skip.PATCH(new Request("http://test/x", { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }), ctx(page, id));
const bytes = async (res: Response) => [...new Uint8Array(await res.arrayBuffer())];

before(async () => {
	dir = fs.mkdtempSync(path.join(os.tmpdir(), "create-pages-routes-"));
	process.env.LH_DATA_DIR = dir;
	const { stores } = await import("../src/server/stores.ts");
	const { createCardsJob } = await import("../src/server/create-cards.ts");
	routes = {
		skip: await import("../app/api/create/jobs/[id]/pages/[page]/route.ts"),
		image: await import("../app/api/create/jobs/[id]/pages/[page]/image/route.ts"),
		thumb: await import("../app/api/create/jobs/[id]/pages/[page]/thumb/route.ts"),
		job: await import("../app/api/create/jobs/[id]/route.ts"),
	};
	const { source } = stores.libraryStore.add({ fileName: "Lecture.pdf", data: textPdf([words(40, "a"), words(40, "b"), words(40, "c")]) });
	stores.libraryStore.update(source.id, { pages: 3 });
	jobId = (await createCardsJob({ lectureId: source.id, autostart: false })).id;
	workDir = stores.createStore.workDir(jobId);
});

after(() => {
	delete process.env.LH_DATA_DIR;
	fs.rmSync(dir, { recursive: true, force: true });
});

describe("page pictures of a job that has not started", () => {
	it("the thumbnail of a page is a PNG, kept in the job's folder", async () => {
		const res = await routes.thumb.GET(new Request("http://test/x"), ctx("2"));
		assert.equal(res.status, 200);
		assert.equal(res.headers.get("content-type"), "image/png");
		assert.deepEqual((await bytes(res)).slice(0, 4), PNG);
		assert.ok(fs.existsSync(path.join(workDir, "pages", "thumbs", "p002.png")));
	});

	it("the full page is a PNG too, and bigger than the thumbnail", async () => {
		const thumb = await bytes(await routes.thumb.GET(new Request("http://test/x"), ctx("1")));
		const full = await routes.image.GET(new Request("http://test/x"), ctx("1"));
		assert.equal(full.status, 200);
		const body = await bytes(full);
		assert.deepEqual(body.slice(0, 4), PNG);
		assert.ok(body.length > thumb.length);
		assert.ok(fs.existsSync(path.join(workDir, "pages", "preview", "p001.png")));
	});

	it("an unknown page or job is a 404", async () => {
		assert.equal((await routes.thumb.GET(new Request("http://test/x"), ctx("9"))).status, 404);
		assert.equal((await routes.image.GET(new Request("http://test/x"), ctx("0"))).status, 404);
		assert.equal((await routes.image.GET(new Request("http://test/x"), ctx("1", "crt_nope"))).status, 404);
	});
});

describe("PATCH /api/create/jobs/:id/pages/:page — leave a page out", () => {
	const detail = async () => (await (await routes.job.GET(new Request("http://test/x"), { params: Promise.resolve({ id: jobId }) })).json()) as {
		job: { total: number; skippedByYou?: number };
		pages: Array<{ page: number; excluded?: boolean }>;
	};

	it("leaves a page out and takes it back in; the job's detail shows it", async () => {
		const out = await patch("2", { skip: true });
		assert.equal(out.status, 200);
		assert.deepEqual(await out.json(), { page: 2, excluded: true });
		let d = await detail();
		assert.equal(d.job.total, 2);
		assert.equal(d.job.skippedByYou, 1);
		assert.deepEqual(d.pages.map((p) => [p.page, p.excluded ?? false]), [[1, false], [2, true], [3, false]]);

		assert.deepEqual(await (await patch("2", { skip: false })).json(), { page: 2, excluded: false });
		d = await detail();
		assert.equal(d.job.total, 3);
		assert.equal(d.job.skippedByYou, undefined);
	});

	it("refuses a body that is no object, an unknown page and an unknown job", async () => {
		const bad = await routes.skip.PATCH(new Request("http://test/x", { method: "PATCH", body: "nope" }), ctx("1"));
		assert.equal(bad.status, 400);
		assert.equal((await patch("9", { skip: true })).status, 404);
		assert.equal((await patch("1", { skip: true }, "crt_nope")).status, 404);
	});

	it("anything but skip: true takes the page back in", async () => {
		await patch("3", { skip: true });
		assert.deepEqual(await (await patch("3", {})).json(), { page: 3, excluded: false });
	});
});
