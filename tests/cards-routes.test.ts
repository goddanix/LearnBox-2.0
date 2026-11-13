/**
 * The /api/cards routes on the real stores in a temp data dir (LH_DATA_DIR is set BEFORE the first import — config.ts reads it at
 * load): the status codes and the JSON the Cards screen relies on.
 */
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { after, before, describe, it } from "node:test";
import type { CardCreated, CardDetail, CardDuplicates, CardFacets, CardList } from "../src/core/contracts/cards.ts";
import { CARDS, COURSES, REVIEWS } from "./helpers/card-fixtures.ts";

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cards-routes-"));
process.env.LH_DATA_DIR = dir;

let list: typeof import("../app/api/cards/route.ts");
let facets: typeof import("../app/api/cards/facets/route.ts");
let one: typeof import("../app/api/cards/[id]/route.ts");
let edit: typeof import("../app/api/cards/edit/route.ts");
let bulk: typeof import("../app/api/cards/bulk/route.ts");
let dupes: typeof import("../app/api/cards/duplicates/route.ts");
let pageView: typeof import("../app/api/cards/page/route.ts");
let newCard: typeof import("../app/api/cards/new/route.ts");
let pageCard: typeof import("../app/api/cards/page/card/route.ts");
let redraw: typeof import("../app/api/cards/redraw/route.ts");
let redrawUndo: typeof import("../app/api/cards/redraw/undo/route.ts");

before(async () => {
	const { studyStore } = await import("../src/store/study.ts");
	for (const c of COURSES) studyStore.upsertCourse(c);
	studyStore.upsertCards(CARDS);
	studyStore.appendReviews(REVIEWS);
	list = await import("../app/api/cards/route.ts");
	facets = await import("../app/api/cards/facets/route.ts");
	one = await import("../app/api/cards/[id]/route.ts");
	edit = await import("../app/api/cards/edit/route.ts");
	bulk = await import("../app/api/cards/bulk/route.ts");
	dupes = await import("../app/api/cards/duplicates/route.ts");
	pageView = await import("../app/api/cards/page/route.ts");
	newCard = await import("../app/api/cards/new/route.ts");
	pageCard = await import("../app/api/cards/page/card/route.ts");
	redraw = await import("../app/api/cards/redraw/route.ts");
	redrawUndo = await import("../app/api/cards/redraw/undo/route.ts");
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

const post = (body: unknown) => new Request("http://test/api/cards/edit", { method: "POST", headers: { "Content-Type": "application/json" }, body: typeof body === "string" ? body : JSON.stringify(body) });

describe("/api/cards/edit", () => {
	it("POST changes a card and answers with it as it is now", async () => {
		const res = await edit.POST(post({ id: "c6", tags: ["Exam::Ch9"], importance: "good" }));
		assert.equal(res.status, 200);
		const detail = (await res.json()) as CardDetail;
		assert.deepEqual([detail.id, detail.tags, detail.tier, detail.core], ["c6", ["Exam::Ch9"], 2, false]);
		const again = (await (await one.GET(get("/c6"), { params: Promise.resolve({ id: "c6" }) })).json()) as CardDetail;
		assert.deepEqual(again.tags, ["Exam::Ch9"], "it is in the ledger, not only in the answer");
		assert.ok(again.editedAt);
	});

	it("POST with a refused request is a 400 or 404 with the reason, and a body that is not an object is a 400", async () => {
		const bad = await edit.POST(post({ id: "c6", importance: "bogus" }));
		assert.equal(bad.status, 400);
		assert.match(((await bad.json()) as { error: string }).error, /importance/);
		assert.equal((await edit.POST(post({ id: "nope", tags: [] }))).status, 404);
		assert.equal((await edit.POST(post("[1]"))).status, 400);
		assert.equal((await edit.POST(post("not json"))).status, 400);
	});
});

describe("/api/cards/duplicates", () => {
	it("GET answers with the groups of one course, and a threshold is read from the query", async () => {
		const { studyStore } = await import("../src/store/study.ts");
		studyStore.upsertCards([
			{ ...CARDS[0]!, id: "dupe-a", fields: { Front: "Which nerve moves the diaphragm", Back: "Phrenic" }, origin: { kind: "manual" } },
			{ ...CARDS[0]!, id: "dupe-b", fields: { Front: "which nerve moves the diaphragm", Back: "Phrenic." }, origin: { kind: "manual" } },
		]);
		const res = await dupes.GET(new Request("http://test/api/cards/duplicates?course=anatomy&threshold=0.9"));
		assert.equal(res.status, 200);
		const out = (await res.json()) as CardDuplicates;
		assert.deepEqual([out.courseId, out.threshold, out.total], ["anatomy", 0.9, 1]);
		assert.deepEqual(out.groups[0]!.cards.map((c) => c.id).sort(), ["dupe-a", "dupe-b"]);
		assert.equal(out.groups[0]!.reason, "identical");
	});

	it("GET refuses an unknown course (404) and a bad threshold (400) with the reason", async () => {
		const none = await dupes.GET(new Request("http://test/api/cards/duplicates"));
		assert.equal(none.status, 404);
		assert.match(((await none.json()) as { error: string }).error, /Unknown course/);
		const bad = await dupes.GET(new Request("http://test/api/cards/duplicates?course=anatomy&threshold=0.1"));
		assert.equal(bad.status, 400);
		assert.match(((await bad.json()) as { error: string }).error, /threshold/);
	});
});

describe("/api/cards/page", () => {
	it("GET refuses a missing job or page (400) and an unknown job (404) with the reason", async () => {
		const get = (q: string) => pageView.GET(new Request(`http://test/api/cards/page${q}`));
		const noJob = await get("?page=1");
		assert.equal(noJob.status, 400);
		assert.match(((await noJob.json()) as { error: string }).error, /job id/);
		const noPage = await get("?job=x");
		assert.equal(noPage.status, 400);
		assert.match(((await noPage.json()) as { error: string }).error, /page number/);
		const unknown = await get("?job=nope&page=1");
		assert.equal(unknown.status, 404);
	});
});

describe("/api/cards/new", () => {
	const post = (body: unknown) => newCard.POST(new Request("http://test/api/cards/new", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }));

	it("POST makes the card (both ways: two) and the list finds it; a refused request is a 400 or 404 with the reason", async () => {
		const ok = await post({ course: "anatomy", front: "Which skull foramen carries the maxillary nerve?", back: "Foramen rotundum", reverse: true, subdeck: "Lungs" });
		assert.equal(ok.status, 200);
		const made = (await ok.json()) as CardCreated;
		assert.equal(made.ids.length, 2);
		assert.deepEqual([made.courseId, made.subdeck], ["anatomy", "Lungs"]);
		const found = (await (await list.GET(get(`?q=${encodeURIComponent("origin:manual foramen")}`))).json()) as CardList;
		assert.deepEqual(found.rows.map((r) => r.id).sort(), [...made.ids].sort());

		const empty = await post({ course: "anatomy", front: " ", back: "x" });
		assert.equal(empty.status, 400);
		assert.match(((await empty.json()) as { error: string }).error, /question is empty/);
		assert.equal((await post({ course: "nope", front: "q", back: "a" })).status, 404);
	});
});

describe("/api/cards/page/card", () => {
	const post = (body: unknown) => pageCard.POST(new Request("http://test/api/cards/page/card", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }));

	it("POST refuses a missing job, page or course (400) and an unknown job (404) with the reason", async () => {
		const noJob = await post({ page: 1, course: "anatomy", type: "basic", front: "Q?", back: "A" });
		assert.equal(noJob.status, 400);
		assert.match(((await noJob.json()) as { error: string }).error, /job id/);
		assert.equal((await post({ job: "x", course: "anatomy" })).status, 400);
		assert.equal((await post({ job: "x", page: 1 })).status, 400);
		assert.equal((await post({ job: "nope", page: 1, course: "anatomy", type: "basic", front: "Q?", back: "A" })).status, 404);
	});
});

describe("/api/cards/redraw", () => {
	const post = (route: { POST: (req: Request) => Promise<Response> }, body: unknown) =>
		route.POST(new Request("http://test/api/cards/redraw", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }));
	const errorOf = async (res: Response) => ((await res.json()) as { error: string }).error;

	it("POST refuses a missing job (400), an unknown job (404) and a body that is no object (400)", async () => {
		const noJob = await post(redraw, {});
		assert.equal(noJob.status, 400);
		assert.match(await errorOf(noJob), /job id/);
		assert.equal((await post(redraw, { job: "nope" })).status, 404);
		const odd = await redraw.POST(new Request("http://test/api/cards/redraw", { method: "POST", body: "[1]" }));
		assert.equal(odd.status, 400);
	});

	it("POST /undo puts old pictures back on picture cards and counts the cards that are gone; bad input is a 400", async () => {
		const { studyStore } = await import("../src/store/study.ts");
		studyStore.upsertCards([{ ...CARDS[0]!, id: "occ-1", kind: "occlusion", fields: { Header: "h", QuestionImage: '<img src="new_q.png">', AnswerImage: '<img src="new_a.png">', Answer: "a" }, origin: { kind: "manual" } }]);
		const ok = await post(redrawUndo, { cards: [{ id: "occ-1", QuestionImage: '<img src="old_q.png">', AnswerImage: '<img src="old_a.png">' }, { id: "nope", QuestionImage: "", AnswerImage: "" }] });
		assert.equal(ok.status, 200);
		assert.deepEqual(await ok.json(), { restored: 1, missing: 1 });
		const card = studyStore.readCards().find((c) => c.id === "occ-1")!;
		assert.equal(card.fields.QuestionImage, '<img src="old_q.png">');
		assert.ok(card.editedAt);
		assert.equal((await post(redrawUndo, { cards: [] })).status, 400);
	});
});

const postBulk = (body: unknown) => new Request("http://test/api/cards/bulk", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });

describe("/api/cards/bulk", () => {
	it("POST deletes cards and brings them back, answering with the counts", async () => {
		const gone = await bulk.POST(postBulk({ action: "delete", ids: ["c7", "nope"] }));
		assert.equal(gone.status, 200);
		assert.deepEqual(await gone.json(), { action: "delete", changed: 1, unchanged: 0, missing: 1 });
		const missing = await one.GET(get("/c7"), { params: Promise.resolve({ id: "c7" }) });
		assert.equal(missing.status, 404, "it is gone from the ledger");
		const back = await bulk.POST(postBulk({ action: "restore", ids: ["c7"] }));
		assert.deepEqual(await back.json(), { action: "restore", changed: 1, unchanged: 0, missing: 0 });
		const again = await one.GET(get("/c7"), { params: Promise.resolve({ id: "c7" }) });
		assert.equal(again.status, 200);
	});

	it("POST refuses what it cannot do with a status and the reason", async () => {
		const bad = await bulk.POST(postBulk({ action: "reset", ids: ["c1"] }));
		assert.equal(bad.status, 400);
		assert.match(((await bad.json()) as { error: string }).error, /Unknown action/);
		assert.equal((await bulk.POST(postBulk({ action: "move", ids: ["c1"], course: "nope" }))).status, 404);
	});
});
