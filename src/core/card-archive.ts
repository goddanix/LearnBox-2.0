/**
 * The archive for cards (Learnbox 2.0, 2026-11): a card the learner put away. It is not deleted — its fields, tags, subdeck and review
 * history all stay — but it is out of studying, of the counts, of the Cards list, of the phone's deck and of exports until it is restored.
 * Like pausing it is a flag on the card (`archivedAt`), stamped with the time so the Archive screen can show the newest first; unlike
 * pausing it is also hidden. PURE — the server applies it (src/server/archive.ts).
 */

import type { StudyCard } from "./contracts/study.ts";

/** Is the card in the archive? */
export const isArchived = (card: Pick<StudyCard, "archivedAt">): boolean => Boolean(card.archivedAt);

/** The card in the archive (stamped `archivedAt` and `editedAt`; archiving twice keeps the first stamp). */
export function cardArchived(card: StudyCard, now: Date): StudyCard {
	const at = now.toISOString();
	return { ...card, archivedAt: card.archivedAt ?? at, editedAt: at };
}

/** The card in the archive because its exam went there (2026-12): stamped with the exam, so restoring the exam brings it back. */
export function cardArchivedByExam(card: StudyCard, examId: string, now: Date): StudyCard {
	const at = now.toISOString();
	return { ...card, archivedAt: card.archivedAt ?? at, archivedByExam: examId, editedAt: at };
}

/** The card brought back: everything as it was, studied again from the next session on. */
export function cardRestored(card: StudyCard, now: Date): StudyCard {
	const { archivedAt: _drop, archivedByExam: _exam, ...rest } = card;
	return { ...rest, editedAt: now.toISOString() };
}
