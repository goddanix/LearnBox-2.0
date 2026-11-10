/** The guided next steps after a study session (2026-11, workflow slice 3), pure rules. */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { StudyCourseSummary } from "../src/core/contracts.ts";
import { LESSON_CARDS_MAX } from "../src/core/contracts/study-link.ts";
import { lessonOnMistakesHref, missedCards, nextCourseToStudy } from "../src/core/next-steps.ts";

const course = (id: string, over: Partial<StudyCourseSummary> = {}): StudyCourseSummary => ({
	id,
	name: id.toUpperCase(),
	daysLeft: null,
	total: 100,
	counts: { new: 5, learning: 0, review: 0 },
	newQuota: 5,
	unseen: 40,
	color: "aqua",
	...over,
});

describe("nextCourseToStudy", () => {
	it("is the other course with cards waiting whose exam is nearest", () => {
		const list = [course("cur", { daysLeft: 1 }), course("far", { daysLeft: 20 }), course("near", { daysLeft: 3 })];
		assert.equal(nextCourseToStudy(list, "cur")?.id, "near");
	});

	it("puts courses without an exam after the ones with one", () => {
		const list = [course("none"), course("dated", { daysLeft: 40 })];
		assert.equal(nextCourseToStudy(list, "cur")?.id, "dated");
	});

	it("keeps the list's own order between equal ranks", () => {
		const list = [course("a"), course("b")];
		assert.equal(nextCourseToStudy(list, "cur")?.id, "a");
		assert.equal(nextCourseToStudy([course("a", { daysLeft: 2 }), course("b", { daysLeft: 2 })], "cur")?.id, "a");
	});

	it("counts new, learning and due cards as waiting, and skips a course with none", () => {
		const empty = course("empty", { daysLeft: 1, counts: { new: 0, learning: 0, review: 0 } });
		assert.equal(nextCourseToStudy([empty, course("due", { daysLeft: 9, counts: { new: 0, learning: 0, review: 3 } })], "cur")?.id, "due");
		assert.equal(nextCourseToStudy([empty, course("lrn", { daysLeft: 9, counts: { new: 0, learning: 2, review: 0 } })], "cur")?.id, "lrn");
		assert.equal(nextCourseToStudy([empty], "cur"), null);
	});

	it("never offers the course that was just studied, and is null when there is nothing else", () => {
		assert.equal(nextCourseToStudy([course("cur")], "cur"), null);
		assert.equal(nextCourseToStudy([], "cur"), null);
	});
});

describe("missedCards", () => {
	it("lists each Again card once, in the order it was first missed", () => {
		const answers = [
			{ cardId: "c1", grade: 1 },
			{ cardId: "c2", grade: 3 },
			{ cardId: "c3", grade: 1 },
			{ cardId: "c1", grade: 1 },
		];
		assert.deepEqual(missedCards(answers), ["c1", "c3"]);
	});

	it("is empty when nothing was answered Again", () => {
		assert.deepEqual(missedCards([{ cardId: "c1", grade: 2 }, { cardId: "c2", grade: 4 }]), []);
		assert.deepEqual(missedCards([]), []);
	});
});

describe("lessonOnMistakesHref", () => {
	it("is null without a miss", () => {
		assert.equal(lessonOnMistakesHref("anat", []), null);
	});

	it("starts a lesson of the course on the missed cards", () => {
		assert.equal(lessonOnMistakesHref("anat", ["c1", "c3"]), "/chat/new?course=anat&cards=c1,c3");
	});

	it("encodes ids and caps the cards at LESSON_CARDS_MAX", () => {
		assert.equal(lessonOnMistakesHref("a b", ["x/y"]), "/chat/new?course=a%20b&cards=x%2Fy");
		const many = Array.from({ length: LESSON_CARDS_MAX + 5 }, (_, i) => `c${i}`);
		const href = lessonOnMistakesHref("anat", many)!;
		assert.equal(href.split("cards=")[1]!.split(",").length, LESSON_CARDS_MAX);
	});
});
