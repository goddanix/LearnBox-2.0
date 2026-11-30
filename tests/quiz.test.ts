/**
 * The practice quiz's pure rules (core/quiz.ts, Learnbox 2.0 workflow slice 3): what a request may name, which cards the questions are
 * written from and how they are split into batches, how Claude's answer becomes numbered questions, how an answer is judged and scored,
 * and what becomes an MC card. And the prompt (agent/create/quiz-prompts.ts): the shared exam style plus the card stack.
 */

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { mcqSystemPrompt, MCQ_EVIDENCE_RULES, MCQ_PAIR_FORMAT, MCQ_STYLE, MCQ_STYLE_REST } from "../src/agent/create/mcq-prompts.ts";
import { quizBatchPrompt, quizSystemPrompt } from "../src/agent/create/quiz-prompts.ts";
import type { QuizQuestion, QuizRun } from "../src/core/contracts/create-quiz.ts";
import {
	adoptableQuestions,
	cleanLeaveOut,
	cleanQuizLength,
	cleanQuizScope,
	dominantTopic,
	drawCorrectCounts,
	judgeMcq,
	numbered,
	planQuiz,
	questionsFromAnswer,
	quizCardFields,
	quizCardId,
	quizPoints,
	quizProgress,
	scopeLabel,
	shuffleStatements,
	summarizeRun,
	weakTopics,
	type QuizPoolCard,
} from "../src/core/quiz.ts";

/** A fixed "random": the same shuffle every time. */
function lcg(seed = 7): () => number {
	let s = seed;
	return () => {
		s = (s * 1664525 + 1013904223) % 4294967296;
		return s / 4294967296;
	};
}

const pool = (n: number, over: (i: number) => Partial<QuizPoolCard> = () => ({})): QuizPoolCard[] =>
	Array.from({ length: n }, (_, i) => ({ id: `c${String(i).padStart(3, "0")}`, lapses: 0, ...over(i) }));

const q = (id: string, over: Partial<QuizQuestion> = {}): QuizQuestion => ({
	id,
	question: `Which of the following statements describe(s) ${id}?`,
	options: { A: "a", B: "b", C: "c", D: "d" },
	correct: ["A", "C"],
	explanation: "A correct.\nB incorrect.\nC correct.\nD incorrect.",
	cardIds: ["c000"],
	...over,
});

const run = (questions: QuizQuestion[], over: Partial<QuizRun> = {}): QuizRun => ({
	v: 1,
	id: "qz_1",
	courseId: "anat",
	scope: { kind: "course" },
	length: 20,
	planned: questions.length,
	state: "ready",
	batches: { total: 1, done: 1 },
	questions,
	createdAt: "2026-11-10T10:00:00.000Z",
	...over,
});

describe("the request", () => {
	it("takes one of the three scopes and refuses anything else", () => {
		assert.deepEqual(cleanQuizScope({ kind: "weak" }), { kind: "weak" });
		assert.deepEqual(cleanQuizScope({ kind: "course", junk: 1 }), { kind: "course" });
		assert.deepEqual(cleanQuizScope({ kind: "subdeck", subdeck: "Bones" }), { kind: "subdeck", subdeck: "Bones" });
		for (const bad of [null, undefined, "weak", 3, {}, { kind: "all" }, { kind: "subdeck" }, { kind: "subdeck", subdeck: "  " }, { kind: "subdeck", subdeck: 4 }]) {
			assert.equal(cleanQuizScope(bad), null, JSON.stringify(bad));
		}
	});

	it("takes 10, 20 or 30 questions and falls back to 20", () => {
		assert.equal(cleanQuizLength(10), 10);
		assert.equal(cleanQuizLength(30), 30);
		for (const bad of [0, 15, "20", undefined, null, 99]) assert.equal(cleanQuizLength(bad), 20, String(bad));
	});

	it("names a scope in words", () => {
		assert.equal(scopeLabel({ kind: "weak" }), "Weak spots");
		assert.equal(scopeLabel({ kind: "course" }), "Whole course");
		assert.equal(scopeLabel({ kind: "subdeck", subdeck: "Bones" }), "Subdeck: Bones");
	});
});

describe("planning the batches", () => {
	it("makes no batch without cards or without questions", () => {
		assert.deepEqual(planQuiz([], 20), []);
		assert.deepEqual(planQuiz(pool(10), 0), []);
	});

	it("writes four questions from eight cards per batch: 20 questions are five batches, never one card twice", () => {
		const plan = planQuiz(pool(100), 20, lcg());
		assert.equal(plan.length, 5);
		assert.ok(plan.every((b) => b.questions === 4 && b.cardIds.length === 8));
		const ids = plan.flatMap((b) => b.cardIds);
		assert.equal(new Set(ids).size, 40);
	});

	it("10 questions are batches of 4, 4 and 2; 30 are eight batches", () => {
		assert.deepEqual(planQuiz(pool(100), 10, lcg()).map((b) => b.questions), [4, 4, 2]);
		const thirty = planQuiz(pool(100), 30, lcg());
		assert.equal(thirty.length, 8);
		assert.equal(thirty.reduce((n, b) => n + b.questions, 0), 30);
	});

	it("takes the cards with the most lapses first and the rest by chance, so another run asks about other cards", () => {
		const weak = (i: number) => ({ lapses: i < 5 ? 5 - i : 0 });
		const taken = new Set(planQuiz(pool(100, weak), 20, lcg(1)).flatMap((b) => b.cardIds));
		for (const id of ["c000", "c001", "c002", "c003", "c004"]) assert.ok(taken.has(id), `${id} is weak`);
		const other = new Set(planQuiz(pool(100, weak), 20, lcg(99)).flatMap((b) => b.cardIds));
		assert.notDeepEqual([...taken].sort(), [...other].sort(), "the unweak cards differ between runs");
		for (const id of ["c000", "c001", "c002", "c003", "c004"]) assert.ok(other.has(id));
	});

	it("keeps the cards of one subdeck together in a batch", () => {
		const topics = pool(32, (i) => ({ topic: i % 2 === 0 ? "Bones" : "Nerves" }));
		const plan = planQuiz(topics, 16, lcg());
		assert.equal(plan.length, 4);
		const byId = new Map(topics.map((c) => [c.id, c.topic]));
		const spread = plan.map((b) => new Set(b.cardIds.map((id) => byId.get(id))).size);
		assert.deepEqual(spread, [1, 1, 1, 1], "two batches of Bones, two of Nerves");
	});

	it("puts cards without a subdeck last", () => {
		const cards = [...pool(8, () => ({})), ...pool(8, (i) => ({ id: `t${i}`, topic: "Bones" }))];
		const plan = planQuiz(cards, 8, lcg());
		assert.equal(plan.length, 2);
		assert.ok(plan[0]!.cardIds.every((id) => id.startsWith("t")));
		assert.ok(plan[1]!.cardIds.every((id) => id.startsWith("c")));
	});

	it("shrinks to the cards there are: fewer batches, at most two questions per card", () => {
		assert.deepEqual(planQuiz(pool(6), 20, lcg()).map((b) => [b.cardIds.length, b.questions]), [[6, 4]]);
		assert.deepEqual(planQuiz(pool(20), 30, lcg()).map((b) => b.cardIds.length), [6, 7, 7], "20 cards in 3 batches: sizes differ by at most one");
		assert.deepEqual(planQuiz(pool(20), 30, lcg()).map((b) => b.questions), [4, 4, 4]);
		assert.deepEqual(planQuiz(pool(1), 20, lcg()).map((b) => [b.cardIds.length, b.questions]), [[1, 2]]);
	});

	it("names the subdeck most of the cards come from", () => {
		assert.equal(dominantTopic(["Bones", "Nerves", "Bones", undefined]), "Bones");
		assert.equal(dominantTopic(["Nerves", "Bones"]), "Nerves", "the first one on a tie");
		assert.equal(dominantTopic([undefined, undefined]), undefined);
	});
});

describe("what Claude wrote", () => {
	const batch = { cardIds: ["c1", "c2", "c3"], questions: 2 };
	const topicOf = (id: string) => (id === "c3" ? "Nerves" : "Bones");
	const asks = (topic: string) => `Which statements about ${topic} are correct?`;
	const good = (topic: string, cards?: unknown) => ({
		question: asks(topic),
		options: { A: "one", B: "two", C: "three", D: "four" },
		correct: ["B", "D"],
		explanation: "A incorrect.\nB correct.\nC incorrect.\nD correct.",
		...(cards !== undefined ? { cards } : {}),
	});

	it("keeps the good questions with their cards and subdeck, numbered after the ones already in the run", () => {
		const fresh = questionsFromAnswer({ questions: [good("first", ["c1", "c2"]), good("second", ["c3"])] }, batch, topicOf, []);
		assert.equal(fresh.length, 2);
		assert.deepEqual(fresh[0]!.cardIds, ["c1", "c2"]);
		assert.equal(fresh[0]!.topic, "Bones");
		assert.equal(fresh[1]!.topic, "Nerves");
		assert.deepEqual(numbered(fresh, 4).map((x) => x.id), ["q05", "q06"]);
	});

	it("drops a broken question quietly, and cards it names that are not in the batch", () => {
		const fresh = questionsFromAnswer({ questions: [{ question: "No options" }, good("fine", ["zzz", "c2"]), good("names nothing valid", ["zzz"]), good("not a list", "c1")] }, { ...batch, questions: 5 }, topicOf, []);
		assert.deepEqual(fresh.map((x) => x.question), [asks("fine"), asks("names nothing valid"), asks("not a list")]);
		assert.deepEqual(fresh[0]!.cardIds, ["c2"]);
		assert.deepEqual(fresh[1]!.cardIds, ["c1", "c2", "c3"], "no valid card named: the whole batch");
	});

	it("asks for no more than the batch wants and repeats nothing the run has", () => {
		const answer = { questions: [good("same"), good("other"), good("third")] };
		assert.equal(questionsFromAnswer(answer, batch, topicOf, []).length, 2);
		const existing = [{ question: `  ${asks("SAME")} ` }];
		assert.deepEqual(questionsFromAnswer(answer, batch, topicOf, existing).map((x) => x.question), [asks("other"), asks("third")]);
	});

	it("keeps only the one wording of the mock test", () => {
		const worded = (question: string) => questionsFromAnswer({ questions: [{ ...good("x"), question }] }, batch, topicOf, []).length;
		assert.equal(worded("Which statements about the maxillary sinus are correct?"), 1);
		assert.equal(worded("Which Statements about the nasal conchae are correct?"), 1, "the mock test writes it so once");
		for (const other of [
			"Which of the following statements describe(s) the mandible?",
			"Which statements about the mandible are NOT correct?",
			"Which statements about the mandible are incorrect?",
			"When considering the mandible, it should be noted that the ___",
		]) {
			assert.equal(worded(other), 0, other);
		}
	});

	it("shuffles the statements, and the correct letters and the explanation's lines move with them", () => {
		const written = {
			question: asks("x"),
			options: { A: "one", B: "two", C: "three", D: "four" },
			correct: ["A" as const, "B" as const],
			explanation: "A correct, because 1.\nB correct, because 2.\nC incorrect, because 3.\nD incorrect, because 4.",
		};
		const said = (q: typeof written) =>
			(["A", "B", "C", "D"] as const).map((l, i) => `${q.options[l]}|${(q.correct as string[]).includes(l)}|${q.explanation.split("\n")[i]!.replace(/^[A-D] /, `${""}`)}`).sort();
		const places = new Set<string>();
		for (let seed = 1; seed <= 40; seed++) {
			const shown = shuffleStatements(written, lcg(seed * 7919));
			assert.deepEqual(said(shown), said(written), "every statement keeps its truth and its reason");
			assert.deepEqual(shown.explanation.split("\n").map((l) => l[0]), ["A", "B", "C", "D"]);
			assert.deepEqual(shown.correct, [...shown.correct].sort());
			places.add(shown.correct.join(""));
		}
		assert.equal(places.size, 6, "two true statements land on every pair of places");
	});

	it("leaves a question as written when its explanation cannot be moved", () => {
		const base = { question: asks("x"), options: { A: "one", B: "two", C: "three", D: "four" }, correct: ["A" as const] };
		for (const explanation of [
			"Only A is right.",
			"A correct.\nB incorrect.\nC incorrect.",
			"A correct.\nA incorrect.\nC incorrect.\nD incorrect.",
			"A correct.\nB incorrect, see statement A.\nC incorrect.\nD incorrect.",
		]) {
			const question = { ...base, explanation };
			assert.equal(shuffleStatements(question, () => 0), question, explanation);
		}
	});

	it("draws one, two or three true statements for each question", () => {
		assert.deepEqual(drawCorrectCounts(3, () => 0), [1, 1, 1]);
		assert.deepEqual(drawCorrectCounts(2, () => 0.5), [2, 2]);
		assert.deepEqual(drawCorrectCounts(2, () => 0.999999), [3, 3]);
		const counts = drawCorrectCounts(300, lcg());
		for (const n of [1, 2, 3]) assert.ok(counts.filter((c) => c === n).length > 60, `${n} comes up often enough`);
		assert.ok(counts.every((c) => c >= 1 && c <= 3));
	});

	it("takes the leave-out text on one line, at most 300 characters, and nothing from anything else", () => {
		assert.equal(cleanLeaveOut("  nerves,\n\tblood   vessels "), "nerves, blood vessels");
		assert.equal(cleanLeaveOut("x".repeat(400)).length, 300);
		for (const bad of [undefined, null, 4, ["nerves"], "   "]) assert.equal(cleanLeaveOut(bad), "");
	});

	it("reads anything that is not a list of questions as none", () => {
		for (const bad of [null, "text", {}, { questions: "x" }, []]) assert.deepEqual(questionsFromAnswer(bad, batch, topicOf, []), []);
	});
});

describe("answers and the score", () => {
	it("is right only with exactly the correct letters", () => {
		assert.ok(judgeMcq(["A", "C"], ["C", "A"]));
		assert.ok(judgeMcq(["B"], ["B"]));
		assert.ok(!judgeMcq(["A", "C"], ["A"]), "one missing");
		assert.ok(!judgeMcq(["A", "C"], ["A", "B", "C"]), "one extra");
		assert.ok(!judgeMcq(["A"], []));
	});

	it("gives one point for every statement judged right: ticked if it is true, left if it is false", () => {
		type Letters = Array<"A" | "B" | "C" | "D">;
		const points = (correct: Letters, picked?: Letters) => quizPoints({ correct, ...(picked ? { answer: { picked, right: false, at: "x" } } : {}) });
		assert.equal(points(["A", "C"], ["A", "C"]), 4, "all right");
		assert.equal(points(["A", "C"], ["A", "B"]), 2, "A ticked and D left are right; B ticked and C missed are not");
		assert.equal(points(["B"], ["B"]), 4);
		assert.equal(points(["A"], ["A", "B", "C", "D"]), 1, "ticking everything earns the true ones only");
		assert.equal(points(["A", "B", "C"], ["D"]), 0);
		assert.equal(points(["A", "B"]), 0, "unanswered");
	});

	it("counts asked, answered, right and wrong, and is finished only when everything that will come is answered", () => {
		const done = (right: boolean) => ({ picked: ["A" as const], right, at: "2026-11-10T10:00:00.000Z" });
		const questions = [q("q01", { answer: done(true) }), q("q02", { answer: done(false) }), q("q03")];
		// both picked only A of the true A and C: three statements judged right (A, B, D) in each
		assert.deepEqual(quizProgress(run(questions)), { asked: 3, answered: 2, right: 1, wrong: 1, points: 6, maxPoints: 8, finished: false });
		const all = [q("q01", { answer: done(true) }), q("q02", { answer: done(false) })];
		assert.equal(quizProgress(run(all)).finished, true);
		assert.equal(quizProgress(run(all, { state: "writing" })).finished, false, "more questions are still coming");
		assert.equal(quizProgress(run([], { state: "failed" })).finished, false, "nothing to answer is not a finished run");
	});

	it("summarises a run for the list", () => {
		const s = summarizeRun(run([q("q01", { answer: { picked: ["A", "C"], right: true, at: "x" } }), q("q02")]));
		assert.deepEqual(s, { id: "qz_1", createdAt: "2026-11-10T10:00:00.000Z", scope: { kind: "course" }, state: "ready", asked: 2, answered: 1, points: 4, maxPoints: 4, finished: false });
	});

	it("names the subdecks with the most wrong answers, at most five", () => {
		const wrong = { picked: ["B" as const], right: false, at: "x" };
		const questions = [
			q("q01", { topic: "Bones", answer: wrong }),
			q("q02", { topic: "Nerves", answer: wrong }),
			q("q03", { topic: "Bones", answer: wrong }),
			q("q04", { topic: "Bones", answer: { picked: ["A", "C"], right: true, at: "x" } }),
			q("q05", { answer: wrong }),
			q("q06", { topic: "Nerves" }),
		];
		assert.deepEqual(weakTopics({ questions }), [{ topic: "Bones", wrong: 2 }, { topic: "Nerves", wrong: 1 }]);
		const many = Array.from({ length: 7 }, (_, i) => q(`q${i}`, { topic: `T${i}`, answer: wrong }));
		assert.equal(weakTopics({ questions: many }).length, 5);
	});
});

describe("becoming a card", () => {
	it("offers the answered-wrong questions that are not cards yet", () => {
		const wrong = { picked: ["B" as const], right: false, at: "x" };
		const questions = [q("q01", { answer: wrong }), q("q02", { answer: wrong, adopted: { cardId: "k", at: "x" } }), q("q03", { answer: { picked: ["A", "C"], right: true, at: "x" } }), q("q04")];
		assert.deepEqual(adoptableQuestions({ questions }).map((x) => x.id), ["q01"]);
	});

	it("derives the card id from the run and the question, and fills the MC fields with the course as source", () => {
		assert.equal(quizCardId("qz_1", "q03"), "quiz_qz_1_q03");
		const f = quizCardFields(q("q01", { question: "Which <one>?", options: { A: "a & b", B: "b", C: "c", D: "d" } }), "Anatomy");
		assert.equal(f.Question, "Which &lt;one&gt;?");
		assert.equal(f.OptionA, "a &amp; b");
		assert.equal(f.Correct, "A, C");
		assert.equal(f.Source, "Practice quiz · Anatomy");
		assert.match(f.Explanation!, /A correct\.<br>B incorrect\./);
	});
});

describe("the prompt", () => {
	it("keeps the PDF generator's system prompt exactly as it was tuned (the shared style is only moved)", () => {
		assert.ok(mcqSystemPrompt("en", 4).includes(MCQ_STYLE.replaceAll("{nQuestions}", "4").replaceAll("{language}", "")));
	});

	it("is the mock test's style for a stack of cards: English output, the number of questions, the cards-field and no page", () => {
		const system = quizSystemPrompt(6);
		assert.match(system, /Write ALL cards in English/);
		assert.ok(system.includes("Erstelle 6 Fragen"), "the number of questions");
		assert.ok(system.includes('Jede Frage lautet IMMER: "Which statements about X are correct?"'));
		assert.ok(system.includes("X ist EINE Struktur"));
		assert.ok(system.includes("höchstens etwa 14 Wörter"));
		assert.ok(system.includes("genau EIN Detail"));
		assert.match(system, /Formuliere die Aussagen neu/);
		assert.ok(system.includes('"cards": ["c12", "c40"]'));
		assert.ok(!system.includes("{language}") && !system.includes("{nQuestions}"));
	});

	it("has no negative form, no sentence completion, no pairs and no rule of its own on how many are true", () => {
		const system = quizSystemPrompt(6);
		for (const gone of ["describe(s)", "do(es) NOT", "do(es) not", "INCORRECT about", "When considering", "ZWEIMAL", "Mehrfachantworten", "teste Verständnis"]) {
			assert.ok(!system.includes(gone), gone);
		}
		assert.ok(!system.includes(MCQ_PAIR_FORMAT.replaceAll("{nQuestions}", "6")), "the page generator's pair format is not in the quiz prompt");
	});

	it("still shares the evidence, explanation and safety rules with the PDF generator, character for character", () => {
		const system = quizSystemPrompt(6);
		assert.ok(system.includes(MCQ_EVIDENCE_RULES));
		assert.ok(MCQ_STYLE_REST.includes(MCQ_EVIDENCE_RULES));
		assert.match(system, /Antworte AUSSCHLIESSLICH mit einem JSON-Objekt/);
	});

	it("leaves the PDF generator's pairs and rule on several correct answers alone", () => {
		const pdf = mcqSystemPrompt("en", 4);
		assert.ok(pdf.includes("ZWEIMAL"));
		assert.ok(pdf.includes("# Mehrfachantworten BEWUSST einsetzen"));
		assert.equal(MCQ_STYLE, MCQ_PAIR_FORMAT + MCQ_STYLE_REST);
	});

	it("names the true statements per question and what to leave out, only when given", () => {
		const bare = quizBatchPrompt({ courseName: "X", exam: null, scope: "Whole course", cards: [], questions: 2 });
		assert.ok(!bare.includes("Richtige Aussagen je Frage") && !bare.includes("# Weglassen"));
		const full = quizBatchPrompt({ courseName: "X", exam: null, scope: "Whole course", cards: [], questions: 2, correctCounts: [3, 1], leaveOut: "nerves" });
		assert.match(full, /Richtige Aussagen je Frage \(vorgegeben, in dieser Reihenfolge\): Frage 1: 3, Frage 2: 1\./);
		assert.match(full, /# Weglassen \(Vorgabe des Studierenden\)\nZu diesen Themen KEINE Fragen und keine Aussagen, weder richtige noch falsche: nerves\n/);
		assert.ok(full.endsWith("Erstelle jetzt 2 Multiple-Choice-Fragen als JSON-Objekt."));
	});

	it("lists the cards with their ids, marks the weak ones, and names the exam and the questions to avoid", () => {
		const prompt = quizBatchPrompt({
			courseName: "Anatomy",
			exam: { deadline: "2026-11-12", daysLeft: 2 },
			scope: "Weak spots",
			cards: [
				{ id: "c1", front: "Radial nerve injury", back: "wrist drop", lapses: 3 },
				{ id: "c2", front: "Ulnar nerve", back: "claw hand", lapses: 0 },
			],
			questions: 4,
			avoid: ["Which one?"],
		});
		assert.match(prompt, /Kurs: Anatomy — Klausur am 2026-11-12 \(in 2 Tagen\)/);
		assert.match(prompt, /\[c1\] Front: Radial nerve injury \| Back: wrist drop \| oft falsch beantwortet \(3×\)/);
		assert.match(prompt, /\[c2\] Front: Ulnar nerve \| Back: claw hand\n/);
		assert.match(prompt, /1\. Which one\?/);
		assert.match(prompt, /Erstelle jetzt 4 Multiple-Choice-Fragen/);
		assert.match(quizBatchPrompt({ courseName: "X", exam: null, scope: "Whole course", cards: [], questions: 2 }), /kein Klausurtermin gesetzt/);
		assert.match(quizBatchPrompt({ courseName: "X", exam: { deadline: "2026-11-10", daysLeft: 0 }, scope: "Whole course", cards: [], questions: 2 }), /\(heute\)/);
	});
});
