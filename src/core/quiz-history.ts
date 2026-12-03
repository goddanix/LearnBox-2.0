/**
 * What the learner's earlier practice quizzes mean for a new one (Learnbox 2.0, 2026-12, owner's decision 2026-12-03), the pure part.
 * A question answered right (all four statements) takes its FACTS out of later quizzes — not its title, not its subdeck: the cards
 * it was written from are not used for new questions, and Claude is shown its statements so that it does not ask them again. A
 * question answered wrong comes back until it is answered right once: first as it was, its statements shuffled; after another wrong
 * answer rewritten by Claude. At most half of a new quiz are such repeats, the longest-waiting first. An unanswered question says
 * nothing.
 */

import { QUIZ_KNOWN_LIMIT, QUIZ_MAX_SOURCE_CARDS, type QuizQuestion, type QuizRun, type QuizScope } from "./contracts/create-quiz.ts";
import { MCQ_LETTERS } from "./contracts/create.ts";
import { validateMcqQuestion } from "./create.ts";
import { shuffleStatements, statementKey } from "./quiz.ts";

/** A question that waits to be asked again. */
export interface QuizRepeat {
	/** The first time it was asked: "<run id>/<question id>". */
	of: string;
	/** The version answered last. */
	latest: QuizQuestion;
	/** It was already a repeat when it was last answered wrong: this time Claude rewrites it. */
	changed: boolean;
	/** The card made from one of its versions, so a repeat cannot become a second one. */
	adopted?: QuizQuestion["adopted"];
}

export interface QuizHistory {
	/** Questions waiting to be asked again, the longest-waiting first. */
	open: QuizRepeat[];
	/** Cards no new question is written from: their facts are known or waiting (a card made from such a question included). */
	takenCards: Set<string>;
	/** Questions whose facts a new question must not ask: every one answered right and every one waiting; newest answer first. */
	known: QuizQuestion[];
}

type Asked = QuizQuestion & { answer: NonNullable<QuizQuestion["answer"]> };

/** Two cards of one note, as they are named: the id without its variant ending. */
export const cardFamily = (cardId: string): string => cardId.replace(/_v\d+$/, "");

export function quizHistory(runs: ReadonlyArray<Pick<QuizRun, "id" | "questions" | "createdAt">>): QuizHistory {
	const all = [...runs].sort((a, b) => a.createdAt.localeCompare(b.createdAt)).flatMap((run) => run.questions.map((q) => ({ key: q.repeat?.of ?? `${run.id}/${q.id}`, q })));

	// One question over time: its repeats name it, and two askings with the same title from the same card (or, without cards, the
	// same four statements) are one too — the runs written before there were repeats.
	const parent = new Map<string, string>();
	const root = (key: string): string => {
		let at = key;
		while (parent.has(at)) at = parent.get(at)!;
		return at;
	};
	const seen = new Map<string, string>();
	for (const { key, q } of all) {
		const title = statementKey(q.question);
		const marks = q.cardIds.length > 0 ? q.cardIds.map((id) => `${title}|${id}`) : [`${title}|${MCQ_LETTERS.map((l) => statementKey(q.options[l])).sort().join("|")}`];
		for (const mark of marks) {
			const other = seen.get(mark);
			if (other === undefined) seen.set(mark, key);
			else if (root(other) !== root(key)) parent.set(root(key), root(other));
		}
	}

	const groups = new Map<string, Asked[]>();
	for (const { key, q } of all) {
		if (!q.answer) continue;
		const at = root(key);
		groups.set(at, [...(groups.get(at) ?? []), q as Asked]);
	}

	const waiting: Array<QuizRepeat & { since: string }> = [];
	const takenCards = new Set<string>();
	const known: Asked[] = [];
	for (const [key, askings] of groups) {
		askings.sort((a, b) => a.answer.at.localeCompare(b.answer.at));
		const latest = askings[askings.length - 1]!;
		const adopted = askings.find((q) => q.adopted)?.adopted;
		for (const q of askings) {
			// a question that names none of its cards got the whole batch: those are not taken (they were not all asked)
			if (q.cardIds.length <= QUIZ_MAX_SOURCE_CARDS) for (const id of q.cardIds) takenCards.add(id);
			if (q.adopted) takenCards.add(q.adopted.cardId);
		}
		known.push(...askings.filter((q) => q.answer.right || q === latest));
		if (!latest.answer.right) waiting.push({ of: key, latest, changed: Boolean(latest.repeat), ...(adopted ? { adopted } : {}), since: latest.answer.at });
	}
	waiting.sort((a, b) => a.since.localeCompare(b.since) || a.of.localeCompare(b.of));
	known.sort((a, b) => b.answer.at.localeCompare(a.answer.at));
	return { open: waiting.map(({ since: _since, ...repeat }) => repeat), takenCards, known };
}

/** The waiting questions a quiz of this scope may repeat: a subdeck's quiz its own, the others all but those of switched-off subdecks. */
export function repeatsFor(open: readonly QuizRepeat[], scope: QuizScope, switchedOff: readonly string[] = []): QuizRepeat[] {
	return open.filter(({ latest }) => (scope.kind === "subdeck" ? latest.topic === scope.subdeck : !(latest.topic && switchedOff.includes(latest.topic))));
}

/** How many of a quiz of `length` questions may be repeats: half. */
export const repeatLimit = (length: number): number => Math.floor(length / 2);

/** The pool without the cards whose facts are taken; both directions of a question/answer card go together. */
export function untakenCards<T extends { id: string; kind: string }>(pool: readonly T[], takenCards: ReadonlySet<string>): T[] {
	const families = new Set([...takenCards].map(cardFamily));
	return pool.filter((c) => !takenCards.has(c.id) && !(c.kind === "basic" && families.has(cardFamily(c.id))));
}

/** The known questions to show Claude for one batch: those of the batch's figures first, then of its subdecks, then the newest. */
export function knownFor(known: readonly QuizQuestion[], cardIds: readonly string[], topics: ReadonlySet<string>, limit: number = QUIZ_KNOWN_LIMIT): QuizQuestion[] {
	const families = new Set(cardIds.map(cardFamily));
	const nearness = (q: QuizQuestion) => (q.cardIds.some((id) => families.has(cardFamily(id))) ? 2 : q.topic && topics.has(q.topic) ? 1 : 0);
	return [...known].sort((a, b) => nearness(b) - nearness(a)).slice(0, limit);
}

/** A waiting question as it was, its statements shuffled. */
export function repeatQuestion(repeat: QuizRepeat, rng: () => number = Math.random): Omit<QuizQuestion, "id"> {
	const { id: _id, answer: _answer, adopted: _adopted, repeat: _repeat, ...question } = repeat.latest;
	return { ...shuffleStatements(question, rng), repeat: { of: repeat.of }, ...(repeat.adopted ? { adopted: repeat.adopted } : {}) };
}

/** The tag a waiting question has in the rewrite request. */
export const repeatTag = (index: number): string => `r${index + 1}`;

/**
 * The rewritten questions from Claude's JSON answer, one for every waiting question asked about and in the same order. The title stays
 * the old one; a rewrite that is missing or broken is replaced by the question as it was.
 */
export function changedQuestions(raw: unknown, repeats: readonly QuizRepeat[], rng: () => number = Math.random): Array<Omit<QuizQuestion, "id">> {
	const list = typeof raw === "object" && raw !== null && Array.isArray((raw as { questions?: unknown }).questions) ? (raw as { questions: unknown[] }).questions : [];
	return repeats.map((repeat, i) => {
		const item = list.find((x) => typeof x === "object" && x !== null && (x as { of?: unknown }).of === repeatTag(i));
		const draft = item ? validateMcqQuestion({ ...(item as object), question: repeat.latest.question }) : null;
		const same = repeatQuestion(repeat, rng);
		return draft ? { ...same, ...shuffleStatements(draft, rng), repeat: { of: repeat.of, changed: true as const } } : same;
	});
}
