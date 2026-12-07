/**
 * The study engine: the queue, the answer, the card faces (Learnbox 2.0, Slice 10c).
 *
 * PURE. It was the server's study service; it moved here so the very same code runs on the Mac (server/study.ts, the
 * desktop review screen) and on the phone (its own copy of the cards, offline). Everything it touches comes in
 * through `StudyEngineDeps`: the ledgers behind the `StudyStore` port and a media resolver (the Mac reads files,
 * the phone reads what it has downloaded).
 *
 * Stateless — every call re-derives the queue from the ledgers (core/study-queue.ts); the browser only carries a
 * `step` counter, the session's place in the course's order of new and learning cards. Card HTML is rendered here (core/study-render.ts) with the media
 * inlined as data: URIs: the card lives in a sandboxed iframe, so it could not fetch them over HTTP anyway.
 */

import type { StudyCard, StudyCardView, StudyCourseSummary, StudyGrade, StudyNextResult } from "./contracts/study.ts";
import type { StudyStore } from "./ports.ts";
import { cardArchived, cardRestored, isArchived } from "./card-archive.ts";
import { courseColor } from "./course-color.ts";
import { overExams } from "./exam-archive.ts";
import { examChoices } from "./exams.ts";
import { effectiveReviews } from "./fsrs.ts";
import { reviewCounts } from "./card-progress.ts";
import {
	addDays,
	buildQueue,
	clockAt,
	courseOverviews,
	groupReviews,
	itemForCard,
	pickNext,
	previewIntervals,
	type CourseQueue,
	type QueueItem,
} from "./study-queue.ts";
import { renderFace, type MediaResolver } from "./study-render.ts";

/** A bad request (unknown course/card, bad grade); routes map it to 404/400. */
export class StudyInputError extends Error {
	constructor(
		message: string,
		readonly status: 400 | 404 | 409,
	) {
		super(message);
		this.name = "StudyInputError";
	}
}

export interface StudyEngineDeps {
	store: StudyStore;
	/** Media file name → a `data:` URI, or null when the file is missing (see core/study-render.ts). */
	resolve: MediaResolver;
}

/** Courses with their queue counts, for the "which course?" screen. */
export function studyCourses(now: Date, deps: StudyEngineDeps, opts: { includeArchived?: boolean } = {}): StudyCourseSummary[] {
	const clock = clockAt(now);
	const overviews = courseOverviews(deps.store.readCourses(), deps.store.readCards(), deps.store.readReviews(), clock);
	// A course in the archive (Learnbox 2.0, 2026-12) leaves the list, but every colour is worked out from the place in the FULL list first,
	// so archiving one course never recolours the others.
	const placed = overviews.map((o, index) => ({ o, index }));
	return placed.filter(({ o }) => opts.includeArchived || !o.course.archivedAt).map(({ o, index }) => {
		const over = overExams(o.course, clock.today);
		return {
			id: o.course.id,
			name: o.course.name,
			exams: examChoices(o.course),
			...(o.nextExam ? { nextExam: o.nextExam } : {}),
			...(over.length > 0 ? { overExams: over } : {}),
			daysLeft: o.daysLeft,
			waiting: o.waiting,
			...(o.waitUntil ? { waitUntil: o.waitUntil } : {}),
			total: o.total,
			counts: o.counts,
			newQuota: o.newQuota,
			subdecks: o.subdecks,
			unseen: o.unseen,
			color: courseColor(o.course, index),
			...(o.course.archivedAt ? { archivedAt: o.course.archivedAt } : {}),
		};
	});
}

/** Cards of the same note (other than `card` itself): an Anki note, or the cards of one PDF / lesson
 *  draft (both directions, the gaps of one figure or sentence), or the two directions of a card typed in
 *  by hand; a card without a shared note has none. */
export function siblingsOf(card: StudyCard, cards: readonly StudyCard[]): StudyCard[] {
	const origin = card.origin;
	if (origin.kind === "anki-import") {
		return cards.filter((c) => c.id !== card.id && c.origin.kind === "anki-import" && c.origin.noteId === origin.noteId);
	}
	if ((origin.kind === "pdf" || origin.kind === "graph") && origin.jobId && origin.draftId) {
		return cards.filter((c) => c.id !== card.id && c.origin.kind === origin.kind && c.origin.jobId === origin.jobId && c.origin.draftId === origin.draftId);
	}
	if (origin.kind === "manual" && origin.noteId) {
		return cards.filter((c) => c.id !== card.id && c.origin.kind === "manual" && c.origin.noteId === origin.noteId);
	}
	return [];
}

function view(
	item: QueueItem,
	queue: CourseQueue,
	cards: readonly StudyCard[],
	now: Date,
	resolve: MediaResolver,
): StudyCardView {
	const front = renderFace(item.card, "front", resolve);
	const back = renderFace(item.card, "back", resolve);
	return {
		id: item.card.id,
		kind: item.card.kind,
		bucket: item.bucket,
		core: item.card.core,
		topic: item.card.topic,
		front: front.html,
		back: back.html,
		split: front.split,
		fields: item.card.fields,
		siblings: siblingsOf(item.card, cards).length,
		intervals: previewIntervals(item, queue, now),
	};
}

/**
 * The state of a course after a change: the queue's pick for `step`, or — when
 * `showCardId` is given (undo, edit, restore) — exactly that card.
 */
function nextResult(
	courseId: string,
	step: number,
	now: Date,
	deps: StudyEngineDeps,
	showCardId?: string,
): StudyNextResult {
	const course = deps.store.readCourses().find((c) => c.id === courseId);
	if (!course) throw new StudyInputError("Unknown course", 404);
	const cards = deps.store.readCards();
	const reviews = groupReviews(deps.store.readReviews(), cards);
	const queue = buildQueue(course, cards, reviews, clockAt(now));
	let item: QueueItem | null;
	if (showCardId === undefined) {
		item = pickNext(queue, step);
	} else {
		const card = cards.find((c) => c.id === showCardId && c.courseId === courseId && !c.suspended && !isArchived(c));
		item = card ? itemForCard(card, reviews, queue.fsrsFor(card)) : null;
	}
	return {
		courseId,
		counts: queue.counts,
		step,
		card: item ? view(item, queue, cards, now, deps.resolve) : null,
	};
}

const cleanStep = (step: unknown): number =>
	typeof step === "number" ? Math.max(0, Math.trunc(step) || 0) : 0;

/**
 * The next card of a course; `step` 0 starts a session. `openCardId` opens that very card first
 * (a lesson links to the cards it came from, Slice 9) — a card that is gone, suspended or of
 * another course falls back to the queue's pick, so a stale link never reads as "done for today".
 */
export function studyNext(
	courseId: string,
	step: number,
	now: Date,
	deps: StudyEngineDeps,
	openCardId?: string,
): StudyNextResult {
	if (openCardId) {
		const open = deps.store.readCards().some((c) => c.id === openCardId && c.courseId === courseId && !c.suspended && !isArchived(c));
		if (open) return nextResult(courseId, cleanStep(step), now, deps, openCardId);
	}
	return nextResult(courseId, cleanStep(step), now, deps);
}

/** Record one answer and return the card after it (`step` is the answered card's step). */
export function studyAnswer(
	input: { courseId: string; cardId: string; grade: number; ms?: number; step?: number },
	now: Date,
	deps: StudyEngineDeps,
): StudyNextResult {
	const { courseId, cardId } = input;
	if (![1, 2, 3, 4].includes(input.grade)) throw new StudyInputError("Grade must be 1-4", 400);
	const card = deps.store.readCards().find((c) => c.id === cardId && c.courseId === courseId);
	if (!card || card.suspended) throw new StudyInputError("Unknown card", 404);
	const ms =
		typeof input.ms === "number" && Number.isFinite(input.ms)
			? Math.min(Math.max(0, Math.round(input.ms)), 600_000)
			: undefined;
	deps.store.appendReview({
		cardId,
		at: now.toISOString(),
		grade: input.grade as StudyGrade,
		...(ms === undefined ? {} : { ms }),
	});
	return nextResult(courseId, cleanStep(input.step) + 1, now, deps);
}

/**
 * Take back the latest review of a card: appends a compensating line (the
 * ledger is never rewritten) and shows the card again at the step it was
 * answered in.
 */
export function studyUndo(
	input: { courseId: string; cardId: string; step?: number },
	now: Date,
	deps: StudyEngineDeps,
): StudyNextResult {
	const { courseId, cardId } = input;
	const card = deps.store.readCards().find((c) => c.id === cardId && c.courseId === courseId);
	if (!card) throw new StudyInputError("Unknown card", 404);
	// a card that began again ("Start as new") cannot take back a review from before that
	const own = deps.store.readReviews().filter((r) => r.cardId === cardId && reviewCounts(card, r));
	const last = effectiveReviews(own).at(-1);
	if (!last) throw new StudyInputError("Nothing to undo", 400);
	// never earlier than the review it cancels (clock skew would reorder the pair)
	const at = new Date(Math.max(now.getTime(), Date.parse(last.at) + 1)).toISOString();
	deps.store.appendReview({ cardId, at, grade: last.grade, undo: true });
	return nextResult(courseId, cleanStep(input.step), now, deps, cardId);
}

/** Largest edited field (characters): a card is text, not a document store. */
const MAX_FIELD_CHARS = 200_000;

export type StudyCardAction = "suspend" | "unsuspend" | "bury" | "unbury" | "edit";

/** What a card change needs: the card, what to do, and for `edit` the fields to rewrite. `courseId` narrows the lookup. */
export interface StudyCardChange {
	cardId: string;
	courseId?: string;
	action: StudyCardAction;
	fields?: Record<string, string>;
}

/**
 * The card after suspend / unsuspend / bury / unbury, stamped `editedAt`. The one place these four are decided — the review screen, the
 * phone's queued changes and the Cards screen's bulk actions all come through here. Pure.
 */
export function cardAfterAction(card: StudyCard, action: Exclude<StudyCardAction, "edit">, now: Date): StudyCard {
	const editedAt = now.toISOString();
	switch (action) {
		case "suspend":
			return { ...card, suspended: true, editedAt };
		case "unsuspend": {
			const { suspended: _drop, ...rest } = card;
			return { ...rest, editedAt };
		}
		case "bury":
			// hidden for the rest of today's study day
			return { ...card, buriedUntil: addDays(clockAt(now).today, 1), editedAt };
		case "unbury": {
			const { buriedUntil: _drop, ...rest } = card;
			return { ...rest, editedAt };
		}
	}
}

/**
 * The change itself, without any screen state: the cards are rewritten in the store and stamped `editedAt: now`.
 * suspend/bury (and their takebacks) touch that card only; `edit` rewrites the named fields on the card and on every
 * other card of the same Anki note. The Mac runs a queued change from the phone through this with the phone's clock
 * as `now`.
 */
export function applyStudyCardChange(input: StudyCardChange, now: Date, deps: StudyEngineDeps): void {
	const { cardId, action } = input;
	const cards = deps.store.readCards();
	const card = cards.find((c) => c.id === cardId && (input.courseId === undefined || c.courseId === input.courseId));
	if (!card) throw new StudyInputError("Unknown card", 404);
	const editedAt = now.toISOString();

	switch (action) {
		case "suspend":
		case "unsuspend":
		case "bury":
		case "unbury":
			deps.store.upsertCard(cardAfterAction(card, action, now));
			return;
		case "edit": {
			const edits = input.fields;
			if (typeof edits !== "object" || edits === null || Array.isArray(edits)) {
				throw new StudyInputError("fields must be an object", 400);
			}
			const names = Object.keys(edits);
			if (names.length === 0) throw new StudyInputError("Nothing to edit", 400);
			for (const name of names) {
				const value = edits[name];
				if (!(name in card.fields)) throw new StudyInputError(`Unknown field: ${name}`, 400);
				if (typeof value !== "string") throw new StudyInputError(`Field ${name} must be text`, 400);
				if (value.length > MAX_FIELD_CHARS) throw new StudyInputError(`Field ${name} is too long`, 400);
			}
			const changed = [card, ...siblingsOf(card, cards)].flatMap((c) => {
				const fields = { ...c.fields };
				let touched = false;
				for (const name of names) {
					if (name in fields && fields[name] !== edits[name]) {
						fields[name] = edits[name]!;
						touched = true;
					}
				}
				return touched ? [{ ...c, fields, editedAt }] : [];
			});
			deps.store.upsertCards(changed);
			return;
		}
		default:
			throw new StudyInputError("Unknown action", 400);
	}
}

/** Change a card outside of answering it, and say what to show next. */
export function studyCardAction(
	input: {
		courseId: string;
		cardId: string;
		action: StudyCardAction;
		fields?: Record<string, string>;
		step?: number;
	},
	now: Date,
	deps: StudyEngineDeps,
): StudyNextResult {
	const { courseId, cardId, action } = input;
	const step = cleanStep(input.step);
	applyStudyCardChange({ cardId, courseId, action, fields: input.fields }, now, deps);
	// a suspended or buried card is gone from the queue; a takeback or an edit keeps the card on screen
	return action === "suspend" || action === "bury" ? nextResult(courseId, step, now, deps) : nextResult(courseId, step, now, deps, cardId);
}

/**
 * Put a card in the archive from the review screen, or bring it back (the Undo of it). An archived card leaves the queue like a suspended
 * one and, unlike that, the Cards list, the counts and the phone too (core/card-archive.ts). The Mac only: the phone has no archive, so
 * this is not one of the `StudyCardAction`s a phone can queue.
 */
export function studyCardArchive(
	input: { courseId: string; cardId: string; archived: boolean; step?: number },
	now: Date,
	deps: StudyEngineDeps,
): StudyNextResult {
	const { courseId, cardId, archived } = input;
	const step = cleanStep(input.step);
	const card = deps.store.readCards().find((c) => c.id === cardId && c.courseId === courseId);
	if (!card) throw new StudyInputError("Unknown card", 404);
	deps.store.upsertCard(archived ? cardArchived(card, now) : cardRestored(card, now));
	// an archived card is gone from the queue; a takeback shows the card again
	return archived ? nextResult(courseId, step, now, deps) : nextResult(courseId, step, now, deps, cardId);
}
