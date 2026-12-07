/**
 * Practice quiz contracts (Learnbox 2.0, 2026-11, workflow slice 3): a QUIZ RUN is a set of MC questions Claude writes FOR A COURSE
 * (from its flashcards, weak ones first) in the style of the learner's mock test — "Which statements about X are correct?", four
 * statements A–D in random order, one to three of them true — that the learner answers one by one on a quiz screen. The run is saved as it goes (a question's answer is kept
 * when it is checked), so it can be left and reopened; at the end it shows a score, and wrong questions can be added to the course
 * as MC cards. Nothing here touches the schedule of the learner's existing cards.
 *
 * What was answered in earlier runs shapes the next one (core/quiz-history.ts): facts answered right stay out, questions answered
 * wrong come back.
 *
 * The questions are written from batches of the course's cards (core/quiz.ts plans them), written in the background like the
 * audio script; the screen polls and lets the learner start as soon as the first batch is in.
 */

import type { McqLetter } from "./create.ts";

/** Schema stamp on every run record. */
export const QUIZ_SCHEMA = 1;

/** The lengths the start panel offers. */
export const QUIZ_LENGTHS = [10, 20, 30] as const;
export type QuizLength = (typeof QUIZ_LENGTHS)[number];
export const DEFAULT_QUIZ_LENGTH: QuizLength = 20;

/** Cards one batch of questions is written from, and the questions it asks for. */
export const QUIZ_BATCH_CARDS = 8;
export const QUIZ_BATCH_QUESTIONS = 4;

/** A question naming more source cards than this names none of its own (it got the batch): its cards stay in the pool. */
export const QUIZ_MAX_SOURCE_CARDS = 4;
/** Earlier questions shown to Claude with one batch, so that it does not ask their facts again. */
export const QUIZ_KNOWN_LIMIT = 80;

/** The longest "Leave out" text of the start panel. */
export const QUIZ_LEAVE_OUT_CHARS = 300;

/** What a run is about: the course's weak spots (cards it has lapsed), the whole course, or one subdeck. */
export type QuizScope = { kind: "weak" } | { kind: "course" } | { kind: "subdeck"; subdeck: string };

/** The learner's answer to one question, kept when it is checked. */
export interface QuizAnswer {
	picked: McqLetter[];
	/** Exactly the correct letters — no more, no fewer. */
	right: boolean;
	at: string;
}

export interface QuizQuestion {
	/** "q01", "q02", … in the order the questions are asked. */
	id: string;
	question: string;
	options: Record<McqLetter, string>;
	/** Letters of ALL correct options, sorted; 1–3 of 4. */
	correct: McqLetter[];
	/** One line per letter. */
	explanation: string;
	/** The subdeck the question's cards come from (the most common one of them), when there is one. */
	topic?: string;
	/** The flashcards the question was written from. */
	cardIds: string[];
	/** Set on a question asked again because it was answered wrong: its first asking ("<run id>/<question id>"), and whether Claude rewrote it. */
	repeat?: { of: string; changed?: true };
	answer?: QuizAnswer;
	/** Set once the question became an MC card of the course. */
	adopted?: { cardId: string; at: string };
}

/** Writing the questions: still going, done, or nothing came of it. */
export type QuizState = "writing" | "ready" | "failed";

export interface QuizRun {
	v: typeof QUIZ_SCHEMA;
	id: string;
	courseId: string;
	scope: QuizScope;
	/** What the learner told this run to leave out; absent when nothing. */
	leaveOut?: string;
	/** Questions asked for on the start panel. */
	length: number;
	/** Questions the plan will write: fewer than `length` when the scope has too few cards. */
	planned: number;
	state: QuizState;
	/** Why the run failed, or a note on a run that is shorter than planned. */
	error?: string;
	/** Batches written (a failed one counts as written and adds nothing). */
	batches: { total: number; done: number };
	questions: QuizQuestion[];
	createdAt: string;
	/** Set once every question is answered. */
	finishedAt?: string;
	/** Set while the run is in the archive (out of the course's lists; still openable from the Archive screen). */
	archivedAt?: string;
	/** Set while the run waits in Deleted (out of every list); purging removes the file. */
	deletedAt?: string;
}

/** Score of a run so far. */
export interface QuizProgress {
	asked: number;
	answered: number;
	/** Answered questions with all four statements judged right, and the others. */
	right: number;
	wrong: number;
	/** Points of the answered questions: one for every statement judged right (ticked if it is true, left if it is false). */
	points: number;
	/** The points the answered questions could have given: four each. */
	maxPoints: number;
	/** Every question that will come is answered. */
	finished: boolean;
}

/** One run for the course page's list. */
export interface QuizRunSummary {
	id: string;
	createdAt: string;
	scope: QuizScope;
	state: QuizState;
	asked: number;
	answered: number;
	points: number;
	maxPoints: number;
	finished: boolean;
	/** Set on a run in the archive. */
	archivedAt?: string;
}

/** GET /api/archive/quizzes: the runs in the archive, the one put away last first. */
export interface ArchivedQuizRow extends QuizRunSummary {
	courseId: string;
	archivedAt: string;
}

/** A run as the quiz screen reads it. */
export interface QuizView {
	run: QuizRun;
	courseName: string;
	/** Days to the course's exam while it is ahead, else null. */
	daysLeft: number | null;
	/** A writing run really is going on in this process. */
	live: boolean;
	progress: QuizProgress;
}

/** What the start panel offers for a course. */
export interface QuizStartInfo {
	course: { id: string; name: string; daysLeft: number | null };
	/** Cards with at least one lapse, in the subdecks that are on. */
	weak: number;
	/** Live cards in the subdecks that are on. */
	total: number;
	subdecks: Array<{ name: string; total: number }>;
	/** What the course's newest run was told to leave out ("" when nothing): the start panel offers it again. */
	leaveOut: string;
	/** Questions answered wrong that wait to be asked again: for a quiz of the whole course (or the weak spots), and per subdeck. */
	repeats: { course: number; subdecks: Record<string, number> };
	runs: QuizRunSummary[];
}
