/**
 * The Cards screen's server functions (src/server/cards.ts) against a throw-away store + media folder — never data/study.
 */

import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { after, describe, it } from "node:test";
import { StudyInputError } from "../src/core/study-engine.ts";
import { cardCounters, readCard, readSort, searchCards, type BrowseDeps } from "../src/server/cards.ts";
import { createStudyStore } from "../src/store/study.ts";
import { CARDS, COURSES, JOB_NAMES, NOW, REVIEWS } from "./helpers/card-fixtures.ts";

const root = fs.mkdtempSync(path.join(os.tmpdir(), "cards-server-"));
after(() => fs.rmSync(root, { recursive: true, force: true }));

function setup(): BrowseDeps {
	const dir = fs.mkdtempSync(path.join(root, "case-"));
	const store = createStudyStore({ courses: path.join(dir, "courses.jsonl"), cards: path.join(dir, "cards.jsonl"), reviews: path.join(dir, "reviews.jsonl") });
	const mediaDir = path.join(dir, "media");
	fs.mkdirSync(mediaDir);
	fs.writeFileSync(path.join(mediaDir, "q.png"), Buffer.from([0x89, 0x50, 0x4e, 0x47]));
	for (const c of COURSES) store.upsertCourse(c);
	store.upsertCards(CARDS);
	store.appendReviews(REVIEWS);
	return { store, mediaDir, jobNames: () => JOB_NAMES };
}

describe("cards server", () => {
	it("searches the ledgers: rows, sorted, with the PDF's name", () => {
		const deps = setup();
		const out = searchCards({ q: "pdf:cardio", sort: "created", dir: "asc" }, NOW, deps);
		assert.deepEqual(out.rows.map((r) => r.id).sort(), ["c2", "c3", "c7"]);
		assert.equal(out.rows[0]!.source.startsWith("Cardio Lecture 1.pdf"), true);
		assert.equal(out.total, 3);
		assert.equal(out.all, CARDS.length);
	});

	it("no line lists everything, newest first", () => {
		const out = searchCards({}, NOW, setup());
		assert.equal(out.rows.length, CARDS.length);
		assert.equal(out.rows[0]!.id, "c6");
	});

	it("a bad search line is a 400 with the reason", () => {
		assert.throws(
			() => searchCards({ q: "decks:Anatomy" }, NOW, setup()),
			(e: unknown) => e instanceof StudyInputError && e.status === 400 && /Unknown search/.test(e.message),
		);
	});

	it("reads the sort from the request, anything unknown is newest first", () => {
		assert.deepEqual(readSort("due", "desc"), { sort: "due", dir: "desc" });
		assert.deepEqual(readSort("due", null), { sort: "due", dir: "asc" });
		assert.deepEqual(readSort(null, null), { sort: "created", dir: "desc" });
		assert.deepEqual(readSort("nope", "sideways"), { sort: "created", dir: "desc" });
	});

	it("counts for the left pane", () => {
		const out = cardCounters(NOW, setup());
		assert.equal(out.total, CARDS.length);
		assert.equal(out.courses.length, 2);
		assert.equal(out.origin.pdf, 3);
	});

	it("reads one card whole, with its media inlined; an unknown card is a 404", () => {
		const deps = setup();
		const d = readCard("c7", NOW, deps);
		assert.equal(d.kind, "occlusion");
		assert.match(d.front, /data:image\/png;base64,iVBORw==/, "q.png is read from the media folder");
		assert.match(d.back, /src="data:,"/, "a picture that is missing shows as nothing, not as a broken link");
		assert.throws(
			() => readCard("nope", NOW, deps),
			(e: unknown) => e instanceof StudyInputError && e.status === 404,
		);
	});
});
