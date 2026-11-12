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
import { isImportance, tagList, withImportance, withPlace, withTags, type Importance } from "../core/card-change.ts";
import { applyStudyCardChange, StudyInputError } from "../core/study-engine.ts";
import { clockAt, groupReviews } from "../core/study-queue.ts";
import { createStore } from "../store/create.ts";
import { studyStore } from "../store/study.ts";
import { mediaResolver, resolveSubdeck, type StudyDeps } from "./study.ts";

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

/**
 * Change one card from the Cards screen. Any of: `fields` (the named fields; the other cards of the same note or PDF draft get the same
 * text — the review screen's edit), `tags` (the whole list), `course` (a course id) and/or `subdeck` (a name, or null / "" for none),
 * `importance` (core | good | detail | none, see core/card-change.ts). Everything but the fields is checked BEFORE anything is written,
 * and the fields check themselves before they write, so a refused request changes nothing. Tags, place and importance change this card
 * only. A move to another course without a `subdeck` leaves the card without one (the old name means nothing there). The card is stamped
 * `editedAt` so the phone sync's "newer change wins" and `edited:N` see it. Returns the card as it is now.
 */
export function editCard(input: Record<string, unknown>, now: Date = new Date(), deps: BrowseDeps = defaultBrowseDeps()): CardDetail {
	const id = input.id;
	if (typeof id !== "string" || id === "") throw new StudyInputError("A card id is required", 400);
	const card = deps.store.readCards().find((c) => c.id === id);
	if (!card) throw new StudyInputError("Unknown card", 404);

	const has = (key: string) => input[key] !== undefined;
	if (!["fields", "tags", "course", "subdeck", "importance"].some(has)) throw new StudyInputError("Nothing to change", 400);

	// ── everything that is not a field, checked first
	const tags = has("tags") ? tagList(input.tags) : undefined;
	let importance: Importance | undefined;
	if (has("importance")) {
		if (!isImportance(input.importance)) throw new StudyInputError("importance must be core, good, detail or none", 400);
		importance = input.importance;
	}
	let place: { courseId: string; subdeck: string | undefined } | undefined;
	if (has("course") || has("subdeck")) {
		let courseId = card.courseId;
		if (has("course")) {
			if (typeof input.course !== "string" || !deps.store.readCourses().some((c) => c.id === input.course)) throw new StudyInputError("Unknown course", 404);
			courseId = input.course;
		}
		let subdeck: string | undefined;
		if (has("subdeck") && input.subdeck !== null && input.subdeck !== "") subdeck = resolveSubdeck(courseId, input.subdeck, deps);
		else if (!has("subdeck") && courseId === card.courseId) subdeck = card.topic;
		place = { courseId, subdeck };
	}

	// ── then the fields (this reads the cards afresh below, so the note's other cards and this one are in step)
	const stamp = now.toISOString();
	if (has("fields")) applyStudyCardChange({ cardId: id, action: "edit", fields: input.fields as Record<string, string> }, now, { store: deps.store, resolve: mediaResolver(deps.mediaDir) });

	if (tags !== undefined || importance !== undefined || place !== undefined) {
		let next = deps.store.readCards().find((c) => c.id === id)!;
		if (tags !== undefined) next = withTags(next, tags);
		if (importance !== undefined) next = withImportance(next, importance);
		if (place !== undefined) next = withPlace(next, place.courseId, place.subdeck);
		deps.store.upsertCard({ ...next, editedAt: stamp });
	}
	return readCard(id, now, deps);
}
