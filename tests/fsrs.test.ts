import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { applyReview, effectiveReviews, newCardState, replay, retrievability } from "../src/core/fsrs.ts";
import type { StudyCardState, StudyGrade, StudyReview } from "../src/core/contracts/study.ts";
import { daysUntil } from "../src/core/deadline.ts";
import { addDays, localDay } from "../src/core/study-day.ts";

const T0 = new Date("2026-11-04T08:00:00Z");
const day = (n: number) => new Date(T0.getTime() + n * 86_400_000);

describe("FSRS review-ledger fold", () => {
	it("a new card is due immediately and unreviewed", () => {
		const s = newCardState("c1", T0);
		assert.equal(s.phase, 0);
		assert.equal(s.reps, 0);
		assert.equal(s.due, T0.toISOString());
	});

	it("Good on a new card enters learning with a due time after review", () => {
		const s = applyReview("c1", null, 3, T0);
		assert.equal(s.reps, 1);
		assert.ok(new Date(s.due) > T0);
		assert.equal(s.lastReview, T0.toISOString());
	});

	it("is deterministic: replaying the same ledger gives the same state", () => {
		const reviews: StudyReview[] = [
			{ cardId: "c1", at: T0.toISOString(), grade: 3 },
			{ cardId: "c1", at: day(1).toISOString(), grade: 3 },
			{ cardId: "c1", at: day(5).toISOString(), grade: 1 },
		];
		const a = replay("c1", reviews);
		const b = replay("c1", [...reviews].reverse());
		assert.deepEqual(a, b);
		assert.equal(a?.reps, 3);
		assert.ok((a?.lapses ?? 0) >= 1);
	});

	it("ignores other cards' reviews and returns null for an unreviewed card", () => {
		const reviews: StudyReview[] = [{ cardId: "other", at: T0.toISOString(), grade: 3 }];
		assert.equal(replay("c1", reviews), null);
	});

	it("caps the interval by the maximum interval option", () => {
		let s = applyReview("c1", null, 4, T0, { maximumInterval: 3 });
		for (let i = 1; i <= 6; i++) s = applyReview("c1", s, 4, new Date(s.due), { maximumInterval: 3 });
		assert.ok(s.scheduledDays <= 3, `scheduledDays ${s.scheduledDays}`);
	});

	it("retrievability falls over time and is 0 for an unreviewed card", () => {
		const s = applyReview("c1", null, 3, T0);
		const soon = retrievability(s, day(1));
		const late = retrievability(s, day(60));
		assert.ok(soon > late);
		assert.equal(retrievability(null, T0), 0);
	});

	it("an undo line cancels the latest earlier review — the ledger only grows", () => {
		const r1: StudyReview = { cardId: "c1", at: T0.toISOString(), grade: 3 };
		const r2: StudyReview = { cardId: "c1", at: day(1).toISOString(), grade: 1 };
		const undo2: StudyReview = { cardId: "c1", at: day(1.5).toISOString(), grade: 1, undo: true };
		assert.deepEqual(effectiveReviews([r1, r2, undo2]), [r1]);
		assert.deepEqual(replay("c1", [r1, r2, undo2]), replay("c1", [r1]));
		// the undone answer can be given again, and a second undo reaches further back
		const r3: StudyReview = { cardId: "c1", at: day(2).toISOString(), grade: 4 };
		const undo3: StudyReview = { cardId: "c1", at: day(2.5).toISOString(), grade: 4, undo: true };
		const undo1: StudyReview = { cardId: "c1", at: day(3).toISOString(), grade: 3, undo: true };
		assert.deepEqual(effectiveReviews([r1, r2, undo2, r3]), [r1, r3]);
		assert.deepEqual(effectiveReviews([r1, r2, undo2, r3, undo3, undo1]), []);
		// undoing a card's only review makes it unseen again
		assert.equal(replay("c1", [r1, { ...undo1, at: day(0.5).toISOString() }]), null);
	});

	it("an undo with nothing before it changes nothing", () => {
		assert.deepEqual(effectiveReviews([{ cardId: "c1", at: T0.toISOString(), grade: 3, undo: true }]), []);
	});
});

describe("exam mode — each review is limited by the days left on its own day", () => {
	const DAY = 86_400_000;
	/** A card on a long natural schedule: five Good reviews, each on its due date, no exam. */
	function mature(): StudyCardState {
		let s: StudyCardState | null = null;
		let at = new Date(2026, 9, 1, 10, 0, 0);
		for (let i = 0; i < 5; i++) {
			s = applyReview("c", s, 3, at);
			at = new Date(s.due);
		}
		return s!;
	}
	const examIn = (at: Date, left: number) => addDays(localDay(at), left);
	const days = (from: Date, state: StudyCardState) => Math.round((Date.parse(state.due) - from.getTime()) / DAY);

	it("limits Hard, Good and Easy to 4, 5 and 9 days with 20 days left — Hard < Good < Easy stays", () => {
		const prev = mature();
		const at = new Date(prev.due);
		const exam = examIn(at, 20);
		const [hard, good, easy] = ([2, 3, 4] as StudyGrade[]).map((g) => days(at, applyReview("c", prev, g, at, { exams: [exam] })));
		assert.deepEqual([hard, good, easy], [4, 5, 9]);
		// the natural intervals are far longer, so this really is the limit speaking
		assert.ok(days(at, applyReview("c", prev, 3, at)) > 100);
	});

	it("the same card on the same day limits the same way, whatever else the options say", () => {
		const prev = mature();
		const at = new Date(prev.due);
		const exam = examIn(at, 20);
		assert.deepEqual(applyReview("c", prev, 3, at, { exams: [exam] }), applyReview("c", prev, 3, at, { exams: [exam], maximumInterval: 36500 }));
	});

	it("shrinks as the exam comes closer: a quarter of the days left, down to a day", () => {
		const prev = mature();
		const at = new Date(prev.due);
		const seen = [40, 20, 9, 4, 1].map((left) => days(at, applyReview("c", prev, 3, at, { exams: [examIn(at, left)] })));
		assert.deepEqual(seen, [10, 5, 2, 1, 1]);
	});

	it("never reaches past the exam day, in any chain of reviews up to it", () => {
		for (const grade of [2, 3, 4] as StudyGrade[]) {
			const start = new Date(2026, 9, 1, 10, 0, 0);
			const exam = examIn(start, 45);
			let s: StudyCardState | null = null;
			let at = start;
			for (let i = 0; i < 80; i++) {
				const left = daysUntil(exam, localDay(at));
				if (left < 1) break;
				s = applyReview("c", s, grade, at, { exams: [exam] });
				assert.ok(daysUntil(exam, localDay(new Date(s.due))) >= 0, `grade ${grade}: due ${s.due} after a review ${left} days before the exam`);
				at = new Date(s.due);
			}
		}
	});

	it("leaves learning steps and Again alone: they are minutes, not days", () => {
		const at = new Date(2026, 9, 1, 10, 0, 0);
		const exam = examIn(at, 2);
		const withExam = [1, 2, 3].map((g) => applyReview("c", null, g as StudyGrade, at, { exams: [exam] }));
		const without = [1, 2, 3].map((g) => applyReview("c", null, g as StudyGrade, at));
		assert.deepEqual(withExam.map((s) => s.due), without.map((s) => s.due));
		const prev = mature();
		const later = new Date(prev.due);
		assert.deepEqual(applyReview("c", prev, 1, later, { exams: [examIn(later, 20)] }).due, applyReview("c", prev, 1, later).due);
	});

	it("after the exam day nothing is limited any more", () => {
		const prev = mature();
		const at = new Date(prev.due);
		const exam = addDays(localDay(at), -1); // yesterday
		for (const grade of [1, 2, 3, 4] as StudyGrade[]) {
			assert.deepEqual(applyReview("c", prev, grade, at, { exams: [exam] }), applyReview("c", prev, grade, at));
		}
	});

	it("without an exam the options change nothing", () => {
		const prev = mature();
		const at = new Date(prev.due);
		assert.deepEqual(applyReview("c", prev, 3, at, {}), applyReview("c", prev, 3, at, { exams: undefined }));
		assert.deepEqual(applyReview("c", prev, 3, at, {}), applyReview("c", prev, 3, at, { exams: [] }));
	});

	it("with several exam days a review is limited by the nearest one on or after its own day", () => {
		const prev = mature();
		const at = new Date(prev.due);
		const near = examIn(at, 8);
		const far = examIn(at, 60);
		const past = examIn(at, -3);
		// the order of the list does not matter, a past exam is ignored, the nearest ahead decides
		assert.deepEqual(applyReview("c", prev, 3, at, { exams: [far, past, near] }), applyReview("c", prev, 3, at, { exams: [near] }));
		// once the near exam is over, the far one limits
		const after = new Date(at.getTime() + 10 * 86_400_000);
		assert.deepEqual(applyReview("c", prev, 3, after, { exams: [near, far] }), applyReview("c", prev, 3, after, { exams: [far] }));
	});
});
