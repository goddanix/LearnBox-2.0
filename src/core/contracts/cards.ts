/**
 * Card browser contracts (Learnbox 2.0, 2026-11, the "Cards" screen): the wire shapes of GET /api/cards, /api/cards/facets and
 * /api/cards/:id — a light row per card for the table, the counters for the left pane, the full card for the right pane.
 *
 * Everything shown is DERIVED on every request from the ledgers (cards, reviews) like the review queue is: nothing here is stored.
 */

import type { StudyCardKind, StudyGrade } from "./study.ts";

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
}

/** The columns of the table (each sortable). */
export const CARD_SORT_KEYS = ["question", "answer", "course", "subdeck", "kind", "tags", "status", "due", "reps", "lapses", "source", "tier", "created"] as const;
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
}

/** POST /api/cards/bulk — what happened to the cards of a request. */
export interface CardBulkResult {
	action: "move" | "tags-add" | "tags-remove" | "suspend" | "unsuspend" | "bury" | "unbury" | "importance" | "delete" | "restore";
	/** Cards that were changed (deleted, brought back). */
	changed: number;
	/** Cards that were already as asked (already paused, already in that subdeck, still live for a restore). */
	unchanged: number;
	/** Ids of the request that no card has: a screen that was a little behind. */
	missing: number;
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

