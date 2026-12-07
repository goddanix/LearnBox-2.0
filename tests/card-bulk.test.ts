/**
 * The Cards screen's bulk actions: the pure rule for one card (core/card-change.ts bulkEdit), the server function that applies it to many
 * (src/server/cards.ts bulkCards) on a real ledger in a temp dir, bringing a deleted card back (the store's restoreCards, both adapters),
 * and what a delete or a move means for the phone. Never data/study.
 */
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { after, describe, it } from "node:test";
import { BULK_ACTIONS, BULK_MAX, bulkEdit, isBulkAction } from "../src/core/card-change.ts";
import { createMemoryStudyStore } from "../src/core/memory-study-store.ts";
import { buildPhoneDeck } from "../src/core/phone-deck.ts";
import { acceptPhoneOps } from "../src/core/phone-ops.ts";
import { acceptPhoneReviews } from "../src/core/phone-sync.ts";
import type { StudyCard } from "../src/core/contracts/study.ts";
import { StudyInputError } from "../src/core/study-engine.ts";
import { bulkCards, readCard, type BrowseDeps } from "../src/server/cards.ts";
import { createStudyStore } from "../src/store/study.ts";
import { CARDS, COURSES, JOB_NAMES, NOW, REVIEWS, card } from "./helpers/card-fixtures.ts";

const root = fs.mkdtempSync(path.join(os.tmpdir(), "card-bulk-"));
after(() => fs.rmSync(root, { recursive: true, force: true }));

function setup(): BrowseDeps & { cardsFile: string } {
	const dir = fs.mkdtempSync(path.join(root, "case-"));
	const cardsFile = path.join(dir, "cards.jsonl");
	const store = createStudyStore({ courses: path.join(dir, "courses.jsonl"), cards: cardsFile, reviews: path.join(dir, "reviews.jsonl") });
	const mediaDir = path.join(dir, "media");
	fs.mkdirSync(mediaDir);
	for (const c of COURSES) store.upsertCourse(c);
	store.upsertCards(CARDS);
	store.appendReviews(REVIEWS);
	return { store, mediaDir, jobNames: () => JOB_NAMES, cardsFile };
}
const lines = (file: string) => fs.readFileSync(file, "utf-8").split("\n").filter((l) => l.trim() !== "").length;
const stored = (deps: BrowseDeps, id: string) => deps.store.readCards().find((c) => c.id === id);
const refused = (status: 400 | 404, text?: RegExp) => (e: unknown) => e instanceof StudyInputError && e.status === status && (text === undefined || text.test(e.message));
const ids = (deps: BrowseDeps) => deps.store.readCards().map((c) => c.id);

describe("one card, one bulk change", () => {
	const c = card("x", { tags: ["Exam", "Heart"], tier: 2, topic: "Heart" });

	it("knows its actions", () => {
		assert.equal(BULK_ACTIONS.length, 15);
		assert.ok(isBulkAction("tags-add") && isBulkAction("restore") && isBulkAction("exams-add") && isBulkAction("exams-remove") && isBulkAction("unreset"));
		assert.ok(!isBulkAction("reset") && !isBulkAction("forget") && !isBulkAction(3));
	});

	it("tags: adds those it lacks, takes out those it has (any letter case), and says nothing when nothing changes", () => {
		assert.deepEqual(bulkEdit(c, { action: "tags-add", tags: ["Lungs", "exam"] }, NOW)!.tags, ["Exam", "Heart", "Lungs"]);
		assert.deepEqual(bulkEdit(c, { action: "tags-remove", tags: ["HEART", "nope"] }, NOW)!.tags, ["Exam"]);
		assert.equal(bulkEdit(c, { action: "tags-add", tags: ["exam"] }, NOW), null);
		assert.equal(bulkEdit(c, { action: "tags-remove", tags: ["nope"] }, NOW), null);
		assert.equal(bulkEdit(c, { action: "tags-add", tags: ["New"] }, NOW)!.editedAt, NOW.toISOString());
	});

	it("move: a new place, or null when it is there already", () => {
		assert.deepEqual(pick(bulkEdit(c, { action: "move", courseId: "physio", subdeck: "Kidney" }, NOW)!), ["physio", "Kidney"]);
		assert.deepEqual(pick(bulkEdit(c, { action: "move", courseId: "anatomy", subdeck: undefined }, NOW)!), ["anatomy", undefined]);
		assert.equal(bulkEdit(c, { action: "move", courseId: "anatomy", subdeck: "Heart" }, NOW), null);
	});

	it("importance: one choice, null when it is that already", () => {
		assert.equal(bulkEdit(c, { action: "importance", importance: "good" }, NOW), null);
		const core = bulkEdit(c, { action: "importance", importance: "core" }, NOW)!;
		assert.deepEqual([core.tier, core.core], [1, true]);
	});

	it("pause, resume, bury, unbury: the same rule the review uses, null when it is already so", () => {
		const paused = bulkEdit(c, { action: "suspend" }, NOW)!;
		assert.equal(paused.suspended, true);
		assert.equal(bulkEdit(paused, { action: "suspend" }, NOW), null);
		assert.equal("suspended" in bulkEdit(paused, { action: "unsuspend" }, NOW)!, false);
		assert.equal(bulkEdit(c, { action: "unsuspend" }, NOW), null);
		const buried = bulkEdit(c, { action: "bury" }, NOW)!;
		assert.equal(buried.buriedUntil, "2026-11-13");
		assert.equal(bulkEdit(buried, { action: "bury" }, NOW), null);
		assert.equal("buriedUntil" in bulkEdit(buried, { action: "unbury" }, NOW)!, false);
		assert.equal(bulkEdit(c, { action: "unbury" }, NOW), null);
	});
});
const pick = (c: StudyCard) => [c.courseId, c.topic];

describe("bulkCards", () => {
	it("moves many cards in one write, and leaves the ones that are there already", () => {
		const deps = setup();
		const before = lines(deps.cardsFile);
		const out = bulkCards({ action: "move", ids: ["c1", "c2", "c3", "c7"], course: "anatomy", subdeck: "heart" }, NOW, deps);
		assert.deepEqual(out, { action: "move", changed: 0, unchanged: 4, missing: 0 }, "all four are in Anatomy › Heart already");
		assert.equal(lines(deps.cardsFile), before, "nothing written");
		const moved = bulkCards({ action: "move", ids: ["c1", "c2", "c3", "c5", "zzz"], course: "physio", subdeck: "kidney" }, NOW, deps);
		assert.deepEqual(moved, { action: "move", changed: 4, unchanged: 0, missing: 1 });
		assert.equal(lines(deps.cardsFile), before + 4, "one line per changed card, in one write");
		for (const id of ["c1", "c2", "c3", "c5"]) assert.deepEqual([stored(deps, id)!.courseId, stored(deps, id)!.topic, stored(deps, id)!.editedAt], ["physio", "Kidney", NOW.toISOString()], id);
		assert.equal(stored(deps, "c7")!.courseId, "anatomy");
	});

	it("moves to a course without a subdeck when none is named", () => {
		const deps = setup();
		bulkCards({ action: "move", ids: ["c1"], course: "physio" }, NOW, deps);
		assert.equal("topic" in stored(deps, "c1")!, false);
		bulkCards({ action: "move", ids: ["c1"], course: "physio", subdeck: "" }, NOW, deps);
		bulkCards({ action: "move", ids: ["c1"], course: "physio", subdeck: null }, NOW, deps);
		assert.equal(stored(deps, "c1")!.courseId, "physio");
	});

	it("adds and removes tags on each card, keeping the ones it does not touch", () => {
		const deps = setup();
		const added = bulkCards({ action: "tags-add", ids: ["c1", "c2", "c5"], tags: ["Revise", "exam::ch1"] }, NOW, deps);
		assert.deepEqual([added.changed, added.unchanged], [3, 0]);
		assert.deepEqual(stored(deps, "c1")!.tags, ["Anki::Cardio", "Exam::Ch1", "Revise"], "already had Exam::Ch1");
		assert.deepEqual(stored(deps, "c5")!.tags, ["Revise", "exam::ch1"]);
		const removed = bulkCards({ action: "tags-remove", ids: ["c1", "c2", "c5", "c6"], tags: ["revise"] }, NOW, deps);
		assert.deepEqual([removed.changed, removed.unchanged], [3, 1]);
		assert.deepEqual(stored(deps, "c1")!.tags, ["Anki::Cardio", "Exam::Ch1"]);
	});

	it("pauses and resumes, buries and unburies", () => {
		const deps = setup();
		assert.deepEqual(bulkCards({ action: "suspend", ids: ["c1", "c2", "c4"] }, NOW, deps), { action: "suspend", changed: 2, unchanged: 1, missing: 0 });
		assert.equal(stored(deps, "c1")!.suspended, true);
		assert.deepEqual(bulkCards({ action: "unsuspend", ids: ["c1", "c2", "c4", "c5"] }, NOW, deps), { action: "unsuspend", changed: 3, unchanged: 1, missing: 0 });
		assert.equal(stored(deps, "c4")!.suspended, undefined);
		bulkCards({ action: "bury", ids: ["c1"] }, NOW, deps);
		assert.equal(stored(deps, "c1")!.buriedUntil, "2026-11-13");
		bulkCards({ action: "unbury", ids: ["c1", "c5"] }, NOW, deps);
		assert.equal(stored(deps, "c1")!.buriedUntil, undefined);
		assert.equal(stored(deps, "c5")!.buriedUntil, undefined);
	});

	it("sets the importance of every card to one of the four", () => {
		const deps = setup();
		bulkCards({ action: "importance", ids: ["c1", "c4", "c5"], importance: "core" }, NOW, deps);
		for (const id of ["c1", "c4", "c5"]) assert.deepEqual([stored(deps, id)!.tier, stored(deps, id)!.core], [1, true], id);
		bulkCards({ action: "importance", ids: ["c1", "c4"], importance: "none" }, NOW, deps);
		assert.deepEqual([stored(deps, "c1")!.tier, stored(deps, "c1")!.core], [undefined, false]);
	});

	it("a refused request changes nothing at all", () => {
		const deps = setup();
		const before = fs.readFileSync(deps.cardsFile, "utf-8");
		const refusals: Array<[Record<string, unknown>, 400 | 404, RegExp?]> = [
			[{ ids: ["c1"] }, 400, /Unknown action/],
			[{ action: "reset", ids: ["c1"] }, 400, /Unknown action/],
			[{ action: "forget", ids: ["c1"] }, 400],
			[{ action: "suspend" }, 400, /ids/],
			[{ action: "suspend", ids: [] }, 400, /ids/],
			[{ action: "suspend", ids: ["c1", 4] }, 400, /ids/],
			[{ action: "suspend", ids: new Array(BULK_MAX + 1).fill("c1") }, 400, /At most/],
			[{ action: "move", ids: ["c1"] }, 404, /Unknown course/],
			[{ action: "move", ids: ["c1"], course: "nope" }, 404, /Unknown course/],
			[{ action: "move", ids: ["c1"], course: "physio", subdeck: "x".repeat(81) }, 400],
			[{ action: "tags-add", ids: ["c1"], tags: [] }, 400, /at least one tag/],
			[{ action: "tags-add", ids: ["c1"], tags: "x" }, 400],
			[{ action: "tags-remove", ids: ["c1"], tags: [" "] }, 400],
			[{ action: "importance", ids: ["c1"], importance: "mixed" }, 400, /importance/],
			[{ action: "importance", ids: ["c1"] }, 400],
		];
		for (const [body, status, text] of refusals) assert.throws(() => bulkCards(body, NOW, deps), refused(status, text), JSON.stringify(body).slice(0, 80));
		assert.equal(fs.readFileSync(deps.cardsFile, "utf-8"), before);
	});

	it("too many tags on one card stops the whole request before anything is written", () => {
		const deps = setup();
		const fifty = Array.from({ length: 50 }, (_v, i) => `t${i}`);
		deps.store.upsertCard({ ...stored(deps, "c1")!, tags: fifty });
		const before = fs.readFileSync(deps.cardsFile, "utf-8");
		assert.throws(() => bulkCards({ action: "tags-add", ids: ["c2", "c1"], tags: ["one more"] }, NOW, deps), refused(400, /at most 50/));
		assert.equal(fs.readFileSync(deps.cardsFile, "utf-8"), before, "c2 was not changed either");
	});
});

describe("deleting and bringing back", () => {
	it("deletes the cards and keeps their reviews; the other cards stay", () => {
		const deps = setup();
		const reviews = deps.store.readReviews().length;
		const out = bulkCards({ action: "delete", ids: ["c1", "c4", "zzz", "c1"] }, NOW, deps);
		assert.deepEqual(out, { action: "delete", changed: 2, unchanged: 0, missing: 1 });
		assert.equal(stored(deps, "c1"), undefined);
		assert.equal(stored(deps, "c4"), undefined);
		assert.equal(ids(deps).length, CARDS.length - 2);
		assert.equal(deps.store.readReviews().length, reviews, "the history stays");
		assert.throws(() => readCard("c1", NOW, deps), refused(404));
	});

	it("brings them back exactly as they were, history included", () => {
		const deps = setup();
		const c1 = stored(deps, "c1")!;
		const before = readCard("c1", NOW, deps).state;
		assert.ok(before.reps > 0, "c1 has a history");
		const orderBefore = ids(deps);
		bulkCards({ action: "delete", ids: ["c1", "c4"] }, NOW, deps);
		const out = bulkCards({ action: "restore", ids: ["c1", "c4"] }, NOW, deps);
		assert.deepEqual(out, { action: "restore", changed: 2, unchanged: 0, missing: 0 });
		assert.deepEqual(stored(deps, "c1"), c1);
		assert.deepEqual(readCard("c1", NOW, deps).state, before, "the schedule is the same: the reviews were never gone");
		assert.deepEqual(ids(deps), orderBefore, "and each is back where it stood");
	});

	it("brings back the last version, with the edit that came before the delete", () => {
		const deps = setup();
		bulkCards({ action: "tags-add", ids: ["c5"], tags: ["Late"] }, NOW, deps);
		bulkCards({ action: "delete", ids: ["c5"] }, NOW, deps);
		bulkCards({ action: "restore", ids: ["c5"] }, NOW, deps);
		assert.deepEqual(stored(deps, "c5")!.tags, ["Late"]);
	});

	it("restoring what is live, deleted twice, or never existed brings nothing back and says why", () => {
		const deps = setup();
		assert.deepEqual(bulkCards({ action: "restore", ids: ["c1", "zzz"] }, NOW, deps), { action: "restore", changed: 0, unchanged: 1, missing: 1 });
		bulkCards({ action: "delete", ids: ["c1"] }, NOW, deps);
		bulkCards({ action: "delete", ids: ["c1"] }, NOW, deps);
		assert.equal(bulkCards({ action: "restore", ids: ["c1"] }, NOW, deps).changed, 1);
		assert.equal(bulkCards({ action: "restore", ids: ["c1"] }, NOW, deps).changed, 0, "the second Undo does nothing");
	});

	it("a card that was deleted and then made again by someone is not overwritten by an Undo", () => {
		const deps = setup();
		bulkCards({ action: "delete", ids: ["c5"] }, NOW, deps);
		deps.store.upsertCard({ ...CARDS.find((c) => c.id === "c5")!, tags: ["Made again"] });
		assert.equal(bulkCards({ action: "restore", ids: ["c5"] }, NOW, deps).changed, 0);
		assert.deepEqual(stored(deps, "c5")!.tags, ["Made again"]);
	});

	it("deletes a whole selection quickly (the real collection is thousands of cards)", () => {
		const deps = setup();
		const many = Array.from({ length: 2000 }, (_v, i) => card(`bulk-${i}`));
		deps.store.upsertCards(many);
		const started = Date.now();
		bulkCards({ action: "delete", ids: many.map((c) => c.id) }, NOW, deps);
		assert.equal(bulkCards({ action: "restore", ids: many.map((c) => c.id) }, NOW, deps).changed, 2000);
		assert.ok(Date.now() - started < 5000, "delete and Undo of 2000 cards in well under 5 s");
	});
});

describe("restoreCards in the in-memory store (the phone's)", () => {
	it("brings a deleted card back, tells its listener, and ignores the live and the unknown", () => {
		const heard: string[] = [];
		const store = createMemoryStudyStore({ courses: COURSES, cards: CARDS }, (c) => heard.push(c.kind));
		store.removeCard("c1");
		assert.deepEqual(store.restoreCards(["c1", "c2", "zzz"]), ["c1"]);
		assert.ok(store.readCards().some((c) => c.id === "c1"));
		assert.deepEqual(heard, ["card-removed", "cards"], "the phone's persistence layer hears the card come back");
		assert.deepEqual(store.restoreCards(["c1"]), []);
		assert.deepEqual(store.restoreCards([]), []);
	});
});

// ─── the phone ───────────────────────────────────────────────────────────────

describe("what delete and move mean for the phone", () => {
	const at = "2026-11-12T08:00:00.000Z";
	const answer = (cardId: string) => ({ cardId, at, grade: 3 as const });

	it("a deleted card is not in the next deck", () => {
		const deps = setup();
		bulkCards({ action: "delete", ids: ["c1", "c2"] }, NOW, deps);
		const deck = buildPhoneDeck(deps.store, () => null, 0, NOW);
		assert.ok(!deck.cards.some((c) => c.id === "c1" || c.id === "c2"));
		assert.equal(deck.cards.length, CARDS.length - 2);
		assert.equal(deck.reviewsTotal, REVIEWS.length, "the ledger still counts all of them");
	});

	it("answers the phone gave for a deleted card are skipped and counted, not taken in", () => {
		const deps = setup();
		bulkCards({ action: "delete", ids: ["c1"] }, NOW, deps);
		const result = acceptPhoneReviews(deps.store, [answer("c1"), answer("c5")])!;
		assert.deepEqual([result.added, result.unknownCards], [1, 1]);
	});

	it("an edit the phone made to a deleted card is skipped and counted", () => {
		const deps = setup();
		bulkCards({ action: "delete", ids: ["c1"] }, NOW, deps);
		const result = acceptPhoneOps(deps.store, [{ cardId: "c1", action: "suspend", at }])!;
		assert.deepEqual([result.applied, result.unknownCards], [0, 1]);
	});

	it("after an Undo the card is in the next deck again", () => {
		const deps = setup();
		bulkCards({ action: "delete", ids: ["c1"] }, NOW, deps);
		bulkCards({ action: "restore", ids: ["c1"] }, NOW, deps);
		assert.ok(buildPhoneDeck(deps.store, () => null, 0, NOW).cards.some((c) => c.id === "c1"));
	});

	it("a moved card follows the phone's own subdeck choice: a phone that holds only Anatomy › Heart no longer gets it from Anatomy › Lungs", () => {
		const deps = setup();
		const heart = { anatomy: ["Heart"] };
		assert.ok(buildPhoneDeck(deps.store, () => null, 0, NOW, undefined, heart).cards.some((c) => c.id === "c1"));
		bulkCards({ action: "move", ids: ["c1"], course: "anatomy", subdeck: "Lungs" }, NOW, deps);
		const deck = buildPhoneDeck(deps.store, () => null, 0, NOW, undefined, heart);
		assert.ok(!deck.cards.some((c) => c.id === "c1"), "it left the subdeck the phone holds");
		assert.ok(deck.cards.some((c) => c.id === "c2"), "the rest of the subdeck is still there");
		bulkCards({ action: "move", ids: ["c1"], course: "anatomy", subdeck: "Heart" }, NOW, deps);
		assert.ok(buildPhoneDeck(deps.store, () => null, 0, NOW, undefined, heart).cards.some((c) => c.id === "c1"));
	});

	it("a change made on the Mac (a move) is newer than an older phone edit: the Mac wins", () => {
		const deps = setup();
		bulkCards({ action: "move", ids: ["c5"], course: "anatomy" }, NOW, deps);
		const older = new Date(NOW.getTime() - 3600_000).toISOString();
		const result = acceptPhoneOps(deps.store, [{ cardId: "c5", action: "suspend", at: older }])!;
		assert.deepEqual([result.applied, result.newerOnMac], [0, 1]);
		assert.equal(stored(deps, "c5")!.suspended, undefined);
	});
});

describe("restoreCards on the ledger file", () => {
	it("copes with a ledger that does not exist yet, and puts a card back in its old place", () => {
		const dir = fs.mkdtempSync(path.join(root, "store-"));
		const file = path.join(dir, "cards.jsonl");
		const store = createStudyStore({ courses: path.join(dir, "c.jsonl"), cards: file, reviews: path.join(dir, "r.jsonl") });
		assert.deepEqual(store.restoreCards(["a"]), [], "no ledger yet");
		store.upsertCards([card("a"), card("b"), card("c")]);
		store.removeCard("a");
		assert.deepEqual(store.readCards().map((c) => c.id), ["b", "c"]);
		assert.deepEqual(store.restoreCards(["a", "b"]), ["a"], "b is live: left alone");
		assert.deepEqual(store.readCards().map((c) => c.id), ["a", "b", "c"], "a is back where it stood");
	});
});
