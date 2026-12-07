/**
 * Deleted cards in the Cards search (Learnbox 2.0, 2026-12): `is:deleted` and `deletion:<id>` are the only ways a card that waits in Deleted
 * shows in Cards (like `is:archived` for the archive); `deletedCardsQuery` builds the search of one Deleted group; a deleted card can be
 * looked at (`readCard`) but not changed; and nothing else that reads the live cards (list, counters, study queue) notices them.
 */
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { after, describe, it } from "node:test";
import { buildFacts } from "../src/core/card-browse.ts";
import { deletedCardsQuery, matchesQuery, parseCardQuery, phraseTerm, queryAsksForDeleted } from "../src/core/card-query.ts";
import { clockAt } from "../src/core/study-queue.ts";
import { bulkCards, cardCounters, editCard, readCard, searchCards, type BrowseDeps } from "../src/server/cards.ts";
import { studyNext } from "../src/server/study.ts";
import { createDeletionLog } from "../src/store/deletions.ts";
import { createStudyStore } from "../src/store/study.ts";
import { CARDS, COURSES, JOB_NAMES, NOW, REVIEWS } from "./helpers/card-fixtures.ts";

const root = fs.mkdtempSync(path.join(os.tmpdir(), "deleted-search-"));
after(() => fs.rmSync(root, { recursive: true, force: true }));

const ok = (line: string) => {
	const q = parseCardQuery(line);
	assert.ok(q.ok, q.ok ? "" : q.error);
	return q;
};

/** The collection with c1 and c2 (anatomy), then c5 (physio) deleted in two actions. Returns the deps, a copy without the log, and the ids. */
function setup() {
	const dir = fs.mkdtempSync(path.join(root, "case-"));
	const store = createStudyStore({ courses: path.join(dir, "courses.jsonl"), cards: path.join(dir, "cards.jsonl"), reviews: path.join(dir, "reviews.jsonl") });
	for (const c of COURSES) store.upsertCourse(c);
	store.upsertCards(CARDS.map((c) => (c.id === "c1" ? { ...c, archivedAt: "2026-11-10T10:00:00.000Z" } : c)));
	store.appendReviews(REVIEWS);
	const deletions = createDeletionLog(path.join(dir, "deletions.jsonl"));
	const deps: BrowseDeps = { store, mediaDir: path.join(dir, "media"), jobNames: () => JOB_NAMES, deletions };
	const bare: BrowseDeps = { ...deps, deletions: undefined };
	const first = deletions.logDeleted({ cause: "cards-screen", cards: [{ id: "c1", courseId: "anatomy" }, { id: "c2", courseId: "anatomy" }] })!;
	const second = deletions.logDeleted({ cause: "duplicates", cards: [{ id: "c5", courseId: "physio" }] })!;
	for (const id of ["c1", "c2", "c5"]) store.removeCard(id);
	return { deps, bare, store, deletions, first: first.id, second: second.id };
}
const ids = (deps: BrowseDeps, q: string) => searchCards({ q }, NOW, deps).rows.map((r) => r.id).sort();

describe("is:deleted and deletion:<id> in the grammar", () => {
	const facts = buildFacts({
		courses: COURSES,
		cards: CARDS.map((c) => (c.id === "c1" ? { ...c, archivedAt: "2026-11-10T10:00:00.000Z" } : c)),
		reviews: REVIEWS,
		jobNames: JOB_NAMES,
		now: NOW,
		deletedBy: new Map([["c1", "del_a"], ["c2", "del_a"], ["c5", "del_b"]]),
	});
	const clock = clockAt(NOW);
	const find = (line: string) => facts.filter((f) => matchesQuery(ok(line), f, clock)).map((f) => f.card.id).sort();

	it("only a clause that asks matches a deleted card", () => {
		assert.deepEqual(find("is:deleted"), ["c1", "c2", "c5"]);
		assert.ok(!find("").some((id) => ["c1", "c2", "c5"].includes(id)), "an empty search leaves them out");
		assert.ok(!find("heart").includes("c2") && !find("deck:Anatomy").includes("c2"));
		assert.ok(!find("-is:deleted").includes("c2"));
		assert.ok(find("is:deleted OR renin").includes("c2") && find("is:deleted OR renin").includes("c6") && !find("is:deleted OR renin").includes("c3"), "the other side of OR is the live cards");
		assert.deepEqual(find("is:deleted deck:Physiology OR deck:Anatomy").filter((id) => id === "c2" || id === "c5"), ["c5"], "a deleted card only through the clause that asks");
	});

	it("a deleted card that was archived before is deleted only", () => {
		assert.ok(find("is:deleted").includes("c1"));
		assert.ok(!find("is:archived").includes("c1"));
	});

	it("deletion:<id> matches the cards of one deletion, asks for the deleted scope itself, an unknown id matches nothing", () => {
		assert.deepEqual(find("deletion:del_a"), ["c1", "c2"]);
		assert.deepEqual(find("deletion:del_b"), ["c5"]);
		assert.deepEqual(find("deletion:del_a deck:Anatomy::Heart"), ["c1", "c2"]);
		assert.deepEqual(find("deletion:nope"), []);
		assert.ok(!find("-deletion:del_a").includes("c2"), "negated does not ask");
		assert.deepEqual(find("deletion:del_a OR deletion:del_b"), ["c1", "c2", "c5"]);
		assert.equal(ok('deletion:"del_x"').clauses.length, 1);
		const q = parseCardQuery("deletion:");
		assert.equal(q.ok, false);
	});

	it("queryAsksForDeleted", () => {
		assert.equal(queryAsksForDeleted(ok("is:deleted")), true);
		assert.equal(queryAsksForDeleted(ok("heart OR deletion:del_a")), true);
		assert.equal(queryAsksForDeleted(ok("-is:deleted")), false);
		assert.equal(queryAsksForDeleted(ok("-deletion:x")), false);
		assert.equal(queryAsksForDeleted(ok("is:archived")), false);
	});
});

describe("deletedCardsQuery", () => {
	it("deletion id plus the course's deck term; no deck term without a course", () => {
		assert.equal(deletedCardsQuery("del_k1_ab12", "Anatomy"), "deletion:del_k1_ab12 deck:Anatomy");
		assert.equal(deletedCardsQuery("del_k1_ab12", "Human Anatomy"), 'deletion:del_k1_ab12 deck:"Human Anatomy"');
		assert.equal(deletedCardsQuery("del_k1_ab12", null), "deletion:del_k1_ab12");
	});

	it("with the Archive's text it adds the same phrase the archived Open in Cards uses", () => {
		assert.equal(deletedCardsQuery("del_k1", "Anatomy", " pumps "), `deletion:del_k1 deck:Anatomy ${phraseTerm("pumps")}`);
		assert.equal(deletedCardsQuery("del_k1", null, "deck:x"), 'deletion:del_k1 "deck:x"');
		assert.equal(deletedCardsQuery("del_k1", "Anatomy", "  "), "deletion:del_k1 deck:Anatomy");
	});
});

describe("server: search, read, refuse", () => {
	it("searchCards finds the deleted cards only when asked, by the whole of Deleted or by one deletion", () => {
		const { deps, first, second } = setup();
		assert.deepEqual(ids(deps, "is:deleted"), ["c1", "c2", "c5"]);
		assert.deepEqual(ids(deps, `deletion:${first}`), ["c1", "c2"]);
		assert.deepEqual(ids(deps, `deletion:${second} deck:Physiology`), ["c5"]);
		assert.deepEqual(ids(deps, `deletion:${first} deck:Physiology`), []);
		assert.deepEqual(ids(deps, "deletion:del_nope"), []);
		assert.ok(!ids(deps, "").some((id) => ["c1", "c2", "c5"].includes(id)));
		assert.ok(!ids(deps, "heart").includes("c2"));
		assert.deepEqual(ids(deps, "is:deleted OR renin"), ["c1", "c2", "c5", "c6"]);
		const rows = searchCards({ q: "is:deleted" }, NOW, deps).rows;
		assert.ok(rows.every((r) => r.deleted === true));
		assert.equal(searchCards({ q: "" }, NOW, deps).rows.some((r) => r.deleted), false);
	});

	it("a card taken off the list (restored or deleted for good) is not found any more", () => {
		const { deps, deletions, first } = setup();
		deletions.logPurged({ cards: ["c1"] });
		assert.deepEqual(ids(deps, `deletion:${first}`), ["c2"]);
		deletions.logRestored({ cards: ["c2"] });
		assert.deepEqual(ids(deps, "is:deleted"), ["c5"]);
		assert.throws(() => readCard("c1", NOW, deps), /Unknown card/);
	});

	it("without a deletion log nothing is deleted for the search", () => {
		const { bare } = setup();
		assert.deepEqual(ids(bare, "is:deleted"), []);
	});

	it("readCard returns a deleted card marked deleted; a live one is not", () => {
		const { deps } = setup();
		const d = readCard("c2", NOW, deps);
		assert.equal(d.deleted, true);
		assert.match(d.front, /aorta|\[/);
		assert.equal(readCard("c3", NOW, deps).deleted, undefined);
		assert.equal(readCard("c3", NOW, deps).siblings, 0, "a live card's siblings do not count the deleted c2");
	});

	it("editCard refuses a deleted card (404, a clear message) and changes nothing", () => {
		const { deps, store } = setup();
		const before = JSON.stringify(store.readCards());
		assert.throws(() => editCard({ id: "c2", tags: ["x"] }, NOW, deps), (e: Error & { status?: number }) => e.status === 404 && /in Deleted\. Restore it to change it/.test(e.message));
		assert.throws(() => editCard({ id: "nope", tags: ["x"] }, NOW, deps), /Unknown card/);
		assert.equal(JSON.stringify(store.readCards()), before);
		assert.equal(store.readRemovedCards(["c2"]).length, 1);
	});

	it("bulkCards refuses a request that holds a deleted card, for every action but restore, and changes nothing", () => {
		const { deps, store } = setup();
		const before = JSON.stringify(store.readCards());
		for (const body of [
			{ action: "suspend", ids: ["c3", "c2"] },
			{ action: "archive", ids: ["c2"] },
			{ action: "tags-add", ids: ["c2", "c4"], tags: ["x"] },
			{ action: "delete", ids: ["c2"], cause: "cards-screen" },
			{ action: "importance", ids: ["c5"], importance: "core" },
		]) {
			assert.throws(() => bulkCards(body, NOW, deps), (e: Error & { status?: number }) => e.status === 400 && /in Deleted\. Restore them to change them/.test(e.message), body.action);
		}
		assert.equal(JSON.stringify(store.readCards()), before);
		assert.equal(deps.deletions!.readEntries().length, 2, "nothing was logged either");
		// an id nobody has is still just "missing"
		assert.equal(bulkCards({ action: "suspend", ids: ["c3", "ghost"] }, NOW, deps).missing, 1);
	});
});

describe("nothing else notices the cards in Deleted", () => {
	it("the plain list, the counters and the study queue are the same with and without the log", () => {
		const { deps, bare } = setup();
		const list = (d: BrowseDeps) => JSON.stringify(searchCards({ q: "" }, NOW, d));
		assert.equal(list(deps), list(bare));
		assert.equal(JSON.stringify(cardCounters(NOW, deps)), JSON.stringify(cardCounters(NOW, bare)));
		for (const course of ["anatomy", "physio"]) assert.equal(JSON.stringify(studyNext(course, 0, NOW, deps)), JSON.stringify(studyNext(course, 0, NOW, bare)));
		// and they are still not in the list, nor counted, nor studied
		assert.ok(!ids(deps, "").includes("c2"));
		assert.ok(!JSON.stringify(studyNext("anatomy", 0, NOW, deps)).includes('"c2"'));
		assert.equal(cardCounters(NOW, deps).total, CARDS.length - 3);
	});
});
