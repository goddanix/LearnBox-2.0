/**
 * Folding the deletion log (core/contracts/deleted.ts) into what the Deleted list shows. Pure: the store hands over the parsed lines.
 *
 * An item (card, lesson, PDF or practice quiz) is listed under its MOST RECENT deletion action only, and not at all once a later `restored` or `purged`
 * line names it. Order is line order (the file is append-only), never the `at` stamps.
 */

import { DELETION_CAUSES, type DeletedRef, type DeletionCause, type DeletionEntry, type DeletionLine } from "./contracts/deleted.ts";

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null;
const isString = (v: unknown): v is string => typeof v === "string";

function refsOf(v: unknown): DeletedRef[] | null {
	if (v === undefined) return [];
	if (!Array.isArray(v)) return null;
	const out: DeletedRef[] = [];
	for (const r of v) {
		if (!isRecord(r) || !isString(r.id)) return null;
		out.push(isString(r.courseId) ? { id: r.id, courseId: r.courseId } : { id: r.id });
	}
	return out;
}

function idsOf(v: unknown): string[] | null {
	if (v === undefined) return [];
	return Array.isArray(v) && v.every(isString) ? (v as string[]) : null;
}

/** A parsed JSONL value as a log line, or null for anything foreign or corrupt (skipped, never guessed at). */
export function readDeletionLine(v: unknown): DeletionLine | null {
	if (!isRecord(v) || v.v !== 1 || !isString(v.at)) return null;
	if (v.kind === "deleted") {
		const cards = refsOf(v.cards);
		const lessons = refsOf(v.lessons);
		const pdfs = refsOf(v.pdfs);
		const quizzes = refsOf(v.quizzes); // lines written before quizzes could be deleted have none
		if (!isString(v.id) || !(DELETION_CAUSES as readonly unknown[]).includes(v.cause) || !cards || !lessons || !pdfs || !quizzes) return null;
		return { v: 1, kind: "deleted", id: v.id, at: v.at, cause: v.cause as DeletionCause, cards, lessons, pdfs, quizzes };
	}
	if (v.kind === "restored" || v.kind === "purged") {
		const cards = idsOf(v.cards);
		const lessons = idsOf(v.lessons);
		const pdfs = idsOf(v.pdfs);
		const quizzes = idsOf(v.quizzes);
		if (!cards || !lessons || !pdfs || !quizzes) return null;
		return { v: 1, kind: v.kind, at: v.at, ...(cards.length > 0 ? { cards } : {}), ...(lessons.length > 0 ? { lessons } : {}), ...(pdfs.length > 0 ? { pdfs } : {}), ...(quizzes.length > 0 ? { quizzes } : {}) };
	}
	return null;
}

/** What still waits in Deleted, newest deletion first; an entry with nothing left is dropped. */
export function foldDeletions(lines: readonly DeletionLine[]): DeletionEntry[] {
	// item key → the deletion entry that owns it now (null = taken off the list again)
	const owner = new Map<string, string | null>();
	const key = (kind: "card" | "lesson" | "pdf" | "quiz", id: string) => `${kind}:${id}`;
	for (const line of lines) {
		if (line.kind === "deleted") {
			for (const r of line.cards) owner.set(key("card", r.id), line.id);
			for (const r of line.lessons) owner.set(key("lesson", r.id), line.id);
			for (const r of line.pdfs) owner.set(key("pdf", r.id), line.id);
			for (const r of line.quizzes) owner.set(key("quiz", r.id), line.id);
		} else {
			for (const id of line.cards ?? []) owner.set(key("card", id), null);
			for (const id of line.lessons ?? []) owner.set(key("lesson", id), null);
			for (const id of line.pdfs ?? []) owner.set(key("pdf", id), null);
			for (const id of line.quizzes ?? []) owner.set(key("quiz", id), null);
		}
	}
	const out: DeletionEntry[] = [];
	for (const line of lines) {
		if (line.kind !== "deleted") continue;
		const mine = (kind: "card" | "lesson" | "pdf" | "quiz", refs: DeletedRef[]) => refs.filter((r) => owner.get(key(kind, r.id)) === line.id);
		const cards = mine("card", line.cards);
		const lessons = mine("lesson", line.lessons);
		const pdfs = mine("pdf", line.pdfs);
		const quizzes = mine("quiz", line.quizzes);
		if (cards.length + lessons.length + pdfs.length + quizzes.length === 0) continue;
		out.push({ id: line.id, at: line.at, cause: line.cause, cards, lessons, pdfs, quizzes });
	}
	return out.reverse();
}
