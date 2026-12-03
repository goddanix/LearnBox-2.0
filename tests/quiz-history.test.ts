/**
 * What earlier practice quizzes mean for a new one (src/core/quiz-history.ts): facts answered right are taken, questions answered
 * wrong wait (the longest first), come back as they were and after another wrong answer rewritten; unanswered questions say nothing.
 */

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { QuizQuestion, QuizRun } from "../src/core/contracts/create-quiz.ts";
import { changedQuestions, knownFor, quizHistory, repeatLimit, repeatQuestion, repeatsFor, untakenCards } from "../src/core/quiz-history.ts";
import { questionsFromAnswer, statementKeys } from "../src/core/quiz.ts";

const day = (n: number) => new Date(Date.UTC(2026, 10, n)).toISOString();

const question = (id: string, about: string, over: Partial<QuizQuestion> = {}): QuizQuestion => ({
	id,
	question: `Which statements about ${about} are correct?`,
	options: { A: `${about} one`, B: `${about} two`, C: `${about} three`, D: `${about} four` },
	correct: ["A", "C"],
	explanation: "A correct.\nB incorrect.\nC correct.\nD incorrect.",
	cardIds: [`card-${about}`],
	topic: "Skull",
	...over,
});

const answered = (q: QuizQuestion, right: boolean, n: number): QuizQuestion => ({ ...q, answer: { picked: right ? q.correct : ["B"], right, at: day(n) } });

const run = (id: string, n: number, questions: QuizQuestion[]): Pick<QuizRun, "id" | "createdAt" | "questions"> => ({ id, createdAt: day(n), questions });

describe("the history of a course's quizzes", () => {
	it("takes the cards of right and waiting questions, queues the wrong ones oldest first, and ignores unanswered ones", () => {
		const history = quizHistory([
			run("r2", 2, [answered(question("q01", "palate"), false, 2)]),
			run("r1", 1, [answered(question("q01", "orbit"), false, 1), answered(question("q02", "nose"), true, 1), question("q03", "jaw")]),
		]);
		assert.deepEqual(history.open.map((r) => [r.of, r.changed]), [["r1/q01", false], ["r2/q01", false]]);
		assert.deepEqual([...history.takenCards].sort(), ["card-nose", "card-orbit", "card-palate"]);
		assert.deepEqual(history.known.map((q) => q.question.split(" about ")[1]), ["palate are correct?", "orbit are correct?", "nose are correct?"]);
	});

	it("lets the latest answer decide: right once ends the waiting, wrong on a repeat asks for a rewrite", () => {
		const first = answered(question("q01", "palate"), false, 1);
		const repeat = (right: boolean) => answered({ ...question("q01", "palate"), repeat: { of: "r1/q01" } }, right, 2);
		assert.deepEqual(quizHistory([run("r1", 1, [first]), run("r2", 2, [repeat(true)])]).open, []);
		const again = quizHistory([run("r1", 1, [first]), run("r2", 2, [repeat(false)])]).open;
		assert.deepEqual(again.map((r) => [r.of, r.changed]), [["r1/q01", true]]);
		const unanswered = quizHistory([run("r1", 1, [first]), run("r2", 2, [{ ...question("q01", "palate"), repeat: { of: "r1/q01" } }])]).open;
		assert.deepEqual(unanswered.map((r) => r.changed), [false], "an unanswered repeat changes nothing");
	});

	it("takes two old askings with the same title and card as one question, but not the same title from other cards", () => {
		const old = quizHistory([run("r1", 1, [answered(question("q01", "palate"), false, 1)]), run("r2", 2, [answered(question("q01", "palate"), true, 2)])]);
		assert.deepEqual(old.open, []);
		const other = quizHistory([run("r1", 1, [answered(question("q01", "palate"), false, 1)]), run("r2", 2, [answered(question("q01", "palate", { cardIds: ["another"] }), true, 2)])]);
		assert.deepEqual(other.open.map((r) => r.of), ["r1/q01"]);
		const noCards = quizHistory([run("r1", 1, [answered(question("q01", "palate", { cardIds: [] }), false, 1)]), run("r2", 2, [answered(question("q01", "palate", { cardIds: [] }), true, 2)])]);
		assert.deepEqual(noCards.open, [], "without cards: the same statements");
	});

	it("does not take the cards of a question that named a whole batch, and takes a card made from a question", () => {
		const whole = answered(question("q01", "palate", { cardIds: ["a", "b", "c", "d", "e"] }), true, 1);
		const made = answered(question("q02", "orbit", { adopted: { cardId: "quiz_r1_q02", at: day(1) } }), false, 1);
		const history = quizHistory([run("r1", 1, [whole, made])]);
		assert.deepEqual([...history.takenCards].sort(), ["card-orbit", "quiz_r1_q02"]);
		assert.equal(history.open[0]!.adopted?.cardId, "quiz_r1_q02");
		assert.equal(repeatQuestion(history.open[0]!, () => 0.5).adopted?.cardId, "quiz_r1_q02", "a repeat cannot become a second card");
	});

	it("repeats a subdeck's own questions in its quiz and leaves switched-off subdecks out of the others", () => {
		const { open } = quizHistory([run("r1", 1, [answered(question("q01", "palate"), false, 1), answered(question("q02", "femur", { topic: "Leg" }), false, 1)])]);
		assert.equal(repeatsFor(open, { kind: "course" }).length, 2);
		assert.deepEqual(repeatsFor(open, { kind: "weak" }, ["Leg"]).map((r) => r.of), ["r1/q01"]);
		assert.deepEqual(repeatsFor(open, { kind: "subdeck", subdeck: "Leg" }, ["Leg"]).map((r) => r.of), ["r1/q02"]);
		assert.deepEqual([10, 20, 30].map(repeatLimit), [5, 10, 15]);
	});

	it("leaves taken cards out of the pool, both directions of a question/answer card but only the one gap of a cloze", () => {
		const pool = [
			{ id: "b", kind: "basic" },
			{ id: "b_v1", kind: "basic" },
			{ id: "c", kind: "cloze" },
			{ id: "c_v1", kind: "cloze" },
		];
		assert.deepEqual(untakenCards(pool, new Set(["b_v1", "c_v1"])).map((c) => c.id), ["c"]);
	});

	it("shows Claude the known questions of the batch's figure first, then of its subdeck", () => {
		const known = [question("q01", "far", { topic: "Leg", cardIds: ["x"] }), question("q02", "near", { cardIds: ["y"] }), question("q03", "figure", { topic: "Arm", cardIds: ["p1_v3"] })];
		assert.deepEqual(knownFor(known, ["p1_v1"], new Set(["Skull"]), 2).map((q) => q.id), ["q03", "q02"]);
	});
});

describe("asking a question again", () => {
	const waiting = quizHistory([run("r1", 1, [answered(question("q01", "palate"), false, 1), answered(question("q02", "orbit"), false, 1)])]).open;

	it("shuffles the statements of the question as it was and forgets the old answer", () => {
		const again = repeatQuestion(waiting[0]!, () => 0.5);
		assert.deepEqual(again.options, { A: "palate one", B: "palate four", C: "palate two", D: "palate three" });
		assert.deepEqual(again.correct, ["A", "D"]);
		assert.equal(again.explanation, "A correct.\nB incorrect.\nC incorrect.\nD correct.");
		assert.deepEqual(again.repeat, { of: "r1/q01" });
		assert.ok(!("answer" in again) && !("id" in again));
	});

	it("takes the rewrite under the old title, and the question as it was where the rewrite is missing or broken", () => {
		const raw = {
			questions: [
				{ of: "r2", question: "Something else?", options: { A: "w", B: "x", C: "y", D: "z" }, correct: ["B"], explanation: "A incorrect.\nB correct.\nC incorrect.\nD incorrect." },
				{ of: "r9", question: "Q?", options: { A: "a", B: "b", C: "c", D: "d" }, correct: ["A"], explanation: "e" },
			],
		};
		const out = changedQuestions(raw, waiting, () => 0.5);
		assert.equal(out.length, 2);
		assert.deepEqual(out[0]!.repeat, { of: "r1/q01" });
		assert.equal(out[0]!.options.A, "palate one");
		assert.deepEqual(out[1]!.repeat, { of: "r1/q02", changed: true });
		assert.equal(out[1]!.question, "Which statements about orbit are correct?");
		assert.deepEqual(Object.values(out[1]!.options).sort(), ["w", "x", "y", "z"]);
		assert.equal(out[1]!.topic, "Skull");
		assert.deepEqual(out[1]!.cardIds, ["card-orbit"]);
		assert.equal(changedQuestions(null, waiting).length, 2, "no answer at all: both as they were");
	});
});

describe("literal repeats", () => {
	const draft = (about: string, first: string) => ({ question: `Which statements about ${about} are correct?`, options: { A: first, B: "b", C: "c", D: "d" }, correct: ["A"], explanation: "e" });

	it("drops a new question that uses a statement of an earlier one, however it is punctuated", () => {
		const taken = new Set(statementKeys(question("q01", "palate", { options: { A: "The incisive fossa lies behind the incisors.", B: "It is paired.", C: "x", D: "y" } })));
		const raw = { questions: [draft("the hard palate", "The incisive fossa lies behind the incisors"), draft("the vomer", "It is paired"), draft("palate", "It is paired.")] };
		const out = questionsFromAnswer(raw, { cardIds: ["k"], questions: 4 }, () => undefined, [], () => 0.5, taken);
		assert.deepEqual(out.map((q) => q.question), ["Which statements about the vomer are correct?"], "“It …” counts only with its own title");
	});
});
