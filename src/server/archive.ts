/**
 * The Archive screen's server side (Learnbox 2.0, 2026-11): the cards the learner put away (core/card-archive.ts), newest first. Bringing
 * one back goes through the Cards screen's bulk action `unarchive` (src/server/cards.ts); the archived lessons are `GET /api/chats?archived=only`.
 */

import { isArchived } from "../core/card-archive.ts";
import { buildFacts, cardRow } from "../core/card-browse.ts";
import { matchesQuery, parseCardQuery, phraseTerm } from "../core/card-query.ts";
import { clockAt } from "../core/study-queue.ts";
import type { ArchivedCardRow, ArchivedCards } from "../core/contracts/cards.ts";
import { defaultBrowseDeps, type BrowseDeps } from "./cards.ts";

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
