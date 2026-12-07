/**
 * The practice quiz (Learnbox 2.0, 2026-11, workflow slice 3) in a live linkedom page with the server's answers faked: the start
 * panel (scope + length, what it posts, where it goes) and the quiz screen (writing state, one question at a time, check →
 * verdict → next, the result with the weak subdecks, "add the wrong ones to my cards", the next-step links, reopening a
 * half-done run, a failed run).
 */
import { dom } from "./helpers/linkedom-page.ts";
import React, { act } from "react";
(globalThis as Record<string, unknown>).React = React;

import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import { createRoot, type Root } from "react-dom/client";
import { AppRouterContext } from "next/dist/shared/lib/app-router-context.shared-runtime";
import { QuizStart, Runs } from "../components/quiz/quiz-start.tsx";
import { QuizView } from "../components/quiz/quiz-view.tsx";
import { quizPoints } from "../src/core/index.ts";
import type { McqLetter, QuizProgress, QuizQuestion, QuizRun, QuizStartInfo, QuizView as QuizViewData } from "../src/core/index.ts";

const originalFetch = globalThis.fetch;
let root: Root | undefined;
let host: HTMLDivElement | undefined;

afterEach(async () => {
	globalThis.fetch = originalFetch;
	if (root) await act(async () => root!.unmount());
	host?.remove();
	root = host = undefined;
});

const $ = (testid: string) => document.querySelector(`[data-testid="${testid}"]`) as HTMLElement | null;
const $$ = (testid: string) => [...document.querySelectorAll(`[data-testid="${testid}"]`)] as HTMLElement[];
const settle = () => act(async () => { await new Promise((r) => setTimeout(r, 40)); });
const click = async (testid: string) => { await act(async () => { $(testid)!.click(); }); await settle(); };
// linkedom has no KeyboardEvent: a plain event carrying `key` is all the screen's handler reads
const press = (key: string) => act(async () => { window.dispatchEvent(Object.assign(new dom.window.Event("keydown", { bubbles: true }), { key })); });
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

async function mount(node: React.ReactNode) {
	const pushed: string[] = [];
	const router = { push: (href: string) => pushed.push(href), replace: () => {}, back: () => {}, forward: () => {}, refresh: () => {}, prefetch: () => {} };
	host = document.createElement("div");
	document.body.append(host);
	root = createRoot(host);
	await act(async () => root!.render(<AppRouterContext.Provider value={router as never}>{node}</AppRouterContext.Provider>));
	await settle();
	return pushed;
}

// ─── the start panel ─────────────────────────────────────────────────────────

const info = (over: Partial<QuizStartInfo> = {}): QuizStartInfo => ({
	course: { id: "anat", name: "Anatomy", daysLeft: 3 },
	weak: 7,
	total: 120,
	subdecks: [{ name: "Bones", total: 40 }, { name: "Muscles", total: 80 }],
	leaveOut: "",
	repeats: { course: 0, subdecks: {} },
	runs: [],
	...over,
});

function fakeStart(data: QuizStartInfo, failPost?: string) {
	const posts: unknown[] = [];
	globalThis.fetch = (async (input: unknown, init?: RequestInit) => {
		const url = String(input);
		if (url === "/api/study/quiz?course=anat") return json(data);
		if (url === "/api/study/quiz" && init?.method === "POST") {
			posts.push(JSON.parse(String(init.body)));
			return failPost ? json({ error: failPost }, 400) : json({ id: "run/1" });
		}
		return json({ error: `unexpected ${url}` }, 404);
	}) as typeof fetch;
	return posts;
}

describe("QuizStart", () => {
	it("offers the weak spots first when there are any, with the default length, and starts the run", async () => {
		const posts = fakeStart(info());
		const pushed = await mount(<QuizStart courseId="anat" />);
		assert.equal(($("quiz-scope-weak") as HTMLInputElement).checked, true);
		assert.equal(($("quiz-length-20") as HTMLInputElement).checked, true);
		assert.match($("quiz-intro")!.textContent!, /exam is in 3 days/);
		await click("quiz-start-button");
		assert.deepEqual(posts, [{ courseId: "anat", scope: { kind: "weak" }, length: 20, leaveOut: "" }]);
		assert.deepEqual(pushed, ["/quiz/run%2F1"], "the quiz screen opens at once");
	});

	it("falls back to the whole course when nothing is weak, and disables the weak option", async () => {
		const posts = fakeStart(info({ weak: 0 }));
		await mount(<QuizStart courseId="anat" />);
		assert.equal(($("quiz-scope-weak") as HTMLInputElement).disabled, true);
		assert.equal(($("quiz-scope-course") as HTMLInputElement).checked, true);
		await click("quiz-start-button");
		assert.deepEqual(posts[0], { courseId: "anat", scope: { kind: "course" }, length: 20, leaveOut: "" });
	});

	it("posts the picked subdeck and length", async () => {
		const posts = fakeStart(info());
		await mount(<QuizStart courseId="anat" />);
		await click("quiz-scope-subdeck");
		await click("quiz-length-10");
		await click("quiz-start-button");
		assert.deepEqual(posts[0], { courseId: "anat", scope: { kind: "subdeck", subdeck: "Bones" }, length: 10, leaveOut: "" });
	});

	it("offers what was left out last time, and posts what the field says now", async () => {
		const posts = fakeStart(info({ leaveOut: "nerves" }));
		await mount(<QuizStart courseId="anat" />);
		const field = $("quiz-leave-out") as HTMLInputElement;
		assert.equal(field.value, "nerves");
		assert.equal(field.getAttribute("maxlength") ?? field.getAttribute("maxLength"), "300");
		await act(async () => {
			Object.getOwnPropertyDescriptor(Object.getPrototypeOf(field), "value")!.set!.call(field, "  nerves, blood vessels ");
			field.dispatchEvent(new dom.window.Event("input", { bubbles: true }));
		});
		await click("quiz-start-button");
		assert.equal((posts[0] as { leaveOut: string }).leaveOut, "nerves, blood vessels");
	});

	it("has no subdeck option for a course without subdecks and cannot start on an empty scope", async () => {
		fakeStart(info({ weak: 0, total: 0, subdecks: [] }));
		await mount(<QuizStart courseId="anat" />);
		assert.equal(($("quiz-scope-subdeck") as HTMLInputElement).disabled, true);
		assert.equal(($("quiz-start-button") as HTMLButtonElement).disabled, true);
	});

	it("lists the earlier runs and links them", async () => {
		fakeStart(
			info({
				runs: [
					{ id: "r1", createdAt: "2026-11-08T10:00:00.000Z", scope: { kind: "weak" }, state: "ready", asked: 10, answered: 10, points: 32, maxPoints: 40, finished: true },
					{ id: "r2", createdAt: "2026-11-09T10:00:00.000Z", scope: { kind: "subdeck", subdeck: "Bones" }, state: "ready", asked: 10, answered: 4, points: 12, maxPoints: 16, finished: false },
				],
			}),
		);
		await mount(<QuizStart courseId="anat" />);
		assert.deepEqual($$("quiz-run").map((a) => a.getAttribute("href")), ["/quiz/r1", "/quiz/r2"]);
		assert.deepEqual($$("quiz-run-score").map((s) => s.textContent), ["32 of 40 points", "4 of 10 answered"]);
	});

	it("every earlier run has Archive and Delete; a run still being written has neither (title says why)", async () => {
		fakeStart(
			info({
				runs: [
					{ id: "r1", createdAt: "2026-11-08T10:00:00.000Z", scope: { kind: "weak" }, state: "ready", asked: 10, answered: 10, points: 32, maxPoints: 40, finished: true },
					{ id: "r2", createdAt: "2026-11-09T10:00:00.000Z", scope: { kind: "course" }, state: "writing", asked: 2, answered: 0, points: 0, maxPoints: 0, finished: false },
				],
			}),
		);
		await mount(<QuizStart courseId="anat" />);
		const [archive1, archive2] = $$("quiz-run-archive") as HTMLButtonElement[];
		const [delete1, delete2] = $$("quiz-run-delete") as HTMLButtonElement[];
		assert.deepEqual([archive1!.disabled, delete1!.disabled], [false, false]);
		assert.deepEqual([archive2!.disabled, delete2!.disabled], [true, true]);
		assert.equal(archive2!.getAttribute("title"), "The quiz is still being written.");
		assert.equal(delete2!.getAttribute("title"), "The quiz is still being written.");
	});

	it("Archive acts at once (PUT archived:true), the list is read again without the run, the other screens hear of it", async () => {
		const run = (id: string, over: Partial<QuizStartInfo["runs"][number]> = {}): QuizStartInfo["runs"][number] => ({ id, createdAt: "2026-11-08T10:00:00.000Z", scope: { kind: "weak" }, state: "ready", asked: 10, answered: 10, points: 32, maxPoints: 40, finished: true, ...over });
		let runs = [run("r1"), run("r2", { scope: { kind: "course" } })];
		const puts: Array<{ url: string; body: unknown }> = [];
		let heard = 0;
		const hear = () => void heard++;
		window.addEventListener("lh:study-changed", hear);
		globalThis.fetch = (async (input: unknown, init?: RequestInit) => {
			const url = String(input);
			if (url === "/api/study/quiz?course=anat") return json(info({ runs }));
			if (init?.method === "PUT") {
				puts.push({ url, body: JSON.parse(String(init.body)) });
				runs = runs.filter((r) => !url.includes(`/${r.id}/`));
				return json({ archived: true });
			}
			return json({ error: `unexpected ${url}` }, 404);
		}) as typeof fetch;
		await mount(<QuizStart courseId="anat" />);
		await act(async () => {
			$$("quiz-run-archive")[0]!.click();
		});
		await settle();
		window.removeEventListener("lh:study-changed", hear);
		assert.deepEqual(puts, [{ url: "/api/study/quiz/r1/archive", body: { archived: true } }]);
		assert.deepEqual($$("quiz-run").map((a) => a.getAttribute("href")), ["/quiz/r2"]);
		assert.equal(heard, 1);
	});

	it("Delete asks first with the short question; Cancel changes nothing, Delete sends PUT deleted:true", async () => {
		const puts: Array<{ url: string; body: unknown }> = [];
		let runs: QuizStartInfo["runs"] = [{ id: "r1", createdAt: "2026-11-08T10:00:00.000Z", scope: { kind: "weak" }, state: "ready", asked: 10, answered: 10, points: 32, maxPoints: 40, finished: true }];
		globalThis.fetch = (async (input: unknown, init?: RequestInit) => {
			const url = String(input);
			if (url === "/api/study/quiz?course=anat") return json(info({ runs }));
			if (init?.method === "PUT") {
				puts.push({ url, body: JSON.parse(String(init.body)) });
				runs = [];
				return json({ deleted: true });
			}
			return json({ error: `unexpected ${url}` }, 404);
		}) as typeof fetch;
		await mount(<QuizStart courseId="anat" />);
		await click("quiz-run-delete");
		assert.equal($("quiz-delete-text")!.textContent, "Delete this practice quiz? It moves to Deleted in the Archive; you can restore it or delete it for good there.");
		await click("quiz-delete-confirm-cancel");
		assert.equal($("quiz-delete-confirm-dialog"), null);
		assert.deepEqual(puts, []);
		await click("quiz-run-delete");
		await click("quiz-delete-confirm-confirm");
		assert.deepEqual(puts, [{ url: "/api/study/quiz/r1/deleted", body: { deleted: true } }]);
		assert.equal($("quiz-run"), null);
	});

	it("the course page's list (title Practice quizzes) has the same buttons, and shows the server's refusal", async () => {
		globalThis.fetch = (async () => json({ error: "The quiz is still being written." }, 409)) as typeof fetch;
		await mount(<Runs title="Practice quizzes" runs={[{ id: "r1", createdAt: "2026-11-08T10:00:00.000Z", scope: { kind: "weak" }, state: "ready", asked: 10, answered: 10, points: 32, maxPoints: 40, finished: true }]} />);
		assert.equal($("quiz-runs")!.getAttribute("aria-label"), "Practice quizzes");
		await click("quiz-run-archive");
		assert.equal($("quiz-runs-error")!.textContent, "The quiz is still being written.");
	});

	it("shows the server's message when the run cannot be started, and stays on the panel", async () => {
		fakeStart(info(), "Claude is busy");
		const pushed = await mount(<QuizStart courseId="anat" />);
		await click("quiz-start-button");
		assert.match($("quiz-start-error")!.textContent!, /Claude is busy/);
		assert.deepEqual(pushed, []);
	});

	it("names the wrong questions waiting in the chosen scope, and can start with nothing but them", async () => {
		fakeStart(info({ weak: 0, total: 0, subdecks: [{ name: "Bones", total: 40 }], repeats: { course: 3, subdecks: { Bones: 1 } } }));
		await mount(<QuizStart courseId="anat" />);
		assert.equal(($("quiz-scope-weak") as HTMLInputElement).disabled, false);
		assert.match($("quiz-waiting")!.textContent!, /^3 wrong questions are waiting; up to half of a quiz repeats them\.$/);
		assert.equal(($("quiz-start-button") as HTMLButtonElement).disabled, false);
		await click("quiz-scope-subdeck");
		assert.match($("quiz-waiting")!.textContent!, /^1 wrong question is waiting/);
	});

	it("says nothing about waiting questions when there are none", async () => {
		fakeStart(info());
		await mount(<QuizStart courseId="anat" />);
		assert.equal($("quiz-waiting"), null);
	});

	it("asks for a course when none is given", async () => {
		fakeStart(info());
		await mount(<QuizStart courseId="" />);
		assert.match($("quiz-start-error")!.textContent!, /Choose a course first/);
	});
});

// ─── the quiz screen ─────────────────────────────────────────────────────────

const q = (n: number, over: Partial<QuizQuestion> = {}): QuizQuestion => ({
	id: `q0${n}`,
	question: `Question ${n}?`,
	options: { A: `a${n}`, B: `b${n}`, C: `c${n}`, D: `d${n}` },
	correct: ["A", "C"],
	explanation: `A: yes\nB: no`,
	topic: n % 2 ? "Bones" : "Muscles",
	cardIds: [`c${n}`],
	...over,
});

const progressOf = (questions: QuizQuestion[], planned = questions.length): QuizProgress => {
	const answered = questions.filter((x) => x.answer).length;
	const right = questions.filter((x) => x.answer?.right).length;
	const points = questions.reduce((sum, x) => sum + quizPoints(x), 0);
	return { asked: questions.length, answered, right, wrong: answered - right, points, maxPoints: answered * 4, finished: questions.length > 0 && answered === questions.length && questions.length >= planned };
};

const view = (questions: QuizQuestion[], over: Partial<QuizRun> = {}): QuizViewData => {
	const run: QuizRun = { v: 1, id: "r1", courseId: "anat", scope: { kind: "weak" }, length: 10, planned: questions.length, state: "ready", batches: { total: 1, done: 1 }, questions, createdAt: "2026-11-10T08:00:00.000Z", ...over };
	return { run, courseName: "Anatomy", daysLeft: 2, live: run.state === "writing", progress: progressOf(questions, run.planned) };
};

/** A server holding one run: answering checks against `correct`, adopting marks the wrong ones. */
function fakeRun(initial: QuizViewData) {
	let data = initial;
	const calls: Array<{ url: string; body: Record<string, unknown> }> = [];
	globalThis.fetch = (async (input: unknown, init?: RequestInit) => {
		const url = String(input);
		const body = init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : {};
		if (url === "/api/study/quiz/r1" && !init?.method) return json(data);
		calls.push({ url, body });
		if (url === "/api/study/quiz/r1/answer") {
			const picked = body.picked as McqLetter[];
			const questions = data.run.questions.map((x) => (x.id === body.questionId ? { ...x, answer: { picked, right: picked.length === x.correct.length && picked.every((l) => x.correct.includes(l)), at: "2026-11-10T09:00:00.000Z" } } : x));
			data = view(questions, { ...data.run, questions });
			return json(data);
		}
		if (url === "/api/study/quiz/r1/adopt") {
			const ids = (body.questionIds as string[] | undefined) ?? data.run.questions.filter((x) => x.answer && !x.answer.right).map((x) => x.id);
			const questions = data.run.questions.map((x) => (ids.includes(x.id) ? { ...x, adopted: { cardId: `quiz_r1_${x.id}`, at: "2026-11-10T09:30:00.000Z" } } : x));
			data = view(questions, { ...data.run, questions });
			return json({ view: data, adopted: ids.length });
		}
		return json({ error: `unexpected ${url}` }, 404);
	}) as typeof fetch;
	return { calls, get data() { return data; } };
}

const tick = async (...letters: McqLetter[]) => { for (const l of letters) await click(`quiz-option-${l}`); };

describe("QuizView", () => {
	it("marks a question that is asked again", async () => {
		fakeRun(view([q(1, { repeat: { of: "r0/q01" } }), q(2)]));
		await mount(<QuizView runId="r1" />);
		assert.equal($("quiz-repeat")?.textContent, "Repeat");
		await click("quiz-option-A");
		await click("quiz-check");
		await click("quiz-next");
		assert.equal($("quiz-repeat"), null, "the second question is new");
	});

	it("shows the first unanswered question with its position and the four statements", async () => {
		fakeRun(view([q(1), q(2)]));
		await mount(<QuizView runId="r1" />);
		assert.match($("quiz-scope-label")!.textContent!, /Anatomy · Weak spots · exam in 2 days/);
		assert.equal($("quiz-position")!.textContent, "Question 1 of 2");
		assert.equal($("quiz-score-so-far")!.textContent, "0 points", "nothing answered yet");
		assert.equal($("quiz-question-text")!.textContent, "Question 1?");
		assert.deepEqual(["A", "B", "C", "D"].map((l) => $(`quiz-option-${l}`)!.textContent), ["Aa1", "Bb1", "Cc1", "Dd1"]);
		assert.equal(($("quiz-check") as HTMLButtonElement).disabled, true, "nothing ticked yet");
	});

	it("checks a right answer: green verdict, explanation, then the next question", async () => {
		const server = fakeRun(view([q(1), q(2)]));
		await mount(<QuizView runId="r1" />);
		await tick("A", "C");
		await click("quiz-check");
		assert.deepEqual(server.calls, [{ url: "/api/study/quiz/r1/answer", body: { questionId: "q01", picked: ["A", "C"] } }]);
		assert.equal($("quiz-verdict")!.textContent, "Correct · 4 of 4 points");
		assert.match($("quiz-feedback")!.textContent!, /B: no/);
		assert.equal($("quiz-option-A")!.getAttribute("data-state"), "right");
		assert.equal($("quiz-score-so-far")!.textContent, "4 of 4 points");
		assert.equal($("quiz-next")!.textContent, "Next question");
		await click("quiz-next");
		assert.equal($("quiz-position")!.textContent, "Question 2 of 2");
		assert.equal($("quiz-option-A")!.getAttribute("aria-checked"), "false", "the picks start over");
	});

	it("marks a wrong answer: what was ticked wrongly, what was missed", async () => {
		fakeRun(view([q(1), q(2)]));
		await mount(<QuizView runId="r1" />);
		await tick("A", "B");
		await click("quiz-check");
		assert.equal($("quiz-verdict")!.textContent, "2 of 4 points — the correct answer is A, C");
		assert.equal($("quiz-score-so-far")!.textContent, "2 of 4 points");
		assert.equal($("quiz-option-A")!.getAttribute("data-state"), "right");
		assert.equal($("quiz-option-B")!.getAttribute("data-state"), "wrong");
		assert.equal($("quiz-option-C")!.getAttribute("data-state"), "missed");
		assert.equal($("quiz-option-D")!.getAttribute("data-state"), "open");
	});

	it("takes the keys: A–D tick, Enter checks and goes on", async () => {
		const server = fakeRun(view([q(1), q(2)]));
		await mount(<QuizView runId="r1" />);
		await press("a");
		await press("c");
		await press("Enter");
		await settle();
		assert.equal(server.calls.length, 1);
		assert.ok($("quiz-feedback"));
		await press("Enter");
		assert.equal($("quiz-position")!.textContent, "Question 2 of 2");
	});

	it("ends on the result: the score, the weak subdecks, the questions and the next steps", async () => {
		fakeRun(view([q(1), q(2)]));
		await mount(<QuizView runId="r1" />);
		await tick("A", "C");
		await click("quiz-check");
		await click("quiz-next");
		await tick("B");
		await click("quiz-check");
		assert.equal($("quiz-next")!.textContent, "See the result", "the last question");
		await click("quiz-next");
		assert.equal($("quiz-score")!.textContent, "5 of 8 points");
		assert.match($("quiz-result")!.textContent!, /63%/);
		assert.deepEqual($$("quiz-review-points").map((p) => p.textContent), ["4 of 4", "1 of 4"]);
		assert.deepEqual($$("quiz-weak-topic").map((t) => t.textContent), ["Muscles1 wrong"]);
		assert.equal($$("quiz-review-item").length, 2);
		assert.equal($("quiz-again")!.getAttribute("href"), "/quiz/new?course=anat");
		assert.equal($("quiz-study")!.getAttribute("href"), "/study?course=anat");
		assert.equal($("quiz-course")!.getAttribute("href"), "/course/anat");
		assert.match($("quiz-course")!.textContent!, /Back to Anatomy/);
	});

	it("adds one wrong question to the cards, then the rest", async () => {
		const server = fakeRun(view([q(1, { answer: { picked: ["B"], right: false, at: "t" } }), q(2, { answer: { picked: ["D"], right: false, at: "t" } }), q(3, { answer: { picked: ["A", "C"], right: true, at: "t" } })]));
		await mount(<QuizView runId="r1" />);
		assert.match($("quiz-adopt-all")!.textContent!, /Add the 2 wrong to my cards/);
		assert.equal($$("quiz-adopt-one").length, 2, "a right question has no button");
		await click("quiz-adopt-one");
		assert.deepEqual(server.calls.at(-1), { url: "/api/study/quiz/r1/adopt", body: { questionIds: ["q01"] } });
		assert.equal($$("quiz-adopted").length, 1);
		assert.match($("quiz-adopt-all")!.textContent!, /Add the 1 wrong to my cards/);
		await click("quiz-adopt-all");
		assert.deepEqual(server.calls.at(-1), { url: "/api/study/quiz/r1/adopt", body: {} });
		assert.equal($("quiz-adopt-all"), null, "nothing left to add");
		assert.equal($$("quiz-adopted").length, 2);
	});

	it("reopens a half-done run at the first unanswered question", async () => {
		fakeRun(view([q(1, { answer: { picked: ["A", "C"], right: true, at: "t" } }), q(2), q(3)]));
		await mount(<QuizView runId="r1" />);
		assert.equal($("quiz-position")!.textContent, "Question 2 of 3");
		assert.equal($("quiz-score-so-far")!.textContent, "4 of 4 points");
	});

	it("shows the writing state while no question is in yet, and starts with the first batch", async () => {
		fakeRun(view([], { state: "writing", planned: 10, batches: { total: 3, done: 1 } }));
		await mount(<QuizView runId="r1" />);
		assert.match($("quiz-writing")!.textContent!, /Writing the questions… 1 of 3 parts done/);
		await act(async () => root!.unmount());
		host!.remove();
		fakeRun(view([q(1)], { state: "writing", planned: 10, batches: { total: 3, done: 1 } }));
		await mount(<QuizView runId="r1" />);
		assert.equal($("quiz-position")!.textContent, "Question 1 of 10", "the plan's length while more is coming");
		assert.equal($("quiz-writing"), null);
	});

	it("waits for the next questions when the learner is ahead of the writer", async () => {
		fakeRun(view([q(1, { answer: { picked: ["A", "C"], right: true, at: "t" } })], { state: "writing", planned: 10, batches: { total: 3, done: 1 } }));
		await mount(<QuizView runId="r1" />);
		assert.match($("quiz-writing-more")!.textContent!, /Writing the next questions… 4 of 4 points so far/);
		assert.equal($("quiz-result"), null, "not finished: more is coming");
	});

	it("tells a failed run and offers a new one", async () => {
		fakeRun(view([], { state: "failed", error: "Claude is not signed in" }));
		await mount(<QuizView runId="r1" />);
		assert.match($("quiz-failed")!.textContent!, /Claude is not signed in/);
		assert.equal($("quiz-again")!.getAttribute("href"), "/quiz/new?course=anat");
	});

	it("shows the server's message for a run that cannot be read", async () => {
		globalThis.fetch = (async () => json({ error: "No such quiz run." }, 404)) as typeof fetch;
		await mount(<QuizView runId="gone" />);
		assert.match($("quiz-error")!.textContent!, /No such quiz run/);
	});

	it("keeps the question on screen and says why when saving the answer fails", async () => {
		const server = fakeRun(view([q(1)]));
		const real = globalThis.fetch;
		globalThis.fetch = (async (input: unknown, init?: RequestInit) => (String(input).endsWith("/answer") ? json({ error: "disk full" }, 500) : real(input as string, init))) as typeof fetch;
		await mount(<QuizView runId="r1" />);
		await tick("A");
		await click("quiz-check");
		assert.match($("quiz-error")!.textContent!, /disk full/);
		assert.equal($("quiz-feedback"), null);
		assert.equal(server.calls.length, 0);
	});
});
