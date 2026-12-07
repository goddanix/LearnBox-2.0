/**
 * "Keep progress / Start as new" (Learnbox 2.0, 2026-12): a card brought back from the archive can begin again. The rule is a line on the CARD
 * (`resetAt`, core/card-progress.ts): the reviews before it stop counting for the schedule, the ledger keeps them. Tested: the pure rule and
 * `groupReviews`, the bulk actions `unarchive` (+ `progress`) and `unreset`, what a restarted card looks like to the Cards search, the
 * Undo of a review, the course and exam restores, the numbers behind the dialog (`restorePreview`), and what must NOT follow the reset
 * (the retention statistics). On a real ledger in a temp dir; never data/study.
 */
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { after, describe, it } from "node:test";
import { planApkg } from "../src/core/apkg.ts";
import { bulkEdit } from "../src/core/card-change.ts";
import { cardArchived, cardArchivedByExam } from "../src/core/card-archive.ts";
import { buildFacts } from "../src/core/card-browse.ts";
import { cardProgressBack, cardStartedAsNew, resetTimes, reviewCounts } from "../src/core/card-progress.ts";
import type { StudyCard, StudyCourse, StudyReview } from "../src/core/contracts/study.ts";
import { courseRetention } from "../src/core/retention.ts";
import { studyUndo, StudyInputError } from "../src/core/study-engine.ts";
import { groupReviews } from "../src/core/study-queue.ts";
import { restorePreview } from "../src/server/archive.ts";
import { bulkCards, readCard, searchCards, type BrowseDeps } from "../src/server/cards.ts";
import { defaultCourseArchiveDeps, restoreCourse, startCourseAsNew, type CourseArchiveDeps } from "../src/server/course-archive.ts";
import { archiveExam, restoreExam, type ExamArchiveDeps } from "../src/server/exam-archive.ts";
import { createStudyStore } from "../src/store/study.ts";
import { CARDS, COURSES, JOB_NAMES, NOW, REVIEWS, card, review } from "./helpers/card-fixtures.ts";

const root = fs.mkdtempSync(path.join(os.tmpdir(), "card-progress-"));
after(() => fs.rmSync(root, { recursive: true, force: true }));

function setup(): BrowseDeps {
	const dir = fs.mkdtempSync(path.join(root, "case-"));
	const store = createStudyStore({ courses: path.join(dir, "courses.jsonl"), cards: path.join(dir, "cards.jsonl"), reviews: path.join(dir, "reviews.jsonl") });
	for (const c of COURSES) store.upsertCourse(c);
	store.upsertCards(CARDS);
	store.appendReviews(REVIEWS);
	return { store, mediaDir: path.join(dir, "media"), jobNames: () => JOB_NAMES };
}
const LATER = new Date(NOW.getTime() + 3_600_000);
const stored = (deps: BrowseDeps, id: string) => deps.store.readCards().find((c) => c.id === id)!;
const rowIds = (deps: BrowseDeps, q: string, now = NOW) => searchCards({ q }, now, deps).rows.map((r) => r.id).sort();
const rev = (cardId: string, at: string, grade: StudyReview["grade"] = 3): StudyReview => ({ cardId, at, grade });

describe("the rule: one card begins again", () => {
	const c = card("x", { topic: "Heart", tags: ["Exam"], suspended: true });

	it("stamps resetAt and editedAt, and nothing else changes", () => {
		const fresh = cardStartedAsNew(c, NOW);
		assert.equal(fresh.resetAt, NOW.toISOString());
		assert.equal(fresh.editedAt, NOW.toISOString());
		assert.deepEqual({ ...fresh, resetAt: undefined, editedAt: undefined }, { ...c, resetAt: undefined, editedAt: undefined });
	});

	it("starting over again moves resetAt on: the earlier start is not what counts", () => {
		const twice = cardStartedAsNew(cardStartedAsNew(c, NOW), LATER);
		assert.equal(twice.resetAt, LATER.toISOString());
	});

	it("takes it back: resetAt is gone (the key, not just a value), the rest stays", () => {
		const back = cardProgressBack(cardStartedAsNew(c, NOW), LATER);
		assert.equal("resetAt" in back, false);
		assert.equal(back.editedAt, LATER.toISOString());
		assert.equal(back.topic, "Heart");
		assert.equal(back.suspended, true);
	});

	it("resetTimes lists only the begun-again cards and ignores a date that is none", () => {
		const times = resetTimes([{ id: "a", resetAt: "2026-12-01T10:00:00.000Z" }, { id: "b" }, { id: "c", resetAt: "not a date" }]);
		assert.deepEqual([...times], [["a", Date.parse("2026-12-01T10:00:00.000Z")]]);
	});

	it("reviewCounts: always without resetAt; from resetAt on (the same instant counts) with it; a broken resetAt never hides anything", () => {
		assert.equal(reviewCounts({}, { at: "2020-01-01T00:00:00.000Z" }), true);
		const resetAt = "2026-12-01T10:00:00.000Z";
		assert.equal(reviewCounts({ resetAt }, { at: "2026-12-01T09:59:59.999Z" }), false);
		assert.equal(reviewCounts({ resetAt }, { at: resetAt }), true);
		assert.equal(reviewCounts({ resetAt }, { at: "2026-12-02T00:00:00.000Z" }), true);
		assert.equal(reviewCounts({ resetAt: "nonsense" }, { at: "2020-01-01T00:00:00.000Z" }), true);
	});
});

describe("groupReviews with a begun-again card", () => {
	const old = [rev("a", "2026-11-01T10:00:00.000Z"), rev("a", "2026-11-03T10:00:00.000Z"), rev("b", "2026-11-02T10:00:00.000Z")];
	const resetAt = "2026-12-01T10:00:00.000Z";

	it("drops the reviews before resetAt, keeps the ones after, and leaves other cards alone", () => {
		const reviews = [...old, rev("a", "2026-12-02T10:00:00.000Z", 1)];
		const grouped = groupReviews(reviews, [{ id: "a", resetAt }, { id: "b" }]);
		assert.deepEqual(grouped.get("a")!.map((r) => r.at), ["2026-12-02T10:00:00.000Z"]);
		assert.equal(grouped.get("b")!.length, 1);
	});

	it("a card whose every review is older has no reviews at all (it is new again)", () => {
		assert.equal(groupReviews(old, [{ id: "a", resetAt }]).get("a"), undefined);
	});

	it("without resetAt nothing is dropped", () => {
		assert.equal(groupReviews(old, [{ id: "a" }]).get("a")!.length, 2);
	});

	it("an undo after the restart cancels the review after the restart, not one before it", () => {
		const reviews = [...old, rev("a", "2026-12-02T10:00:00.000Z", 3), { ...rev("a", "2026-12-02T10:01:00.000Z", 3), undo: true as const }];
		assert.deepEqual(groupReviews(reviews, [{ id: "a", resetAt }]).get("a") ?? [], [], "the one review after the restart was taken back");
		assert.equal(groupReviews(reviews, [{ id: "a" }]).get("a")!.length, 2, "without the restart the two old ones remain");
	});
});

describe("the bulk actions", () => {
	const archived = cardArchived(card("x"), NOW);

	it("unarchive with reset starts the card as new, without it the card comes back as it was", () => {
		const asNew = bulkEdit(archived, { action: "unarchive", reset: true }, LATER)!;
		assert.equal(asNew.archivedAt, undefined);
		assert.equal(asNew.resetAt, LATER.toISOString());
		const kept = bulkEdit(archived, { action: "unarchive", reset: false }, LATER)!;
		assert.equal(kept.archivedAt, undefined);
		assert.equal("resetAt" in kept, false);
	});

	it("unarchive of a card that is not in the archive changes nothing, whatever the choice", () => {
		assert.equal(bulkEdit(card("x"), { action: "unarchive", reset: true }, LATER), null);
	});

	it("unreset gives the progress back; a card that never began again is unchanged", () => {
		const fresh = cardStartedAsNew(card("x"), NOW);
		assert.equal("resetAt" in bulkEdit(fresh, { action: "unreset" }, LATER)!, false);
		assert.equal(bulkEdit(card("x"), { action: "unreset" }, LATER), null);
	});
});

describe("the server: bulk unarchive with a progress choice", () => {
	it("refuses a progress that is none, and progress on any other action (nothing changes)", () => {
		const deps = setup();
		bulkCards({ action: "archive", ids: ["c1"] }, NOW, deps);
		for (const body of [{ action: "unarchive", ids: ["c1"], progress: "maybe" }, { action: "archive", ids: ["c2"], progress: "keep" }, { action: "unreset", ids: ["c1"], progress: "reset" }]) {
			assert.throws(() => bulkCards(body, NOW, deps), (e) => e instanceof StudyInputError && e.status === 400, JSON.stringify(body));
		}
		assert.ok(stored(deps, "c1").archivedAt, "still archived");
		assert.equal(stored(deps, "c2").archivedAt, undefined);
	});

	it("keep (and no choice at all) brings the cards back with their progress; the answer carries no `reset`", () => {
		const deps = setup();
		bulkCards({ action: "archive", ids: ["c1", "c2"] }, NOW, deps);
		const plain = bulkCards({ action: "unarchive", ids: ["c1"] }, NOW, deps);
		assert.deepEqual(plain, { action: "unarchive", changed: 1, unchanged: 0, missing: 0 });
		const kept = bulkCards({ action: "unarchive", ids: ["c2"], progress: "keep" }, NOW, deps);
		assert.equal(kept.reset, undefined);
		assert.equal(stored(deps, "c1").resetAt, undefined);
		assert.ok(rowIds(deps, "is:due").includes("c1"), "c1 is overdue again, as before");
	});

	it("reset starts the cards as new: they are New in the Cards search, not due, with no history; the ledger is untouched", () => {
		const deps = setup();
		const before = deps.store.readReviews().length;
		assert.ok(rowIds(deps, "is:due").includes("c1"));
		bulkCards({ action: "archive", ids: ["c1", "c2"] }, NOW, deps);
		const result = bulkCards({ action: "unarchive", ids: ["c1", "c2"], progress: "reset" }, LATER, deps);
		assert.deepEqual(result, { action: "unarchive", changed: 2, unchanged: 0, missing: 0, reset: true });
		assert.equal(deps.store.readReviews().length, before, "no review line was written or removed");
		assert.ok(rowIds(deps, "is:new", LATER).includes("c1") && rowIds(deps, "is:new", LATER).includes("c2"));
		assert.equal(rowIds(deps, "is:due", LATER).includes("c1"), false);
		assert.deepEqual(readCard("c1", LATER, deps).state.history, [], "the card's history starts over");
	});

	it("reset on cards that were not archived changes nothing and does not say it reset anything", () => {
		const deps = setup();
		const result = bulkCards({ action: "unarchive", ids: ["c1"], progress: "reset" }, NOW, deps);
		assert.equal(result.changed, 0);
		assert.equal(result.reset, undefined);
		assert.equal(stored(deps, "c1").resetAt, undefined);
	});

	it("unreset (the Undo) brings the old state back, review by review", () => {
		const deps = setup();
		const wasDue = rowIds(deps, "is:due");
		bulkCards({ action: "archive", ids: ["c1"] }, NOW, deps);
		bulkCards({ action: "unarchive", ids: ["c1"], progress: "reset" }, LATER, deps);
		const undone = bulkCards({ action: "unreset", ids: ["c1", "c5"] }, LATER, deps);
		assert.deepEqual(undone, { action: "unreset", changed: 1, unchanged: 1, missing: 0 });
		assert.equal(stored(deps, "c1").resetAt, undefined);
		assert.deepEqual(rowIds(deps, "is:due"), wasDue);
		assert.equal(readCard("c1", NOW, deps).state.history.length, 4);
	});

	it("a review after the restart counts: the card is learning from that review alone; the earlier ones stay hidden", () => {
		const deps = setup();
		bulkCards({ action: "archive", ids: ["c1"] }, NOW, deps);
		bulkCards({ action: "unarchive", ids: ["c1"], progress: "reset" }, LATER, deps);
		const answered = new Date(LATER.getTime() + 60_000);
		deps.store.appendReview({ cardId: "c1", at: answered.toISOString(), grade: 3 });
		assert.equal(readCard("c1", answered, deps).state.history.length, 1);
		assert.equal(rowIds(deps, "is:new", answered).includes("c1"), false);
	});
});

describe("Undo of a review on a card that began again", () => {
	it("cannot take back a review from before the restart: there is nothing of the new start to undo", () => {
		const deps = setup();
		bulkCards({ action: "archive", ids: ["c1"] }, NOW, deps);
		bulkCards({ action: "unarchive", ids: ["c1"], progress: "reset" }, LATER, deps);
		assert.throws(() => studyUndo({ courseId: "anatomy", cardId: "c1" }, LATER, { store: deps.store, resolve: () => null }), (e) => e instanceof StudyInputError && /Nothing to undo/.test(e.message));
		assert.equal(deps.store.readReviews().filter((r) => r.undo).length, 0, "no undo line was written");
	});

	it("takes back the review made after the restart", () => {
		const deps = setup();
		bulkCards({ action: "archive", ids: ["c1"] }, NOW, deps);
		bulkCards({ action: "unarchive", ids: ["c1"], progress: "reset" }, LATER, deps);
		const answered = new Date(LATER.getTime() + 60_000);
		deps.store.appendReview({ cardId: "c1", at: answered.toISOString(), grade: 3 });
		studyUndo({ courseId: "anatomy", cardId: "c1" }, new Date(answered.getTime() + 1000), { store: deps.store, resolve: () => null });
		assert.equal(deps.store.readReviews().filter((r) => r.undo).length, 1);
		assert.equal(readCard("c1", answered, deps).state.history.length, 0, "back to new");
	});
});

describe("what does not follow the restart", () => {
	it("the retention statistics still read every answer (the history is kept for them)", () => {
		const reviews = Array.from({ length: 40 }, (_, i) => rev("c1", new Date(NOW.getTime() - (i + 1) * 3_600_000).toISOString(), i % 4 === 0 ? 1 : 3));
		const full = courseRetention(reviews, new Set(["c1"]), NOW);
		assert.ok(full, "enough answers");
		assert.equal(full.reviews, 40);
		// the same ledger with the card begun again: courseRetention reads reviews, never the card's resetAt
		assert.deepEqual(courseRetention(reviews, new Set(["c1"]), NOW), full);
	});

	it("the .apkg export follows the restart: the card arrives as new, without the old history", () => {
		const course: StudyCourse = { id: "anatomy", name: "Anatomy", bufferDays: 5, createdAt: "2026-10-01T00:00:00.000Z" };
		const c = card("e1");
		const reviews = [review("e1", 3 * 24 * 60, 3), review("e1", 2 * 24 * 60, 3)];
		const options = { progress: true, subdecks: true };
		const withHistory = planApkg({ courses: [course], cards: [c], reviews, options, now: NOW });
		assert.equal(withHistory.revlog.length, 2);
		assert.equal(withHistory.cards[0]!.type, 2);
		const restarted = planApkg({ courses: [course], cards: [cardStartedAsNew(c, new Date(NOW.getTime() - 60_000))], reviews, options, now: NOW });
		assert.equal(restarted.revlog.length, 0);
		assert.equal(restarted.cards[0]!.type, 0);
		assert.equal(restarted.cards[0]!.reps, 0);
	});

	it("the Cards facts see a restarted card as having no state", () => {
		const c = cardStartedAsNew(card("c1"), NOW);
		const facts = buildFacts({ courses: COURSES, cards: [c], reviews: REVIEWS, jobNames: new Map(), now: LATER });
		assert.equal(facts[0]!.state, null);
		assert.equal(facts[0]!.due, false);
	});
});

describe("a whole course comes back as new", () => {
	function courseDeps(deps: BrowseDeps): CourseArchiveDeps {
		return { ...defaultCourseArchiveDeps(), study: deps.store, lessons: () => [], pdfs: () => [], jobs: () => [], quizzes: () => [] };
	}

	it("startCourseAsNew restarts every card of the course that is out of the archive, and only those; it names them for the Undo", () => {
		const deps = setup();
		bulkCards({ action: "archive", ids: ["c2"] }, NOW, deps);
		const ids = startCourseAsNew("anatomy", LATER, courseDeps(deps));
		const anatomy = CARDS.filter((c) => c.courseId === "anatomy" && c.id !== "c2").map((c) => c.id).sort();
		assert.deepEqual([...ids].sort(), anatomy);
		for (const id of ids) assert.equal(stored(deps, id).resetAt, LATER.toISOString(), id);
		assert.equal(stored(deps, "c2").resetAt, undefined, "put away by hand: stays as it is");
		const physio = CARDS.find((c) => c.courseId === "physio")!;
		assert.equal(stored(deps, physio.id).resetAt, undefined, "another course is not touched");
	});

	it("restores with its progress by default: restoreCourse alone never resets (and an unknown course is a 404)", () => {
		const deps = setup();
		deps.store.upsertCourse({ ...COURSES[0]!, archivedAt: NOW.toISOString() });
		restoreCourse("anatomy", courseDeps(deps));
		assert.equal(deps.store.readCards().some((c) => c.resetAt), false);
		assert.throws(() => startCourseAsNew("nope", LATER, courseDeps(deps)), (e) => e instanceof StudyInputError && e.status === 404);
	});
});

describe("an exam comes back as new", () => {
	function examDeps(deps: BrowseDeps): ExamArchiveDeps {
		return { study: deps.store, library: { get: () => null, list: () => [], update: () => null }, chats: { listChats: () => [], setChatArchived: () => ({}) as never } };
	}
	function withExam(): BrowseDeps {
		const deps = setup();
		deps.store.upsertCourse({ ...COURSES[0]!, exams: [{ id: "e1", name: "Anatomy exam", date: "2026-12-11", bufferDays: 3, createdAt: "2026-11-01T00:00:00.000Z" }] });
		deps.store.upsertCards(deps.store.readCards().filter((c) => c.id === "c1" || c.id === "c2").map((c) => ({ ...c, exams: ["e1"] })));
		return deps;
	}

	it("restoreExam with reset starts the cards that came with the exam as new and returns their ids", () => {
		const deps = withExam();
		archiveExam("anatomy", "e1", NOW, examDeps(deps));
		assert.ok(stored(deps, "c1").archivedAt);
		const out = restoreExam("anatomy", "e1", LATER, examDeps(deps), "reset");
		assert.deepEqual({ ...out, reset: [...(out.reset ?? [])].sort() }, { cards: 2, lessons: 0, pdfs: 0, reset: ["c1", "c2"] });
		assert.equal(stored(deps, "c1").resetAt, LATER.toISOString());
		assert.equal(stored(deps, "c1").archivedAt, undefined);
		assert.equal(stored(deps, "c3").resetAt, undefined, "a card that was not part of the exam");
	});

	it("keep (the default) restores as before: no resetAt, no `reset` in the answer", () => {
		const deps = withExam();
		archiveExam("anatomy", "e1", NOW, examDeps(deps));
		assert.deepEqual(restoreExam("anatomy", "e1", LATER, examDeps(deps)), { cards: 2, lessons: 0, pdfs: 0 });
		assert.equal(stored(deps, "c1").resetAt, undefined);
	});
});

describe("the numbers behind the dialog (restorePreview)", () => {
	const bad = (input: Record<string, unknown>, status: number, deps: BrowseDeps) => assert.throws(() => restorePreview(input, NOW, deps), (e) => e instanceof StudyInputError && e.status === status, JSON.stringify(input));

	it("cards: counts the archived ones asked for, how many were ever studied, how many are due today with their progress", () => {
		const deps = setup();
		bulkCards({ action: "archive", ids: ["c1", "c2", "c5"] }, NOW, deps);
		const out = restorePreview({ cardIds: ["c1", "c2", "c5", "c3"] }, NOW, deps);
		assert.equal(out.cards, 3, "c3 is not in the archive: not counted");
		assert.equal(out.withProgress, 2, "c1 and c2 have reviews; c5 never did");
		assert.ok(out.dueToday >= 1 && out.dueToday <= 2, "c1 is overdue");
		assert.deepEqual(restorePreview({ cardIds: ["c5"] }, NOW, deps), { cards: 1, withProgress: 0, dueToday: 0 });
	});

	it("a card that has begun again counts as not studied", () => {
		const deps = setup();
		bulkCards({ action: "archive", ids: ["c1"] }, NOW, deps);
		bulkCards({ action: "unarchive", ids: ["c1"], progress: "reset" }, NOW, deps);
		bulkCards({ action: "archive", ids: ["c1"] }, LATER, deps);
		assert.deepEqual(restorePreview({ cardIds: ["c1"] }, LATER, deps), { cards: 1, withProgress: 0, dueToday: 0 });
	});

	it("a course: the cards that are not archived one by one; an archived course counts its cards the same way", () => {
		const deps = setup();
		const total = CARDS.filter((c) => c.courseId === "anatomy").length;
		assert.equal(restorePreview({ courseId: "anatomy" }, NOW, deps).cards, total);
		bulkCards({ action: "archive", ids: ["c3"] }, NOW, deps);
		deps.store.upsertCourse({ ...COURSES[0]!, archivedAt: NOW.toISOString() });
		const out = restorePreview({ courseId: "anatomy" }, NOW, deps);
		assert.equal(out.cards, total - 1, "c3 was put away by hand and stays away");
		assert.equal(out.withProgress, 2);
	});

	it("an exam: only the cards that went into the archive with it", () => {
		const deps = setup();
		deps.store.upsertCourse({ ...COURSES[0]!, exams: [{ id: "e1", name: "X", date: "2026-12-11", bufferDays: 3, createdAt: "2026-11-01T00:00:00.000Z" }] });
		deps.store.upsertCards([cardArchivedByExam(stored(deps, "c1"), "e1", NOW), cardArchived(stored(deps, "c2"), NOW)]);
		assert.deepEqual(restorePreview({ courseId: "anatomy", examId: "e1" }, NOW, deps), { cards: 1, withProgress: 1, dueToday: 1 });
	});

	it("is a read: nothing is written", () => {
		const deps = setup();
		const before = JSON.stringify([deps.store.readCards(), deps.store.readReviews()]);
		restorePreview({ courseId: "anatomy" }, NOW, deps);
		assert.equal(JSON.stringify([deps.store.readCards(), deps.store.readReviews()]), before);
	});

	it("refuses an odd request: nothing asked, several things asked, bad ids, an unknown course or exam", () => {
		const deps = setup();
		bad({}, 400, deps);
		bad({ cardIds: ["c1"], courseId: "anatomy" }, 400, deps);
		bad({ cardIds: "c1" }, 400, deps);
		bad({ cardIds: [1] }, 400, deps);
		bad({ cardIds: [""] }, 400, deps);
		bad({ courseId: 7 }, 400, deps);
		bad({ courseId: "nope" }, 404, deps);
		bad({ courseId: "anatomy", examId: "nope" }, 404, deps);
		bad({ courseId: "anatomy", examId: 3 }, 404, deps);
	});
});
