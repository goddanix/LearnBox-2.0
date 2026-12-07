/**
 * The practice quiz on the server (src/server/create-quiz.ts, Learnbox 2.0 workflow slice 3) with a SCRIPTED model and throw-away
 * stores: planning from a course's cards, writing in batches that keep their order, a failing or blocked model, answering (final,
 * judged), adding wrong questions as MC cards, a run that lost its process, and the promise that the learner's own cards and
 * their review history are never touched — never data/*, never the real Claude CLI.
 */

import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { after, describe, it } from "node:test";
import { ClaudeAskError, type AskClaude, type AskClaudeRequest } from "../src/agent/claude-ask.ts";
import { CreateInputError } from "../src/core/contracts.ts";
import type { StudyCard, StudyCourse, StudyReview } from "../src/core/contracts/study.ts";
import { adoptQuiz, answerQuiz, getQuiz, quizRuns, quizStartInfo, startQuiz, type QuizDeps } from "../src/server/create-quiz.ts";
import { createCreateStore } from "../src/store/create.ts";
import { createQuizStore } from "../src/store/quizzes.ts";
import { createStudyStore } from "../src/store/study.ts";

const root = fs.mkdtempSync(path.join(os.tmpdir(), "create-quiz-"));
after(() => fs.rmSync(root, { recursive: true, force: true }));

const NOW = new Date(2026, 10, 10, 10, 0, 0);
const iso = NOW.toISOString();

const card = (id: string, topic: string | undefined, over: Partial<StudyCard> = {}): StudyCard => ({
	id,
	courseId: "anat",
	...(topic ? { topic } : {}),
	kind: "basic",
	fields: { Front: `Front ${id}`, Back: `Back ${id}` },
	tags: [],
	core: false,
	origin: { kind: "manual" },
	createdAt: iso,
	...over,
});

/** Learned, then forgotten `lapses` times (each Again comes long after the card was due). */
function reviewsWithLapses(cardId: string, lapses: number): StudyReview[] {
	const out: StudyReview[] = [];
	let t = Date.UTC(2026, 8, 1);
	const push = (grade: 1 | 3, gap: number) => {
		t += gap;
		out.push({ cardId, at: new Date(t).toISOString(), grade });
	};
	push(3, 0);
	push(3, 11 * 60_000);
	for (let i = 0; i < lapses; i++) {
		push(1, 40 * 86_400_000);
		push(3, 11 * 60_000);
		push(3, 11 * 60_000);
	}
	return out;
}

/** A question about `topic` in the quiz's one wording. The tests' fixed rng (0.5) shows the statements in the order A, D, B, C. */
const goodQuestion = (topic: string, cards: string[]) => ({
	question: `Which statements about ${topic} are correct?`,
	options: { A: "one", B: "two", C: "three", D: "four" },
	correct: ["A", "C"],
	explanation: "A correct.\nB incorrect.\nC correct.\nD incorrect.",
	cards,
});

/** The ids the prompt lists: "[c001] Front: …". */
const idsIn = (prompt: string): string[] => [...prompt.matchAll(/^\[([^\]]+)\] Front:/gm)].map((m) => m[1]!);

interface Options {
	cards?: StudyCard[];
	reviews?: StudyReview[];
	course?: Partial<StudyCourse>;
	/** Answers the call; the default writes `questions` good questions about the first cards of the prompt. */
	answer?: (request: AskClaudeRequest, call: number) => Promise<unknown> | unknown;
	concurrency?: number;
}

/** The course's exam (2026-12: courses have exams, not a date). */
const examOn = (date: string) => ({ id: "e1", name: "Anatomy exam", date, bufferDays: 3, createdAt: iso });

let counter = 0;
function setup(options: Options = {}) {
	const dir = path.join(root, `case-${counter++}`);
	const study = createStudyStore({ courses: path.join(dir, "courses.jsonl"), cards: path.join(dir, "cards.jsonl"), reviews: path.join(dir, "reviews.jsonl") });
	const create = createCreateStore(path.join(dir, "create"));
	const quizzes = createQuizStore(path.join(dir, "quizzes"));
	const course: StudyCourse = { id: "anat", name: "Anatomy", bufferDays: 3, exams: [examOn("2026-11-12")], createdAt: iso, ...options.course };
	study.upsertCourse(course);
	const cards = options.cards ?? Array.from({ length: 40 }, (_, i) => card(`c${String(i).padStart(3, "0")}`, i % 2 === 0 ? "Bones" : "Nerves"));
	study.upsertCards(cards);
	study.appendReviews(options.reviews ?? []);

	const requests: AskClaudeRequest[] = [];
	let calls = 0;
	const ask: AskClaude = async (request) => {
		requests.push(request);
		const call = ++calls;
		const out = options.answer
			? await options.answer(request, call)
			: { questions: idsIn(request.prompt).slice(0, 4).map((id, i) => goodQuestion(`${id} (${call}.${i})`, [id])) };
		if (out instanceof Error) throw out;
		return { text: JSON.stringify(out), costUsd: 0, durationMs: 1 };
	};
	const deps: QuizDeps = { quizzes, study, create, ask, now: () => NOW, retryDelayMs: 0, rng: () => 0.5, concurrency: options.concurrency ?? 3 };
	return { deps, study, quizzes, requests };
}

const weakReviews = (ids: string[], lapses = 2) => ids.flatMap((id) => reviewsWithLapses(id, lapses));

describe("the start panel", () => {
	it("counts the weak spots and the subdecks, leaves out switched-off subdecks, suspended cards and picture-only cards, and lists the runs", () => {
		const cards = [
			card("a", "Bones"),
			card("b", "Bones"),
			card("c", "Nerves"),
			card("d", "Off"),
			card("e", "Bones", { suspended: true }),
			card("f", "Bones", { kind: "occlusion", fields: { Header: "Skull", Answer: "x" } }),
			card("g", undefined),
			card("elsewhere", "Bones", { courseId: "bio" }),
		];
		const { deps, quizzes } = setup({ cards, reviews: weakReviews(["a", "d"]), course: { inactiveTopics: ["Off"] } });
		const info = quizStartInfo("anat", deps);
		assert.deepEqual(info.course, { id: "anat", name: "Anatomy", daysLeft: 2 });
		assert.equal(info.total, 4, "a, b, c and g");
		assert.equal(info.weak, 1, "a only: d is in a switched-off subdeck");
		assert.deepEqual(info.subdecks, [{ name: "Bones", total: 2 }, { name: "Nerves", total: 1 }]);
		assert.deepEqual(info.runs, []);
		quizzes.write({ v: 1, id: "qz_x", courseId: "anat", scope: { kind: "course" }, length: 10, planned: 0, state: "ready", batches: { total: 0, done: 0 }, questions: [], createdAt: iso });
		quizzes.write({ v: 1, id: "qz_y", courseId: "bio", scope: { kind: "course" }, length: 10, planned: 0, state: "ready", batches: { total: 0, done: 0 }, questions: [], createdAt: iso });
		assert.deepEqual(quizRuns("anat", deps).map((r) => r.id), ["qz_x"], "only this course's runs");
	});

	it("leaves archived cards out of the pool (they are put away, not deleted)", () => {
		const cards = [card("a", "Bones"), card("b", "Bones", { archivedAt: iso }), card("c", "Nerves", { archivedAt: iso })];
		const { deps } = setup({ cards, reviews: weakReviews(["a", "b"]) });
		const info = quizStartInfo("anat", deps);
		assert.equal(info.total, 1, "a only");
		assert.equal(info.weak, 1, "b's lapses do not count while it is archived");
		assert.deepEqual(info.subdecks, [{ name: "Bones", total: 1 }]);
	});

	it("says no days left for an exam that has passed or none, and 404 for a course that does not exist", () => {
		assert.equal(quizStartInfo("anat", setup({ course: { exams: [examOn("2026-11-01")] } }).deps).course.daysLeft, null);
		assert.equal(quizStartInfo("anat", setup({ course: { exams: undefined } }).deps).course.daysLeft, null);
		assert.throws(() => quizStartInfo("nope", setup().deps), (e) => e instanceof CreateInputError && e.status === 404);
	});
});

describe("starting a run", () => {
	it("refuses a request with no scope, an unknown course, and a scope without cards — with the reason", () => {
		const { deps } = setup({ cards: [card("a", "Bones")] });
		const refused = (input: Parameters<typeof startQuiz>[0], match: RegExp) => assert.throws(() => startQuiz(input, deps), (e) => e instanceof CreateInputError && e.status === 400 && match.test(e.message));
		refused({ courseId: "anat", scope: null }, /Choose what to practice/);
		refused({ courseId: "anat", scope: { kind: "weak" } }, /No weak spots yet/);
		refused({ courseId: "anat", scope: { kind: "subdeck", subdeck: "Muscles" } }, /no cards in the subdeck "Muscles"/);
		assert.throws(() => startQuiz({ courseId: "nope", scope: { kind: "course" } }, deps), (e) => e instanceof CreateInputError && e.status === 404);
		const empty = setup({ cards: [] });
		assert.throws(() => startQuiz({ courseId: "anat", scope: { kind: "course" } }, empty.deps), /no cards to write questions from/);
		assert.deepEqual(empty.quizzes.list(), [], "nothing is saved for a refused run");
	});

	it("saves the run as writing, writes every batch, and ends ready with numbered questions tied to their cards and subdecks", async () => {
		const { deps, quizzes, requests } = setup();
		const { run, settled } = startQuiz({ courseId: "anat", scope: { kind: "course" }, length: 10 }, deps);
		assert.equal(run.state, "writing");
		assert.deepEqual(run.batches, { total: 3, done: 0 });
		assert.equal(run.planned, 10);
		assert.deepEqual(quizzes.read(run.id)?.questions, []);
		await settled;
		const done = getQuiz(run.id, deps);
		assert.equal(done.run.state, "ready");
		assert.equal(done.live, false);
		assert.equal(done.courseName, "Anatomy");
		assert.equal(done.daysLeft, 2);
		assert.deepEqual(done.run.batches, { total: 3, done: 3 });
		// the scripted model asks about the first four cards of each batch: 4 + 4 + 2 wanted, 4 + 4 + 4 written, the batch's number is capped
		assert.equal(done.run.questions.length, 10);
		assert.deepEqual(done.run.questions.map((x) => x.id), Array.from({ length: 10 }, (_, i) => `q${String(i + 1).padStart(2, "0")}`));
		assert.ok(done.run.questions.every((x) => x.cardIds.length === 1 && (x.topic === "Bones" || x.topic === "Nerves")));
		assert.deepEqual(done.progress, { asked: 10, answered: 0, right: 0, wrong: 0, points: 0, maxPoints: 0, finished: false });
		assert.equal(requests.length, 3);
		assert.ok(requests.every((r) => r.model === "sonnet" && r.system.includes("Write ALL cards in English") && r.cwd.includes("quiz_")));
		assert.match(requests[0]!.prompt, /Kurs: Anatomy — Klausur am 2026-11-12 \(in 2 Tagen\)/);
		assert.match(requests[0]!.prompt, /Umfang der Übung: Whole course/);
	});

	it("names for every question how many statements are to be true, and shows them shuffled with their explanation", async () => {
		const { deps, quizzes, requests } = setup();
		const { run, settled } = startQuiz({ courseId: "anat", scope: { kind: "course" }, length: 10 }, deps);
		await settled;
		assert.match(requests[0]!.prompt, /Richtige Aussagen je Frage \(vorgegeben, in dieser Reihenfolge\): Frage 1: 2, Frage 2: 2, Frage 3: 2, Frage 4: 2\./);
		const first = quizzes.read(run.id)!.questions[0]!;
		assert.deepEqual(first.options, { A: "one", B: "four", C: "two", D: "three" });
		assert.deepEqual(first.correct, ["A", "D"]);
		assert.equal(first.explanation, "A correct.\nB incorrect.\nC incorrect.\nD correct.");
	});

	it("drops a question that is not worded as the quiz asks", async () => {
		const { deps, quizzes } = setup({
			answer: (request, call) => ({
				questions: idsIn(request.prompt)
					.slice(0, 4)
					.map((id, i) => ({ ...goodQuestion(`${id} (${call})`, [id]), ...(i === 0 ? { question: `Which of the following statements do(es) NOT describe ${id}?` } : {}) })),
			}),
		});
		const { run, settled } = startQuiz({ courseId: "anat", scope: { kind: "course" }, length: 10 }, deps);
		await settled;
		const done = quizzes.read(run.id)!;
		assert.ok(done.questions.every((x) => x.question.startsWith("Which statements about ")));
		assert.equal(done.questions.length, 8, "three of each of the first two batches, two of the last");
	});

	it("tells the model what to leave out, keeps it with the run and offers it for the next one", async () => {
		const made = setup();
		let minute = 0;
		const deps: QuizDeps = { ...made.deps, now: () => new Date(NOW.getTime() + minute++ * 60_000) };
		assert.equal(quizStartInfo("anat", deps).leaveOut, "", "nothing before the first run");
		const first = startQuiz({ courseId: "anat", scope: { kind: "course" }, length: 10, leaveOut: "  nerves,\n blood vessels " }, deps);
		await first.settled;
		assert.equal(made.quizzes.read(first.run.id)!.leaveOut, "nerves, blood vessels");
		assert.ok(made.requests.every((r) => r.prompt.includes("weder richtige noch falsche: nerves, blood vessels\n")));
		assert.equal(quizStartInfo("anat", deps).leaveOut, "nerves, blood vessels");

		const second = startQuiz({ courseId: "anat", scope: { kind: "course" }, length: 10, leaveOut: "" }, deps);
		await second.settled;
		assert.ok(!("leaveOut" in made.quizzes.read(second.run.id)!));
		assert.ok(!made.requests.at(-1)!.prompt.includes("# Weglassen"));
		assert.equal(quizStartInfo("anat", deps).leaveOut, "", "cleared stays cleared");
	});

	it("takes only the weak spots for the weak scope and tells the model which cards are weak", async () => {
		const { deps, requests } = setup({ reviews: weakReviews(["c001", "c002", "c003"], 3) });
		const { settled } = startQuiz({ courseId: "anat", scope: { kind: "weak" }, length: 10 }, deps);
		await settled;
		assert.equal(requests.length, 1, "three cards: one batch");
		assert.deepEqual(idsIn(requests[0]!.prompt).sort(), ["c001", "c002", "c003"]);
		assert.match(requests[0]!.prompt, /oft falsch beantwortet \(3×\)/);
	});

	it("takes only the cards of the named subdeck, a switched-off one too", async () => {
		const { deps, requests } = setup({ course: { inactiveTopics: ["Nerves"] } });
		await startQuiz({ courseId: "anat", scope: { kind: "subdeck", subdeck: "Nerves" }, length: 10 }, deps).settled;
		assert.ok(requests.length > 0);
		assert.ok(requests.every((r) => idsIn(r.prompt).every((id) => Number(id.slice(1)) % 2 === 1)), "the odd cards are the Nerves");
		const all = setup({ course: { inactiveTopics: ["Nerves"] } });
		await startQuiz({ courseId: "anat", scope: { kind: "course" }, length: 30 }, all.deps).settled;
		assert.ok(all.requests.every((r) => idsIn(r.prompt).every((id) => Number(id.slice(1)) % 2 === 0)), "the whole course leaves the switched-off subdeck out");
	});

	it("keeps the questions in batch order however the answers arrive, so the screen never shifts", async () => {
		let release: () => void = () => {};
		const gate = new Promise<void>((resolve) => (release = resolve));
		const { deps, quizzes } = setup({
			answer: async (request, call) => {
				const ids = idsIn(request.prompt);
				if (call === 1) await gate; // the first batch is the slow one
				return { questions: ids.slice(0, 4).map((id) => goodQuestion(`Batch ${call}: ${id}`, [id])) };
			},
		});
		const { run, settled } = startQuiz({ courseId: "anat", scope: { kind: "course" }, length: 10 }, deps);
		await new Promise((r) => setTimeout(r, 30));
		const mid = quizzes.read(run.id)!;
		assert.equal(mid.state, "writing");
		assert.deepEqual(mid.questions, [], "batches 2 and 3 are written but wait for batch 1");
		assert.equal(getQuiz(run.id, deps).live, true);
		release();
		await settled;
		const texts = quizzes.read(run.id)!.questions.map((x) => x.question.match(/Batch \d/)![0]);
		assert.deepEqual(texts, [...Array(4).fill("Batch 1"), ...Array(4).fill("Batch 2"), ...Array(2).fill("Batch 3")], "batches of 4, 4 and 2 questions");
	});

	it("shows the questions of the first batch while the others are still being written", async () => {
		let release: () => void = () => {};
		const gate = new Promise<void>((resolve) => (release = resolve));
		const { deps, quizzes } = setup({
			concurrency: 1,
			answer: async (request, call) => {
				if (call === 2) await gate;
				return { questions: idsIn(request.prompt).slice(0, 4).map((id) => goodQuestion(`call ${call}: ${id}`, [id])) };
			},
		});
		const { run, settled } = startQuiz({ courseId: "anat", scope: { kind: "course" }, length: 10 }, deps);
		await new Promise((r) => setTimeout(r, 30));
		const mid = getQuiz(run.id, deps);
		assert.equal(mid.run.questions.length, 4);
		assert.equal(mid.run.state, "writing");
		assert.deepEqual(mid.run.batches, { total: 3, done: 1 });
		release();
		await settled;
		assert.equal(quizzes.read(run.id)!.questions.length, 10);
	});

	it("drops a question that repeats another one of the run", async () => {
		const { deps, quizzes } = setup({ answer: (request) => ({ questions: idsIn(request.prompt).slice(0, 4).map((id) => goodQuestion("the very same thing", [id])) }) });
		const { run, settled } = startQuiz({ courseId: "anat", scope: { kind: "course" }, length: 10 }, deps);
		await settled;
		const done = quizzes.read(run.id)!;
		assert.equal(done.questions.length, 1);
		assert.equal(done.state, "ready");
		assert.match(done.error ?? "", /Only 1 of 10 questions could be written/);
	});

	it("fails, with the model's message, when nothing could be written; a failed batch costs only its own questions", async () => {
		const dead = setup({ answer: () => new ClaudeAskError("The model is busy", "other") });
		const failed = startQuiz({ courseId: "anat", scope: { kind: "course" }, length: 10 }, dead.deps);
		await failed.settled;
		const record = dead.quizzes.read(failed.run.id)!;
		assert.equal(record.state, "failed");
		assert.match(record.error ?? "", /The model is busy/);
		assert.equal(dead.requests.length, 3 * 2, "every batch is tried twice");

		const flaky = setup({
			concurrency: 1,
			answer: (request, call) => (call <= 2 ? new ClaudeAskError("Overloaded", "other") : { questions: idsIn(request.prompt).slice(0, 4).map((id) => goodQuestion(`Q ${call} ${id}?`, [id])) }),
		});
		const partial = startQuiz({ courseId: "anat", scope: { kind: "course" }, length: 10 }, flaky.deps);
		await partial.settled;
		const kept = flaky.quizzes.read(partial.run.id)!;
		assert.equal(kept.state, "ready", "the first batch failed twice, the others came");
		assert.equal(kept.questions.length, 6);
		assert.match(kept.error ?? "", /Only 6 of 10 questions could be written: Overloaded/);
	});

	it("stops at a lost sign-in: batches not written count as written, what came stays", async () => {
		const { deps, quizzes, requests } = setup({
			concurrency: 1,
			answer: (request, call) => (call === 1 ? { questions: idsIn(request.prompt).slice(0, 4).map((id) => goodQuestion(`Q ${id}?`, [id])) } : new ClaudeAskError("Please sign in to Claude", "auth")),
		});
		const { run, settled } = startQuiz({ courseId: "anat", scope: { kind: "course" }, length: 10 }, deps);
		await settled;
		const record = quizzes.read(run.id)!;
		assert.equal(record.state, "ready");
		assert.equal(record.questions.length, 4);
		assert.deepEqual(record.batches, { total: 3, done: 3 });
		assert.match(record.error ?? "", /Please sign in to Claude/);
		assert.equal(requests.length, 2, "no retry, no third batch");
	});

	it("never touches the learner's cards or reviews", async () => {
		const { deps, study } = setup({ reviews: weakReviews(["c001", "c004"]) });
		const before = { cards: JSON.stringify(study.readCards()), reviews: JSON.stringify(study.readReviews()), courses: JSON.stringify(study.readCourses()) };
		const { run, settled } = startQuiz({ courseId: "anat", scope: { kind: "course" }, length: 20 }, deps);
		await settled;
		answerQuiz(run.id, { questionId: "q01", picked: ["B"] }, deps);
		adoptQuiz(run.id, {}, deps);
		assert.equal(JSON.stringify(study.readReviews()), before.reviews);
		assert.equal(JSON.stringify(study.readCourses()), before.courses);
		assert.ok(JSON.stringify(study.readCards()).startsWith(before.cards.slice(0, -1)), "the old cards are as they were; the new card is appended");
	});
});

describe("answering", () => {
	async function ready() {
		const made = setup();
		const { run, settled } = startQuiz({ courseId: "anat", scope: { kind: "course" }, length: 10 }, made.deps);
		await settled;
		return { ...made, id: run.id };
	}

	it("judges the picked letters, keeps the answer, and counts it", async () => {
		const { deps, id } = await ready();
		let view = answerQuiz(id, { questionId: "q01", picked: ["D", "A"] }, deps);
		assert.deepEqual(view.run.questions[0]!.answer, { picked: ["A", "D"], right: true, at: NOW.toISOString() });
		view = answerQuiz(id, { questionId: "q02", picked: ["A", "B"] }, deps);
		assert.equal(view.run.questions[1]!.answer?.right, false);
		assert.deepEqual(view.progress, { asked: 10, answered: 2, right: 1, wrong: 1, points: 6, maxPoints: 8, finished: false });
		assert.equal(view.run.finishedAt, undefined);
	});

	it("is final: a question is answered once", async () => {
		const { deps, id } = await ready();
		answerQuiz(id, { questionId: "q01", picked: ["A", "C"] }, deps);
		assert.throws(() => answerQuiz(id, { questionId: "q01", picked: ["B"] }, deps), (e) => e instanceof CreateInputError && e.status === 409);
	});

	it("refuses an unknown run, an unknown question and bad letters", async () => {
		const { deps, id } = await ready();
		assert.throws(() => answerQuiz("qz_none", { questionId: "q01", picked: ["A"] }, deps), (e) => e instanceof CreateInputError && e.status === 404);
		assert.throws(() => answerQuiz("../etc", { questionId: "q01", picked: ["A"] }, deps), (e) => e instanceof CreateInputError && e.status === 404);
		assert.throws(() => answerQuiz(id, { questionId: "q99", picked: ["A"] }, deps), (e) => e instanceof CreateInputError && e.status === 404);
		for (const picked of [[], "A", ["E"], ["A", 1], null, ["A", "B", "C", "D", "A"]]) {
			assert.throws(() => answerQuiz(id, { questionId: "q03", picked }, deps), (e) => e instanceof CreateInputError && e.status === 400, JSON.stringify(picked));
		}
	});

	it("finishes the run with the last answer, once the writing is over", async () => {
		const { deps, id } = await ready();
		let view = getQuiz(id, deps);
		for (const q of view.run.questions) view = answerQuiz(id, { questionId: q.id, picked: q.correct }, deps);
		assert.equal(view.progress.finished, true);
		assert.equal(view.progress.right, 10);
		assert.equal(view.run.finishedAt, NOW.toISOString());
	});
});

describe("adding wrong questions to the course as MC cards", () => {
	async function answered() {
		const made = setup();
		const { run, settled } = startQuiz({ courseId: "anat", scope: { kind: "course" }, length: 10 }, made.deps);
		await settled;
		answerQuiz(run.id, { questionId: "q01", picked: ["B"] }, made.deps); // wrong
		answerQuiz(run.id, { questionId: "q02", picked: ["A", "D"] }, made.deps); // right
		answerQuiz(run.id, { questionId: "q03", picked: ["D"] }, made.deps); // wrong
		return { ...made, id: run.id };
	}

	it("adds every wrong question, once: the card id comes from run and question", async () => {
		const { deps, study, id } = await answered();
		const out = adoptQuiz(id, {}, deps);
		assert.equal(out.adopted, 2);
		const added = study.readCards().filter((c) => c.id.startsWith("quiz_"));
		assert.deepEqual(added.map((c) => c.id), [`quiz_${id}_q01`, `quiz_${id}_q03`]);
		const first = added[0]!;
		assert.equal(first.kind, "mcq");
		assert.equal(first.courseId, "anat");
		assert.ok(first.topic === "Bones" || first.topic === "Nerves");
		assert.equal(first.fields.Correct, "A, D", "the correct statements moved with the shuffle");
		assert.deepEqual([first.fields.OptionA, first.fields.OptionB, first.fields.OptionC, first.fields.OptionD], ["one", "four", "two", "three"]);
		assert.equal(first.fields.Source, "Practice quiz · Anatomy");
		assert.deepEqual(first.origin, { kind: "manual" });
		assert.deepEqual(first.tags, ["Quiz::Practice"]);
		assert.ok(out.view.run.questions[0]!.adopted && out.view.run.questions[2]!.adopted);
		assert.equal(out.view.run.questions[1]!.adopted, undefined, "the right answer stays a question");
		const again = adoptQuiz(id, {}, deps);
		assert.equal(again.adopted, 0);
		assert.equal(study.readCards().filter((c) => c.id.startsWith("quiz_")).length, 2, "never two cards for one question");
	});

	it("adds just the questions named, and skips the ones that are right, unanswered or already cards", async () => {
		const { deps, study, id } = await answered();
		const out = adoptQuiz(id, { questionIds: ["q03", "q02", "q04"] }, deps);
		assert.equal(out.adopted, 1);
		assert.equal(out.skipped, 2);
		assert.deepEqual(study.readCards().filter((c) => c.id.startsWith("quiz_")).map((c) => c.id), [`quiz_${id}_q03`]);
		assert.throws(() => adoptQuiz(id, { questionIds: "q01" }, deps), (e) => e instanceof CreateInputError && e.status === 400);
		assert.throws(() => adoptQuiz(id, { questionIds: [1] }, deps), (e) => e instanceof CreateInputError && e.status === 400);
		assert.throws(() => adoptQuiz("qz_none", {}, deps), (e) => e instanceof CreateInputError && e.status === 404);
	});
});

describe("a run that lost its process", () => {
	const record = (over: Partial<import("../src/core/contracts/create-quiz.ts").QuizRun>) => ({
		v: 1 as const,
		id: "qz_old",
		courseId: "anat",
		scope: { kind: "course" as const },
		length: 20,
		planned: 20,
		state: "writing" as const,
		batches: { total: 5, done: 1 },
		questions: [] as import("../src/core/contracts/create-quiz.ts").QuizQuestion[],
		createdAt: iso,
		...over,
	});

	it("is told as it is: failed with nothing in it, a short ready run with something", () => {
		const { deps, quizzes } = setup();
		quizzes.write(record({}));
		const failed = getQuiz("qz_old", deps);
		assert.equal(failed.run.state, "failed");
		assert.equal(failed.live, false);
		assert.match(failed.run.error ?? "", /interrupted before any question was written/);
		assert.equal(quizzes.read("qz_old")!.state, "failed", "and kept so");

		const question = { id: "q01", question: "Q?", options: { A: "a", B: "b", C: "c", D: "d" }, correct: ["A" as const], explanation: "e", cardIds: ["c000"] };
		quizzes.write(record({ id: "qz_part", questions: [question] }));
		const part = quizRuns("anat", deps).find((r) => r.id === "qz_part")!;
		assert.equal(part.state, "ready");
		assert.match(quizzes.read("qz_part")!.error ?? "", /interrupted: 1 of 20 questions are in/);
	});

	it("leaves a file that is no run, or a newer schema, out of the list", () => {
		const { deps, quizzes } = setup();
		const dir = path.join(root, `case-${counter - 1}`, "quizzes");
		fs.mkdirSync(dir, { recursive: true });
		fs.writeFileSync(path.join(dir, "junk.json"), "not json");
		fs.writeFileSync(path.join(dir, "newer.json"), JSON.stringify({ ...record({ id: "newer" }), v: 99 }));
		quizzes.write(record({ id: "qz_ok", state: "ready" }));
		assert.deepEqual(quizRuns("anat", deps).map((r) => r.id), ["qz_ok"]);
		assert.throws(() => getQuiz("junk", deps), (e) => e instanceof CreateInputError && e.status === 404);
	});
});

describe("what earlier runs mean for the next one", () => {
	/** A first run of ten questions, each from its own card: the first `right` answered right, the next `wrong` wrong, the rest not at all. */
	async function history(right: number, wrong: number, options: Options = {}) {
		const made = setup(options);
		let minute = 0;
		const deps: QuizDeps = { ...made.deps, now: () => new Date(NOW.getTime() + minute++ * 60_000) };
		const first = startQuiz({ courseId: "anat", scope: { kind: "course" }, length: 10 }, deps);
		await first.settled;
		const questions = made.quizzes.read(first.run.id)!.questions;
		questions.slice(0, right).forEach((q) => answerQuiz(first.run.id, { questionId: q.id, picked: q.correct }, deps));
		questions.slice(right, right + wrong).forEach((q) => answerQuiz(first.run.id, { questionId: q.id, picked: ["B"] }, deps));
		made.requests.length = 0;
		return { ...made, deps, first: first.run.id, questions };
	}
	const isRewrite = (r: AskClaudeRequest) => r.system.includes("VERÄNDERTE Fassung");
	/** Answers new batches with fresh questions of other statements, and rewrites with new ones. */
	const answer = (request: AskClaudeRequest, call: number) =>
		isRewrite(request)
			? { questions: [...request.prompt.matchAll(/^\[(r\d+)\]/gm)].map((m) => ({ of: m[1], question: "x", options: { A: `new ${m[1]}a`, B: `new ${m[1]}b`, C: `new ${m[1]}c`, D: `new ${m[1]}d` }, correct: ["A"], explanation: "A correct.\nB incorrect.\nC incorrect.\nD incorrect." })) }
			: {
					questions: idsIn(request.prompt)
						.slice(0, 4)
						.map((id, i) => ({ ...goodQuestion(`${id} (${call}.${i})`, [id]), ...(call > 3 ? { options: { A: `${id} ${call} a`, B: `${id} ${call} b`, C: `${id} ${call} c`, D: `${id} ${call} d` } } : {}) })),
				};

	it("writes no new question from the cards of right or waiting ones, and shows Claude what is known", async () => {
		const { deps, requests, questions } = await history(3, 2, { answer });
		await startQuiz({ courseId: "anat", scope: { kind: "course" }, length: 10 }, deps).settled;
		const taken = new Set(questions.slice(0, 5).flatMap((q) => q.cardIds));
		assert.ok(requests.length > 0);
		assert.ok(requests.every((r) => idsIn(r.prompt).every((id) => !taken.has(id))), "the answered cards are not given again");
		assert.ok(requests.every((r) => r.prompt.includes("# Schon abgefragte Fakten") && questions.slice(0, 5).every((q) => r.prompt.includes(q.question))));
		assert.ok(requests.every((r) => !r.prompt.includes(`- ${questions[7]!.question}`)), "an unanswered question is not known");
	});

	it("puts the wrong ones first, at once and at most half of the quiz", async () => {
		const { deps, quizzes, questions, first } = await history(1, 7, { answer });
		const perSubdeck: Record<string, number> = {};
		for (const q of questions.slice(1, 8)) perSubdeck[q.topic!] = (perSubdeck[q.topic!] ?? 0) + 1;
		assert.deepEqual(quizStartInfo("anat", deps).repeats, { course: 7, subdecks: perSubdeck });
		const { run, settled } = startQuiz({ courseId: "anat", scope: { kind: "course" }, length: 10 }, deps);
		assert.equal(run.questions.length, 5, "the repeats are there before anything is written");
		assert.deepEqual(run.questions.map((q) => q.repeat), questions.slice(1, 6).map((q) => ({ of: `${first}/${q.id}` })), "the longest-waiting first");
		assert.equal(run.planned, 10);
		await settled;
		const done = quizzes.read(run.id)!;
		assert.equal(done.questions.length, 10);
		assert.deepEqual(done.questions.map((q) => q.id), Array.from({ length: 10 }, (_, i) => `q${String(i + 1).padStart(2, "0")}`));
		assert.equal(done.questions.filter((q) => q.repeat).length, 5);
	});

	it("rewrites a question answered wrong a second time, and asks it as it was when the rewrite fails", async () => {
		let fail = false;
		const made = await history(0, 1, { answer: (request, call) => (fail && isRewrite(request) ? new ClaudeAskError("busy", "other") : answer(request, call)) });
		const second = startQuiz({ courseId: "anat", scope: { kind: "course" }, length: 10 }, made.deps);
		await second.settled;
		answerQuiz(second.run.id, { questionId: "q01", picked: ["B"] }, made.deps);
		made.requests.length = 0;

		const third = startQuiz({ courseId: "anat", scope: { kind: "course" }, length: 10 }, made.deps);
		assert.deepEqual(third.run.questions, [], "the rewrite comes with the writing");
		await third.settled;
		const rewritten = made.quizzes.read(third.run.id)!.questions[0]!;
		assert.deepEqual(rewritten.repeat, { of: `${made.first}/q01`, changed: true });
		assert.equal(rewritten.question, made.questions[0]!.question);
		assert.match(Object.values(rewritten.options).join(), /new r1/);
		const request = made.requests.find(isRewrite)!;
		assert.ok(request.prompt.includes(`[r1] ${made.questions[0]!.question}`) && request.system.includes("Write ALL cards in English"));

		fail = true;
		const fourth = startQuiz({ courseId: "anat", scope: { kind: "course" }, length: 10 }, made.deps);
		await fourth.settled;
		const kept = made.quizzes.read(fourth.run.id)!.questions[0]!;
		assert.deepEqual(kept.repeat, { of: `${made.first}/q01` });
		assert.deepEqual(Object.values(kept.options).sort(), Object.values(made.questions[0]!.options).sort());
	});

	it("starts a quiz of repeats alone, ready at once, and says so when everything is known", async () => {
		const cards = Array.from({ length: 4 }, (_, i) => card(`c${i}`, "Bones"));
		const made = await history(0, 4, { cards });
		const again = startQuiz({ courseId: "anat", scope: { kind: "weak" }, length: 10 }, made.deps);
		assert.equal(again.run.state, "ready");
		assert.equal(again.run.questions.length, 4);
		assert.deepEqual(again.run.batches, { total: 0, done: 0 });
		assert.equal(made.requests.length, 0, "nothing to ask Claude");
		for (const q of again.run.questions) answerQuiz(again.run.id, { questionId: q.id, picked: q.correct }, made.deps);
		assert.throws(() => startQuiz({ courseId: "anat", scope: { kind: "course" }, length: 10 }, made.deps), /Nothing left to ask here/);
		assert.deepEqual(quizStartInfo("anat", made.deps).repeats, { course: 0, subdecks: {} });
	});
});
