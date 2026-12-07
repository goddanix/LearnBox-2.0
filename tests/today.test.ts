/** The Today plan (2026-11), pure: which tasks a course shows, which lessons are open, the order of the courses, the lesson list of a course page. */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { ChatSummary, CreateJobSummary, LectureSource, StudyCourseSummary, StudyLinkCard } from "../src/core/contracts.ts";
import { planProgressLh, type PlanTree } from "../src/core/contracts.ts";
import {
	TODAY_DRAFTS_MAX,
	TODAY_LESSONS_MAX,
	TODAY_MAKECARDS_MAX,
	WEAK_LESSON_MIN,
	buildTodayPlan,
	courseLessons,
	courseTasks,
	lessonIsOpen,
	todayCourse,
} from "../src/core/today.ts";

const course = (id: string, over: Partial<StudyCourseSummary> = {}): StudyCourseSummary => ({
	id,
	name: id.toUpperCase(),
	daysLeft: null,
	total: 100,
	counts: { new: 10, learning: 2, review: 5 },
	newQuota: 10,
	unseen: 40,
	color: "aqua",
	...over,
});

const chat = (id: string, over: Partial<ChatSummary> = {}): ChatSummary => ({
	id,
	title: `Lesson ${id}`,
	createdAt: "2026-11-01T10:00:00.000Z",
	updatedAt: "2026-11-01T10:00:00.000Z",
	kind: "teach",
	messageCount: 4,
	phase: "teach",
	pendingQuestion: false,
	pendingProblem: false,
	...over,
});

const job = (id: string, over: Partial<CreateJobSummary> = {}): CreateJobSummary => ({
	id,
	kind: "cards",
	name: `PDF ${id}`,
	state: "done",
	running: false,
	createdAt: "2026-11-01T10:00:00.000Z",
	nPages: 10,
	total: 10,
	counts: { pending: 0, running: 0, done: 10, error: 0 },
	drafts: 12,
	adopted: 2,
	courseId: "anat",
	...over,
});

const weak = (n: number, from = 0): StudyLinkCard[] => Array.from({ length: n }, (_, i) => ({ id: `w${from + i}`, front: "f", back: "b", lapses: 5 - (i % 5) }));

const lecture = (id: string, over: Partial<LectureSource> = {}): LectureSource => ({
	v: 1,
	id,
	title: `Slides ${id}`,
	fileName: `${id}.pdf`,
	bytes: 10,
	sha256: id,
	pages: 30,
	addedAt: "2026-11-01T10:00:00.000Z",
	status: "stored",
	courseId: "anat",
	...over,
});

const NO_INPUT = { weak: {}, chats: [], jobs: [], lectures: [] };

describe("lessonIsOpen", () => {
	it("is open while a question waits, whatever the plan says", () => {
		assert.equal(lessonIsOpen(chat("a", { pendingQuestion: true, plan: { reached: 3, total: 3 } })), true);
	});
	it("is open while it has no plan yet, or steps left", () => {
		assert.equal(lessonIsOpen(chat("a")), true);
		assert.equal(lessonIsOpen(chat("a", { plan: { reached: 1, total: 3 } })), true);
	});
	it("is closed when the plan is through and nothing waits", () => {
		assert.equal(lessonIsOpen(chat("a", { plan: { reached: 3, total: 3 } })), false);
	});
	it("is closed once the learner ticked it off, even with a question waiting", () => {
		assert.equal(lessonIsOpen(chat("a", { doneAt: "2026-11-02T00:00:00.000Z", pendingQuestion: true })), false);
	});
	it("is never open for a practice session", () => {
		assert.equal(lessonIsOpen(chat("a", { kind: "practice" })), false);
	});
});

describe("courseTasks", () => {
	it("always starts with the cards: due = learning + review, fresh = new", () => {
		const { tasks, more } = courseTasks(course("anat"), NO_INPUT);
		assert.deepEqual(tasks, [{ kind: "cards", due: 7, fresh: 10 }]);
		assert.equal(more, 0);
	});

	it("lists the open lessons of this course only, newest first, with their plan progress", () => {
		const chats = [
			chat("l1", { courseId: "anat", plan: { reached: 1, total: 4 } }),
			chat("other", { courseId: "bio" }),
			chat("done", { courseId: "anat", doneAt: "2026-11-02T00:00:00.000Z" }),
			chat("through", { courseId: "anat", plan: { reached: 2, total: 2 } }),
			chat("l2", { courseId: "anat", pendingQuestion: true }),
			chat("free"),
		];
		const { tasks } = courseTasks(course("anat"), { ...NO_INPUT, chats });
		assert.deepEqual(
			tasks.slice(1),
			[
				{ kind: "lesson", chatId: "l1", title: "Lesson l1", plan: { reached: 1, total: 4 }, waiting: false },
				{ kind: "lesson", chatId: "l2", title: "Lesson l2", waiting: true },
			],
		);
	});

	it("caps the open lessons and counts the rest in `more`", () => {
		const chats = Array.from({ length: TODAY_LESSONS_MAX + 2 }, (_, i) => chat(`l${i}`, { courseId: "anat" }));
		const { tasks, more } = courseTasks(course("anat"), { ...NO_INPUT, chats });
		assert.equal(tasks.filter((t) => t.kind === "lesson").length, TODAY_LESSONS_MAX);
		assert.equal(more, 2);
	});

	it("suggests a weak-spot lesson from WEAK_LESSON_MIN uncovered weak cards, not below", () => {
		assert.equal(courseTasks(course("anat"), { ...NO_INPUT, weak: { anat: weak(WEAK_LESSON_MIN - 1) } }).tasks.length, 1);
		const { tasks } = courseTasks(course("anat"), { ...NO_INPUT, weak: { anat: weak(WEAK_LESSON_MIN) } });
		assert.deepEqual(tasks[1], { kind: "weak", count: WEAK_LESSON_MIN, cardIds: ["w0", "w1", "w2"] });
	});

	it("does not count weak cards a lesson already started from (open, through or ticked off alike)", () => {
		const chats = [chat("l1", { courseId: "anat", cardIds: ["w0", "w1"], doneAt: "2026-11-02T00:00:00.000Z" })];
		const only = courseTasks(course("anat"), { ...NO_INPUT, chats, weak: { anat: weak(4) } });
		assert.equal(only.tasks.some((t) => t.kind === "weak"), false); // 2 left: below the minimum
		const more = courseTasks(course("anat"), { ...NO_INPUT, chats, weak: { anat: weak(5) } });
		const task = more.tasks.find((t) => t.kind === "weak");
		assert.deepEqual(task, { kind: "weak", count: 3, cardIds: ["w2", "w3", "w4"] });
	});

	it("starts a weak lesson from at most 12 cards", () => {
		const t = courseTasks(course("anat"), { ...NO_INPUT, weak: { anat: weak(20) } }).tasks.find((x) => x.kind === "weak");
		assert.equal(t?.kind === "weak" && t.count, 20);
		assert.equal(t?.kind === "weak" && t.cardIds.length, 12);
	});

	it("lists jobs with drafts waiting, not the running, adopted or other courses' ones", () => {
		const jobs = [
			job("j1"),
			job("running", { running: true }),
			job("all-adopted", { drafts: 5, adopted: 5 }),
			job("elsewhere", { courseId: "bio" }),
			job("j2", { drafts: 3, adopted: 0 }),
		];
		const { tasks } = courseTasks(course("anat"), { ...NO_INPUT, jobs });
		assert.deepEqual(tasks.slice(1), [
			{ kind: "drafts", jobId: "j1", name: "PDF j1", count: 10 },
			{ kind: "drafts", jobId: "j2", name: "PDF j2", count: 3 },
		]);
	});

	it("caps the drafts and counts the rest in `more`", () => {
		const jobs = Array.from({ length: TODAY_DRAFTS_MAX + 1 }, (_, i) => job(`j${i}`));
		const { tasks, more } = courseTasks(course("anat"), { ...NO_INPUT, jobs });
		assert.equal(tasks.filter((t) => t.kind === "drafts").length, TODAY_DRAFTS_MAX);
		assert.equal(more, 1);
	});
});

describe("exam practice", () => {
	/** A course whose nearest exam is `daysLeft` days away, with `bufferDays` buffer days. */
	const inBuffer = (over: { daysLeft?: number; bufferDays?: number; total?: number } = {}) => {
		const daysLeft = over.daysLeft ?? 4;
		return course("anat", {
			nextExam: { id: "e1", name: "Anatomy exam", date: "2026-11-12", daysLeft, bufferDays: over.bufferDays ?? 5 },
			daysLeft,
			...(over.total !== undefined ? { total: over.total } : {}),
		});
	};

	it("offers a practice quiz right after the cards once the exam is within the buffer days", () => {
		const { tasks } = courseTasks(inBuffer(), NO_INPUT);
		assert.deepEqual(tasks, [{ kind: "cards", due: 7, fresh: 10 }, { kind: "exam", daysLeft: 4, exam: "Anatomy exam" }]);
	});

	it("also offers it on the day of the exam and on the first buffer day, not a day earlier", () => {
		assert.equal(courseTasks(inBuffer({ daysLeft: 0 }), NO_INPUT).tasks.at(-1)?.kind, "exam");
		assert.equal(courseTasks(inBuffer({ daysLeft: 5 }), NO_INPUT).tasks.at(-1)?.kind, "exam");
		assert.ok(!courseTasks(inBuffer({ daysLeft: 6 }), NO_INPUT).tasks.some((t) => t.kind === "exam"));
	});

	it("does not offer it without an exam ahead, before the buffer days, or for an empty course", () => {
		assert.ok(!courseTasks(course("anat"), NO_INPUT).tasks.some((t) => t.kind === "exam"));
		assert.ok(!courseTasks(inBuffer({ bufferDays: 0, daysLeft: 1 }), NO_INPUT).tasks.some((t) => t.kind === "exam"));
		assert.ok(!courseTasks(inBuffer({ total: 0 }), NO_INPUT).tasks.some((t) => t.kind === "exam"));
	});

	it("stands before the lessons", () => {
		const { tasks } = courseTasks(inBuffer(), { ...NO_INPUT, chats: [chat("c1", { courseId: "anat" })] });
		assert.deepEqual(tasks.map((t) => t.kind), ["cards", "exam", "lesson"]);
	});
});

describe("PDFs without cards", () => {
	it("suggests making cards from a PDF of the course that no cards job was made from, with its subdeck", () => {
		const lectures = [lecture("l1", { subdeck: "Bones" }), lecture("l2"), lecture("done"), lecture("elsewhere", { courseId: "bio" }), lecture("none", { courseId: null }), lecture("undecided", { courseId: undefined })];
		const { tasks } = courseTasks(course("anat"), { ...NO_INPUT, lectures, jobs: [job("j", { lectureId: "done", drafts: 0, adopted: 0 })] });
		assert.deepEqual(tasks.slice(1), [
			{ kind: "makecards", lectureId: "l1", title: "Slides l1", pages: 30, subdeck: "Bones" },
			{ kind: "makecards", lectureId: "l2", title: "Slides l2", pages: 30 },
		]);
	});

	it("counts a PDF as made once any cards job exists for it, even a failed one; a test job or a lesson job does not count", () => {
		const lectures = [lecture("failed"), lecture("mcq"), lecture("fresh")];
		const jobs = [job("a", { lectureId: "failed", state: "interrupted", drafts: 0, adopted: 0 }), job("b", { kind: "mcq", lectureId: "mcq", drafts: 0, adopted: 0 }), job("c", { kind: "lesson", drafts: 0, adopted: 0 })];
		const ids = courseTasks(course("anat"), { ...NO_INPUT, lectures, jobs }).tasks.filter((t) => t.kind === "makecards").map((t) => (t as { lectureId: string }).lectureId);
		assert.deepEqual(ids, ["mcq", "fresh"]);
	});

	it("stands before the drafts, caps at TODAY_MAKECARDS_MAX and counts the rest in `more`", () => {
		const lectures = Array.from({ length: TODAY_MAKECARDS_MAX + 2 }, (_, i) => lecture(`l${i}`));
		const { tasks, more } = courseTasks(course("anat"), { ...NO_INPUT, lectures, jobs: [job("j1")] });
		assert.deepEqual(tasks.map((t) => t.kind), ["cards", ...Array(TODAY_MAKECARDS_MAX).fill("makecards"), "drafts"]);
		assert.equal(more, 2);
	});
});

describe("todayCourse", () => {
	it("counts learned as total minus unseen and carries colour and exam", () => {
		const nextExam = { id: "e1", name: "Anatomy exam", date: "2026-11-12", daysLeft: 2, bufferDays: 3 };
		const t = todayCourse(course("anat", { total: 612, unseen: 100, nextExam, daysLeft: 2, color: "violet" }), NO_INPUT);
		assert.equal(t.learned, 512);
		assert.equal(t.total, 612);
		assert.equal(t.color, "violet");
		assert.deepEqual(t.nextExam, nextExam);
		assert.equal(t.daysLeft, 2);
	});
	it("counts every card as learned when the summary carries no unseen count", () => {
		assert.equal(todayCourse(course("anat", { unseen: undefined, total: 50 }), NO_INPUT).learned, 50);
	});
	it("falls back to a palette colour for an unknown stored one", () => {
		assert.equal(todayCourse(course("anat", { color: "pink" }), NO_INPUT).color, "orange");
	});
	it("never shows a negative learned count", () => {
		assert.equal(todayCourse(course("anat", { total: 5, unseen: 9 }), NO_INPUT).learned, 0);
	});
});

describe("buildTodayPlan", () => {
	it("puts the nearest exam first and the courses without one last, in their own order", () => {
		const plan = buildTodayPlan({
			...NO_INPUT,
			courses: [course("none-a"), course("far", { daysLeft: 40 }), course("none-b"), course("near", { daysLeft: 2 }), course("today", { daysLeft: 0 })],
		});
		assert.deepEqual(plan.courses.map((c) => c.id), ["today", "near", "far", "none-a", "none-b"]);
	});
	it("is empty without courses", () => {
		assert.deepEqual(buildTodayPlan({ ...NO_INPUT, courses: [] }), { courses: [] });
	});
});

describe("courseLessons", () => {
	it("lists every teaching session of the course — open, through and ticked off — and nothing else", () => {
		const chats = [
			chat("a", { courseId: "anat", plan: { reached: 1, total: 3 } }),
			chat("b", { courseId: "anat", plan: { reached: 3, total: 3 } }),
			chat("c", { courseId: "anat", doneAt: "2026-11-02T00:00:00.000Z" }),
			chat("p", { courseId: "anat", kind: "practice" }),
			chat("o", { courseId: "bio" }),
		];
		const lessons = courseLessons("anat", chats);
		assert.deepEqual(lessons.map((l) => [l.id, l.open, l.done]), [["a", true, false], ["b", false, false], ["c", false, true]]);
		assert.deepEqual(lessons[0]!.plan, { reached: 1, total: 3 });
	});
});

describe("planProgressLh", () => {
	const tree: PlanTree = {
		nodes: [{ id: "a", title: "A" }, { id: "b", title: "B" }, { id: "c", title: "C" }],
		edges: [],
		version: 1,
	} as PlanTree;
	const ask = (nodeId: string, name = "quiz") => ({ role: "assistant", content: [{ type: "toolCall", id: nodeId, name, arguments: { nodeId } }] });

	it("is 0 of N before the teacher asked anything", () => {
		assert.deepEqual(planProgressLh(tree, []), { reached: 0, total: 3 });
	});
	it("counts the current step and the ones left behind", () => {
		assert.deepEqual(planProgressLh(tree, [ask("a")] as never), { reached: 1, total: 3 });
		assert.deepEqual(planProgressLh(tree, [ask("a"), ask("b", "explain"), ask("a")] as never), { reached: 2, total: 3 });
	});
	it("ignores steps that are not in the tree", () => {
		assert.deepEqual(planProgressLh(tree, [ask("zzz")] as never), { reached: 0, total: 3 });
	});
});
