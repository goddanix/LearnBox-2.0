/**
 * The /api/cards routes on the real stores in a temp data dir (LH_DATA_DIR is set BEFORE the first import — config.ts reads it at
 * load): the status codes and the JSON the Cards screen relies on.
 */
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { after, before, describe, it } from "node:test";
import type { CardDetail, CardFacets, CardList } from "../src/core/contracts/cards.ts";
import { CARDS, COURSES, REVIEWS } from "./helpers/card-fixtures.ts";

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cards-routes-"));
process.env.LH_DATA_DIR = dir;

let list: typeof import("../app/api/cards/route.ts");
let facets: typeof import("../app/api/cards/facets/route.ts");
let one: typeof import("../app/api/cards/[id]/route.ts");

before(async () => {
	const { studyStore } = await import("../src/store/study.ts");
	for (const c of COURSES) studyStore.upsertCourse(c);
	studyStore.upsertCards(CARDS);
	studyStore.appendReviews(REVIEWS);
	list = await import("../app/api/cards/route.ts");
	facets = await import("../app/api/cards/facets/route.ts");
	one = await import("../app/api/cards/[id]/route.ts");
});
after(() => fs.rmSync(dir, { recursive: true, force: true }));

const get = (q = "") => new Request(`http://test/api/cards${q}`);

describe("/api/cards", () => {
	it("GET lists the cards a search matches", async () => {
		const res = await list.GET(get(`?q=${encodeURIComponent("deck:Physiology")}&sort=question&dir=asc`));
		assert.equal(res.status, 200);
		const body = (await res.json()) as CardList;
		assert.deepEqual(body.rows.map((r) => r.id).sort(), ["c5", "c6"]);
		assert.equal(body.total, 2);
		assert.equal(body.all, CARDS.length);
	});

	it("GET without a search lists everything", async () => {
		const body = (await (await list.GET(get())).json()) as CardList;
		assert.equal(body.rows.length, CARDS.length);
	});

	it("GET with a bad search is a 400 and says why", async () => {
		const res = await list.GET(get(`?q=${encodeURIComponent("kind:image")}`));
		assert.equal(res.status, 400);
		assert.match(((await res.json()) as { error: string }).error, /kind: must be/);
	});

	it("GET /facets returns the counters", async () => {
		const body = (await (await facets.GET()).json()) as CardFacets;
		assert.equal(body.total, CARDS.length);
		assert.equal(body.origin.pdf, 3);
	});

	it("GET /:id returns one card whole, an unknown id is a 404", async () => {
		const ok = await one.GET(get("/c1"), { params: Promise.resolve({ id: "c1" }) });
		assert.equal(ok.status, 200);
		const detail = (await ok.json()) as CardDetail;
		assert.equal(detail.id, "c1");
		assert.equal(detail.state.status, "review");
		const missing = await one.GET(get("/nope"), { params: Promise.resolve({ id: "nope" }) });
		assert.equal(missing.status, 404);
	});
});
