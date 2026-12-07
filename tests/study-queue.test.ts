import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { StudyCard, StudyCourse, StudyExam, StudyReview } from "../src/core/contracts/study.ts";
import { cardFsrsOptions } from "../src/core/exams.ts";
import { createMemoryStudyStore } from "../src/core/memory-study-store.ts";
import { studyAnswer, studyNext } from "../src/core/study-engine.ts";
import {
	DEFAULT_NEW_PER_DAY,
	addDays,
	buildQueue,
	clockAt,
	courseMix,
	courseOverviews,
	formatDelay,
	groupReviews,
	itemForCard,
	localDay,
	pickNext,
	previewIntervals,
} from "../src/core/study-queue.ts";

const NOW = new Date(2026, 10, 4, 10, 0, 0); // 2026-11-04 10:00 local
const clock = clockAt(NOW);
const minutes = (n: number) => new Date(NOW.getTime() + n * 60_000);
const days = (n: number) => new Date(NOW.getTime() + n * 86_400_000);

const course = (over: Partial<StudyCourse> = {}): StudyCourse => ({
	id: "k1",
	name: "Anatomie",
	bufferDays: 5,
	createdAt: "2026-10-01T00:00:00.000Z",
	...over,
});

const exam = (id: string, date: string, over: Partial<StudyExam> = {}): StudyExam => ({
	id,
	name: `Exam ${id}`,
	date,
	bufferDays: 5,
	createdAt: "2026-10-01T00:00:00.000Z",
	...over,
});

let n = 0;
const card = (over: Partial<StudyCard> = {}): StudyCard => ({
	id: `c${++n}`,
	courseId: "k1",
	kind: "basic",
	fields: { Front: "f", Back: "b" },
	tags: [],
	core: false,
	origin: { kind: "manual" },
	createdAt: "2026-10-01T00:00:00.000Z",
	...over,
});

const review = (cardId: string, at: Date, grade: 1 | 2 | 3 | 4 = 3): StudyReview => ({
	cardId,
	at: at.toISOString(),
	grade,
});

const queueOf = (c: StudyCourse, cards: StudyCard[], reviews: StudyReview[] = []) =>
	buildQueue(c, cards, groupReviews(reviews, []), clock);

describe("study queue", () => {
	it("localDay formats the local calendar date", () => {
		assert.equal(localDay(new Date(2026, 0, 5, 23, 59)), "2026-01-05");
		assert.equal(clock.today, "2026-11-04");
	});

	it("the study day rolls over at 04:00, not at midnight", () => {
		assert.equal(localDay(new Date(2026, 10, 5, 3, 59)), "2026-11-04");
		assert.equal(localDay(new Date(2026, 10, 5, 4, 0)), "2026-11-05");
		assert.equal(localDay(new Date(2026, 0, 1, 1, 0)), "2025-12-31"); // across the year
		assert.equal(addDays("2026-02-28", 1), "2026-03-01");
		assert.equal(addDays("2026-11-04", -4), "2026-10-31");
	});

	it("a card first answered after midnight still counts against the previous day's new quota", () => {
		const a = card();
		const reviews = [review(a.id, new Date(2026, 10, 5, 1, 0))];
		const lateNight = buildQueue(course(), [a], groupReviews(reviews, []), clockAt(new Date(2026, 10, 5, 2, 0)));
		assert.equal(lateNight.introducedToday, 1);
		const morning = buildQueue(course(), [a], groupReviews(reviews, []), clockAt(new Date(2026, 10, 5, 5, 0)));
		assert.equal(morning.introducedToday, 0);
	});

	it("a buried card stays out of the queue until its day, but still counts as a card", () => {
		const fresh = card({ buriedUntil: "2026-11-05" });
		const seen = card({ buriedUntil: "2026-11-05" });
		const other = card();
		const history = [review(seen.id, minutes(-60 * 24))]; // learning step long due
		const q = queueOf(course(), [fresh, seen, other], history);
		assert.deepEqual(q.new.map((i) => i.card.id), [other.id]);
		assert.equal(q.learning.length, 0);
		assert.equal(q.total, 3);
		// the next study day they are back
		const tomorrow = buildQueue(
			course(),
			[fresh, seen, other],
			groupReviews(history, []),
			clockAt(new Date(2026, 10, 5, 10, 0)),
		);
		assert.equal(tomorrow.new.length, 2);
		assert.equal(tomorrow.learning.length, 1);
	});

	it("an undone review no longer introduces the card or schedules it", () => {
		const a = card();
		const answered = review(a.id, minutes(-5));
		const undone: StudyReview = { ...review(a.id, minutes(-4)), undo: true };
		const before = queueOf(course(), [a], [answered]);
		assert.equal(before.introducedToday, 1);
		assert.equal(before.new.length, 0);
		const after = queueOf(course(), [a], [answered, undone]);
		assert.equal(after.introducedToday, 0);
		assert.deepEqual(after.new.map((i) => i.card.id), [a.id]);
	});

	it("itemForCard shows any card in the bucket it belongs to", () => {
		const a = card();
		const b = card();
		const by = groupReviews([review(a.id, minutes(-5))], []);
		assert.equal(itemForCard(b, by, {}).bucket, "new");
		assert.equal(itemForCard(b, by, {}).state, null);
		assert.equal(itemForCard(a, by, {}).bucket, "learning");
	});

	it("without an exam: default quota, core first, only the course's live cards", () => {
		const cards = [
			...Array.from({ length: 30 }, () => card()),
			card({ core: true }),
			card({ courseId: "other" }),
			card({ suspended: true }),
		];
		const q = queueOf(course(), cards);
		assert.equal(q.newQuota, DEFAULT_NEW_PER_DAY);
		assert.equal(q.new.length, DEFAULT_NEW_PER_DAY);
		assert.equal(q.new[0]?.card.core, true);
		assert.equal(q.total, 31);
		assert.equal(q.unseen, 31);
		assert.equal(q.daysLeft, null);
	});

	it("a manual newPerDay wins", () => {
		const q = queueOf(course({ newPerDay: 3 }), Array.from({ length: 10 }, () => card()));
		assert.equal(q.new.length, 3);
	});

	it("exam quota = ceil(remaining / (daysLeft - buffer)), fixed for the day", () => {
		const cards = Array.from({ length: 100 }, () => card({ exams: ["e1"] }));
		// 20 days left, 5 buffer → 15 days → ceil(100/15) = 7
		const c = course({ exams: [exam("e1", "2026-11-24")] });
		const q = queueOf(c, cards);
		assert.equal(q.daysLeft, 20);
		assert.deepEqual(q.nextExam, { id: "e1", name: "Exam e1", date: "2026-11-24", daysLeft: 20, bufferDays: 5 });
		assert.equal(q.newQuota, 7);
		// after introducing 3 today: remaining 97 + 3 introduced = 100 → quota unchanged, 4 left
		const reviews = cards.slice(0, 3).map((x) => review(x.id, minutes(-30)));
		const q2 = queueOf(c, cards, reviews);
		assert.equal(q2.introducedToday, 3);
		assert.equal(q2.newQuota, 7);
		assert.equal(q2.new.length, 4);
	});

	it("an exam that is over falls back to the default quota, and its cards are new cards like any other", () => {
		const q = queueOf(course({ exams: [exam("e1", "2026-10-20")] }), Array.from({ length: 40 }, () => card({ exams: ["e1"] })));
		assert.equal(q.daysLeft, null);
		assert.equal(q.nextExam, null);
		assert.equal(q.newQuota, DEFAULT_NEW_PER_DAY);
		assert.equal(q.new.length, DEFAULT_NEW_PER_DAY);
		assert.equal(q.waiting, 0);
	});

	it("an exam is ahead on its own day, and an archived one is not ahead at all", () => {
		const today = queueOf(course({ exams: [exam("e1", "2026-11-04")] }), [card({ exams: ["e1"] })]);
		assert.equal(today.daysLeft, 0);
		const archived = queueOf(course({ exams: [exam("e1", "2026-11-24", { archivedAt: "2026-11-01T00:00:00.000Z" })] }), [card({ exams: ["e1"] })]);
		assert.equal(archived.nextExam, null);
		assert.equal(archived.newQuota, DEFAULT_NEW_PER_DAY);
	});

	it("sums the quota of every exam ahead, each card counted for the nearest exam it belongs to", () => {
		const c = course({ exams: [exam("far", "2026-12-24"), exam("near", "2026-11-14", { bufferDays: 0 })] });
		// near: 10 days left, no buffer → 20 cards / 10 = 2 a day (the card of both exams counts here)
		// far: 50 days left, 5 buffer → 45 days → ceil(90 / 45) = 2 a day
		const cards = [
			...Array.from({ length: 19 }, () => card({ exams: ["near"] })),
			card({ exams: ["far"], inheritedExams: ["near"] }),
			...Array.from({ length: 90 }, () => card({ exams: ["far"] })),
		];
		const q = queueOf(c, cards);
		assert.equal(q.nextExam?.id, "near");
		assert.equal(q.newQuota, 4);
		// the nearest exam's cards come first
		assert.ok(q.new.every((i) => i.card.exams?.includes("near") || i.card.inheritedExams?.includes("near")));
	});

	it("orders the new cards nearest exam first, core knowledge first within each", () => {
		const c = course({ newPerDay: 4, exams: [exam("far", "2026-12-24"), exam("near", "2026-11-14")] });
		const farCore = card({ exams: ["far"], core: true });
		const near1 = card({ exams: ["near"] });
		const nearCore = card({ exams: ["near"], core: true });
		const far1 = card({ exams: ["far"] });
		const q = queueOf(c, [farCore, near1, nearCore, far1]);
		assert.deepEqual(
			q.new.map((i) => i.card.id),
			[nearCore.id, near1.id, farCore.id, far1.id],
		);
	});

	it("while an exam is ahead, the new cards without one wait until after the last exam", () => {
		const c = course({ exams: [exam("a", "2026-11-14", { bufferDays: 0 }), exam("b", "2026-11-24", { bufferDays: 0 }), exam("old", "2026-10-01")] });
		const free = Array.from({ length: 6 }, () => card());
		const pastOnly = card({ exams: ["old"] });
		const forA = card({ exams: ["a"] });
		const q = queueOf(c, [...free, pastOnly, forA]);
		assert.deepEqual(
			q.new.map((i) => i.card.id),
			[forA.id],
		);
		assert.equal(q.waiting, 7);
		assert.equal(q.waitUntil?.id, "b");
		// a number of its own does not let them in either
		const own = queueOf({ ...c, newPerDay: 50 }, [...free, forA]);
		assert.deepEqual(
			own.new.map((i) => i.card.id),
			[forA.id],
		);
		// with no exam ahead they start: the default quota
		const after = buildQueue(c, [...free, forA], groupReviews([], []), clockAt(new Date(2026, 10, 25, 10)));
		assert.equal(after.waiting, 0);
		assert.equal(after.waitUntil, null);
		assert.equal(after.new.length, 7);
	});

	it("a card's schedule is fixed by its ledger: the same on every later day, and the button showed the real interval", () => {
		const a = card({ exams: ["e1"] });
		const c = course({ exams: [exam("e1", "2026-12-04")] }); // 30 days after NOW
		// learned on the intervals the buttons showed: now, 10 minutes later, 2 days later
		const ledger = [review(a.id, NOW), review(a.id, minutes(10)), review(a.id, days(2))];
		const dueOn = (offsetDays: number) => {
			const now = days(offsetDays);
			const q = buildQueue(c, [a], groupReviews(ledger, []), clockAt(now));
			return itemForCard(a, groupReviews(ledger, []), q.fsrsFor(a)).state!.due;
		};
		assert.equal(dueOn(2), dueOn(6));
		assert.equal(dueOn(2), dueOn(10));
	});

	it("the Good label under the answer buttons is the interval the card gets after answering Good", () => {
		const a = card({ exams: ["e1"] });
		const c = course({ exams: [exam("e1", "2026-12-04")] });
		const ledger = [review(a.id, NOW), review(a.id, minutes(10))];
		const at = days(2);
		const q = buildQueue(c, [a], groupReviews(ledger, []), clockAt(at));
		const item = itemForCard(a, groupReviews(ledger, []), q.fsrsFor(a));
		const label = previewIntervals(item, q, at)[3];
		const answered = [...ledger, review(a.id, at, 3)];
		assert.deepEqual(q.fsrsFor(a), { exams: ["2026-12-04"] });
		const after = itemForCard(a, groupReviews(answered, []), cardFsrsOptions(a, c));
		assert.equal(label, formatDelay(Date.parse(after.state!.due) - at.getTime()));
	});

	it("sorts reviews into learning (due now / ahead), review (due today) and not-due", () => {
		const a = card(); // reviewed 1 day ago, Good ×1 → learning step due 10 min later (past)
		const b = card(); // Again just now → due in ~1 minute → learn ahead
		const cards = [a, b];
		const reviews = [review(a.id, minutes(-60 * 24)), review(b.id, NOW, 1)];
		const q = queueOf(course(), cards, reviews);
		assert.equal(q.learning.length, 1);
		assert.equal(q.learning[0]?.card.id, a.id);
		assert.equal(q.learnAhead.length, 1);
		assert.equal(q.learnAhead[0]?.card.id, b.id);
		assert.equal(q.counts.learning, 2);
	});

	it("a graduated card is in review once its day has come, not before", () => {
		const a = card();
		// two Goods a day apart, long ago → graduated, interval far shorter than 300 days → overdue
		const history = [review(a.id, days(-400)), review(a.id, days(-399))];
		const overdue = queueOf(course(), [a], history);
		assert.equal(overdue.review.length, 1);
		assert.equal(overdue.review[0]?.state?.phase, 2);
		assert.equal(overdue.counts.review, 1);
		// an Easy five minutes ago pushes it past today
		const done = queueOf(course(), [a], [...history, review(a.id, minutes(-5), 4)]);
		assert.equal(done.review.length, 0);
	});

	/** Two Goods long ago: graduated into review, long overdue. */
	const dueReview = (id: string) => [review(id, days(-400)), review(id, days(-399))];

	/** The kinds in the order the mix hands them out, as if every card picked were answered and gone. */
	function drawMix(newCount: number, reviewCount: number): string {
		const fresh = Array.from({ length: newCount }, () => card());
		const old = Array.from({ length: reviewCount }, () => card());
		const q = queueOf(course(), [...fresh, ...old], old.flatMap((c) => dueReview(c.id)));
		let out = "";
		let step = 0;
		for (let item = pickNext(q, step); item; item = pickNext(q, ++step)) {
			if (item.bucket === "new") {
				q.new.shift();
				q.introducedToday++;
				out += "N";
			} else {
				q.review.shift();
				q.reviewedToday++;
				out += "R";
			}
		}
		return out;
	}

	it("new cards and reviews are one mix, spread in proportion as Anki spreads them", () => {
		// the example of Anki's own intersperser test: 3 of one kind, 8 of the other
		assert.equal(drawMix(8, 3), "NNRNNRNNRNN");
		assert.equal(drawMix(3, 8), "RRNRRNRRNRR");
		assert.equal(drawMix(4, 2), "NRNNRN");
		assert.equal(drawMix(2, 2), "RNRN", "a tie goes to the review, as in Anki");
		assert.equal(drawMix(3, 0), "NNN");
		assert.equal(drawMix(0, 2), "RR");
	});

	it("one card of the mix, then two learning cards, over and over; an empty slot takes the other kind", () => {
		const fresh = Array.from({ length: 4 }, () => card());
		const learn = Array.from({ length: 4 }, () => card());
		// one Good three hours ago: in learning and due, the first of them the longest
		const store = createMemoryStudyStore({ courses: [course()], cards: [...fresh, ...learn], reviews: learn.map((c, i) => review(c.id, minutes(-180 + i))) });
		const deps = { store, resolve: () => null };
		let out = "";
		const learned: string[] = [];
		let result = studyNext("k1", 0, NOW, deps);
		for (let i = 1; result.card && i <= 8; i++) {
			const id = result.card.id;
			const isLearning = learn.some((c) => c.id === id);
			if (isLearning) learned.push(id);
			out += isLearning ? "L" : "N";
			// Easy: whatever is answered leaves the queue
			result = studyAnswer({ courseId: "k1", cardId: id, grade: 4, step: result.step }, minutes(i), deps);
		}
		assert.equal(out, "NLLNLLNN");
		assert.deepEqual(learned, learn.map((c) => c.id), "the oldest learning card first");
		assert.equal(result.card, null);

		const onlyLearning = card();
		const q = queueOf(course(), [onlyLearning], [review(onlyLearning.id, minutes(-180))]);
		assert.equal(pickNext(q, 0)?.card.id, onlyLearning.id, "the mix is empty: a learning card");
		assert.equal(pickNext(queueOf(course(), []), 0), null);
	});

	/** The kinds of the first `n` steps: new (or review) against learning, with every card picked answered and gone. */
	function drawOrder(over: Partial<StudyCourse>, newCount: number, learningCount: number): string {
		const fresh = Array.from({ length: newCount }, () => card());
		const learn = Array.from({ length: learningCount }, () => card());
		const q = queueOf(course(over), [...fresh, ...learn], learn.map((c) => review(c.id, minutes(-180))));
		let out = "";
		let step = 0;
		for (let item = pickNext(q, step); item; item = pickNext(q, ++step)) {
			if (item.bucket === "learning") q.learning.shift();
			else {
				q.new.shift();
				q.introducedToday++;
			}
			out += item.bucket === "learning" ? "L" : "N";
		}
		return out;
	}

	it("a course sets its own two numbers; 0 lets the other kind go first", () => {
		assert.equal(drawOrder({}, 3, 4), "NLLNLLN", "unset: 1 and 2");
		assert.equal(drawOrder({ mixNew: 2, mixLearning: 1 }, 4, 2), "NNLNNL");
		assert.equal(drawOrder({ mixNew: 3 }, 5, 3), "NNNLLNNL", "the other number stays the default");
		assert.equal(drawOrder({ mixNew: 0, mixLearning: 1 }, 2, 3), "LLLNN", "learning cards first, as Anki does it");
		assert.equal(drawOrder({ mixNew: 1, mixLearning: 0 }, 3, 2), "NNNLL");
		assert.deepEqual(courseMix({ mixNew: 0, mixLearning: 0 }), { mixNew: 1, mixLearning: 2 });
		assert.deepEqual(courseMix({ mixNew: 99, mixLearning: -3 }), { mixNew: 20, mixLearning: 0 });
	});

	it("today's due reviews are counted from the answers, nothing else", () => {
		const due = card(); // a due review, answered today → counts
		const waiting = card(); // a due review, not answered yet
		const fresh = card(); // first answer today → a new card, not a review
		const relearn = card(); // still in learning before today
		const early = card(); // in review, but not due today (opened from a lesson)
		const reviews = [
			...dueReview(due.id),
			review(due.id, minutes(-30)),
			...dueReview(waiting.id),
			review(fresh.id, minutes(-20)),
			review(relearn.id, days(-2), 1),
			review(relearn.id, minutes(-20)),
			review(early.id, days(-3), 4),
			review(early.id, minutes(-10)),
		];
		const cards = [due, waiting, fresh, relearn, early];
		const q = queueOf(course(), cards, reviews);
		assert.equal(q.reviewedToday, 1);
		assert.equal(q.introducedToday, 1);
		// an undone answer is not counted
		const undone = queueOf(course(), cards, [...reviews, { ...review(due.id, minutes(-1)), undo: true }]);
		assert.equal(undone.reviewedToday, 0);
	});

	it("answering card after card keeps the spread, read from the ledger alone", () => {
		const fresh = Array.from({ length: 4 }, () => card());
		const old = Array.from({ length: 2 }, () => card());
		const store = createMemoryStudyStore({ courses: [course()], cards: [...fresh, ...old], reviews: old.flatMap((c) => dueReview(c.id)) });
		const deps = { store, resolve: () => null };
		let out = "";
		let shown = studyNext("k1", 0, NOW, deps).card;
		for (let i = 1; shown && i <= 6; i++) {
			out += old.some((c) => c.id === shown!.id) ? "R" : "N";
			// Easy: a new card goes straight to review, so no learning card comes in between
			shown = studyAnswer({ courseId: "k1", cardId: shown.id, grade: 4 }, minutes(i), deps).card;
		}
		assert.equal(out, "NRNNRN");
		assert.equal(shown, null);
	});

	it("learn-ahead cards are the last resort", () => {
		const b = card();
		const q = queueOf(course(), [b], [review(b.id, NOW, 1)]);
		assert.equal(q.learning.length, 0);
		assert.equal(pickNext(q, 0)?.card.id, b.id);
	});

	it("course overviews count per course", () => {
		const cards = [card(), card(), card({ courseId: "k2" })];
		const out = courseOverviews([course(), course({ id: "k2", name: "Physio" })], cards, [], clock);
		assert.deepEqual(
			out.map((o) => [o.course.id, o.counts.new, o.total]),
			[
				["k1", 2, 2],
				["k2", 1, 1],
			],
		);
	});

	it("formats delays like Anki's buttons", () => {
		assert.equal(formatDelay(30_000), "<1m");
		assert.equal(formatDelay(10 * 60_000), "10m");
		assert.equal(formatDelay(3 * 3_600_000), "3h");
		assert.equal(formatDelay(4 * 86_400_000), "4d");
		assert.equal(formatDelay(45 * 86_400_000), "1.5mo");
		assert.equal(formatDelay(800 * 86_400_000), "2.2y");
	});

	it("previews an interval for every grade, growing from Again to Easy", () => {
		const a = card();
		const q = queueOf(course(), [a]);
		const item = pickNext(q, 0)!;
		const labels = previewIntervals(item, q, NOW);
		assert.deepEqual(Object.keys(labels), ["1", "2", "3", "4"]);
		assert.equal(labels[1], "1m");
		assert.match(labels[4], /d$/); // Easy graduates to days
	});
});
