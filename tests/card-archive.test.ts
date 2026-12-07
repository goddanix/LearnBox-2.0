/**
 * The archive for cards (Learnbox 2.0, 2026-11): the pure rule (core/card-archive.ts), what an archived card is left out of (the queue, the
 * subdeck counts, the weak spots, the phone's deck and catalog, the Cards list and its counters and duplicates, the .apkg export), the bulk
 * actions `archive` / `unarchive` and the review screen's own archive call, and the Archive screen's list. On a real ledger in a temp dir.
 * Never data/study.
 */
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { after, describe, it } from "node:test";
import { bulkEdit } from "../src/core/card-change.ts";
import { cardArchived, cardRestored, isArchived } from "../src/core/card-archive.ts";
import type { StudyCard } from "../src/core/contracts/study.ts";
import { buildPhoneCatalog, buildPhoneDeck } from "../src/core/phone-deck.ts";
import { acceptPhoneReviews } from "../src/core/phone-sync.ts";
import { createMemoryStudyStore } from "../src/core/memory-study-store.ts";
import { studyCardArchive, studyNext, StudyInputError } from "../src/core/study-engine.ts";
import { weakSpots } from "../src/core/study-link.ts";
import { buildQueue, clockAt, groupReviews } from "../src/core/study-queue.ts";
import { courseSubdecks } from "../src/core/subdecks.ts";
import { archivedCards } from "../src/server/archive.ts";
import { exportApkg } from "../src/server/apkg-export.ts";
import { bulkCards, cardCounters, findDuplicates, readCard, searchCards, type BrowseDeps } from "../src/server/cards.ts";
import { createStudyStore } from "../src/store/study.ts";
import { CARDS, COURSES, JOB_NAMES, NOW, REVIEWS, card, course, review } from "./helpers/card-fixtures.ts";

const root = fs.mkdtempSync(path.join(os.tmpdir(), "card-archive-"));
after(() => fs.rmSync(root, { recursive: true, force: true }));

function setup(): BrowseDeps {
	const dir = fs.mkdtempSync(path.join(root, "case-"));
	const store = createStudyStore({ courses: path.join(dir, "courses.jsonl"), cards: path.join(dir, "cards.jsonl"), reviews: path.join(dir, "reviews.jsonl") });
	const mediaDir = path.join(dir, "media");
	fs.mkdirSync(mediaDir);
	for (const c of COURSES) store.upsertCourse(c);
	store.upsertCards(CARDS);
	store.appendReviews(REVIEWS);
	return { store, mediaDir, jobNames: () => JOB_NAMES };
}
const ids = (rows: ReadonlyArray<{ id: string }>) => rows.map((r) => r.id).sort();
const stored = (deps: BrowseDeps, id: string) => deps.store.readCards().find((c) => c.id === id);
const LATER = new Date(NOW.getTime() + 3_600_000);

describe("the rule: one card in the archive and out again", () => {
	const c = card("x", { tags: ["Exam"], topic: "Heart", suspended: true, buriedUntil: "2026-11-13", tier: 2 });

	it("stamps archivedAt and editedAt; archiving twice keeps the first stamp", () => {
		assert.equal(isArchived(c), false);
		const once = cardArchived(c, NOW);
		assert.equal(isArchived(once), true);
		assert.equal(once.archivedAt, NOW.toISOString());
		assert.equal(once.editedAt, NOW.toISOString());
		const twice = cardArchived(once, LATER);
		assert.equal(twice.archivedAt, NOW.toISOString(), "the first stamp stays");
		assert.equal(twice.editedAt, LATER.toISOString());
	});

	it("brings the card back as it was: everything but archivedAt stays (also paused and buried)", () => {
		const back = cardRestored(cardArchived(c, NOW), LATER);
		assert.equal(isArchived(back), false);
		assert.equal("archivedAt" in back, false);
		assert.deepEqual({ ...back, editedAt: undefined }, { ...c, editedAt: undefined });
		assert.equal(back.editedAt, LATER.toISOString());
	});

	it("is a bulk change: archive / unarchive, null when the card is already so", () => {
		const archived = bulkEdit(c, { action: "archive" }, NOW)!;
		assert.equal(isArchived(archived), true);
		assert.equal(bulkEdit(archived, { action: "archive" }, LATER), null);
		assert.equal(isArchived(bulkEdit(archived, { action: "unarchive", reset: false }, LATER)!), false);
		assert.equal(bulkEdit(c, { action: "unarchive", reset: false }, NOW), null);
	});
});

describe("what an archived card is left out of", () => {
	const anatomy = course("anatomy", "Anatomy");
	const live = card("live", { topic: "Heart", createdAt: new Date(NOW.getTime() - 86_400_000).toISOString() });
	const away = card("away", { topic: "Heart", createdAt: new Date(NOW.getTime() - 86_400_000).toISOString(), archivedAt: NOW.toISOString() });
	const clock = clockAt(NOW);

	it("the study queue: not new, not due, not counted", () => {
		const queue = buildQueue(anatomy, [live, away], groupReviews([], []), clock);
		assert.equal(queue.counts.new, 1);
		assert.equal(queue.counts.learning + queue.counts.review, 0);
		const allowed = buildQueue(anatomy, [live], groupReviews([], []), clock);
		assert.deepEqual(queue.counts, allowed.counts);
	});

	it("the subdeck counts", () => {
		const rows = courseSubdecks(anatomy, [live, away], groupReviews([], []));
		assert.deepEqual(rows.map((r) => [r.name, r.total]), [["Heart", 1]]);
	});

	it("the weak spots (the cards it fails most)", () => {
		const DAY = 24 * 60;
		// learned a hundred days ago, a lapse a day later (the pattern of card c1 of the fixtures)
		const lapsed = (id: string) => [review(id, 100 * DAY, 3), review(id, 100 * DAY - 15, 3), review(id, 99 * DAY, 1), review(id, 99 * DAY - 15, 3)];
		const lapses = [...lapsed("live"), ...lapsed("away")];
		const spots = weakSpots(anatomy, [live, away], groupReviews(lapses, []), clock.today, { minLapses: 1 });
		assert.deepEqual(spots.map((s) => s.id), ["live"]);
	});

	it("the phone's deck and catalog; an answer the phone still gives for it is not lost (its id stays in the live set)", () => {
		const store = createMemoryStudyStore();
		store.upsertCourse(anatomy);
		store.upsertCards([live, away]);
		const deck = buildPhoneDeck(store, () => null, 0, NOW);
		assert.deepEqual(deck.cards.map((c) => c.id), ["live"]);
		assert.equal(buildPhoneCatalog(store, () => null)[0]!.cards, 1);
	});

	it("the open-card check of the review screen: a link to an archived card shows the queue's next card instead", () => {
		const store = createMemoryStudyStore();
		store.upsertCourse(anatomy);
		store.upsertCards([live, away]);
		const shown = studyNext("anatomy", 0, NOW, { store, resolve: () => null }, "away");
		assert.equal(shown.card?.id, "live");
	});
});

describe("the Cards screen and the export do not see archived cards", () => {
	it("list, counters, one card, duplicates", () => {
		const deps = setup();
		const before = searchCards({}, NOW, deps).rows.length;
		const countersBefore = cardCounters(NOW, deps);
		bulkCards({ action: "archive", ids: ["c1", "c2"] }, NOW, deps);
		const list = searchCards({}, NOW, deps);
		assert.equal(list.rows.length, before - 2);
		assert.ok(!ids(list.rows).includes("c1") && !ids(list.rows).includes("c2"));
		assert.equal(cardCounters(NOW, deps).courses.find((c) => c.id === "anatomy")!.total, countersBefore.courses.find((c) => c.id === "anatomy")!.total - 2);
		// one card by id still opens (2026-12: a row of the Cards search `is:archived` opens the editor)
		assert.equal(readCard("c1", NOW, deps).id, "c1");
		const groups = findDuplicates({ course: "anatomy" }, NOW, deps).groups.flatMap((g) => g.cards.map((c) => c.id));
		assert.ok(!groups.includes("c2") && !groups.includes("c3"), "the two gaps of one note are no duplicates of each other while archived");
	});

	it("the .apkg export", () => {
		const deps = setup();
		const all = exportApkg({ courseIds: ["anatomy"], progress: false }, NOW, deps).summary.cards;
		bulkCards({ action: "archive", ids: ["c1"] }, NOW, deps);
		assert.equal(exportApkg({ courseIds: ["anatomy"], progress: false }, NOW, deps).summary.cards, all - 1);
		bulkCards({ action: "unarchive", ids: ["c1"] }, NOW, deps);
		assert.equal(exportApkg({ courseIds: ["anatomy"], progress: false }, NOW, deps).summary.cards, all);
	});
});

describe("the bulk actions archive and unarchive", () => {
	it("archive puts the cards away in one write, keeps their reviews, and says what changed", () => {
		const deps = setup();
		const reviewsBefore = deps.store.readReviews().length;
		const out = bulkCards({ action: "archive", ids: ["c1", "c4", "nope"] }, NOW, deps);
		assert.deepEqual(out, { action: "archive", changed: 2, unchanged: 0, missing: 1 });
		assert.equal(stored(deps, "c1")!.archivedAt, NOW.toISOString());
		assert.equal(stored(deps, "c4")!.suspended, true, "paused stays paused");
		assert.equal(deps.store.readReviews().length, reviewsBefore, "the history stays");
		assert.deepEqual(bulkCards({ action: "archive", ids: ["c1"] }, LATER, deps), { action: "archive", changed: 0, unchanged: 1, missing: 0 });
		assert.equal(stored(deps, "c1")!.archivedAt, NOW.toISOString(), "an archived card is not stamped again");
	});

	it("unarchive brings them back and the Cards list shows them again", () => {
		const deps = setup();
		bulkCards({ action: "archive", ids: ["c1", "c2"] }, NOW, deps);
		assert.deepEqual(bulkCards({ action: "unarchive", ids: ["c1", "c2", "c3"] }, LATER, deps), { action: "unarchive", changed: 2, unchanged: 1, missing: 0 });
		assert.equal(isArchived(stored(deps, "c1")!), false);
		assert.ok(ids(searchCards({}, NOW, deps).rows).includes("c1"));
	});
});

describe("the phone and an archived card", () => {
	it("an answer the phone gave before its next update still lands: the card is archived, not gone", () => {
		const deps = setup();
		bulkCards({ action: "archive", ids: ["c1"] }, NOW, deps);
		const before = deps.store.readReviews().length;
		const at = new Date(NOW.getTime() - 60_000).toISOString();
		const result = acceptPhoneReviews(deps.store, [{ cardId: "c1", at, grade: 3 }])!;
		assert.deepEqual([result.added, result.unknownCards], [1, 0]);
		assert.equal(deps.store.readReviews().length, before + 1, "and the history is whole when the card comes back");
	});

	it("the next deck the phone downloads has no archived card; after a restore it has it again", () => {
		const deps = setup();
		bulkCards({ action: "archive", ids: ["c1"] }, NOW, deps);
		assert.ok(!buildPhoneDeck(deps.store, () => null, 0, NOW).cards.some((c) => c.id === "c1"));
		bulkCards({ action: "unarchive", ids: ["c1"] }, LATER, deps);
		assert.ok(buildPhoneDeck(deps.store, () => null, 0, NOW).cards.some((c) => c.id === "c1"));
	});
});

describe("the review screen's archive call", () => {
	function engineSetup() {
		const store = createMemoryStudyStore();
		store.upsertCourse(course("anatomy", "Anatomy"));
		store.upsertCards([card("a", { createdAt: "2026-11-01T10:00:00.000Z" }), card("b", { createdAt: "2026-11-02T10:00:00.000Z" })]);
		return { store, resolve: () => null };
	}

	it("archives the card on screen: it leaves the queue (the next card is shown) and the counts drop", () => {
		const deps = engineSetup();
		const first = studyNext("anatomy", 0, NOW, deps);
		const next = studyCardArchive({ courseId: "anatomy", cardId: first.card!.id, archived: true }, NOW, deps);
		assert.notEqual(next.card?.id, first.card!.id);
		assert.equal(next.counts.new, 1);
		assert.equal(isArchived(deps.store.readCards().find((c) => c.id === first.card!.id)!), true);
	});

	it("takes it back (Z): the card is shown again, with its place in the queue", () => {
		const deps = engineSetup();
		const first = studyNext("anatomy", 0, NOW, deps);
		studyCardArchive({ courseId: "anatomy", cardId: first.card!.id, archived: true }, NOW, deps);
		const back = studyCardArchive({ courseId: "anatomy", cardId: first.card!.id, archived: false }, LATER, deps);
		assert.equal(back.card?.id, first.card!.id);
		assert.equal(back.counts.new, 2);
	});

	it("an unknown card, or one of another course, is a 404", () => {
		const deps = engineSetup();
		assert.throws(() => studyCardArchive({ courseId: "anatomy", cardId: "nope", archived: true }, NOW, deps), (e) => e instanceof StudyInputError && e.status === 404);
		assert.throws(() => studyCardArchive({ courseId: "physio", cardId: "a", archived: true }, NOW, deps), (e) => e instanceof StudyInputError && e.status === 404);
	});
});

describe("the Archive screen's list of cards", () => {
	it("lists the archived cards newest first, with the course's name, the subdeck and the one-line question", () => {
		const deps = setup();
		bulkCards({ action: "archive", ids: ["c1"] }, NOW, deps);
		bulkCards({ action: "archive", ids: ["c5", "c6"] }, LATER, deps);
		const { cards } = archivedCards(NOW, deps);
		assert.deepEqual(cards.map((c) => c.id), ["c5", "c6", "c1"], "the ones put away last come first; the same minute by id");
		const c1 = cards.find((c) => c.id === "c1")!;
		assert.deepEqual({ course: c1.course, subdeck: c1.subdeck, question: c1.question, archivedAt: c1.archivedAt }, { course: "Anatomy", subdeck: "Heart", question: "What pumps blood?", archivedAt: NOW.toISOString() });
		assert.equal(cards.find((c) => c.id === "c5")!.subdeck, "");
	});

	it("is empty when nothing is archived, and a restored card is gone from it", () => {
		const deps = setup();
		assert.deepEqual(archivedCards(NOW, deps).cards, []);
		bulkCards({ action: "archive", ids: ["c1"] }, NOW, deps);
		bulkCards({ action: "unarchive", ids: ["c1"] }, NOW, deps);
		assert.deepEqual(archivedCards(NOW, deps).cards, []);
	});
});
