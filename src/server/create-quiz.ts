/**
 * The practice quiz, the server side (Learnbox 2.0, 2026-11, workflow slice 3): a run for a course is planned from its flashcards
 * (core/quiz.ts), the questions are written in the background batch by batch (Claude, the prompt is agent/create/quiz-prompts.ts) and
 * kept in the run's file as they arrive — in batch order, so the questions already on the screen never shift — the learner answers
 * and the answers are kept, and wrong questions can be added to the course as MC cards. The audio summary is the model for the
 * background run (a live table, honest reading of a run that lost its process); here: the runs, Claude, the files, the glue.
 *
 * Nothing in this module touches the schedule of the learner's cards: it reads the ledgers, and writes only quiz files and,
 * on request, NEW MC cards.
 */

import type { AskClaude } from "../agent/claude-ask.ts";
import { quizBatchPrompt, quizSystemPrompt } from "../agent/create/quiz-prompts.ts";
import { CreateInputError } from "../core/contracts.ts";
import {
	QUIZ_SCHEMA,
	type QuizRun,
	type QuizRunSummary,
	type QuizScope,
	type QuizStartInfo,
	type QuizView,
} from "../core/contracts/create-quiz.ts";
import type { StudyCard, StudyCourse, StudyReview } from "../core/contracts/study.ts";
import type { StudyLinkCard } from "../core/contracts/study-link.ts";
import type { CreateStore, StudyStore } from "../core/ports.ts";
import { daysUntil } from "../core/deadline.ts";
import { isArchived } from "../core/card-archive.ts";
import {
	adoptableQuestions,
	cleanLeaveOut,
	cleanQuizLength,
	cleanQuizScope,
	drawCorrectCounts,
	judgeMcq,
	numbered,
	planQuiz,
	questionsFromAnswer,
	quizCardFields,
	quizCardId,
	quizProgress,
	scopeLabel,
	summarizeRun,
	type QuizBatch,
	type QuizPoolCard,
} from "../core/quiz.ts";
import { MCQ_LETTERS, type McqLetter } from "../core/contracts/create.ts";
import { clockAt, groupReviews } from "../core/study-queue.ts";
import { lapsesOf, linkCard } from "../core/study-link.ts";
import { isDeactivated } from "../core/subdecks.ts";
import { quizStore, type QuizStore } from "../store/quizzes.ts";
import { askClaude } from "../agent/claude-ask.ts";
import { askJson, errorText, RunBlocked, pool } from "./create-shared.ts";
import { stores } from "./stores.ts";

/** The model that writes the questions (as for the PDF generator: Sonnet). */
export const QUIZ_MODEL = "sonnet";
/** Batches written at the same time. */
const QUIZ_CONCURRENCY = 3;
/** Runs listed on the course page. */
const RUNS_LISTED = 12;

export interface QuizDeps {
	quizzes: QuizStore;
	study: StudyStore;
	/** Where Claude's working folders are made. */
	create: Pick<CreateStore, "workDir">;
	ask: AskClaude;
	now: () => Date;
	/** Pause before the second try of a failed call. */
	retryDelayMs: number;
	/** Chance for the choice of cards (tests pass a fixed one). */
	rng: () => number;
	concurrency: number;
}

export const defaultQuizDeps = (): QuizDeps => ({
	quizzes: quizStore,
	study: stores.studyStore,
	create: stores.createStore,
	ask: askClaude,
	now: () => new Date(),
	retryDelayMs: 3000,
	rng: Math.random,
	concurrency: QUIZ_CONCURRENCY,
});

/** The runs being written, by id (the abort handle). On globalThis for the same reason as the other runs: Next may load this module once per route bundle. */
const live = globalThis as typeof globalThis & { __lbQuizRuns?: Map<string, AbortController> };
const writing = (live.__lbQuizRuns ??= new Map<string, AbortController>());

const INTERRUPTED = "The writing was interrupted";

// ─── reading ─────────────────────────────────────────────────────────────────

function requireCourse(courseId: string, deps: Pick<QuizDeps, "study">): StudyCourse {
	const course = deps.study.readCourses().find((c) => c.id === courseId);
	if (!course) throw new CreateInputError("Unknown course", 404);
	return course;
}

function requireRun(id: string, deps: Pick<QuizDeps, "quizzes">): QuizRun {
	let run: QuizRun | null = null;
	try {
		run = deps.quizzes.read(id);
	} catch {
		/* an id that is no file name is no run */
	}
	if (!run) throw new CreateInputError("Unknown quiz", 404);
	return run;
}

/** A run whose writing is not going on any more (the app was closed) told honestly, and saved so: what is in is a short run, nothing in is a failed one. */
function reconciled(run: QuizRun, deps: Pick<QuizDeps, "quizzes">): QuizRun {
	if (run.state !== "writing" || writing.has(run.id)) return run;
	const saved = deps.quizzes.update(run.id, (r) => {
		if (r.questions.length > 0) {
			r.state = "ready";
			r.error = `${INTERRUPTED}: ${r.questions.length} of ${r.planned} questions are in.`;
		} else {
			r.state = "failed";
			r.error = `${INTERRUPTED} before any question was written — start a new run.`;
		}
	});
	return saved ?? run;
}

const daysLeftOf = (course: StudyCourse, today: string): number | null => {
	if (!course.deadline) return null;
	const days = daysUntil(course.deadline, today);
	return days >= 0 ? days : null;
};

/** The cards a quiz may be written from, with their lapses: live ones with something to read (a picture-only card has nothing), in the scope. */
function poolOf(
	course: StudyCourse,
	cards: readonly StudyCard[],
	reviews: ReadonlyMap<string, readonly StudyReview[]>,
	today: string,
	scope: QuizScope | null,
): Array<QuizPoolCard & { card: StudyCard }> {
	const out: Array<QuizPoolCard & { card: StudyCard }> = [];
	for (const card of cards) {
		if (card.courseId !== course.id || card.suspended || isArchived(card) || card.kind === "occlusion") continue;
		// a subdeck the learner switched off stays out — unless the quiz is about exactly that subdeck
		if (scope?.kind !== "subdeck" && isDeactivated(course, card)) continue;
		if (scope?.kind === "subdeck" && card.topic !== scope.subdeck) continue;
		const lapses = lapsesOf(course, card, reviews.get(card.id), today);
		if (scope?.kind === "weak" && lapses < 1) continue;
		out.push({ id: card.id, ...(card.topic ? { topic: card.topic } : {}), lapses, card });
	}
	return out;
}

/** What the start panel offers for a course: the weak spots and subdecks to choose from, and the runs so far. */
export function quizStartInfo(courseId: string, deps: QuizDeps = defaultQuizDeps()): QuizStartInfo {
	const course = requireCourse(courseId, deps);
	const today = clockAt(deps.now()).today;
	const cards = deps.study.readCards();
	const reviews = groupReviews(deps.study.readReviews());
	const all = poolOf(course, cards, reviews, today, null);
	const subdecks = new Map<string, number>();
	for (const c of all) if (c.topic) subdecks.set(c.topic, (subdecks.get(c.topic) ?? 0) + 1);
	return {
		course: { id: course.id, name: course.name, daysLeft: daysLeftOf(course, today) },
		weak: all.filter((c) => c.lapses >= 1).length,
		total: all.length,
		subdecks: [...subdecks].map(([name, total]) => ({ name, total })).sort((a, b) => a.name.localeCompare(b.name)),
		leaveOut: deps.quizzes.list().find((r) => r.courseId === courseId)?.leaveOut ?? "",
		runs: quizRuns(courseId, deps),
	};
}

/** The runs of a course for its page, newest first. */
export function quizRuns(courseId: string, deps: Pick<QuizDeps, "quizzes">): QuizRunSummary[] {
	return deps.quizzes
		.list()
		.filter((r) => r.courseId === courseId)
		.slice(0, RUNS_LISTED)
		.map((r) => summarizeRun(reconciled(r, deps)));
}

/** A run as the quiz screen reads it. */
export function getQuiz(id: string, deps: QuizDeps = defaultQuizDeps()): QuizView {
	const run = reconciled(requireRun(id, deps), deps);
	const course = deps.study.readCourses().find((c) => c.id === run.courseId);
	return {
		run,
		courseName: course?.name ?? run.courseId,
		daysLeft: course ? daysLeftOf(course, clockAt(deps.now()).today) : null,
		live: writing.has(run.id),
		progress: quizProgress(run),
	};
}

// ─── starting and writing ────────────────────────────────────────────────────

export interface StartQuizInput {
	courseId: string;
	scope: unknown;
	length?: unknown;
	leaveOut?: unknown;
}

/** Plan a run and begin writing its questions; the returned record is the run as it starts (state "writing"). `settled` ends when the writing has. */
export function startQuiz(input: StartQuizInput, deps: QuizDeps = defaultQuizDeps()): { run: QuizRun; settled: Promise<void> } {
	const course = requireCourse(input.courseId, deps);
	const scope = cleanQuizScope(input.scope);
	if (!scope) throw new CreateInputError("Choose what to practice: the weak spots, the whole course or one subdeck", 400);
	const length = cleanQuizLength(input.length);
	const leaveOut = cleanLeaveOut(input.leaveOut);
	const today = clockAt(deps.now()).today;
	const reviews = groupReviews(deps.study.readReviews());
	const pool = poolOf(course, deps.study.readCards(), reviews, today, scope).filter((c) => {
		const f = linkCard(c.card, c.lapses);
		return f.front.length > 0 || f.back.length > 0;
	});
	const plan = planQuiz(pool, length, deps.rng);
	if (plan.length === 0) {
		throw new CreateInputError(
			scope.kind === "weak" ? "No weak spots yet — practice the whole course or a subdeck instead" : scope.kind === "subdeck" ? `There are no cards in the subdeck "${scope.subdeck}"` : "This course has no cards to write questions from",
			400,
		);
	}
	const at = deps.now();
	const run: QuizRun = {
		v: QUIZ_SCHEMA,
		id: `qz_${at.getTime().toString(36)}_${Math.random().toString(16).slice(2, 10)}`,
		courseId: course.id,
		scope,
		...(leaveOut ? { leaveOut } : {}),
		length,
		planned: plan.reduce((n, b) => n + b.questions, 0),
		state: "writing",
		batches: { total: plan.length, done: 0 },
		questions: [],
		createdAt: at.toISOString(),
	};
	deps.quizzes.write(run);
	const faces = new Map<string, StudyLinkCard>(pool.map((c) => [c.id, linkCard(c.card, c.lapses)]));
	const topics = new Map<string, string | undefined>(pool.map((c) => [c.id, c.topic]));
	const controller = new AbortController();
	writing.set(run.id, controller);
	const settled = writeQuiz(run.id, course, plan, faces, topics, controller.signal, deps).finally(() => writing.delete(run.id));
	return { run, settled };
}

/** Write every batch (a few at a time) and keep the questions in batch order as they arrive. Never throws: what went wrong is in the run. */
async function writeQuiz(
	runId: string,
	course: StudyCourse,
	plan: readonly QuizBatch[],
	faces: ReadonlyMap<string, StudyLinkCard>,
	topics: ReadonlyMap<string, string | undefined>,
	signal: AbortSignal,
	deps: QuizDeps,
): Promise<void> {
	const run0 = requireRun(runId, deps);
	const exam = course.deadline ? { deadline: course.deadline, daysLeft: daysUntil(course.deadline, clockAt(deps.now()).today) } : null;
	const answers: Array<{ raw: unknown } | { error: string } | undefined> = plan.map(() => undefined);
	let next = 0;
	let lastError = "";

	/** Move every finished batch that comes next into the run's file, in order. */
	const flush = () => {
		while (next < plan.length && answers[next] !== undefined) {
			const batch = plan[next]!;
			const result = answers[next]!;
			deps.quizzes.update(runId, (r) => {
				if ("raw" in result) {
					const fresh = questionsFromAnswer(result.raw, batch, (id) => topics.get(id), r.questions, deps.rng);
					r.questions.push(...numbered(fresh, r.questions.length));
				}
				r.batches.done += 1;
			});
			next += 1;
		}
	};

	try {
		await pool(plan, deps.concurrency, async (batch, index) => {
			if (signal.aborted) return;
			try {
				const cards = batch.cardIds.flatMap((id) => (faces.has(id) ? [faces.get(id)!] : []));
				const avoid = deps.quizzes.read(runId)?.questions.map((q) => q.question) ?? [];
				const raw = await askJson(deps, {
					prompt: quizBatchPrompt({
						courseName: course.name,
						exam,
						scope: scopeLabel(run0.scope),
						cards,
						questions: batch.questions,
						avoid,
						correctCounts: drawCorrectCounts(batch.questions, deps.rng),
						leaveOut: run0.leaveOut,
					}),
					system: quizSystemPrompt(batch.questions),
					cwd: deps.create.workDir(`quiz_${runId}`),
					model: QUIZ_MODEL,
					signal,
				});
				answers[index] = { raw };
			} catch (err) {
				if (err instanceof RunBlocked) throw err;
				lastError = errorText(err);
				answers[index] = { error: lastError };
			}
			flush();
		});
	} catch (err) {
		lastError = errorText(err);
		// the sign-in is gone or the limit is reached: the batches not written count as written, nothing
		for (let i = 0; i < plan.length; i++) if (answers[i] === undefined) answers[i] = { error: lastError };
	}
	flush();

	deps.quizzes.update(runId, (r) => {
		if (r.questions.length === 0) {
			r.state = "failed";
			r.error = lastError || "Claude wrote no usable questions.";
		} else {
			r.state = "ready";
			if (r.questions.length < r.planned) r.error = `Only ${r.questions.length} of ${r.planned} questions could be written${lastError ? `: ${lastError}` : "."}`;
		}
	});
}

// ─── answering and keeping ───────────────────────────────────────────────────

/** Check one question: the picked letters are judged, kept, and final (a question is answered once). */
export function answerQuiz(id: string, input: { questionId: unknown; picked: unknown }, deps: QuizDeps = defaultQuizDeps()): QuizView {
	const run = requireRun(id, deps);
	const question = typeof input.questionId === "string" ? run.questions.find((q) => q.id === input.questionId) : undefined;
	if (!question) throw new CreateInputError("Unknown question", 404);
	if (question.answer) throw new CreateInputError("This question is already answered", 409);
	if (!Array.isArray(input.picked) || input.picked.length > MCQ_LETTERS.length || !input.picked.every((l) => (MCQ_LETTERS as readonly unknown[]).includes(l))) {
		throw new CreateInputError("picked must be a list of the letters A to D", 400);
	}
	const picked = ([...new Set(input.picked as McqLetter[])] as McqLetter[]).sort();
	if (picked.length === 0) throw new CreateInputError("Pick at least one answer", 400);
	deps.quizzes.update(id, (r) => {
		const q = r.questions.find((x) => x.id === question.id)!;
		q.answer = { picked, right: judgeMcq(q.correct, picked), at: deps.now().toISOString() };
		if (quizProgress(r).finished) r.finishedAt = deps.now().toISOString();
	});
	return getQuiz(id, deps);
}

/**
 * Add the questions answered wrong to the course as MC cards (all of them, or just `questionIds`). The card id comes from run +
 * question, so a question can never become two cards. Cards first, then the marks: a crash between only means the next call
 * writes the same card ids again.
 */
export function adoptQuiz(id: string, input: { questionIds?: unknown } = {}, deps: QuizDeps = defaultQuizDeps()): { adopted: number; skipped: number; view: QuizView } {
	const run = requireRun(id, deps);
	const course = requireCourse(run.courseId, deps);
	let wanted: Set<string> | null = null;
	if (input.questionIds !== undefined) {
		if (!Array.isArray(input.questionIds) || !input.questionIds.every((x) => typeof x === "string")) throw new CreateInputError("questionIds must be a list of question ids", 400);
		wanted = new Set(input.questionIds as string[]);
	}
	const open = adoptableQuestions(run);
	const chosen = wanted ? open.filter((q) => wanted.has(q.id)) : open;
	const at = deps.now().toISOString();
	const cards: StudyCard[] = chosen.map((q) => ({
		id: quizCardId(run.id, q.id),
		courseId: course.id,
		...(q.topic ? { topic: q.topic } : {}),
		kind: "mcq",
		fields: quizCardFields(q, course.name),
		tags: ["Quiz::Practice"],
		core: false,
		origin: { kind: "manual" },
		createdAt: at,
	}));
	if (cards.length > 0) {
		deps.study.upsertCards(cards);
		deps.quizzes.update(id, (r) => {
			for (const q of r.questions) if (chosen.some((c) => c.id === q.id)) q.adopted = { cardId: quizCardId(run.id, q.id), at };
		});
	}
	return { adopted: cards.length, skipped: (wanted ? wanted.size : open.length) - cards.length, view: getQuiz(id, deps) };
}
