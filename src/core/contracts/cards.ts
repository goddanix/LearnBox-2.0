/**
 * Card browser contracts (Learnbox 2.0, 2026-11, the "Cards" screen): the wire shapes of GET /api/cards, /api/cards/facets and
 * /api/cards/:id — a light row per card for the table, the counters for the left pane, the full card for the right pane.
 *
 * Everything shown is DERIVED on every request from the ledgers (cards, reviews) like the review queue is: nothing here is stored.
 */

import type { CardDraft } from "./create-cards.ts";
import type { Box } from "./page-layout.ts";
import type { StudyCardKind, StudyExamChoice, StudyGrade } from "./study.ts";

/** Where a card is in its learning, from the FSRS fold of its reviews (a card never answered is "new"). */
export type CardStatus = "new" | "learning" | "review" | "relearning";

/** One row of the table: the plain-text view of a card plus what is derived from its reviews. */
export interface CardRow {
	id: string;
	courseId: string;
	/** The course's name (the id when the course is gone). */
	course: string;
	/** The subdeck ("topic"); the empty string for a card that has none. */
	subdeck: string;
	/** The names of the exams the card belongs to (its own and those of its PDF or lesson), nearest day first. */
	exams: string[];
	kind: StudyCardKind;
	/** The question side as one line of text, capped. */
	question: string;
	/** The answer side as one line of text, capped. */
	answer: string;
	tags: string[];
	status: CardStatus;
	/** Suspended (the app says "paused"). */
	paused: boolean;
	/** Buried until a later study day. */
	buried: boolean;
	/** When the card is due (ISO); null for a card never answered. */
	due: string | null;
	reps: number;
	lapses: number;
	/** Where the card came from: "<PDF name> · p. 4", "Anki", "Lesson" or "Manual". */
	source: string;
	/** The importance tier 1 core / 2 good to know / 3 detail; null = not set. */
	tier: 1 | 2 | 3 | null;
	/** Core-knowledge card: introduced before the others. */
	core: boolean;
	createdAt: string;
	editedAt?: string;
	/** The card waits in Deleted (found by `is:deleted` / `deletion:<id>`): view-only here. */
	deleted?: true;
}

/** The columns of the table (each sortable). */
export const CARD_SORT_KEYS = ["question", "answer", "course", "subdeck", "exams", "kind", "tags", "status", "due", "reps", "lapses", "source", "tier", "created"] as const;
export type CardSortKey = (typeof CARD_SORT_KEYS)[number];
export type CardSortDir = "asc" | "desc";

/** The most rows one list carries; a search with more matches says so (`capped`). */
export const CARD_LIST_MAX = 5000;

/** GET /api/cards — the cards a search matches. */
export interface CardList {
	rows: CardRow[];
	/** Every match, also beyond `CARD_LIST_MAX`. */
	total: number;
	/** The cards of the whole collection (what an empty search shows). */
	all: number;
	capped: boolean;
}

/** A counter of the left pane: a name and how many cards carry it. */
export interface CardFacetCount {
	name: string;
	count: number;
}

export interface CardFacetCourse {
	id: string;
	name: string;
	/** The course's colour name (core/course-color.ts). */
	color: string;
	total: number;
	subdecks: CardFacetCount[];
	/** Cards of the course that are in no subdeck. */
	unfiled: number;
	/** The course's exams that are not archived, nearest day first (what "Exams" on the selected cards offers). */
	exams: CardExamChoice[];
}

/** An exam a card can be given. */
export type CardExamChoice = StudyExamChoice;

/** An exam a card belongs to, as the right pane lists it: its own (removable) or from its PDF or lesson (not removable here). */
export interface CardExamTag extends StudyExamChoice {
	inherited: boolean;
	/** For an inherited exam: where it comes from ("Lecture 4.pdf", "the lesson"). */
	from?: string;
}

/** GET /api/cards/facets — the counters of the left pane, over the whole collection (not the current search). */
export interface CardFacets {
	total: number;
	courses: CardFacetCourse[];
	/** New / learning / review / due / paused / buried. */
	status: { new: number; learn: number; review: number; due: number; suspended: number; buried: number };
	/** Every tag AND every parent of a tag ("a", "a::b" for "a::b::c"), each with the cards below it. */
	tags: CardFacetCount[];
	origin: { pdf: number; anki: number; graph: number; manual: number };
	/** The PDFs the cards came from. */
	pdfs: CardFacetCount[];
	tier: { core: number; 1: number; 2: number; 3: number; none: number };
	kind: Record<StudyCardKind, number>;
}

/** A card's schedule as the right pane shows it. */
export interface CardDetailState {
	status: CardStatus;
	/** ISO; null for a card never answered. */
	due: string | null;
	reps: number;
	lapses: number;
	/** Current interval in days. */
	interval: number;
	stability: number;
	difficulty: number;
	lastReview?: string;
	/** The grades given so far, oldest first (undone ones left out). */
	history: StudyGrade[];
}

/** GET /api/cards/:id — the whole card: raw fields for the editor, both faces rendered for the preview. */
export interface CardDetail {
	id: string;
	courseId: string;
	course: string;
	subdeck: string;
	kind: StudyCardKind;
	/** The raw fields (HTML), in the card's own order. */
	fields: Record<string, string>;
	tags: string[];
	tier: 1 | 2 | 3 | null;
	core: boolean;
	paused: boolean;
	buried: boolean;
	source: string;
	/** The exams the card belongs to, nearest day first; and the course's exams it could be given (not archived). */
	exams: CardExamTag[];
	examChoices: CardExamChoice[];
	/** The PDF page the card was made from, when its Create job is known (the page view opens there). */
	page?: { jobId: string; page: number };
	/** A gap of a whole-figure card made from a PDF: the draft whose gaps the gap editor changes. */
	gapCard?: { jobId: string; cardId: string };
	/** Both faces as script-free HTML, media inlined (like the review screen). */
	front: string;
	back: string;
	/** Bildcloze: figure left, gaps right — wants the full width. */
	split: boolean;
	/** Other cards of the same Anki note or PDF draft: an edit of the fields changes them too. */
	siblings: number;
	state: CardDetailState;
	createdAt: string;
	editedAt?: string;
	/** The card waits in Deleted: shown read-only, restored or deleted for good from there. */
	deleted?: true;
}

/** POST /api/cards/bulk — what happened to the cards of a request. */
export interface CardBulkResult {
	action: "move" | "tags-add" | "tags-remove" | "exams-add" | "exams-remove" | "suspend" | "unsuspend" | "bury" | "unbury" | "importance" | "archive" | "unarchive" | "unreset" | "delete" | "restore";
	/** Cards that were changed (deleted, brought back). */
	changed: number;
	/** Set for an `unarchive` that started the cards as new (`progress: "reset"`): their earlier progress waits for the Undo (`unreset`). */
	reset?: true;
	/** Cards that were already as asked (already paused, already in that subdeck, still live for a restore). */
	unchanged: number;
	/** Ids of the request that no card has: a screen that was a little behind. */
	missing: number;
}

/** POST /api/cards/new — the card (or the two cards of a question asked both ways) that was made. */
export interface CardCreated {
	/** The new cards' ids, the forward card first. */
	ids: string[];
	courseId: string;
	/** The subdeck as it is stored ("" = none). */
	subdeck: string;
}

/** One group of cards that look like the same card (GET /api/cards/duplicates). */
export interface CardDuplicateGroup {
	/** The weakest link inside the group, 0-1 (1 = the same text). */
	score: number;
	reason: "identical" | "similar";
	/** The card to keep: most reviews, else the older. */
	keep: string;
	/** The cards, the suggested keeper first. */
	cards: CardRow[];
}

export interface CardDuplicates {
	courseId: string;
	course: string;
	threshold: number;
	/** Live cards of the course that were compared. */
	scanned: number;
	/** Groups found; `groups` may hold fewer (the most certain first). */
	total: number;
	groups: CardDuplicateGroup[];
}

/** One card on a PDF page (GET /api/cards/page): a card of the page's Create job, and the study card made from it when it was adopted. */
export interface CardPageRow {
	/** The draft's id in the Create job (unique within the job, "p003-c01"). */
	id: string;
	/** 1-based position on the page (the number shown on the box and in the list). */
	number: number;
	type: CardDraft["type"];
	tier: 1 | 2 | 3;
	/** Question and answer sides as one line of text each, capped. */
	question: string;
	answer: string;
	/** "mine" = a card of the collection; "draft" = made by the PDF run, not adopted yet; "removed" = adopted once and deleted since. */
	fate: "mine" | "draft" | "removed";
	/** The study card's id when `fate` is "mine". */
	studyCardId: string | null;
	/** Page-normalised boxes: where the card's text comes from, the part a mask covers, the part of the page its picture shows. */
	sourceBox: Box | null;
	maskBox: Box | null;
	figureBox: Box | null;
	/** An occlusion picture drawn with an older mask version than the current one (it can be drawn again). */
	outdated: boolean;
	/** A whole-figure gap card with a picture: its gaps can be changed in the gap editor. */
	gaps: boolean;
}

/** GET /api/cards/page?job=&page= — the rendered PDF page with the boxes of its cards, and the cards. */
export interface CardPageView {
	jobId: string;
	jobName: string;
	page: number;
	/** The pages of the job that have a rendered picture, ascending (what the arrows walk). */
	pages: number[];
	imageUrl: string;
	/** The model's short title of the page. */
	topic: string;
	/** The page held nothing to learn (title page, table of contents …). */
	skipped: boolean;
	cards: CardPageRow[];
	/** How many of `cards` are `outdated`. */
	outdated: number;
	/** Picture-mask cards on this page, and in the whole job (what "Redraw" works on). */
	masks: number;
	jobMasks: number;
	/** Cards of the whole job whose mask picture is `outdated`. */
	jobOutdated: number;
	/** Where a card added by hand here goes by default: the course and subdeck the page's cards of the collection are in, else the PDF's own. */
	defaults: { courseId: string; subdeck: string } | null;
}

/** POST /api/cards/page/card — a card made by hand on a PDF page and taken into the collection. */
export interface CardPageAdded {
	/** The new card's id on the page ("p004-c05"). */
	id: string;
	/** Its cards in the collection (two when it is asked both ways). */
	cardIds: string[];
	courseId: string;
	/** The subdeck the card is in ("" = none). */
	subdeck: string;
	/** Cards of the collection whose picture changed because the new mask shares their figure (what undo takes back). */
	redrawn: CardRedrawUndo[];
}

/**
 * What POST /api/cards/redraw undoes with: a card of the collection and what it showed before — the two pictures of a mask card, or
 * (a whole-figure gap card, where `QuestionImage` / `AnswerImage` are "") its Text field.
 */
export interface CardRedrawUndo {
	id: string;
	QuestionImage: string;
	AnswerImage: string;
	Text?: string;
}

/** POST /api/cards/redraw — the masks of one page (or every page) of a Create job drawn again, and the cards of the collection that now show the new pictures. */
export interface CardRedrawResult {
	jobId: string;
	/** The pages that were drawn again. */
	pages: number[];
	/** Mask pictures drawn again (cards of the pages, whether in the collection or not). */
	pictures: number;
	/** Cards of the collection that were pointed at new pictures. */
	cards: number;
	/** Pages that were being worked on and were left alone. */
	busy: number[];
	/** Pages that could not be drawn (the PDF is gone, …), with the reason. */
	failed: Array<{ page: number; error: string }>;
	/** What it takes to put the collection's cards back (POST /api/cards/redraw/undo). */
	undo: CardRedrawUndo[];
}

/** POST /api/cards/redraw/undo */
export interface CardRedrawUndone {
	restored: number;
	/** Cards that are gone, or are no picture cards any more. */
	missing: number;
}

/** One card in the archive, as the Archive screen lists it (newest archived first). */
export interface ArchivedCardRow {
	id: string;
	courseId: string;
	/** The course's name (the id when the course is gone). */
	course: string;
	/** The subdeck; the empty string for a card that has none. */
	subdeck: string;
	/** The question side as one line of text, capped. */
	question: string;
	/** When it was put in the archive (ISO). */
	archivedAt: string;
}

/** GET /api/archive/cards — the cards in the archive. */
export interface ArchivedCards {
	cards: ArchivedCardRow[];
	/** With `?match=<text>` (the Archive screen's search, 2026-12): the ids of the cards whose fields hold the text, as the Cards search reads it. */
	matches?: string[];
}

/** What goes into the archive with an exam (or came back with it): the cards, lessons and PDFs whose exams are then all archived. */
export interface ExamArchiveCounts {
	cards: number;
	lessons: number;
	pdfs: number;
}

/** What bringing cards back from the archive can do with their progress (2026-12): `keep` as it was (the default), or `reset` = start as new. */
export type RestoreProgress = "keep" | "reset";

/** An exam brought back: how many of each came back, and, when the cards started as new, their ids (the Undo gives them their progress back). */
export interface ExamRestoreResult extends ExamArchiveCounts {
	reset?: string[];
}

/** POST /api/archive/restore-preview — what bringing these back would do with progress: the cards, how many of them have been studied, how many are due today with it. */
export interface RestorePreview {
	cards: number;
	withProgress: number;
	dueToday: number;
}

/** One archived exam on the Archive screen (2026-12), with what is still in the archive because of it. */
export interface ArchivedExamRow extends ExamArchiveCounts {
	id: string;
	courseId: string;
	/** The course's name. */
	course: string;
	name: string;
	/** The exam day, "YYYY-MM-DD". */
	date: string;
	/** When it was put in the archive (ISO). */
	archivedAt: string;
}

export interface ArchivedExams {
	exams: ArchivedExamRow[];
}

/** What a course holds that is not archived (what archiving it puts away with it); `running` = a card run or a practice quiz of it is still going, which stops archiving. */
export interface CourseArchiveCounts {
	cards: number;
	lessons: number;
	pdfs: number;
	running: boolean;
}

/** One course in the archive, as the Archive screen's Courses tab lists it. */
export interface ArchivedCourseRow {
	id: string;
	name: string;
	color: string;
	archivedAt: string;
	cards: number;
	lessons: number;
	pdfs: number;
}

export interface ArchivedCourses {
	courses: ArchivedCourseRow[];
}
