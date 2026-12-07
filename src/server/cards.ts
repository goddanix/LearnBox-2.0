/**
 * The Cards screen's server side (Learnbox 2.0, 2026-11): searching, listing and reading the study cards across all courses
 * and subdecks. The rules are core/card-query.ts (the search line) and core/card-browse.ts (rows, counters, detail); this file
 * only plugs the ledgers, the PDFs' names and the media folder in. Every call derives from the ledgers afresh — a stateless server
 * like the review screen's.
 */

import * as crypto from "node:crypto";
import { PATHS } from "../../config.ts";
import { buildFacts, cardDetail, cardFacets, cardRow, listCards } from "../core/card-browse.ts";
import { isArchived } from "../core/card-archive.ts";
import { parseCardQuery, queryAsksForArchive, queryAsksForDeleted } from "../core/card-query.ts";
import type { CardBulkResult, CardCreated, CardDetail, CardDuplicates, CardFacets, CardList, CardSortDir, CardSortKey } from "../core/contracts/cards.ts";
import { CARD_SORT_KEYS } from "../core/contracts/cards.ts";
import { BULK_MAX, bulkEdit, isBulkAction, isImportance, TAGS_MAX, tagList, withImportance, withOwnExams, withPlace, withTags, type BulkEdit, type Importance } from "../core/card-change.ts";
import { BULK_DELETION_CAUSES, type DeletionCause } from "../core/contracts/deleted.ts";
import type { StudyCard, StudyCourse } from "../core/contracts/study.ts";
import { NEW_FIELD_MAX_CHARS, newNoteCards } from "../core/card-new.ts";
import { applyStudyCardChange, StudyInputError } from "../core/study-engine.ts";
import { DUPLICATE_DEFAULT_THRESHOLD, DUPLICATE_MIN_THRESHOLD, findStudyDuplicates } from "../core/study-dedupe.ts";
import { clockAt, groupReviews } from "../core/study-queue.ts";
import { createStore } from "../store/create.ts";
import type { DeletionLog } from "../core/ports.ts";
import { stores } from "./stores.ts";
import { mediaResolver, resolveSubdeck, type StudyDeps } from "./study.ts";

export interface BrowseDeps extends StudyDeps {
	/** Create job id → name of the PDF it was made from. */
	jobNames: () => Map<string, string>;
	/** The log of what waits in Deleted; absent = deleting and restoring is not logged (a caller that has none, like a test's own ledgers). */
	deletions?: DeletionLog;
}

export const defaultBrowseDeps = (): BrowseDeps => ({
	store: stores.studyStore,
	mediaDir: PATHS.studyMedia,
	jobNames: () => new Map(createStore.list().map((j) => [j.id, j.name])),
	deletions: stores.deletionLog,
});

/**
 * The cards waiting in Deleted (2026-12): the last full record of each card the deletion log still lists, and the deletion action that put it
 * there. A card taken off the list (restored, or deleted for good) is not in it; without a log (a caller that has none) nothing is.
 */
function deletedCards(deps: BrowseDeps): Array<{ card: StudyCard; deletionId: string }> {
	if (!deps.deletions) return [];
	const owner = new Map(deps.deletions.readEntries().flatMap((e) => e.cards.map((c) => [c.id, e.id] as const)));
	if (owner.size === 0) return [];
	return deps.store.readRemovedCards([...owner.keys()]).flatMap((card) => (owner.has(card.id) ? [{ card, deletionId: owner.get(card.id)! }] : []));
}

function facts(now: Date, deps: BrowseDeps, opts: { withArchivedCourses?: boolean; withArchivedCards?: boolean; withDeletedCards?: boolean } = {}) {
	const courses = deps.store.readCourses();
	const gone = new Set(opts.withArchivedCourses ? [] : courses.filter((c) => c.archivedAt).map((c) => c.id));
	// cards in Deleted are read only when the search asks for them (`is:deleted` / `deletion:<id>`) or a lookup by id does
	const deleted = opts.withDeletedCards ? deletedCards(deps) : [];
	const live = deps.store.readCards().filter((c) => (isArchived(c) ? opts.withArchivedCards === true : !gone.has(c.courseId)));
	return buildFacts({
		courses,
		// archived cards are not in the Cards list (they have their own screen) unless the search asks for them (`is:archived`, 2026-12,
		// whatever their course), nor are the cards of an archived course (2026-12)
		cards: [...live, ...deleted.map((d) => d.card)],
		deletedBy: new Map(deleted.map((d) => [d.card.id, d.deletionId])),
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
	return listCards(facts(now, deps, { withArchivedCards: queryAsksForArchive(query), withDeletedCards: queryAsksForDeleted(query) }), query, sort, dir, clockAt(now));
}

/** The counters of the left pane. */
export function cardCounters(now: Date = new Date(), deps: BrowseDeps = defaultBrowseDeps()): CardFacets {
	return cardFacets(facts(now, deps), deps.store.readCourses());
}

/** One card whole: raw fields, both faces rendered (media inlined), schedule. Unknown id = 404. */
export function readCard(id: string, now: Date = new Date(), deps: BrowseDeps = defaultBrowseDeps()): CardDetail {
	// a lookup by id (the editor, a link from a lesson, a row of `is:archived`) still finds a card of an archived course or in the archive
	const all = facts(now, deps, { withArchivedCourses: true, withArchivedCards: true, withDeletedCards: true });
	const found = all.find((f) => f.card.id === id);
	if (!found) throw new StudyInputError("Unknown card", 404);
	const history = groupReviews(deps.store.readReviews(), all.map((f) => f.card)).get(id) ?? [];
	const course = deps.store.readCourses().find((c) => c.id === found.card.courseId);
	// the cards waiting in Deleted are no siblings of a live card
	return cardDetail(found, all.filter((f) => f.deletionId === undefined).map((f) => f.card), history, mediaResolver(deps.mediaDir), course);
}

/** A card that waits in Deleted cannot be changed: it is view-only until it is restored. */
const IN_DELETED = "This card is in Deleted. Restore it to change it.";
const SOME_IN_DELETED = "Some of these cards are in Deleted. Restore them to change them.";
function inDeleted(ids: readonly string[], deps: BrowseDeps): boolean {
	if (!deps.deletions) return false;
	const listed = new Set(deps.deletions.readEntries().flatMap((e) => e.cards.map((c) => c.id)));
	return ids.some((id) => listed.has(id));
}

/**
 * Change one card from the Cards screen. Any of: `fields` (the named fields; the other cards of the same note or PDF draft get the same
 * text — the review screen's edit), `tags` (the whole list), `course` (a course id) and/or `subdeck` (a name, or null / "" for none),
 * `importance` (core | good | detail | none, see core/card-change.ts), `exams` (the whole list of the card's own exams, ids of exams of its
 * course — after a move, of the new one; those from its PDF or lesson are not its own and stay). A move to another course takes the
 * card out of its own exams unless `exams` names exams of the new course. Everything but the fields is checked BEFORE anything is written,
 * and the fields check themselves before they write, so a refused request changes nothing. Tags, place and importance change this card
 * only. A move to another course without a `subdeck` leaves the card without one (the old name means nothing there). The card is stamped
 * `editedAt` so the phone sync's "newer change wins" and `edited:N` see it. Returns the card as it is now.
 */
export function editCard(input: Record<string, unknown>, now: Date = new Date(), deps: BrowseDeps = defaultBrowseDeps()): CardDetail {
	const id = input.id;
	if (typeof id !== "string" || id === "") throw new StudyInputError("A card id is required", 400);
	const card = deps.store.readCards().find((c) => c.id === id);
	if (!card) throw new StudyInputError(inDeleted([id], deps) ? IN_DELETED : "Unknown card", 404);

	const has = (key: string) => input[key] !== undefined;
	if (!["fields", "tags", "course", "subdeck", "importance", "exams"].some(has)) throw new StudyInputError("Nothing to change", 400);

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
	let exams: string[] | undefined;
	if (has("exams")) {
		const course = deps.store.readCourses().find((c) => c.id === (place?.courseId ?? card.courseId))!;
		exams = examIdList(input.exams, course);
	}

	// ── then the fields (this reads the cards afresh below, so the note's other cards and this one are in step)
	const stamp = now.toISOString();
	if (has("fields")) applyStudyCardChange({ cardId: id, action: "edit", fields: input.fields as Record<string, string> }, now, { store: deps.store, resolve: mediaResolver(deps.mediaDir) });

	if (tags !== undefined || importance !== undefined || place !== undefined || exams !== undefined) {
		let next = deps.store.readCards().find((c) => c.id === id)!;
		if (tags !== undefined) next = withTags(next, tags);
		if (importance !== undefined) next = withImportance(next, importance);
		if (place !== undefined) next = withPlace(next, place.courseId, place.subdeck);
		if (exams !== undefined) next = withOwnExams(next, exams);
		deps.store.upsertCard({ ...next, editedAt: stamp });
	}
	return readCard(id, now, deps);
}

/** One text of a new card: a string; `required` = something has to be in it. */
function newText(input: Record<string, unknown>, key: string, what: string, required: boolean): string {
	const value = input[key] ?? "";
	if (typeof value !== "string") throw new StudyInputError(`${what} must be text`, 400);
	if (required && value.trim() === "") throw new StudyInputError(`${what} is empty`, 400);
	if (value.length > NEW_FIELD_MAX_CHARS) throw new StudyInputError(`${what} is too long (at most ${NEW_FIELD_MAX_CHARS} characters)`, 400);
	return value;
}

/**
 * Make a question/answer card by hand: `course` (id), `front`, `back`, optionally `extra`, `subdeck` (a name; an existing one in any letter
 * case is reused, a new one is made by this card), `tags`, `importance` (core | good | detail | none, default none) and `reverse` (also ask
 * back → front: a second card of the same note). The texts are plain text (see core/card-new.ts). Everything is checked before anything is
 * written. The new cards are due as new cards; their id is returned.
 */
export function createCard(input: Record<string, unknown>, now: Date = new Date(), deps: BrowseDeps = defaultBrowseDeps()): CardCreated {
	if (typeof input.course !== "string" || input.course === "") throw new StudyInputError("A course is required", 400);
	const courseId = input.course;
	if (!deps.store.readCourses().some((c) => c.id === courseId)) throw new StudyInputError("Unknown course", 404);
	const front = newText(input, "front", "The question", true);
	const back = newText(input, "back", "The answer", true);
	const extra = newText(input, "extra", "The extra text", false);
	if (input.reverse !== undefined && typeof input.reverse !== "boolean") throw new StudyInputError("reverse must be true or false", 400);
	const tags = input.tags === undefined ? [] : tagList(input.tags);
	if (tags.length > TAGS_MAX) throw new StudyInputError(`A card can have at most ${TAGS_MAX} tags`, 400);
	if (input.importance !== undefined && !isImportance(input.importance)) throw new StudyInputError("importance must be core, good, detail or none", 400);
	const subdeck = input.subdeck === undefined || input.subdeck === null || input.subdeck === "" ? undefined : resolveSubdeck(courseId, input.subdeck, deps);

	const cards = newNoteCards({
		courseId,
		...(subdeck ? { subdeck } : {}),
		front,
		back,
		extra,
		reverse: input.reverse === true,
		tags,
		importance: (input.importance as Importance | undefined) ?? "none",
		id: `man_${now.getTime().toString(36)}_${crypto.randomBytes(4).toString("hex")}`,
		at: now.toISOString(),
	});
	deps.store.upsertCards(cards);
	return { ids: cards.map((c) => c.id), courseId, subdeck: subdeck ?? "" };
}

/** A list of exam ids that must all be exams of `course` (archived ones included: a card may stay in an exam that is over). */
function examIdList(raw: unknown, course: StudyCourse): string[] {
	if (!Array.isArray(raw) || !raw.every((id): id is string => typeof id === "string")) throw new StudyInputError("exams must be a list of exam ids", 400);
	const known = new Set((course.exams ?? []).map((e) => e.id));
	const unknown = raw.find((id) => !known.has(id));
	if (unknown !== undefined) throw new StudyInputError(`Not an exam of ${course.name}: ${unknown}`, 400);
	return [...new Set(raw)];
}

/** The ids of a bulk request: a list of strings, each once. */
function idList(raw: unknown): string[] {
	if (!Array.isArray(raw) || raw.length === 0) throw new StudyInputError("ids must be a list of card ids", 400);
	if (raw.length > BULK_MAX) throw new StudyInputError(`At most ${BULK_MAX} cards at once`, 400);
	if (!raw.every((id): id is string => typeof id === "string" && id !== "")) throw new StudyInputError("ids must be a list of card ids", 400);
	return [...new Set(raw)];
}

/** The part of a bulk request that says what to do (checked: a refused request has changed nothing). */
function bulkEditOf(input: Record<string, unknown>, action: BulkEdit["action"], deps: BrowseDeps): BulkEdit {
	switch (action) {
		case "unarchive":
			return { action, reset: input.progress === "reset" };
		case "move": {
			const courseId = input.course;
			if (typeof courseId !== "string" || !deps.store.readCourses().some((c) => c.id === courseId)) throw new StudyInputError("Unknown course", 404);
			const subdeck = input.subdeck === undefined || input.subdeck === null || input.subdeck === "" ? undefined : resolveSubdeck(courseId, input.subdeck, deps);
			return { action, courseId, subdeck };
		}
		case "tags-add":
		case "tags-remove": {
			const tags = tagList(input.tags);
			if (tags.length === 0) throw new StudyInputError("Name at least one tag", 400);
			return { action, tags };
		}
		case "exams-add":
		case "exams-remove": {
			const raw = input.exams;
			if (!Array.isArray(raw) || raw.length === 0 || !raw.every((id): id is string => typeof id === "string")) throw new StudyInputError("Name at least one exam", 400);
			const exams: Record<string, string[]> = {};
			for (const id of new Set(raw)) {
				const course = deps.store.readCourses().find((c) => c.exams?.some((e) => e.id === id));
				if (!course) throw new StudyInputError(`Unknown exam: ${id}`, 404);
				(exams[course.id] ??= []).push(id);
			}
			return { action, exams };
		}
		case "importance":
			if (!isImportance(input.importance)) throw new StudyInputError("importance must be core, good, detail or none", 400);
			return { action, importance: input.importance };
		default:
			return { action };
	}
}

/**
 * Do one thing to many cards from the Cards screen: `{ action, ids, ... }` — move (`course`, `subdeck`), tags-add / tags-remove (`tags`),
 * exams-add / exams-remove (`exams`: exam ids; each card gets or loses only those of its own course, and only its own exams — those from
 * its PDF or lesson stay),
 * suspend / unsuspend / bury / unbury, importance (`importance`), archive / unarchive (the Undo of archive: out of studying, the lists and the
 * phone, but kept), delete, and restore (the Undo of delete). Everything is checked first,
 * the changed cards are written in ONE write, and a card that is already as asked is left alone. An id no card has is counted as
 * missing, not an error (the screen may be a little behind). Deleting tombstones the cards: their reviews stay, and `restore` brings
 * them back as they were. A delete with a `cause` (cards-screen / duplicates / archive) is also logged in Deleted (src/server/deleted.ts); a restore clears them from it. The phone drops deleted cards at its next update; what it answered for them in the meantime is skipped and
 * counted there (core/phone-sync.ts).
 */
export function bulkCards(input: Record<string, unknown>, now: Date = new Date(), deps: BrowseDeps = defaultBrowseDeps()): CardBulkResult {
	const action = input.action;
	if (!isBulkAction(action)) throw new StudyInputError("Unknown action", 400);
	const ids = idList(input.ids);
	const live = new Map(deps.store.readCards().map((c) => [c.id, c]));
	const known = ids.filter((id) => live.has(id));
	// `cause` says a person deleted these cards (cards screen, duplicates dialog): they wait in Deleted. Without one it is machine use and nothing is logged.
	const progress = input.progress;
	if (progress !== undefined && (action !== "unarchive" || (progress !== "keep" && progress !== "reset"))) {
		throw new StudyInputError(action === "unarchive" ? "progress must be keep or reset" : "progress is only for unarchive", 400);
	}
	const cause = input.cause;
	if (cause !== undefined && (action !== "delete" || !(BULK_DELETION_CAUSES as readonly unknown[]).includes(cause))) {
		throw new StudyInputError(action === "delete" ? "cause must be cards-screen, duplicates or archive" : "cause is only for delete", 400);
	}

	// a card in Deleted is view-only: every action but the Undo of a delete refuses it, and nothing is changed
	if (action !== "restore" && known.length < ids.length && inDeleted(ids.filter((id) => !live.has(id)), deps)) throw new StudyInputError(SOME_IN_DELETED, 400);

	if (action === "restore") {
		const back = deps.store.restoreCards(ids);
		// the Undo buttons also clear the cards from Deleted
		deps.deletions?.logRestored({ cards: back });
		return { action, changed: back.length, unchanged: known.length, missing: ids.length - back.length - known.length };
	}
	if (action === "delete") {
		for (const id of known) deps.store.removeCard(id);
		if (cause !== undefined) deps.deletions?.logDeleted({ cause: cause as DeletionCause, cards: known.map((id) => ({ id, courseId: live.get(id)!.courseId })) });
		return { action, changed: known.length, unchanged: 0, missing: ids.length - known.length };
	}

	const edit = bulkEditOf(input, action, deps);
	const changed = known.flatMap((id) => {
		const next = bulkEdit(live.get(id)!, edit, now);
		return next ? [next] : [];
	});
	deps.store.upsertCards(changed);
	const started = edit.action === "unarchive" && edit.reset && changed.length > 0;
	return { action, changed: changed.length, unchanged: known.length - changed.length, missing: ids.length - known.length, ...(started ? { reset: true as const } : {}) };
}

/** The most groups one answer carries (the most certain first): a screen cannot review more, and a payload should stay small. */
export const DUPLICATE_GROUPS_MAX = 300;

/**
 * Groups of duplicate / similar cards in ONE course (cards of different courses are never compared), most certain first. `threshold` is
 * the share of words two cards have in common (0.5-1, default 0.8; 1 = the same text). Nothing is changed: the screen shows the groups, the
 * learner picks what to keep, and deleting goes through `bulkCards`.
 */
export function findDuplicates(input: { course?: unknown; threshold?: unknown }, now: Date = new Date(), deps: BrowseDeps = defaultBrowseDeps()): CardDuplicates {
	const course = typeof input.course === "string" ? deps.store.readCourses().find((c) => c.id === input.course) : undefined;
	if (!course) throw new StudyInputError("Unknown course", 404);
	let threshold = DUPLICATE_DEFAULT_THRESHOLD;
	if (input.threshold !== undefined && input.threshold !== null && input.threshold !== "") {
		threshold = Number(input.threshold);
		if (!Number.isFinite(threshold) || threshold < DUPLICATE_MIN_THRESHOLD || threshold > 1) throw new StudyInputError(`threshold must be between ${DUPLICATE_MIN_THRESHOLD} and 1`, 400);
	}
	const all = facts(now, deps);
	const mine = all.filter((f) => f.card.courseId === course.id);
	const reps = new Map(mine.map((f) => [f.card.id, f.state?.reps ?? 0]));
	const found = findStudyDuplicates(mine.map((f) => f.card), reps, threshold);
	const byId = new Map(mine.map((f) => [f.card.id, f]));
	return {
		courseId: course.id,
		course: course.name,
		threshold,
		scanned: mine.length,
		total: found.length,
		groups: found.slice(0, DUPLICATE_GROUPS_MAX).map((g) => ({ score: g.score, reason: g.reason, keep: g.keep, cards: g.ids.map((id) => cardRow(byId.get(id)!)) })),
	};
}
