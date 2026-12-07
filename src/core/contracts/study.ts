/**
 * Study contracts — courses, flashcards, reviews, deadlines
 *
 * The spaced-repetition domain that replaces Anki + the Deadline Scheduler
 * add-on inside Learnbox. Same doctrine as the knowledge graph: the stored
 * truth is append-only (cards, reviews); everything scheduled is DERIVED by
 * folding the review ledger through FSRS (core/fsrs.ts) — a card's memory
 * state is never stored, so changing parameters re-derives every card.
 *
 * Dates are ISO-8601 strings (JSON-safe, sortable); `day` fields are local
 * calendar dates "YYYY-MM-DD". Pure types + tiny pure helpers.
 */

/** Review grade, Anki's buttons: 1 Again, 2 Hard, 3 Good, 4 Easy. */
export type StudyGrade = 1 | 2 | 3 | 4;

/** FSRS card phase (ts-fsrs State): 0 New, 1 Learning, 2 Review, 3 Relearning. */
export type StudyPhase = 0 | 1 | 2 | 3;

export type StudyCardKind = "basic" | "cloze" | "occlusion" | "mcq";

/**
 * One exam of a course (Learnbox 2.0, 2026-12). PDFs, lessons and cards belong to none, one or several exams of their course; the
 * exams drive the new-cards-per-day quota and the exam mode of the review intervals (core/exams.ts, core/study-queue.ts).
 */
export interface StudyExam {
	/** "exam_…", unique within the app. */
	id: string;
	name: string;
	/** The exam day, local calendar date "YYYY-MM-DD". */
	date: string;
	/** Review-only days before the exam: no new cards in them. */
	bufferDays: number;
	/** When the learner put the exam in the archive (after it, from Today or the course page). Absent = not archived. */
	archivedAt?: string;
	createdAt: string;
}

/** A subject (Fach). Its exams drive the new-cards-per-day quota. */
export interface StudyCourse {
	id: string;
	name: string;
	/** LEGACY (before 2026-12): the course's one exam day. Courses have no date any more: the first start of the version with exams
	 *  turns a date after 2026-12-07 into an exam and drops the field (server/exam-migration.ts). Never written anew, never read elsewhere. */
	deadline?: string;
	/** LEGACY: the review-only days of the old course date. Still written (an older app version refuses a course without it), no longer read:
	 *  every exam has its own `bufferDays`. */
	bufferDays: number;
	/** The course's exams, in the order they were made (archived ones included). Absent = none. */
	exams?: StudyExam[];
	/** Manual new-cards-per-day override; absent = automatic. */
	newPerDay?: number;
	/** The study order: this many cards of the mix (new cards and due reviews) in a row, then `mixLearning` due learning cards.
	 *  Absent = 1; 0 = the learning cards go first (core/study-queue.ts `courseMix`). Never both 0. */
	mixNew?: number;
	/** The due learning cards that follow them; absent = 2; 0 = the mix goes first. */
	mixLearning?: number;
	/** LEGACY (before Learnbox 2.0, 2026-11): the topic list of the subject (MedAnki's Themenliste). It is the same thing as the subdeck
	 *  list now: it is read as declared subdecks (`declaredSubdecks`) and dropped the next time the course is written. Never written anew. */
	topics?: string[];
	/** Only these subdecks: pages about anything else are skipped when a PDF is made for the course. (Named `strictTopics` for the records already stored.) */
	strictTopics?: boolean;
	/** The prefix of the `medanki_id` of this course's notes in the Obsidian vault (default: the course id). A course carried over from MedAnki keeps its old id here, so its notes in the vault are updated, not written twice. */
	vaultKey?: string;
	/** Subdecks (card topics) the learner switched off on the Mac: their cards are left out of the queue, the new-cards plan, the
	 *  weak spots and the widget (Learnbox 2.0, 2026-11). The cards and their history stay. Never sent to a phone: the phone
	 *  keeps its own choice of subdecks (Slice 10h). Absent = every subdeck is on. */
	inactiveTopics?: string[];
	/** Subdecks created ahead of their first card (a lesson started for something new, a list from a file, a name typed on the course page).
	 *  The list a learner sees is these (and the legacy `topics`) plus every topic a card of the course carries; it is the one list the PDFs'
	 *  focus, the sorting of drafts and the topic notes work from. Not sent to a phone either. */
	subdecks?: string[];
	/** The course's colour on the Mac's screens (core/course-color.ts); absent = the palette colour of its place in the list. Not sent to a phone. */
	color?: string;
	/** When the course was put into the archive (ISO); absent = not archived. An archived course leaves the sidebar, Today, studying, the
	 *  Cards screen, the lists of lessons and PDFs and the phone's deck; its cards, lessons and PDFs are not touched (server/course-archive.ts). */
	archivedAt?: string;
	createdAt: string;
}

/** One subdeck of a course, as the Study and Courses screens list it. Cards without a topic belong to no subdeck. */
export interface StudySubdeck {
	name: string;
	/** Live (unsuspended) cards of the subdeck, switched on or not. */
	total: number;
	/** Of those, the cards never answered. */
	unseen: number;
	/** False = switched off. */
	active: boolean;
}

/** Where a card came from — the cross-feature links (PDF, graph, Anki). A PDF card made from a
 *  draft carries the draft's id: the cards of one draft (both directions, the gaps of one figure)
 *  are siblings, like the cards of an Anki note. A graph card (made from a lesson's statement)
 *  names the statement's node and, when a Create job made it, the job and draft the same way.
 *  A card typed in by hand is "manual"; one asked both ways is two cards that share a `noteId`. */
export type StudyCardOrigin =
	| { kind: "pdf"; jobId: string; page?: number; draftId?: string }
	| { kind: "graph"; nodeId: string; jobId?: string; draftId?: string }
	| { kind: "anki-import"; noteId: number }
	| { kind: "manual"; noteId?: string };

/** One stored flashcard. Fields are kind-specific named strings
 *  (basic: Front/Back; cloze: Text/Extra; …) — the .apkg export maps them. */
export interface StudyCard {
	id: string;
	courseId: string;
	topic?: string;
	kind: StudyCardKind;
	fields: Record<string, string>;
	tags: string[];
	/** Core-knowledge card (MedAnki::Kernwissen): introduced before others. */
	core: boolean;
	/** How central the card is, from the PDF it came from: 1 core, 2 good to know,
	 *  3 detail. Metadata for the Create focus screen; the queue keeps ordering by
	 *  `core` (a tier-1 card is created with core = true). Absent on older cards. */
	tier?: 1 | 2 | 3;
	origin: StudyCardOrigin;
	/** Which card of its note: the template index (basic: 0 forward, 1
	 *  reverse) or the cloze number minus one. Absent for a one-card note. */
	variant?: number;
	createdAt: string;
	/** True once the card is suspended / deleted (a later line wins). */
	suspended?: boolean;
	/** Study day "YYYY-MM-DD" on which a buried card is shown again (hidden before it). */
	buriedUntil?: string;
	/** When the learner put the card in the archive (Learnbox 2.0, 2026-11): it is out of studying, of the counts, of the Cards list, of the phone's deck and of
	 *  exports until it is restored. Its review history stays. Absent = not archived. */
	archivedAt?: string;
	/** The exam whose archiving put the card away (2026-12): restoring that exam brings it back. Absent = put away by hand (or not archived). */
	archivedByExam?: string;
	/** "Start as new" (2026-12, core/card-progress.ts): when the learner had the card begin again. Reviews older than this do not count for its
	 *  schedule (study-queue.ts `groupReviews`); they stay in the ledger and in the retention statistics. Absent = never begun again. */
	resetAt?: string;
	/** The exams (ids of the course's `exams`) the card itself was given (2026-12). Absent = none of its own. */
	exams?: string[];
	/** The exams of the PDF or lesson the card was made from (2026-12): a card always belongs to them as well. A copy the Mac keeps in step
	 *  whenever a card is written and whenever the PDF's or lesson's exams change (server/exam-inheritance.ts), so every reader (the
	 *  queue, the phone, the widget) sees them on the card itself. Never edited directly. Absent = none. */
	inheritedExams?: string[];
	/** When the learner last suspended, buried or edited the card. A change made on the phone is taken in on the Mac
	 *  only when it is newer than this (Slice 10e: the newer of two changes wins). Absent: never changed that way. */
	editedAt?: string;
}

/** One answered review — the ledger line. */
export interface StudyReview {
	cardId: string;
	at: string;
	grade: StudyGrade;
	/** Review duration in ms, when known (Anki import carries it). */
	ms?: number;
	/** An UNDO line: cancels the latest earlier review of this card (the ledger
	 *  stays append-only; `effectiveReviews` drops the pair). `grade` repeats the undone one. */
	undo?: true;
}

/** A card's derived memory + schedule state (never stored). */
export interface StudyCardState {
	cardId: string;
	phase: StudyPhase;
	due: string;
	stability: number;
	difficulty: number;
	scheduledDays: number;
	reps: number;
	lapses: number;
	lastReview?: string;
	learningSteps: number;
}

// ─── review-screen wire types (GET/POST /api/study/*) ────────────────────────

/** Cards waiting in a course's queue right now. */
export interface StudyQueueCounts {
	new: number;
	learning: number;
	review: number;
}

/** The next exam of a course or a card, as the screens show it. */
export interface StudyNextExam {
	id: string;
	name: string;
	date: string;
	/** 0 = today. */
	daysLeft: number;
	bufferDays: number;
}

/** One row of the "which course?" screen. */
/** An exam to pick (a checkbox): id, name and day. */
export interface StudyExamChoice {
	id: string;
	name: string;
	/** "YYYY-MM-DD". */
	date: string;
}

export interface StudyCourseSummary {
	id: string;
	name: string;
	/** The course's exams that are not archived, nearest day first (what a lesson or a PDF can be for; the Mac engine always sends it). */
	exams?: StudyExamChoice[];
	/** The course's nearest exam that is not over (today's included) and not archived; absent = none. Today suggests a practice quiz in its buffer days. */
	nextExam?: StudyNextExam;
	/** The course's exams that are over (their day is before today) and not archived yet, oldest first: Today asks to archive each. Absent = none. */
	overExams?: StudyExamChoice[];
	/** Days to that exam, else null. */
	daysLeft: number | null;
	/** Unseen cards without an exam ahead that wait while an exam of the course is ahead (the Mac engine always sends it). */
	waiting?: number;
	/** The last exam ahead: the cards without one wait until after it (absent when nothing waits). */
	waitUntil?: StudyNextExam;
	/** Live cards of the subdecks that are switched on (and of cards without a subdeck). */
	total: number;
	counts: StudyQueueCounts;
	newQuota: number;
	/** The course's subdecks with their card counts, switched off ones included (the Mac engine always sends it). */
	subdecks?: StudySubdeck[];
	/** Of `total`, the cards never answered (the Mac engine always sends it): `total - unseen` are learned. */
	unseen?: number;
	/** The course's colour (core/course-color.ts; the Mac engine always sends it). */
	color?: string;
	/** Set only when archived courses were asked for (the course page, name lookups): when the course went into the archive. */
	archivedAt?: string;
}

/** The card on screen: both sides pre-rendered (script-free HTML, media inlined as data: URIs). */
export interface StudyCardView {
	id: string;
	kind: StudyCardKind;
	bucket: "new" | "learning" | "review";
	core: boolean;
	topic?: string;
	front: string;
	back: string;
	/** The card's raw fields (the edit panel). */
	fields: Record<string, string>;
	/** Other cards of the same Anki note — an edit changes them too. */
	siblings: number;
	/** Bildcloze: figure left, gaps right — the page gives the card the full pane width. */
	split: boolean;
	/** Interval label per grade, e.g. { 1: "1m", 2: "6m", 3: "10m", 4: "3d" }. */
	intervals: Record<StudyGrade, string>;
}

/** Answer to "next card" — `card` is null once the course is done for today. */
export interface StudyNextResult {
	courseId: string;
	counts: StudyQueueCounts;
	/** Step counter the client sends back (the position in the queue's order). */
	step: number;
	card: StudyCardView | null;
}
