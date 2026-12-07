/**
 * The archive in the Cards search and the Archive screen's search (Learnbox 2.0, 2026-12): `is:archived` is the only way an archived card
 * shows in the Cards search; "Open in Cards" builds a search (core/card-query.ts `archiveCardsQuery`) that finds exactly the cards the
 * Archive screen counted for a subdeck — with the Archive's search text as one phrase, read the same way on both screens.
 */
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { after, describe, it } from "node:test";
import { buildFacts } from "../src/core/card-browse.ts";
import { archiveCardsQuery, matchesQuery, parseCardQuery, phraseTerm, queryAsksForArchive } from "../src/core/card-query.ts";
import { clockAt } from "../src/core/study-queue.ts";
import { archivedCards } from "../src/server/archive.ts";
import { bulkCards, cardCounters, readCard, searchCards, type BrowseDeps } from "../src/server/cards.ts";
import { createStudyStore } from "../src/store/study.ts";
import { CARDS, COURSES, JOB_NAMES, NOW, REVIEWS } from "./helpers/card-fixtures.ts";

const root = fs.mkdtempSync(path.join(os.tmpdir(), "archive-search-"));
after(() => fs.rmSync(root, { recursive: true, force: true }));

function setup(): BrowseDeps {
	const dir = fs.mkdtempSync(path.join(root, "case-"));
	const store = createStudyStore({ courses: path.join(dir, "courses.jsonl"), cards: path.join(dir, "cards.jsonl"), reviews: path.join(dir, "reviews.jsonl") });
	for (const c of COURSES) store.upsertCourse(c);
	store.upsertCards(CARDS);
	store.appendReviews(REVIEWS);
	return { store, mediaDir: path.join(dir, "media"), jobNames: () => JOB_NAMES };
}

const ok = (line: string) => {
	const q = parseCardQuery(line);
	assert.ok(q.ok, q.ok ? "" : q.error);
	return q;
};
const ids = (deps: BrowseDeps, q: string) => searchCards({ q }, NOW, deps).rows.map((r) => r.id).sort();

describe("is:archived in the card search", () => {
	const archived = CARDS.map((c) => (c.id === "c1" || c.id === "c5" ? { ...c, archivedAt: "2026-11-10T10:00:00.000Z" } : c));
	const facts = buildFacts({ courses: COURSES, cards: archived, reviews: REVIEWS, jobNames: JOB_NAMES, now: NOW });
	const clock = clockAt(NOW);
	const find = (line: string) => facts.filter((f) => matchesQuery(ok(line), f, clock)).map((f) => f.card.id).sort();

	it("parses, and only a clause that asks for it matches an archived card", () => {
		assert.deepEqual(find("is:archived"), ["c1", "c5"]);
		assert.deepEqual(find("is:archived deck:Anatomy"), ["c1"]);
		assert.ok(!find("").includes("c1"), "an empty search leaves the archive out");
		assert.ok(!find("heart").includes("c1"), "so does plain text");
		assert.ok(!find("-is:archived").includes("c1"), "and NOT archived");
		assert.ok(find("is:archived OR deck:Anatomy").includes("c1"));
		assert.ok(find("is:archived OR deck:Anatomy").includes("c2"), "the other side of OR is the live cards");
		assert.deepEqual(find("is:archived deck:Physiology OR deck:Anatomy").filter((id) => id === "c1" || id === "c5"), ["c5"], "an archived card only through the clause that asks");
	});

	it("queryAsksForArchive says whether any clause asks for the archive (not when negated)", () => {
		assert.equal(queryAsksForArchive(ok("is:archived")), true);
		assert.equal(queryAsksForArchive(ok("heart OR is:archived")), true);
		assert.equal(queryAsksForArchive(ok("-is:archived")), false);
		assert.equal(queryAsksForArchive(ok("heart")), false);
	});

	it("an unknown is: value still names archived among the choices", () => {
		const q = parseCardQuery("is:gone");
		assert.equal(q.ok, false);
		assert.match(q.ok ? "" : q.error, /archived/);
	});
});

describe("phraseTerm and archiveCardsQuery", () => {
	it("phraseTerm makes any text one phrase: never an operator, OR or core; quotes and backslashes escaped", () => {
		for (const text of ["deck:x", "OR", "core", 'say "hi"', "a\\b", "-minus"]) {
			const q = ok(phraseTerm(text));
			assert.deepEqual(q.clauses, [[{ term: { kind: "text", text }, negate: false }]], text);
		}
	});

	it("a subdeck's search, the no-subdeck search, and the search with the Archive's text", () => {
		assert.equal(archiveCardsQuery("Anatomy", "Heart"), "is:archived deck:Anatomy::Heart");
		assert.equal(archiveCardsQuery("Human Anatomy", "Upper limb"), 'is:archived deck:"Human Anatomy::Upper limb"');
		assert.equal(archiveCardsQuery("Anatomy", ""), "is:archived deck:Anatomy -deck:Anatomy::*");
		assert.equal(archiveCardsQuery("Anatomy", "Heart", "  pumps blood "), 'is:archived deck:Anatomy::Heart "pumps blood"');
		for (const line of [archiveCardsQuery("Anatomy", ""), archiveCardsQuery("Human Anatomy", "Upper limb", 'x"y')]) ok(line);
	});
});

describe("the archive on the server", () => {
	it("searchCards reads the archived cards only for is:archived; counters, facets and the plain list leave them out", () => {
		const deps = setup();
		bulkCards({ action: "archive", ids: ["c1", "c2", "c5"] }, NOW, deps);
		assert.deepEqual(ids(deps, "is:archived"), ["c1", "c2", "c5"]);
		assert.ok(!ids(deps, "").includes("c1"));
		assert.equal(cardCounters(NOW, deps).total, CARDS.length - 3);
		assert.equal(readCard("c1", NOW, deps).id, "c1", "the editor still opens an archived card (a row of is:archived)");
	});

	it("is:archived also finds the archived cards of a course in the archive", () => {
		const deps = setup();
		bulkCards({ action: "archive", ids: ["c5"] }, NOW, deps);
		const physio = deps.store.readCourses().find((c) => c.id === "physio")!;
		deps.store.upsertCourse({ ...physio, archivedAt: "2026-12-01T10:00:00.000Z" });
		assert.deepEqual(ids(deps, "is:archived"), ["c5"]);
		assert.ok(!ids(deps, "").includes("c6"), "the live cards of the archived course stay out");
	});

	it("archivedCards?match= gives exactly the cards Open in Cards then shows", () => {
		const deps = setup();
		bulkCards({ action: "archive", ids: ["c1", "c2", "c3", "c4"] }, NOW, deps);
		const all = archivedCards(NOW, deps);
		assert.equal(all.matches, undefined, "no text, no matches");
		for (const text of ["pumps", "HEART", "left atrium", "zzz"]) {
			const matched = [...(archivedCards(NOW, deps, text).matches ?? [])].sort();
			const heart = all.cards.filter((c) => c.subdeck === "Heart").map((c) => c.id);
			const viaCards = ids(deps, archiveCardsQuery("Anatomy", "Heart", text));
			assert.deepEqual(matched.filter((id) => heart.includes(id)), viaCards, text);
		}
		assert.deepEqual(archivedCards(NOW, deps, "pumps").matches, ["c1"]);
		assert.deepEqual(archivedCards(NOW, deps, "   ").matches, undefined, "blank text is no search");
	});
});
