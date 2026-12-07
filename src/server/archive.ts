/**
 * The Archive screen's server side (Learnbox 2.0, 2026-11): the cards the learner put away (core/card-archive.ts), newest first. Bringing
 * one back goes through the Cards screen's bulk action `unarchive` (src/server/cards.ts); the archived lessons are `GET /api/chats?archived=only`.
 */

import { isArchived } from "../core/card-archive.ts";
import { buildFacts, cardRow } from "../core/card-browse.ts";
import { matchesQuery, parseCardQuery, phraseTerm } from "../core/card-query.ts";
import { clockAt } from "../core/study-queue.ts";
import { BULK_MAX } from "../core/card-change.ts";
import type { ArchivedCardRow, ArchivedCards, RestorePreview } from "../core/contracts/cards.ts";
import { cameWithExam } from "../core/exam-archive.ts";
import { defaultBrowseDeps, type BrowseDeps } from "./cards.ts";
import { StudyInputError } from "./study.ts";

/** The cards in the archive, the one put away last first. Reads only; the review history of a card is not touched. */
export function archivedCards(now: Date = new Date(), deps: BrowseDeps = defaultBrowseDeps(), match = ""): ArchivedCards {
	const facts = buildFacts({
		courses: deps.store.readCourses(),
		cards: deps.store.readCards().filter(isArchived),
		reviews: deps.store.readReviews(),
		jobNames: deps.jobNames(),
		now,
	});
	const cards = facts.map((f): ArchivedCardRow => {
		const row = cardRow(f);
		return { id: row.id, courseId: row.courseId, course: row.course, subdeck: row.subdeck, question: row.question, archivedAt: f.card.archivedAt ?? "" };
	});
	cards.sort((a, b) => b.archivedAt.localeCompare(a.archivedAt) || a.id.localeCompare(b.id));
	// the Archive screen's search (2026-12): the text as one phrase of the Cards search, so "Open in Cards" finds the very same cards
	const text = match.trim();
	if (text === "") return { cards };
	const query = parseCardQuery(`is:archived ${phraseTerm(text)}`);
	const clock = clockAt(now);
	const matches = query.ok ? facts.filter((f) => matchesQuery(query, f, clock)).map((f) => f.card.id) : [];
	return { cards, matches };
}

/**
 * What bringing things back from the archive would do with their progress (2026-12), for the dialog that asks "Keep progress / Start as new":
 * how many cards come back, how many of them have ever been studied (a review the learner has not taken back), and how many of those are due
 * today. Exactly one of `cardIds` (cards in the archive), `courseId` (the cards of the course that are not archived one by one), or
 * `courseId` + `examId` (the cards that went into the archive with the exam). Reads only.
 */
export function restorePreview(input: { courseId?: unknown; examId?: unknown; cardIds?: unknown }, now: Date = new Date(), deps: BrowseDeps = defaultBrowseDeps()): RestorePreview {
	const all = deps.store.readCards();
	let cards;
	if (input.cardIds !== undefined) {
		if (input.courseId !== undefined || input.examId !== undefined) throw new StudyInputError("Ask about cards, a course or an exam, not several", 400);
		const ids = input.cardIds;
		if (!Array.isArray(ids) || !ids.every((id): id is string => typeof id === "string" && id !== "")) throw new StudyInputError("cardIds must be a list of card ids", 400);
		if (ids.length > BULK_MAX) throw new StudyInputError(`At most ${BULK_MAX} cards at once`, 400);
		const wanted = new Set(ids);
		cards = all.filter((c) => wanted.has(c.id) && isArchived(c));
	} else {
		if (typeof input.courseId !== "string" || input.courseId === "") throw new StudyInputError("courseId or cardIds is required", 400);
		const courseId = input.courseId;
		const course = deps.store.readCourses().find((c) => c.id === courseId);
		if (!course) throw new StudyInputError("Unknown course", 404);
		if (input.examId === undefined) {
			cards = all.filter((c) => c.courseId === courseId && !isArchived(c));
		} else {
			const examId = input.examId;
			if (typeof examId !== "string" || !(course.exams ?? []).some((e) => e.id === examId)) throw new StudyInputError("Unknown exam", 404);
			cards = all.filter((c) => c.courseId === courseId && cameWithExam(c, examId));
		}
	}
	if (cards.length === 0) return { cards: 0, withProgress: 0, dueToday: 0 };
	const facts = buildFacts({ courses: deps.store.readCourses(), cards, reviews: deps.store.readReviews(), jobNames: new Map(), now });
	return { cards: facts.length, withProgress: facts.filter((f) => f.state !== null).length, dueToday: facts.filter((f) => f.due).length };
}
