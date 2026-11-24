import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { StudyCard, StudyCourse, StudyReview } from "../src/core/contracts/study.ts";
import {
	DEFAULT_NEW_PER_DAY,
	addDays,
	buildQueue,
	clockAt,
	courseFsrsOptions,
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
	buildQueue(c, cards, groupReviews(reviews), clock);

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
		const lateNight = buildQueue(course(), [a], groupReviews(reviews), clockAt(new Date(2026, 10, 5, 2, 0)));
		assert.equal(lateNight.introducedToday, 1);
		const morning = buildQueue(course(), [a], groupReviews(reviews), clockAt(new Date(2026, 10, 5, 5, 0)));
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
			groupReviews(history),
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
		const by = groupReviews([review(a.id, minutes(-5))]);
		assert.equal(itemForCard(b, by, {}).bucket, "new");
		assert.equal(itemForCard(b, by, {}).state, null);
		assert.equal(itemForCard(a, by, {}).bucket, "learning");
	});

	it("without a deadline: default quota, core first, only the course's live cards", () => {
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

	it("deadline quota = ceil(remaining / (daysLeft - buffer)), fixed for the day", () => {
		const cards = Array.from({ length: 100 }, () => card());
		// 20 days left, 5 buffer → 15 days → ceil(100/15) = 7
		const c = course({ deadline: "2026-11-24" });
		const q = queueOf(c, cards);
		assert.equal(q.daysLeft, 20);
		assert.equal(q.newQuota, 7);
		// after introducing 3 today: remaining 97 + 3 introduced = 100 → quota unchanged, 4 left
		const reviews = cards.slice(0, 3).map((x) => review(x.id, minutes(-30)));
		const q2 = queueOf(c, cards, reviews);
		assert.equal(q2.introducedToday, 3);
		assert.equal(q2.newQuota, 7);
		assert.equal(q2.new.length, 4);
	});

	it("an expired deadline (buffer included) falls back to the default quota", () => {
		const q = queueOf(course({ deadline: "2026-10-20" }), Array.from({ length: 40 }, () => card()));
		assert.equal(q.daysLeft, null);
		assert.equal(q.newQuota, DEFAULT_NEW_PER_DAY);
	});

	it("a course with a deadline hands the exam day to the review fold, one without hands nothing", () => {
		assert.deepEqual(courseFsrsOptions(course()), {});
		assert.deepEqual(courseFsrsOptions(course({ deadline: "2027-03-01" })), { exam: "2027-03-01" });
		// the options do not depend on today: an exam that is over still hands its day (earlier reviews keep their limits)
		assert.deepEqual(courseFsrsOptions(course({ deadline: "2026-10-20" })), { exam: "2026-10-20" });
	});

	it("a card's schedule is fixed by its ledger: the same on every later day, and the button showed the real interval", () => {
		const a = card();
		const c = course({ deadline: "2026-12-04" }); // 30 days after NOW
		// learned on the intervals the buttons showed: now, 10 minutes later, 2 days later
		const ledger = [review(a.id, NOW), review(a.id, minutes(10)), review(a.id, days(2))];
		const dueOn = (offsetDays: number) => {
			const now = days(offsetDays);
			const q = buildQueue(c, [a], groupReviews(ledger), clockAt(now));
			return itemForCard(a, groupReviews(ledger), q.fsrs).state!.due;
		};
		assert.equal(dueOn(2), dueOn(6));
		assert.equal(dueOn(2), dueOn(10));
	});

	it("the Good label under the answer buttons is the interval the card gets after answering Good", () => {
		const a = card();
		const c = course({ deadline: "2026-12-04" });
		const ledger = [review(a.id, NOW), review(a.id, minutes(10))];
		const at = days(2);
		const q = buildQueue(c, [a], groupReviews(ledger), clockAt(at));
		const item = itemForCard(a, groupReviews(ledger), q.fsrs);
		const label = previewIntervals(item, q, at)[3];
		const answered = [...ledger, review(a.id, at, 3)];
		const after = itemForCard(a, groupReviews(answered), courseFsrsOptions(c));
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

	it("pattern: new, new, learning — and falls back when a kind is empty", () => {
		const learn1 = card();
		const learn2 = card();
		const fresh = Array.from({ length: 4 }, () => card());
		const reviews = [review(learn1.id, minutes(-60 * 3)), review(learn2.id, minutes(-60 * 3))];
		const q = queueOf(course(), [learn1, learn2, ...fresh], reviews);
		assert.equal(q.learning.length, 2);
		assert.equal(pickNext(q, 0)?.bucket, "new");
		assert.equal(pickNext(q, 1)?.bucket, "new");
		assert.equal(pickNext(q, 2)?.bucket, "learning");
		assert.equal(pickNext(q, 3)?.bucket, "new");

		const onlyLearning = queueOf(course(), [learn1], [review(learn1.id, minutes(-60 * 3))]);
		assert.equal(pickNext(onlyLearning, 0)?.bucket, "learning"); // wanted new is empty → learning
		const nothing = queueOf(course(), []);
		assert.equal(pickNext(nothing, 0), null);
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
