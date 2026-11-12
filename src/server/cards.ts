/**
 * The Cards screen's server side (Learnbox 2.0, 2026-11): searching, listing and reading the study cards across all courses
 * and subdecks. The rules are core/card-query.ts (the search line) and core/card-browse.ts (rows, counters, detail); this file
 * only plugs the ledgers, the PDFs' names and the media folder in. Every call derives from the ledgers afresh — a stateless server
 * like the review screen's.
 */

import { PATHS } from "../../config.ts";
import { buildFacts, cardDetail, cardFacets, listCards } from "../core/card-browse.ts";
import { parseCardQuery } from "../core/card-query.ts";
import type { CardDetail, CardFacets, CardList, CardSortDir, CardSortKey } from "../core/contracts/cards.ts";
import { CARD_SORT_KEYS } from "../core/contracts/cards.ts";
import { StudyInputError } from "../core/study-engine.ts";
import { clockAt, groupReviews } from "../core/study-queue.ts";
import { createStore } from "../store/create.ts";
import { studyStore } from "../store/study.ts";
import { mediaResolver, type StudyDeps } from "./study.ts";

export interface BrowseDeps extends StudyDeps {
	/** Create job id → name of the PDF it was made from. */
	jobNames: () => Map<string, string>;
}

export const defaultBrowseDeps = (): BrowseDeps => ({
	store: studyStore,
	mediaDir: PATHS.studyMedia,
	jobNames: () => new Map(createStore.list().map((j) => [j.id, j.name])),
});

function facts(now: Date, deps: BrowseDeps) {
	return buildFacts({
		courses: deps.store.readCourses(),
		cards: deps.store.readCards(),
		reviews: deps.store.readReviews(),
		jobNames: deps.jobNames(),
		now,
	});
}

/** The sort a request asks for; anything unknown falls back to the newest cards first. */
export function readSort(sort: string | null, dir: string | null): { sort: CardSortKey; dir: CardSortDir } {
	const key = (CARD_SORT_KEYS as readonly string[]).includes(sort ?? "") ? (sort as CardSortKey) : "created";
	const fallback: CardSortDir = key === "created" ? "desc" : "asc";
	return { sort: key, dir: dir === "asc" || dir === "desc" ? dir : fallback };
}

/** The cards a search line matches, sorted. A line that is not a valid search is a 400 with the reason (the screen shows it under the line). */
export function searchCards(
	input: { q?: string | null; sort?: string | null; dir?: string | null },
	now: Date = new Date(),
	deps: BrowseDeps = defaultBrowseDeps(),
): CardList {
	const query = parseCardQuery(input.q ?? "");
	if (!query.ok) throw new StudyInputError(query.error, 400);
	const { sort, dir } = readSort(input.sort ?? null, input.dir ?? null);
	return listCards(facts(now, deps), query, sort, dir, clockAt(now));
}

/** The counters of the left pane. */
export function cardCounters(now: Date = new Date(), deps: BrowseDeps = defaultBrowseDeps()): CardFacets {
	return cardFacets(facts(now, deps), deps.store.readCourses());
}

/** One card whole: raw fields, both faces rendered (media inlined), schedule. Unknown id = 404. */
export function readCard(id: string, now: Date = new Date(), deps: BrowseDeps = defaultBrowseDeps()): CardDetail {
	const all = facts(now, deps);
	const found = all.find((f) => f.card.id === id);
	if (!found) throw new StudyInputError("Unknown card", 404);
	const history = groupReviews(deps.store.readReviews()).get(id) ?? [];
	return cardDetail(found, all.map((f) => f.card), history, mediaResolver(deps.mediaDir));
}
