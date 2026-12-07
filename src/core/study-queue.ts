/**
 * Study queue — what to review next in one course
 *
 * PURE: cards + review ledger + a clock in, the next card out. Nothing is
 * stored; the whole queue is re-derived from the ledgers on every call (a
 * card's FSRS state is a fold of its reviews, see fsrs.ts), so the browser
 * only has to carry a step counter.
 *
 * Rules, ported from the Anki add-ons the user ran:
 *  - one course per session, courses are never mixed;
 *  - Deadline Scheduler, per exam (2026-12: a course has exams, a card belongs to some, core/exams.ts): each unseen card counts
 *    for the nearest exam ahead it belongs to; per exam the new cards per day are ceil(remaining / (daysLeft - buffer)),
 *    recomputed from what is still unlearned (the day's quota is fixed at day start: remaining + introduced today), and the
 *    course's quota is their sum. While an exam of the course is ahead, cards without one wait; with none ahead the course
 *    takes its own number (or DEFAULT_NEW_PER_DAY). A manual number replaces the automatic one either way. New cards come
 *    nearest exam first, core knowledge first within it; the longest review interval shrinks with the days left to the card's
 *    exam (a quarter of them) and never reaches past it, retention is boosted shortly before it;
 *  - the order (2026-11-30): `mixNew` cards of the mix, then `mixLearning` learning cards that are due (oldest first),
 *    over and over; each course sets the two numbers, 1 and 2 when it does not. The mix is today's new cards and due
 *    reviews as ONE, spread in proportion as Anki's "mix with reviews" does it; its place is read from today's answers.
 *    An empty slot takes the other kind; learning cards due within the learn-ahead window only when nothing else is left.
 */

import type {
	StudyCard,
	StudyCardState,
	StudyCourse,
	StudyGrade,
	StudyNextExam,
	StudyQueueCounts,
	StudyReview,
	StudySubdeck,
} from "./contracts/study.ts";
import { cardFsrsOptions, examView, governingExam, upcomingExams } from "./exams.ts";
import { daysUntil, effectiveQuota, newCardsPerDay } from "./deadline.ts";
import { isArchived } from "./card-archive.ts";
import { resetTimes } from "./card-progress.ts";
import { effectiveReviews, previewGrades, replay, type FsrsOptions } from "./fsrs.ts";
import { addDays, DAY_ROLLOVER_HOUR, endOfStudyDay, localDay } from "./study-day.ts";
import { courseSubdecks, isDeactivated } from "./subdecks.ts";

// the study-day helpers live in study-day.ts (fsrs.ts needs them too); the rest of the app keeps importing them from here
export { addDays, DAY_ROLLOVER_HOUR, endOfStudyDay, localDay };

/** New cards per day for a course without an exam ahead or a number of its own. */
export const DEFAULT_NEW_PER_DAY = 20;
/** A card in learning that is due within this many minutes may be shown early when nothing else is left. */
export const LEARN_AHEAD_MINUTES = 20;
/** The study order of a course that sets none: one card of the mix (new or due review), then two due learning cards. */
export const DEFAULT_MIX_NEW = 1;
export const DEFAULT_MIX_LEARNING = 2;
/** The largest of either number. */
export const MIX_MAX = 20;

/** The course's two numbers, each 0–`MIX_MAX`, the default when absent; two zeros say nothing, so they mean the default. */
export function courseMix(course: Pick<StudyCourse, "mixNew" | "mixLearning">): { mixNew: number; mixLearning: number } {
	const clean = (v: number | undefined, fallback: number) => (v === undefined || !Number.isFinite(v) ? fallback : Math.min(MIX_MAX, Math.max(0, Math.trunc(v))));
	const mixNew = clean(course.mixNew, DEFAULT_MIX_NEW);
	const mixLearning = clean(course.mixLearning, DEFAULT_MIX_LEARNING);
	return mixNew + mixLearning === 0 ? { mixNew: DEFAULT_MIX_NEW, mixLearning: DEFAULT_MIX_LEARNING } : { mixNew, mixLearning };
}
export type QueueBucket = "new" | "learning" | "review";

export interface QueueClock {
	now: Date;
	/** The study day of `now`, "YYYY-MM-DD" (the day rolls over at DAY_ROLLOVER_HOUR). */
	today: string;
}

/** The clock for a moment (local time zone of the runtime). */
export function clockAt(now: Date): QueueClock {
	return { now, today: localDay(now) };
}

export interface QueueItem {
	card: StudyCard;
	/** Derived FSRS state; null = never reviewed. */
	state: StudyCardState | null;
	bucket: QueueBucket;
}

export type QueueCounts = StudyQueueCounts;

export interface CourseQueue {
	course: StudyCourse;
	/** Learning / relearning cards due now, oldest first. */
	learning: QueueItem[];
	/** Learning cards due within the learn-ahead window (shown only when nothing else is left). */
	learnAhead: QueueItem[];
	/** Review cards due by the end of today, most overdue first. */
	review: QueueItem[];
	/** Today's new cards still to introduce: core first, then card order. */
	new: QueueItem[];
	counts: QueueCounts;
	/** New cards already introduced today / today's quota. */
	introducedToday: number;
	newQuota: number;
	/** Due reviews already answered today: with `introducedToday`, how far the mix of new cards and reviews has got. */
	reviewedToday: number;
	/** Live (unsuspended) cards of the course whose subdeck is on. */
	total: number;
	/** Unseen cards in total (not just today's share). */
	unseen: number;
	/** The course's nearest exam ahead (today's included), else null; `daysLeft` is its days left. */
	nextExam: StudyNextExam | null;
	daysLeft: number | null;
	/** Unseen cards without an exam ahead that wait while an exam of the course is ahead, and the last such exam (after it they start). */
	waiting: number;
	waitUntil: StudyNextExam | null;
	/** The FSRS options of a card of the course (its exam days, core/exams.ts). */
	fsrsFor(card: StudyCard): FsrsOptions;
}

/**
 * Reviews by card, undo pairs already cancelled (see effectiveReviews). A card that began again ("Start as new", core/card-progress.ts)
 * keeps only the reviews from its `resetAt` on: the ones before it are still in the ledger but are not what its schedule is made of. `cards`
 * is required so that no reader can forget it.
 */
export function groupReviews(reviews: readonly StudyReview[], cards: readonly Pick<StudyCard, "id" | "resetAt">[]): Map<string, StudyReview[]> {
	const since = resetTimes(cards);
	const raw = new Map<string, StudyReview[]>();
	for (const r of reviews) {
		const from = since.get(r.cardId);
		if (from !== undefined && !(Date.parse(r.at) >= from)) continue;
		const list = raw.get(r.cardId);
		if (list) list.push(r);
		else raw.set(r.cardId, [r]);
	}
	return new Map([...raw].map(([id, list]) => [id, effectiveReviews(list)]));
}

/** Was the card answered today as a due review: when the day began it was in the review phase and due by the day's end? */
function answeredDueReview(cardId: string, reviews: readonly StudyReview[], today: string, dayEnd: number, opts: FsrsOptions): boolean {
	const earlier = reviews.filter((r) => localDay(new Date(r.at)) < today);
	if (earlier.length === reviews.length) return false; // not answered today
	const state = replay(cardId, earlier, opts);
	return state !== null && state.phase === 2 && Date.parse(state.due) <= dayEnd;
}

/**
 * Build one course's queue from the full ledgers (cards of other courses are ignored). Every review of a card is limited by the
 * days left on ITS OWN day to the card's exam (fsrs.ts, core/exams.ts cardFsrsOptions): a card's schedule is a fixed function of
 * its ledger, the button labels are the real intervals, and nothing drifts from day to day.
 */
export function buildQueue(
	course: StudyCourse,
	cards: readonly StudyCard[],
	reviewsByCard: ReadonlyMap<string, readonly StudyReview[]>,
	clock: QueueClock,
): CourseQueue {
	const fsrsFor = (card: StudyCard) => cardFsrsOptions(card, course);
	const upcoming = upcomingExams(course, clock.today);
	/** The exam ahead each unseen or newly started card is learned for (null = none ahead). */
	const examOf = (card: StudyCard) => governingExam(card, upcoming);
	const introducedFor = new Map<string, number>();
	const dueNow = clock.now.getTime();
	const aheadUntil = dueNow + LEARN_AHEAD_MINUTES * 60_000;
	const dayEnd = endOfStudyDay(clock.now).getTime();

	const learning: QueueItem[] = [];
	const learnAhead: QueueItem[] = [];
	const review: QueueItem[] = [];
	const unseenCards: StudyCard[] = [];
	let total = 0;
	let introducedToday = 0;
	let reviewedToday = 0;

	for (const card of cards) {
		// a switched-off subdeck (and an archived card) is left out like a suspended card: not counted, not due, not part of the new-cards plan
		if (card.courseId !== course.id || card.suspended || isArchived(card) || isDeactivated(course, card)) continue;
		total++;
		const reviews = reviewsByCard.get(card.id);
		const fsrsOpts = fsrsFor(card);
		const state = reviews && reviews.length > 0 ? replay(card.id, reviews, fsrsOpts) : null;
		if (!state) {
			unseenCards.push(card);
			continue;
		}
		const first = reviews!.reduce((min, r) => (r.at < min ? r.at : min), reviews![0]!.at);
		if (localDay(new Date(first)) === clock.today) {
			introducedToday++;
			const exam = examOf(card);
			if (exam) introducedFor.set(exam.id, (introducedFor.get(exam.id) ?? 0) + 1);
		} else if (answeredDueReview(card.id, reviews!, clock.today, dayEnd, fsrsOpts)) reviewedToday++;
		// a buried card is counted but not offered until its day
		if (card.buriedUntil && card.buriedUntil > clock.today) continue;
		const due = Date.parse(state.due);
		if (state.phase === 1 || state.phase === 3) {
			if (due <= dueNow) learning.push({ card, state, bucket: "learning" });
			else if (due <= aheadUntil) learnAhead.push({ card, state, bucket: "learning" });
		} else if (state.phase === 2 && due <= dayEnd) {
			review.push({ card, state, bucket: "review" });
		}
	}

	const byDue = (a: QueueItem, b: QueueItem) => Date.parse(a.state!.due) - Date.parse(b.state!.due);
	learning.sort(byDue);
	learnAhead.sort(byDue);
	review.sort(byDue);

	const unseen = unseenCards.length;
	const nextExam = upcoming[0] ? examView(upcoming[0], clock.today) : null;
	// the unseen cards each exam ahead is learned for; while an exam is ahead, the cards without one wait
	const rank = new Map(upcoming.map((e, i) => [e.id, i]));
	const unseenFor = new Map<string, number>();
	let waiting = 0;
	for (const card of unseenCards) {
		const exam = examOf(card);
		if (exam) unseenFor.set(exam.id, (unseenFor.get(exam.id) ?? 0) + 1);
		else if (nextExam) waiting++;
	}
	const examQuota = (e: (typeof upcoming)[number]) =>
		newCardsPerDay((unseenFor.get(e.id) ?? 0) + (introducedFor.get(e.id) ?? 0), daysUntil(e.date, clock.today), e.bufferDays);
	const newQuota =
		nextExam === null
			? (course.newPerDay ?? DEFAULT_NEW_PER_DAY)
			: effectiveQuota(
					upcoming.reduce((sum, e) => sum + examQuota(e), 0),
					course.newPerDay,
				);
	const todaysNew = Math.max(0, newQuota - introducedToday);
	// nearest exam first, then core knowledge first; Array#sort is stable, so card order holds within each group
	const examRank = (card: StudyCard) => {
		const exam = examOf(card);
		return exam ? rank.get(exam.id)! : upcoming.length;
	};
	const newItems = unseenCards
		.filter((card) => !(card.buriedUntil && card.buriedUntil > clock.today))
		.filter((card) => nextExam === null || examOf(card) !== null)
		.map((card): QueueItem => ({ card, state: null, bucket: "new" }))
		.sort((a, b) => examRank(a.card) - examRank(b.card) || Number(b.card.core) - Number(a.card.core))
		.slice(0, todaysNew);
	const last = upcoming.at(-1);

	return {
		course,
		learning,
		learnAhead,
		review,
		new: newItems,
		counts: {
			new: newItems.length,
			learning: learning.length + learnAhead.length,
			review: review.length,
		},
		introducedToday,
		newQuota,
		reviewedToday,
		total,
		unseen,
		nextExam,
		daysLeft: nextExam ? nextExam.daysLeft : null,
		waiting,
		waitUntil: waiting > 0 && last ? examView(last, clock.today) : null,
		fsrsFor,
	};
}

/** A specific card as a queue item, wherever it stands (undo and edit show a card the queue would not pick). */
export function itemForCard(
	card: StudyCard,
	reviewsByCard: ReadonlyMap<string, readonly StudyReview[]>,
	fsrs: FsrsOptions,
): QueueItem {
	const reviews = reviewsByCard.get(card.id);
	const state = reviews && reviews.length > 0 ? replay(card.id, reviews, fsrs) : null;
	const bucket: QueueBucket = !state ? "new" : state.phase === 2 ? "review" : "learning";
	return { card, state, bucket };
}

/**
 * Does the mix go on with a new card? Anki spreads the shorter of the two lists evenly through the longer one: with N new
 * cards and R reviews for the whole day, a new card is next while (new done + 1) × (R + 1) < (reviews done + 1) × (N + 1).
 */
function newIsNext(queue: CourseQueue): boolean {
	const newForDay = queue.introducedToday + queue.new.length;
	const reviewsForDay = queue.reviewedToday + queue.review.length;
	return (queue.introducedToday + 1) * (reviewsForDay + 1) < (queue.reviewedToday + 1) * (newForDay + 1);
}

/** The next card for step `step` (0 = first card of the session), or null when the course is done for today. */
export function pickNext(queue: CourseQueue, step: number): QueueItem | null {
	const { mixNew, mixLearning } = courseMix(queue.course);
	const mixTurn = Math.abs(Math.trunc(step)) % (mixNew + mixLearning) < mixNew;
	const fresh = queue.new[0];
	const due = queue.review[0];
	const mix = fresh && due ? (newIsNext(queue) ? fresh : due) : (fresh ?? due);
	const learning = queue.learning[0];
	return (mixTurn ? (mix ?? learning) : (learning ?? mix)) ?? queue.learnAhead[0] ?? null;
}

export interface CourseOverview {
	course: StudyCourse;
	counts: QueueCounts;
	total: number;
	newQuota: number;
	nextExam: StudyNextExam | null;
	daysLeft: number | null;
	waiting: number;
	waitUntil: StudyNextExam | null;
	/** Of `total`, the cards never answered. */
	unseen: number;
	/** Every subdeck of the course with its card counts, the switched-off ones too. */
	subdecks: StudySubdeck[];
}

/** Counts per course for the "which course?" screen. */
export function courseOverviews(
	courses: readonly StudyCourse[],
	cards: readonly StudyCard[],
	reviews: readonly StudyReview[],
	clock: QueueClock,
): CourseOverview[] {
	const byCard = groupReviews(reviews, cards);
	return courses.map((course) => {
		const q = buildQueue(course, cards, byCard, clock);
		return {
			course,
			counts: q.counts,
			total: q.total,
			newQuota: q.newQuota,
			nextExam: q.nextExam,
			daysLeft: q.daysLeft,
			waiting: q.waiting,
			waitUntil: q.waitUntil,
			unseen: q.unseen,
			subdecks: courseSubdecks(course, cards, byCard),
		};
	});
}

// ─── interval preview under the answer buttons ───────────────────────────────

/** "10m", "3h", "4d", "1.2mo", "2.1y" — Anki's button labels. */
export function formatDelay(ms: number): string {
	const trim = (n: number) => String(Math.round(n * 10) / 10);
	const minutes = ms / 60_000;
	if (minutes < 1) return "<1m";
	if (minutes < 60) return `${Math.round(minutes)}m`;
	const hours = minutes / 60;
	if (hours < 24) return `${Math.round(hours)}h`;
	const days = hours / 24;
	if (days < 30) return `${Math.round(days)}d`;
	if (days < 365) return `${trim(days / 30)}mo`;
	return `${trim(days / 365)}y`;
}

/** Label per grade for a card shown now. */
export function previewIntervals(item: QueueItem, queue: CourseQueue, now: Date): Record<StudyGrade, string> {
	const states = previewGrades(item.card.id, item.state, now, queue.fsrsFor(item.card));
	const label = (g: StudyGrade) => formatDelay(Date.parse(states[g].due) - now.getTime());
	return { 1: label(1), 2: label(2), 3: label(3), 4: label(4) };
}
