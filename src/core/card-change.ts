/**
 * The rules of the changes the Cards screen makes to a card besides its fields (Learnbox 2.0, 2026-11): where it lives (course and
 * subdeck), its tags, how important it is, and the exams it belongs to by itself (2026-12). PURE — the server applies them (src/server/cards.ts) and the screen shows the same
 * labels. Nothing here touches a store; every function returns a new card and leaves the one it is given alone.
 *
 * Importance is ONE choice with four states, the way the Create focus screen and the review queue read it:
 *   Core         tier 1 + core   (core-knowledge cards are introduced before the others)
 *   Good to know tier 2, not core
 *   Detail       tier 3, not core
 *   Not set      no tier, not core
 * A card from an older import can sit between them (core without a tier is read as Core; tier 1 without core, or core on tier 2/3, is
 * "mixed"): the screen says so and any choice rewrites both.
 */

import { cardArchived, cardRestored, isArchived } from "./card-archive.ts";
import { cardProgressBack, cardStartedAsNew } from "./card-progress.ts";
import type { StudyCard } from "./contracts/study.ts";
import { cardAfterAction, StudyInputError } from "./study-engine.ts";
import { addDays, clockAt } from "./study-queue.ts";

export type Importance = "core" | "good" | "detail" | "none";

export const IMPORTANCE_CHOICES: ReadonlyArray<{ value: Importance; label: string; hint: string }> = [
	{ value: "core", label: "Core", hint: "Tier 1 · core knowledge, introduced first" },
	{ value: "good", label: "Good to know", hint: "Tier 2" },
	{ value: "detail", label: "Detail", hint: "Tier 3" },
	{ value: "none", label: "Not set", hint: "No tier, not core" },
];

const IMPORTANCE_VALUES: readonly string[] = IMPORTANCE_CHOICES.map((c) => c.value);

export function isImportance(value: unknown): value is Importance {
	return typeof value === "string" && IMPORTANCE_VALUES.includes(value);
}

/** The card's importance, or "mixed" when its tier and core flag do not make one of the four (see the file header). A stored card has no tier or `undefined`; the rows and details the screen gets say `null`: both mean "not set". */
export function importanceOf(card: { tier?: 1 | 2 | 3 | null; core: boolean }): Importance | "mixed" {
	const tier = card.tier ?? undefined;
	if (card.core) return tier === undefined || tier === 1 ? "core" : "mixed";
	if (tier === undefined) return "none";
	return tier === 2 ? "good" : tier === 3 ? "detail" : "mixed";
}

/** The card with this importance (tier and core both rewritten). */
export function withImportance(card: StudyCard, importance: Importance): StudyCard {
	const { tier: _tier, ...rest } = card;
	switch (importance) {
		case "core":
			return { ...rest, tier: 1, core: true };
		case "good":
			return { ...rest, tier: 2, core: false };
		case "detail":
			return { ...rest, tier: 3, core: false };
		case "none":
			return { ...rest, core: false };
	}
}

// ─── tags ────────────────────────────────────────────────────────────────────

export const TAG_MAX_CHARS = 100;
export const TAGS_MAX = 50;

/**
 * One tag as it is stored: trimmed, inner whitespace collapsed, no commas or control characters (a comma separates tags in the
 * editor). `::` is the hierarchy ("Exam::Ch1") and stays. Null when nothing is left or it is too long.
 */
export function cleanTag(raw: unknown): string | null {
	if (typeof raw !== "string") return null;
	const tag = raw.replace(/[\u0000-\u001f\u007f,]/g, " ").trim().replace(/\s+/g, " ");
	return tag.length === 0 || tag.length > TAG_MAX_CHARS ? null : tag;
}

/** Tags are case-insensitive (like Anki's): "exam" and "Exam" are one. */
const sameTag = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

/** A list of tags from a request: every entry cleaned, duplicates (any letter case) dropped, the first spelling kept. A bad entry is a 400. */
export function tagList(raw: unknown, what = "tags"): string[] {
	if (!Array.isArray(raw)) throw new StudyInputError(`${what} must be a list of tags`, 400);
	const out: string[] = [];
	for (const entry of raw) {
		const tag = cleanTag(entry);
		if (tag === null) throw new StudyInputError(`A tag needs 1-${TAG_MAX_CHARS} characters (no commas): ${typeof entry === "string" ? JSON.stringify(entry) : String(entry)}`, 400);
		if (!out.some((t) => sameTag(t, tag))) out.push(tag);
	}
	return out;
}

/** The card with exactly these tags. */
export function withTags(card: StudyCard, tags: readonly string[]): StudyCard {
	if (tags.length > TAGS_MAX) throw new StudyInputError(`A card can have at most ${TAGS_MAX} tags`, 400);
	return { ...card, tags: [...tags] };
}

/** The card's tags with `add` put at the end (those it has already, in any letter case, stay as they are) and `remove` taken out (any letter case). */
export function editTags(card: StudyCard, add: readonly string[], remove: readonly string[]): StudyCard {
	const kept = card.tags.filter((t) => !remove.some((r) => sameTag(r, t)));
	for (const tag of add) if (!kept.some((t) => sameTag(t, tag))) kept.push(tag);
	return withTags(card, kept);
}

// ─── place ───────────────────────────────────────────────────────────────────

/**
 * The card in this course and subdeck (`subdeck` empty or undefined = no subdeck; the name is already resolved by the server). In
 * another course the card no longer belongs to its exams: exams are a course's own (its inherited ones follow its PDF or lesson).
 */
export function withPlace(card: StudyCard, courseId: string, subdeck: string | undefined): StudyCard {
	const { topic: _topic, ...rest } = card;
	const moved = { ...rest, courseId, ...(subdeck ? { topic: subdeck } : {}) };
	if (courseId === card.courseId) return moved;
	const { exams: _exams, ...outOfExams } = moved;
	return outOfExams;
}

// ─── exams ───────────────────────────────────────────────────────────────────

/** The card with exactly these exams of its own (an empty list: none). The ids are already checked to be exams of its course. */
export function withOwnExams(card: StudyCard, exams: readonly string[]): StudyCard {
	const { exams: _old, ...rest } = card;
	const ids = [...new Set(exams)];
	return ids.length > 0 ? { ...rest, exams: ids } : rest;
}

// ─── bulk ────────────────────────────────────────────────────────────────────

/**
 * What the Cards screen can do to many cards at once (`restore` is the Undo of `delete`, `unarchive` the Undo of `archive`; `unarchive` with
 * `progress: "reset"` brings the cards back as new ones, `unreset` is the Undo of that: it gives them their earlier progress back).
 */
export const BULK_ACTIONS = ["move", "tags-add", "tags-remove", "exams-add", "exams-remove", "suspend", "unsuspend", "bury", "unbury", "importance", "archive", "unarchive", "unreset", "delete", "restore"] as const;
export type BulkAction = (typeof BULK_ACTIONS)[number];

export const isBulkAction = (value: unknown): value is BulkAction => typeof value === "string" && (BULK_ACTIONS as readonly string[]).includes(value);

/** More cards than this in one request is a mistake, not a selection (the whole collection is a few thousand). */
export const BULK_MAX = 20_000;

/** A bulk change that is checked and ready: the part of an action that is not "which cards". */
export type BulkEdit =
	| { action: "move"; courseId: string; subdeck: string | undefined }
	| { action: "tags-add" | "tags-remove"; tags: string[] }
	/** `exams` per course id: the exams asked for that are exams of that course (a card only ever gets exams of its own course). */
	| { action: "exams-add" | "exams-remove"; exams: Readonly<Record<string, readonly string[]>> }
	| { action: "suspend" | "unsuspend" | "bury" | "unbury" | "archive" | "unreset" }
	/** `reset`: the cards come back as new ones ("Start as new", core/card-progress.ts), not with the progress they had. */
	| { action: "unarchive"; reset: boolean }
	| { action: "importance"; importance: Importance };

/**
 * One card after a bulk change, stamped `editedAt`; null when the card is already as asked (nothing to write). Tags, place and importance
 * change that card only. Pure.
 */
export function bulkEdit(card: StudyCard, edit: BulkEdit, now: Date): StudyCard | null {
	const editedAt = now.toISOString();
	switch (edit.action) {
		case "move":
			return card.courseId === edit.courseId && card.topic === edit.subdeck ? null : { ...withPlace(card, edit.courseId, edit.subdeck), editedAt };
		case "tags-add":
		case "tags-remove": {
			const next = edit.action === "tags-add" ? editTags(card, edit.tags, []) : editTags(card, [], edit.tags);
			return next.tags.length === card.tags.length && next.tags.every((t, i) => t === card.tags[i]) ? null : { ...next, editedAt };
		}
		case "exams-add":
		case "exams-remove": {
			const asked = edit.exams[card.courseId] ?? [];
			const own = card.exams ?? [];
			const next = edit.action === "exams-add" ? [...own, ...asked.filter((id) => !own.includes(id))] : own.filter((id) => !asked.includes(id));
			return next.length === own.length ? null : { ...withOwnExams(card, next), editedAt };
		}
		case "importance":
			return importanceOf(card) === edit.importance ? null : { ...withImportance(card, edit.importance), editedAt };
		case "suspend":
			return card.suspended ? null : cardAfterAction(card, "suspend", now);
		case "unsuspend":
			return card.suspended ? cardAfterAction(card, "unsuspend", now) : null;
		case "bury":
			return card.buriedUntil === addDays(clockAt(now).today, 1) ? null : cardAfterAction(card, "bury", now);
		case "unbury":
			return card.buriedUntil === undefined ? null : cardAfterAction(card, "unbury", now);
		case "archive":
			return isArchived(card) ? null : cardArchived(card, now);
		case "unarchive":
			if (!isArchived(card)) return null;
			return edit.reset ? cardStartedAsNew(cardRestored(card, now), now) : cardRestored(card, now);
		case "unreset":
			return card.resetAt ? cardProgressBack(card, now) : null;
	}
}
