/**
 * Cards typed in by hand (Learnbox 2.0, 2026-11, the Cards screen's "New card"): plain text → card HTML, and the study cards of one
 * question/answer note — one card, or two when the learner wants it asked both ways (the two directions share a `noteId`, so they are the
 * cards of one note: an edit of the fields changes both, the duplicate check never pairs them, the .apkg export makes one note of them).
 */

import type { StudyCard } from "./contracts/study.ts";
import { type Importance, withImportance } from "./card-change.ts";

const escapeHtml = (s: string): string => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

/** What a card field may hold at most (a card is a prompt, not a document). */
export const NEW_FIELD_MAX_CHARS = 20_000;

/**
 * Plain text → card HTML: everything is escaped (a "<" the learner typed stays a "<"), **bold** works, a line break is a line break.
 * Unlike the PDF cards' text it adds nothing of its own (no English gloss for Latin terms): what was typed is what is shown.
 */
export function plainToHtml(text: string): string {
	return escapeHtml(text.replace(/\r\n?/g, "\n").trim())
		.replace(/\*\*([\s\S]+?)\*\*/g, "<b>$1</b>")
		.replace(/\n/g, "<br>");
}

export interface NewNote {
	courseId: string;
	/** The subdeck's name as it is stored; absent = the card is in none. */
	subdeck?: string;
	front: string;
	back: string;
	extra: string;
	/** Also ask back → front: a second card. */
	reverse: boolean;
	tags: readonly string[];
	importance: Importance;
	/** The id of the first card (the second adds `_v1`); also the note id the two directions share. */
	id: string;
	at: string;
}

/** The study cards of one new question/answer note (the texts are plain, see `plainToHtml`). */
export function newNoteCards(n: NewNote): StudyCard[] {
	const fields = { Front: plainToHtml(n.front), Back: plainToHtml(n.back), Extra: plainToHtml(n.extra), Source: "", Reverse: n.reverse ? "y" : "" };
	const make = (k: number): StudyCard =>
		withImportance(
			{
				id: k === 0 ? n.id : `${n.id}_v${k}`,
				courseId: n.courseId,
				...(n.subdeck ? { topic: n.subdeck } : {}),
				kind: "basic",
				fields: { ...fields },
				tags: [...n.tags],
				core: false,
				origin: n.reverse ? { kind: "manual", noteId: n.id } : { kind: "manual" },
				...(n.reverse ? { variant: k } : {}),
				createdAt: n.at,
			},
			n.importance,
		);
	return n.reverse ? [make(0), make(1)] : [make(0)];
}
