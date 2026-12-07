/**
 * The practice quiz, the pure part (Learnbox 2.0, 2026-11, workflow slice 3): what a run is about (scope, length), which cards the
 * questions are written from and how they are split into batches, how a written question is checked and numbered, how an answer
 * is judged, the score, and what becomes an MC card. The runs, Claude and the files are server/create-quiz.ts; the prompt is
 * agent/create/quiz-prompts.ts; the contracts are contracts/create-quiz.ts.
 */

import { MCQ_LETTERS, type McqLetter } from "./contracts/create.ts";
import {
	DEFAULT_QUIZ_LENGTH,
	QUIZ_BATCH_CARDS,
	QUIZ_BATCH_QUESTIONS,
	QUIZ_LEAVE_OUT_CHARS,
	QUIZ_LENGTHS,
	type QuizLength,
	type QuizProgress,
	type QuizQuestion,
	type QuizRun,
	type QuizRunSummary,
	type QuizScope,
} from "./contracts/create-quiz.ts";
import { mcqCardFields, validateMcqQuestion, type McqDraft } from "./create.ts";

// ─── the request ─────────────────────────────────────────────────────────────

/** The scope a request names, checked (the body is untrusted); null when it is none of the three. */
export function cleanQuizScope(raw: unknown): QuizScope | null {
	if (typeof raw !== "object" || raw === null) return null;
	const r = raw as Record<string, unknown>;
	if (r.kind === "weak") return { kind: "weak" };
	if (r.kind === "course") return { kind: "course" };
	if (r.kind === "subdeck" && typeof r.subdeck === "string" && r.subdeck.trim().length > 0) return { kind: "subdeck", subdeck: r.subdeck };
	return null;
}

/** One of the offered lengths; anything else is the default. */
export function cleanQuizLength(raw: unknown): QuizLength {
	return (QUIZ_LENGTHS as readonly unknown[]).includes(raw) ? (raw as QuizLength) : DEFAULT_QUIZ_LENGTH;
}

/** The "Leave out" text of a request, on one line and no longer than allowed; "" for none. */
export function cleanLeaveOut(raw: unknown): string {
	return typeof raw === "string" ? raw.replace(/\s+/g, " ").trim().slice(0, QUIZ_LEAVE_OUT_CHARS).trim() : "";
}

/** A scope in words, for the list of runs and the quiz screen. */
export function scopeLabel(scope: QuizScope): string {
	return scope.kind === "weak" ? "Weak spots" : scope.kind === "course" ? "Whole course" : `Subdeck: ${scope.subdeck}`;
}

/** A run's name in the Archive and in Deleted (and what their searches match): its scope as the lists name it, and the day it was made. */
export function quizTitle(scope: QuizScope, createdAt: string): string {
	return `${scopeLabel(scope)} · ${new Date(createdAt).toLocaleDateString(undefined, { dateStyle: "medium" })}`;
}

// ─── which cards, in which batches ───────────────────────────────────────────

/** A card the questions may be written from. */
export interface QuizPoolCard {
	id: string;
	/** The subdeck; absent for a card without one. */
	topic?: string;
	/** Times the learner has lapsed it (0 for a card never failed). */
	lapses: number;
}

/** One batch: the cards a call to Claude is given and the questions it is asked for. */
export interface QuizBatch {
	cardIds: string[];
	questions: number;
}

function shuffled<T>(items: readonly T[], rng: () => number): T[] {
	const out = [...items];
	for (let i = out.length - 1; i > 0; i--) {
		const j = Math.floor(rng() * (i + 1));
		[out[i], out[j]] = [out[j]!, out[i]!];
	}
	return out;
}

/**
 * Split a run into batches. The cards of the scope come weak ones first (most lapses first, equal ones in random order, so a second
 * run asks about other cards); a batch takes `QUIZ_BATCH_CARDS` of them and is asked for `QUIZ_BATCH_QUESTIONS` questions.
 * Too few cards for the length: fewer batches, never the same card in two of them; a batch asks for at most
 * two questions per card. The chosen cards are grouped by subdeck before they are cut into batches, so one batch is about one area.
 * No card at all: no batch.
 */
export function planQuiz(pool: readonly QuizPoolCard[], length: number, rng: () => number = Math.random): QuizBatch[] {
	if (pool.length === 0 || length <= 0) return [];
	const wanted = Math.ceil(length / QUIZ_BATCH_QUESTIONS);
	const ranked = shuffled(pool, rng).sort((a, b) => b.lapses - a.lapses);
	const taken = ranked.slice(0, wanted * QUIZ_BATCH_CARDS);
	const batches = Math.min(wanted, Math.ceil(taken.length / QUIZ_BATCH_CARDS));
	const grouped = [...taken].sort((a, b) => (a.topic ?? "\uffff").localeCompare(b.topic ?? "\uffff") || a.id.localeCompare(b.id));

	const out: QuizBatch[] = [];
	let left = Math.min(length, batches * QUIZ_BATCH_QUESTIONS);
	for (let b = 0; b < batches; b++) {
		const from = Math.floor((b * grouped.length) / batches);
		const to = Math.floor(((b + 1) * grouped.length) / batches);
		const cardIds = grouped.slice(from, to).map((c) => c.id);
		const questions = Math.min(QUIZ_BATCH_QUESTIONS, left, cardIds.length * 2);
		left -= questions;
		if (cardIds.length > 0 && questions > 0) out.push({ cardIds, questions });
	}
	return out;
}

/** The subdeck most of the cards come from (the first one named on a tie); undefined when none has a subdeck. */
export function dominantTopic(topics: ReadonlyArray<string | undefined>): string | undefined {
	const counts = new Map<string, number>();
	for (const t of topics) if (t) counts.set(t, (counts.get(t) ?? 0) + 1);
	let best: string | undefined;
	let most = 0;
	for (const [t, n] of counts) {
		if (n > most) {
			best = t;
			most = n;
		}
	}
	return best;
}

// ─── what Claude wrote ───────────────────────────────────────────────────────

/** The one wording of a quiz question (the learner's mock test); a question worded otherwise is dropped. */
export const QUIZ_STEM = /^Which statements about \S.* are correct\?$/i;

/** How many statements of each of `n` questions are to be true: 1, 2 or 3, each as likely. Drawn here because a model asked to vary does not. */
export function drawCorrectCounts(n: number, rng: () => number = Math.random): number[] {
	return Array.from({ length: n }, () => 1 + Math.min(2, Math.floor(rng() * 3)));
}

/**
 * The question with its statements in a random order, the correct letters and the explanation's lines moved along (a model tends to
 * put a true statement first). The question stays as written when its explanation is not one line per letter, or names another
 * statement by its letter.
 */
export function shuffleStatements<T extends McqDraft>(question: T, rng: () => number = Math.random): T {
	const reasons = new Map<McqLetter, string>();
	for (const line of question.explanation.split("\n").map((l) => l.trim()).filter(Boolean)) {
		const match = /^([A-D])\b(.*)$/.exec(line);
		if (!match || reasons.has(match[1] as McqLetter) || /\b(?:[Oo]ptions?|[Ss]tatements?|[Aa]nswers?) [A-D]\b/.test(match[2]!)) return question;
		reasons.set(match[1] as McqLetter, match[2]!);
	}
	if (reasons.size !== MCQ_LETTERS.length) return question;

	const order = shuffled(MCQ_LETTERS, rng); // order[i]: the old letter now shown at place i
	const options = {} as Record<McqLetter, string>;
	MCQ_LETTERS.forEach((letter, i) => {
		options[letter] = question.options[order[i]!];
	});
	return {
		...question,
		options,
		correct: MCQ_LETTERS.filter((_, i) => question.correct.includes(order[i]!)),
		explanation: MCQ_LETTERS.map((letter, i) => letter + reasons.get(order[i]!)!).join("\n"),
	};
}

/** A statement or title as compared: no case, no punctuation, no spacing differences. */
export const statementKey = (text: string): string => text.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();

/** The statements of a question as compared; one that points at its title ("It lies …") counts only together with that title. */
export function statementKeys(question: Pick<QuizQuestion, "question" | "options">): string[] {
	return MCQ_LETTERS.map((letter) => {
		const key = statementKey(question.options[letter]);
		return /^(it|its|they|their|this|these)\b/.test(key) ? `${statementKey(question.question)}|${key}` : key;
	});
}

const questionIdOf = (n: number): string => `q${String(n).padStart(2, "0")}`;

/**
 * The questions of one batch from Claude's JSON answer: each checked like the PDF generator's (four options, one to three correct,
 * an explanation — a broken one is dropped, and so is one not worded QUIZ_STEM), its statements shuffled, tied to the batch's cards
 * it names (all of them when it names none valid), at most the number asked for, and none that repeats a question text already in
 * the run, or that uses a statement of `taken` (asked in an earlier quiz). Numbered from `after` (the questions already in the run).
 */
export function questionsFromAnswer(
	raw: unknown,
	batch: QuizBatch,
	topicOf: (cardId: string) => string | undefined,
	existing: readonly Pick<QuizQuestion, "question">[],
	rng: () => number = Math.random,
	taken: ReadonlySet<string> = new Set(),
): Array<Omit<QuizQuestion, "id">> {
	const list = typeof raw === "object" && raw !== null && Array.isArray((raw as { questions?: unknown }).questions) ? ((raw as { questions: unknown[] }).questions) : [];
	const seen = new Set(existing.map((q) => q.question.trim().toLowerCase()));
	const inBatch = new Set(batch.cardIds);
	const out: Array<Omit<QuizQuestion, "id">> = [];
	for (const item of list) {
		if (out.length >= batch.questions) break;
		const draft = validateMcqQuestion(item);
		if (!draft || !QUIZ_STEM.test(draft.question)) continue;
		if (statementKeys(draft).some((k) => taken.has(k))) continue;
		const key = draft.question.trim().toLowerCase();
		if (seen.has(key)) continue;
		seen.add(key);
		const named = Array.isArray((item as { cards?: unknown }).cards) ? ((item as { cards: unknown[] }).cards.filter((c): c is string => typeof c === "string" && inBatch.has(c))) : [];
		const cardIds = named.length > 0 ? [...new Set(named)] : [...batch.cardIds];
		const topic = dominantTopic(cardIds.map(topicOf));
		out.push({ ...shuffleStatements(draft, rng), ...(topic ? { topic } : {}), cardIds });
	}
	return out;
}

/** Number `fresh` questions after the `count` already in a run. */
export function numbered(fresh: ReadonlyArray<Omit<QuizQuestion, "id">>, count: number): QuizQuestion[] {
	return fresh.map((q, i) => ({ ...q, id: questionIdOf(count + i + 1) }));
}

// ─── answering and the score ─────────────────────────────────────────────────

/** Right means exactly the correct letters: no missing one, no extra one. */
export function judgeMcq(correct: readonly McqLetter[], picked: readonly McqLetter[]): boolean {
	const want = new Set(correct);
	const got = new Set(picked);
	return want.size === got.size && [...want].every((l) => got.has(l));
}

/** The points of an answered question: one for every statement judged right — ticked if it is true, left if it is false. 0 while unanswered. */
export function quizPoints(question: Pick<QuizQuestion, "correct" | "answer">): number {
	const picked = question.answer?.picked;
	return picked ? MCQ_LETTERS.filter((l) => picked.includes(l) === question.correct.includes(l)).length : 0;
}

export function quizProgress(run: Pick<QuizRun, "questions" | "state" | "planned">): QuizProgress {
	const asked = run.questions.length;
	const answered = run.questions.filter((q) => q.answer).length;
	const right = run.questions.filter((q) => q.answer?.right).length;
	const points = run.questions.reduce((sum, q) => sum + quizPoints(q), 0);
	// A run that is still being written is not finished however many it has answered; a failed or short run is finished with its last answer.
	const finished = run.state !== "writing" && asked > 0 && answered === asked;
	return { asked, answered, right, wrong: answered - right, points, maxPoints: answered * MCQ_LETTERS.length, finished };
}

export function summarizeRun(run: QuizRun): QuizRunSummary {
	const p = quizProgress(run);
	return { id: run.id, createdAt: run.createdAt, scope: run.scope, state: run.state, asked: p.asked, answered: p.answered, points: p.points, maxPoints: p.maxPoints, finished: p.finished, ...(run.archivedAt ? { archivedAt: run.archivedAt } : {}) };
}

/** Where a run stands, in words, for the lists of runs: its points when finished, else how many questions are answered. */
export function runScoreText(r: Pick<QuizRunSummary, "state" | "asked" | "answered" | "points" | "maxPoints" | "finished">): string {
	return r.state === "failed" ? "failed" : r.state === "writing" && r.asked === 0 ? "writing…" : r.finished ? `${r.points} of ${r.maxPoints} points` : `${r.answered} of ${r.asked} answered`;
}

/** The topics the learner got wrong most, for the end screen: subdeck and how many wrong answers, most first (at most five). */
export function weakTopics(run: Pick<QuizRun, "questions">): Array<{ topic: string; wrong: number }> {
	const counts = new Map<string, number>();
	for (const q of run.questions) if (q.answer && !q.answer.right && q.topic) counts.set(q.topic, (counts.get(q.topic) ?? 0) + 1);
	return [...counts].map(([topic, wrong]) => ({ topic, wrong })).sort((a, b) => b.wrong - a.wrong || a.topic.localeCompare(b.topic)).slice(0, 5);
}

// ─── becoming a card ─────────────────────────────────────────────────────────

/** The id of the card a question becomes: derived from run + question, so adding it twice can never make two cards. */
export const quizCardId = (runId: string, questionId: string): string => `quiz_${runId}_${questionId}`;

/** The wrong, answered questions not yet cards (the ones the end screen offers to keep). */
export function adoptableQuestions(run: Pick<QuizRun, "questions">): QuizQuestion[] {
	return run.questions.filter((q) => q.answer && !q.answer.right && !q.adopted);
}

/** The study fields of a question as an MC card. */
export function quizCardFields(q: QuizQuestion, courseName: string): Record<string, string> {
	return mcqCardFields(q, `Practice quiz · ${courseName}`);
}
