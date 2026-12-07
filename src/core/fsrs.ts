/**
 * FSRS — the review-ledger fold (contracts/study.ts)
 *
 * Thin pure wrapper over `ts-fsrs` (the reference TypeScript implementation
 * of the algorithm Anki uses). A card's state is DERIVED: `replay` folds its
 * review lines in time order, so a parameter change re-derives every card.
 * Fuzz is off — the same ledger must always give the same schedule.
 *
 * Exam mode (`FsrsOptions.exams`): each review is limited by the days left on the day OF THAT REVIEW to the nearest exam on or after
 * that day (deadline.ts examIntervalCaps), never by today's date — so the interval a button showed is the interval the card gets, and
 * the schedule does not move from day to day. From the day after the card's last exam on, reviews are not limited.
 */

import { Rating, State, createEmptyCard, fsrs, type Card, type Grade } from "ts-fsrs";
import type { StudyCardState, StudyGrade, StudyPhase, StudyReview } from "./contracts/study.ts";
import { boostedRetention, daysUntil, examIntervalCaps } from "./deadline.ts";
import { localDay } from "./study-day.ts";

export interface FsrsOptions {
	/** Target recall probability at review time, 0.7–0.97 (Anki default 0.9). */
	desiredRetention?: number;
	/** Longest interval in days. */
	maximumInterval?: number;
	/**
	 * The exam days "YYYY-MM-DD" of the card (core/exams.ts cardFsrsOptions). A review on or before one of them is limited by the days
	 * left on its own day to the nearest of them (a quarter, never past that exam) and aims a little higher in the last week; a review
	 * after the last one is not limited.
	 */
	exams?: readonly string[];
}

/** The days left on `day` to the nearest exam of `exams` on or after it; null = none ahead. */
function daysToNearestExam(exams: readonly string[] | undefined, day: string): number | null {
	let nearest: string | null = null;
	for (const e of exams ?? []) if (e >= day && (nearest === null || e < nearest)) nearest = e;
	return nearest === null ? null : daysUntil(nearest, day);
}

const GRADE: Record<StudyGrade, Grade> = {
	1: Rating.Again,
	2: Rating.Hard,
	3: Rating.Good,
	4: Rating.Easy,
};

const schedulers = new Map<string, ReturnType<typeof fsrs>>();

/** One scheduler per option pair — a replay builds one per review otherwise. */
function scheduler(opts: FsrsOptions) {
	const retention = opts.desiredRetention ?? 0.9;
	const maxInterval = opts.maximumInterval ?? 36500;
	const key = `${retention}|${maxInterval}`;
	let s = schedulers.get(key);
	if (!s) {
		s = fsrs({ enable_fuzz: false, request_retention: retention, maximum_interval: maxInterval });
		schedulers.set(key, s);
	}
	return s;
}

function toCard(s: StudyCardState): Card {
	return {
		due: new Date(s.due),
		stability: s.stability,
		difficulty: s.difficulty,
		elapsed_days: 0,
		scheduled_days: s.scheduledDays,
		learning_steps: s.learningSteps,
		reps: s.reps,
		lapses: s.lapses,
		state: s.phase,
		last_review: s.lastReview ? new Date(s.lastReview) : undefined,
	} as Card;
}

function toState(cardId: string, c: Card): StudyCardState {
	return {
		cardId,
		phase: c.state as StudyPhase,
		due: c.due.toISOString(),
		stability: c.stability,
		difficulty: c.difficulty,
		scheduledDays: c.scheduled_days,
		reps: c.reps,
		lapses: c.lapses,
		lastReview: c.last_review?.toISOString(),
		learningSteps: c.learning_steps,
	};
}

/** The state of a card that was never reviewed: due at `now`. */
export function newCardState(cardId: string, now: Date): StudyCardState {
	return toState(cardId, createEmptyCard(now));
}

const DAY_MS = 86_400_000;
const PASSING_CAP = { 2: "hard", 3: "good", 4: "easy" } as const;

/** Apply one review to a state (null = a new card). */
export function applyReview(
	cardId: string,
	prev: StudyCardState | null,
	grade: StudyGrade,
	at: Date,
	opts: FsrsOptions = {},
): StudyCardState {
	const card = prev ? toCard(prev) : createEmptyCard(at);
	// the days left on the day of THIS review; null = no exam, or every exam is over
	const left = daysToNearestExam(opts.exams, localDay(at));
	if (left === null) return toState(cardId, scheduler(opts).next(card, at, GRADE[grade]).card);
	const next = scheduler({ ...opts, desiredRetention: boostedRetention(opts.desiredRetention ?? 0.9, left) }).next(card, at, GRADE[grade]).card;
	// only a card that goes (back) to review has an interval in days; learning steps are minutes and stay as they are
	if (next.state === State.Review && grade > 1) {
		const cap = examIntervalCaps(left)[PASSING_CAP[grade as 2 | 3 | 4]];
		if (next.scheduled_days > cap) return toState(cardId, { ...next, scheduled_days: cap, due: new Date(at.getTime() + cap * DAY_MS) });
	}
	return toState(cardId, next);
}

/** One card's review lines in time order with every UNDO line and the review it
 *  cancels removed (an undo with nothing left to cancel is ignored). */
export function effectiveReviews(reviews: readonly StudyReview[]): StudyReview[] {
	const kept: StudyReview[] = [];
	for (const r of [...reviews].sort((a, b) => a.at.localeCompare(b.at))) {
		if (r.undo) kept.pop();
		else kept.push(r);
	}
	return kept;
}

/** Fold a card's reviews (any order) into its current state; null = none. */
export function replay(
	cardId: string,
	reviews: readonly StudyReview[],
	opts: FsrsOptions = {},
): StudyCardState | null {
	let state: StudyCardState | null = null;
	for (const r of effectiveReviews(reviews.filter((x) => x.cardId === cardId))) {
		state = applyReview(cardId, state, r.grade, new Date(r.at), opts);
	}
	return state;
}

/** Probability of recall at `now` (0 for a card never reviewed). */
export function retrievability(state: StudyCardState | null, now: Date): number {
	if (!state || !state.lastReview) return 0;
	return scheduler({}).retrievability(toCard(state), now);
}

/** What each of the four grades WOULD do to a card right now (the interval
 *  preview under the answer buttons); nothing is stored. */
export function previewGrades(
	cardId: string,
	prev: StudyCardState | null,
	at: Date,
	opts: FsrsOptions = {},
): Record<StudyGrade, StudyCardState> {
	return {
		1: applyReview(cardId, prev, 1, at, opts),
		2: applyReview(cardId, prev, 2, at, opts),
		3: applyReview(cardId, prev, 3, at, opts),
		4: applyReview(cardId, prev, 4, at, opts),
	};
}
