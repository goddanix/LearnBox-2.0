/**
 * The "Deleted" trash (Learnbox 2.0, 2026-12): cards, lessons and PDFs the learner deleted wait there until they are restored or
 * deleted for good. The log of what was deleted is `deletions.jsonl` in the study data folder (src/store/deletions.ts); the fold
 * that turns its lines into the list is core/deletions.ts.
 */

/** What made a deletion: each has its own label in the Deleted list. */
export const DELETION_CAUSES = ["cards-screen", "duplicates", "create-delete", "duplicate-gaps", "lesson", "pdf", "quiz", "archive"] as const;
export type DeletionCause = (typeof DELETION_CAUSES)[number];

export const DELETION_CAUSE_LABELS: Record<DeletionCause, string> = {
	"cards-screen": "Deleted on the Cards screen",
	duplicates: "Duplicates removed",
	"create-delete": "Deleted with their drafts (Library)",
	"duplicate-gaps": "Duplicate gaps removed",
	lesson: "Lesson deleted",
	pdf: "PDF deleted",
	quiz: "Practice quiz deleted",
	archive: "Deleted in the Archive",
};

/** The causes the Cards screen's bulk delete may name (the others are made by the server itself); `archive` is the Archive screen's. */
export const BULK_DELETION_CAUSES = ["cards-screen", "duplicates", "archive"] as const satisfies readonly DeletionCause[];

/** One deleted thing, with the course it belonged to when it went. */
export interface DeletedRef {
	id: string;
	courseId?: string;
}

/** One line of deletions.jsonl: one user action that deleted things, or a later line that takes things off the list again. */
export type DeletionLine =
	| { v: 1; kind: "deleted"; id: string; at: string; cause: DeletionCause; cards: DeletedRef[]; lessons: DeletedRef[]; pdfs: DeletedRef[]; quizzes: DeletedRef[] }
	| { v: 1; kind: "restored" | "purged"; at: string; cards?: string[]; lessons?: string[]; pdfs?: string[]; quizzes?: string[] };

/** What is still waiting in Deleted from one deletion action (the folded view). */
export interface DeletionEntry {
	id: string;
	at: string;
	cause: DeletionCause;
	cards: DeletedRef[];
	lessons: DeletedRef[];
	pdfs: DeletedRef[];
	quizzes: DeletedRef[];
}

/** GET /api/deleted: one group per deletion action and course, newest first. */
export interface DeletedGroup {
	deletionId: string;
	at: string;
	cause: DeletionCause;
	causeLabel: string;
	/** Null = the items had no course ("No course"). */
	courseId: string | null;
	course: string;
	cards: Array<{ id: string; question: string }>;
	lessons: Array<{ id: string; title: string }>;
	pdfs: Array<{ id: string; title: string }>;
	quizzes: Array<{ id: string; title: string }>;
}

export interface DeletedList {
	groups: DeletedGroup[];
}
