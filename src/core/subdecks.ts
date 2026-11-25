/**
 * Subdecks on the Mac (Learnbox 2.0, 2026-11): which subdecks (card topics) of a course are switched on, the list the
 * Study and Courses screens show, and the name rules for a new one. Pure: the queue, the weak spots, the server and the
 * screens all read the same decision from here.
 *
 * A subdeck is a card's `topic`. A card without a topic belongs to no subdeck and is always on. A course keeps the
 * subdecks that are OFF (`inactiveTopics`), not the ones that are on, so a subdeck that appears later (a new PDF, a new
 * lesson) starts on.
 */

import type { StudyCard, StudyCourse, StudyReview, StudySubdeck } from "./contracts/study.ts";
import { isArchived } from "./card-archive.ts";

export const SUBDECK_NAME_MAX = 80;
/** More subdecks than this in one course is a mistake, not a use: it bounds the list a request may carry. */
export const SUBDECKS_MAX = 500;

/** A subdeck name as stored: trimmed, inner whitespace collapsed to single spaces. Null when it is empty, too long or has control characters. */
export function cleanSubdeckName(raw: unknown): string | null {
	if (typeof raw !== "string") return null;
	const name = raw.trim().replace(/\s+/g, " ");
	if (name.length === 0 || name.length > SUBDECK_NAME_MAX || /[\u0000-\u001f\u007f]/.test(name)) return null;
	return name;
}

/** Is the card's subdeck switched off in its course? A card without a subdeck never is. */
export function isDeactivated(course: Pick<StudyCourse, "inactiveTopics">, card: Pick<StudyCard, "topic">): boolean {
	const off = course.inactiveTopics;
	return Boolean(off && off.length > 0 && card.topic && off.includes(card.topic));
}

/**
 * The subdecks a course declares ahead of any card: its `subdecks`, plus the legacy `topics` (the Create side's old topic
 * list, which is the same thing as a subdeck list now and is folded in on the next write of the course).
 */
export function declaredSubdecks(course: Pick<StudyCourse, "subdecks" | "topics">): string[] {
	const out = [...(course.subdecks ?? [])];
	for (const t of course.topics ?? []) if (!out.includes(t)) out.push(t);
	return out;
}

/**
 * The course's subdecks, in the order their first card appears in the ledger, then the ones created ahead of any card.
 * Counts include suspended-free cards only; `reviewsByCard` tells which cards were never answered.
 */
export function courseSubdecks(
	course: StudyCourse,
	cards: readonly StudyCard[],
	reviewsByCard: ReadonlyMap<string, readonly StudyReview[]>,
): StudySubdeck[] {
	const off = new Set(course.inactiveTopics ?? []);
	const rows = new Map<string, StudySubdeck>();
	const row = (name: string): StudySubdeck => {
		let r = rows.get(name);
		if (!r) {
			r = { name, total: 0, unseen: 0, active: !off.has(name) };
			rows.set(name, r);
		}
		return r;
	};
	for (const card of cards) {
		if (card.courseId !== course.id || card.suspended || isArchived(card) || !card.topic) continue;
		const r = row(card.topic);
		r.total++;
		const reviews = reviewsByCard.get(card.id);
		if (!reviews || reviews.length === 0) r.unseen++;
	}
	for (const name of declaredSubdecks(course)) row(name);
	return [...rows.values()];
}

/** The names of the course's subdecks: the one list the PDF focus, the sorting of drafts, the notes and the lessons work from. */
export function subdeckNames(course: StudyCourse, cards: readonly StudyCard[]): string[] {
	return courseSubdecks(course, cards, new Map()).map((s) => s.name);
}

/** The existing subdeck called `name` (any letter case), or undefined. */
export function findSubdeck(subdecks: readonly Pick<StudySubdeck, "name">[], name: string): string | undefined {
	const wanted = name.toLowerCase();
	return subdecks.find((s) => s.name.toLowerCase() === wanted)?.name;
}

/** A change the Subdecks list offers: flip one, keep only one, or switch everything on. */
export type SubdeckChange = { kind: "toggle"; name: string } | { kind: "only"; name: string } | { kind: "all" };

/** The switched-off list a change leads to (in the order of the list shown), ready to send as the course's `inactiveTopics`. */
export function inactiveAfter(subdecks: readonly Pick<StudySubdeck, "name" | "active">[], change: SubdeckChange): string[] {
	switch (change.kind) {
		case "all":
			return [];
		case "only":
			return subdecks.filter((s) => s.name !== change.name).map((s) => s.name);
		case "toggle":
			return subdecks.filter((s) => (s.name === change.name ? s.active : !s.active)).map((s) => s.name);
	}
}

const SUGGESTION_MAX = 60;

/** A subdeck name suggested by what the learner wants to learn: the first line of the message, without its closing punctuation, cut at a word boundary. Empty when there is nothing to take. */
export function suggestSubdeckName(message: string): string {
	const first = message.split("\n").map((l) => l.trim()).find((l) => l.length > 0) ?? "";
	let name = first.replace(/\s+/g, " ").replace(/[\s.!?:;,]+$/, "");
	if (name.length > SUGGESTION_MAX) {
		const space = name.lastIndexOf(" ", SUGGESTION_MAX);
		name = name.slice(0, space > 0 ? space : SUGGESTION_MAX).replace(/[\s.!?:;,]+$/, "");
	}
	return cleanSubdeckName(name) ?? "";
}
