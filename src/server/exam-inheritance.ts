/**
 * The exams a card inherits from the PDF or lesson it was made from (Learnbox 2.0, 2026-12).
 *
 * A card made by a Create job belongs to the exams of that job's PDF (a cards or MC-test job) or lesson (a lesson job) — always,
 * and live: change the PDF's exams and its cards follow. The copy sits on the card (StudyCard.inheritedExams), so every reader
 * (the queue, the phone, the widget, the export) sees it without knowing where it came from. Two things keep it in step:
 *  - `inheritingStudyStore` wraps the study store: every card written through it gets the copy set from its source;
 *  - `resyncInheritedExams` rewrites the cards of a PDF or lesson after its exams changed.
 * A card whose job, PDF or lesson cannot be found keeps the copy it has (nothing to inherit from any more; it is not guessed).
 * Only exams of the card's own course count.
 */

import type { StudyCard, StudyCourse } from "../core/contracts/study.ts";
import { examIdsOfCourse } from "../core/exams.ts";
import type { ChatStore, CreateStore, LibraryStore, StudyStore } from "../core/ports.ts";

export interface InheritanceSources {
	create: Pick<CreateStore, "get">;
	library: Pick<LibraryStore, "get">;
	chats: Pick<ChatStore, "getChat">;
}

/** The Create job that made a card, if any. */
export function sourceJobId(card: Pick<StudyCard, "origin">): string | null {
	const o = card.origin;
	return (o.kind === "pdf" || o.kind === "graph") && o.jobId ? o.jobId : null;
}

/** The exams of a job's PDF or lesson; null = the job, the PDF or the lesson is gone (or the card has no job: []). */
function jobSourceExams(jobId: string, src: InheritanceSources): string[] | null {
	const job = src.create.get(jobId);
	if (!job) return null;
	if (job.kind === "lesson") {
		// a job from a pick in the graph has no lesson: nothing to inherit
		if (!job.chatId) return [];
		const chat = src.chats.getChat(job.chatId);
		return chat ? (chat.exams ?? []) : null;
	}
	const lecture = src.library.get(job.lectureId);
	return lecture ? (lecture.exams ?? []) : null;
}

/** A reader of source exams that asks each job once. */
export function sourceExamReader(src: InheritanceSources): (card: StudyCard) => string[] | null {
	const byJob = new Map<string, string[] | null>();
	return (card) => {
		const jobId = sourceJobId(card);
		if (!jobId) return [];
		if (!byJob.has(jobId)) byJob.set(jobId, jobSourceExams(jobId, src));
		return byJob.get(jobId)!;
	};
}

/** The card with its inherited exams as its source has them now (limited to its course's exams); unchanged when the source is gone. */
export function withInheritedExams(card: StudyCard, source: string[] | null, course: StudyCourse | undefined): StudyCard {
	if (source === null) return card;
	const ids = course ? examIdsOfCourse(source, course) : [];
	const { inheritedExams: _old, ...rest } = card;
	return ids.length > 0 ? { ...rest, inheritedExams: ids } : rest;
}

const sameList = (a: readonly string[] | undefined, b: readonly string[] | undefined) => (a ?? []).join("\u0000") === (b ?? []).join("\u0000");

/** The study store with every card write stamped with its inherited exams. Everything else passes through. */
export function inheritingStudyStore(base: StudyStore, src: InheritanceSources): StudyStore {
	const stamp = (cards: readonly StudyCard[]): StudyCard[] => {
		if (!cards.some((c) => sourceJobId(c) !== null || c.inheritedExams !== undefined)) return [...cards];
		const courses = new Map(base.readCourses().map((c) => [c.id, c]));
		const read = sourceExamReader(src);
		return cards.map((c) => withInheritedExams(c, read(c), courses.get(c.courseId)));
	};
	return {
		upsertCourse: (course) => base.upsertCourse(course),
		removeCourse: (id) => base.removeCourse(id),
		readCourses: () => base.readCourses(),
		upsertCard: (card) => base.upsertCard(stamp([card])[0]!),
		upsertCards: (cards) => base.upsertCards(stamp(cards)),
		removeCard: (id) => base.removeCard(id),
		restoreCards: (ids) => base.restoreCards(ids),
		readRemovedCards: (ids) => base.readRemovedCards(ids),
		readCards: () => base.readCards(),
		appendReview: (review) => base.appendReview(review),
		appendReviews: (reviews) => base.appendReviews(reviews),
		readReviews: () => base.readReviews(),
	};
}

/**
 * Bring the inherited exams of the cards `which` picks (all cards when absent) in step with their sources, writing only the cards
 * that change (straight to `store`, which may be the plain or the wrapped one). Returns how many changed.
 */
export function resyncInheritedExams(store: StudyStore, src: InheritanceSources, which?: (card: StudyCard) => boolean): number {
	const courses = new Map(store.readCourses().map((c) => [c.id, c]));
	const read = sourceExamReader(src);
	const changed: StudyCard[] = [];
	for (const card of store.readCards()) {
		if (which && !which(card)) continue;
		const next = withInheritedExams(card, read(card), courses.get(card.courseId));
		if (!sameList(next.inheritedExams, card.inheritedExams)) changed.push(next);
	}
	if (changed.length > 0) store.upsertCards(changed);
	return changed.length;
}
