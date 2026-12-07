/**
 * Archiving an exam (Learnbox 2.0, 2026-12): what goes with it and what comes back (core/exam-archive.ts, server/exam-archive.ts),
 * the Today question after an exam, and archiving a PDF by hand. Everything runs on throw-away folders and in-memory stand-ins for the
 * PDFs and lessons.
 */

import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { after, describe, it } from "node:test";
import { cardArchived, cardArchivedByExam, cardRestored } from "../src/core/card-archive.ts";
import type { ChatSummary } from "../src/core/contracts/chat.ts";
import type { LectureSource } from "../src/core/contracts/library.ts";
import type { StudyCard, StudyCourse, StudyCourseSummary, StudyExam } from "../src/core/contracts/study.ts";
import { cameWithExam, examArchiveTargets, goesWithExam, overExams } from "../src/core/exam-archive.ts";
import { studyCourses } from "../src/core/study-engine.ts";
import { courseTasks } from "../src/core/today.ts";
import { archiveExam, archivedExams, archivedLectures, examArchivePreview, restoreExam, setLectureArchived, type ExamArchiveDeps } from "../src/server/exam-archive.ts";
import { StudyInputError } from "../src/server/study.ts";
import { createStudyStore } from "../src/store/study.ts";

const root = fs.mkdtempSync(path.join(os.tmpdir(), "exam-archive-"));
after(() => fs.rmSync(root, { recursive: true, force: true }));

let n = 0;
function studyStore() {
	const dir = path.join(root, `data-${++n}`);
	fs.mkdirSync(path.join(dir, "study"), { recursive: true });
	return createStudyStore({ courses: path.join(dir, "study", "courses.jsonl"), cards: path.join(dir, "study", "cards.jsonl"), reviews: path.join(dir, "study", "reviews.jsonl") });
}

const NOW = new Date("2026-12-12T10:00:00.000Z");
const exam = (id: string, date: string, over: Partial<StudyExam> = {}): StudyExam => ({ id, name: `Exam ${id}`, date, bufferDays: 3, createdAt: "2026-11-01T00:00:00.000Z", ...over });
const course = (id: string, exams: StudyExam[]): StudyCourse => ({ id, name: id === "anat" ? "Anatomy" : id, bufferDays: 5, createdAt: "2026-10-01T00:00:00.000Z", exams });
const card = (id: string, over: Partial<StudyCard> = {}): StudyCard => ({
	id,
	courseId: "anat",
	kind: "basic",
	fields: { Front: `Q ${id}`, Back: `A ${id}` },
	tags: [],
	core: false,
	origin: { kind: "manual" },
	createdAt: "2026-10-01T00:00:00.000Z",
	...over,
});

type Lesson = Pick<ChatSummary, "id" | "courseId" | "exams" | "archivedAt" | "archivedByExam">;

/** PDFs and lessons held in memory, shaped like the stores the server uses. */
function things(init: { pdfs?: Array<Partial<LectureSource> & { id: string }>; lessons?: Lesson[] } = {}) {
	const pdfs = new Map(init.pdfs?.map((p) => [p.id, { title: p.id, ...p } as LectureSource]));
	const lessons = new Map(init.lessons?.map((l) => [l.id, { ...l }]));
	const library: ExamArchiveDeps["library"] = {
		get: (id) => pdfs.get(id) ?? null,
		list: () => [...pdfs.values()],
		update: (id, patch) => {
			const old = pdfs.get(id);
			if (!old) return null;
			const next = { ...old, ...patch } as Record<string, unknown>;
			for (const k of Object.keys(patch)) if ((patch as Record<string, unknown>)[k] === undefined) delete next[k];
			pdfs.set(id, next as unknown as LectureSource);
			return next as unknown as LectureSource;
		},
	};
	const chats: ExamArchiveDeps["chats"] = {
		listChats: () => [...lessons.values()] as never[],
		setChatArchived: (id, archived, byExam) => {
			const old = lessons.get(id);
			if (!old) throw new Error(`unknown lesson ${id}`);
			const { archivedAt: _a, archivedByExam: _b, ...rest } = old;
			const next: Lesson = archived ? { ...rest, archivedAt: old.archivedAt ?? NOW.toISOString(), ...(byExam ? { archivedByExam: byExam } : old.archivedByExam ? { archivedByExam: old.archivedByExam } : {}) } : rest;
			lessons.set(id, next);
			return next as never;
		},
	};
	return { library, chats, pdfs, lessons };
}

const byId = (cards: readonly StudyCard[]) => new Map(cards.map((c) => [c.id, c]));

describe("what goes into the archive with an exam (the rules)", () => {
	const anat = course("anat", [exam("e1", "2026-12-11"), exam("e2", "2027-02-01"), exam("old", "2026-07-01", { archivedAt: "2026-07-05T00:00:00.000Z" })]);

	it("a thing goes when the exam is its last exam that is not archived", () => {
		assert.equal(goesWithExam({ courseId: "anat" }, ["e1"], anat, "e1"), true, "only this exam");
		assert.equal(goesWithExam({ courseId: "anat" }, ["e1", "old"], anat, "e1"), true, "the other one is archived already");
		assert.equal(goesWithExam({ courseId: "anat" }, ["e1", "e2"], anat, "e1"), false, "a later exam keeps it");
		assert.equal(goesWithExam({ courseId: "anat" }, ["e2"], anat, "e1"), false, "not this exam's");
		assert.equal(goesWithExam({ courseId: "anat" }, [], anat, "e1"), false, "no exam at all: it stays");
		assert.equal(goesWithExam({ courseId: "anat" }, ["e1", "gone"], anat, "e1"), true, "an id that is no exam of the course does not count");
		assert.equal(goesWithExam({ courseId: "bio" }, ["e1"], anat, "e1"), false, "another course");
		assert.equal(goesWithExam({ courseId: "anat", archivedAt: "2026-12-01T00:00:00.000Z" }, ["e1"], anat, "e1"), false, "in the archive already (by hand)");
	});

	it("a card counts its own exams and those of its PDF or lesson", () => {
		const cards = [card("own", { exams: ["e1"] }), card("pdf", { inheritedExams: ["e1"] }), card("both", { exams: ["e2"], inheritedExams: ["e1"] }), card("none")];
		const t = examArchiveTargets(anat, "e1", { cards, lessons: [], pdfs: [] });
		assert.deepEqual(t.cards.map((c) => c.id), ["own", "pdf"]);
	});

	it("lessons and PDFs go by their own exams", () => {
		const t = examArchiveTargets(anat, "e1", {
			cards: [],
			lessons: [{ id: "l1", courseId: "anat", exams: ["e1"] }, { id: "l2", courseId: "anat", exams: ["e1", "e2"] }, { id: "l3", courseId: "anat" }],
			pdfs: [{ id: "p1", courseId: "anat", exams: ["e1"] }, { id: "p2", courseId: null, exams: ["e1"] }],
		});
		assert.deepEqual([t.lessons.map((l) => l.id), t.pdfs.map((p) => p.id)], [["l1"], ["p1"]]);
	});

	it("only what went with the exam comes back with it", () => {
		assert.equal(cameWithExam({ archivedAt: "x", archivedByExam: "e1" }, "e1"), true);
		assert.equal(cameWithExam({ archivedAt: "x" }, "e1"), false, "put away by hand");
		assert.equal(cameWithExam({ archivedAt: "x", archivedByExam: "e2" }, "e1"), false, "went with another exam");
		assert.equal(cameWithExam({ archivedByExam: "e1" }, "e1"), false, "back already");
	});

	it("a card stamped by its exam loses the stamp when it is brought back", () => {
		const went = cardArchivedByExam(card("a"), "e1", NOW);
		assert.deepEqual([went.archivedAt, went.archivedByExam, went.editedAt], [NOW.toISOString(), "e1", NOW.toISOString()]);
		const back = cardRestored(went, NOW);
		assert.equal("archivedAt" in back || "archivedByExam" in back, false);
		assert.equal(cardArchived(card("b"), NOW).archivedByExam, undefined, "by hand: no exam");
	});
});

describe("Today asks after an exam", () => {
	it("lists the exams that are over and not archived, oldest first", () => {
		const c = course("anat", [exam("late", "2026-12-11"), exam("early", "2026-12-01"), exam("today", "2026-12-12"), exam("done", "2026-11-01", { archivedAt: "2026-11-02T00:00:00.000Z" })]);
		assert.deepEqual(overExams(c, "2026-12-12"), [
			{ id: "early", name: "Exam early", date: "2026-12-01" },
			{ id: "late", name: "Exam late", date: "2026-12-11" },
		]);
		assert.deepEqual(overExams(c, "2026-12-11"), [{ id: "early", name: "Exam early", date: "2026-12-01" }], "on the exam day it is not over yet");
	});

	it("the course summary carries them and the plan asks first, before the cards", () => {
		const store = studyStore();
		store.upsertCourse(course("anat", [exam("e1", "2026-12-11"), exam("e2", "2027-02-01")]));
		store.upsertCards([card("a", { exams: ["e1"] })]);
		const summary = studyCourses(NOW, { store, resolve: () => null })[0]!;
		assert.deepEqual(summary.overExams, [{ id: "e1", name: "Exam e1", date: "2026-12-11" }]);
		const { tasks } = courseTasks(summary as StudyCourseSummary, { weak: {}, chats: [], jobs: [], lectures: [] });
		assert.deepEqual(tasks[0], { kind: "examover", examId: "e1", exam: "Exam e1", date: "2026-12-11" });
		assert.equal(tasks[1]!.kind, "cards");
		const before = studyCourses(new Date("2026-12-11T10:00:00.000Z"), { store, resolve: () => null })[0]!;
		assert.equal("overExams" in before, false, "nothing to ask on the exam day");
	});
});

describe("archiving an exam (the server)", () => {
	const setup = () => {
		const study = studyStore();
		study.upsertCourse(course("anat", [exam("e1", "2026-12-11"), exam("e2", "2027-02-01")]));
		study.upsertCourse(course("bio", [exam("b1", "2026-12-11")]));
		study.upsertCards([
			card("only1", { exams: ["e1"] }),
			card("pdf1", { inheritedExams: ["e1"], origin: { kind: "pdf", jobId: "j1" } }),
			card("both", { exams: ["e1", "e2"] }),
			card("none"),
			card("byhand", { exams: ["e1"], archivedAt: "2026-12-01T00:00:00.000Z" }),
			card("bio1", { courseId: "bio", exams: ["b1"] }),
		]);
		const t = things({
			pdfs: [
				{ id: "p1", courseId: "anat", exams: ["e1"] },
				{ id: "p2", courseId: "anat", exams: ["e1", "e2"] },
				{ id: "p3", courseId: "anat" },
			],
			lessons: [
				{ id: "l1", courseId: "anat", exams: ["e1"] },
				{ id: "l2", courseId: "anat", exams: ["e2"] },
				{ id: "l3", courseId: "anat", exams: ["e1"], archivedAt: "2026-12-02T00:00:00.000Z" },
			],
		});
		const deps: ExamArchiveDeps = { study, library: t.library, chats: t.chats };
		return { study, deps, ...t };
	};

	it("says first what would go, without changing anything", () => {
		const { deps, study } = setup();
		assert.deepEqual(examArchivePreview("anat", "e1", deps), { cards: 2, lessons: 1, pdfs: 1 });
		assert.equal(study.readCourses().find((c) => c.id === "anat")!.exams!.some((e) => e.archivedAt), false);
	});

	it("puts the exam away with exactly what belongs only to it, stamped with the exam", () => {
		const { deps, study, pdfs, lessons } = setup();
		assert.deepEqual(archiveExam("anat", "e1", NOW, deps), { cards: 2, lessons: 1, pdfs: 1 });
		const anat = study.readCourses().find((c) => c.id === "anat")!;
		assert.deepEqual(anat.exams!.map((e) => [e.id, e.archivedAt ?? null]), [["e1", NOW.toISOString()], ["e2", null]]);
		const cards = byId(study.readCards());
		assert.deepEqual(
			[...cards.values()].map((c) => [c.id, c.archivedByExam ?? null, Boolean(c.archivedAt)]),
			[
				["only1", "e1", true],
				["pdf1", "e1", true],
				["both", null, false],
				["none", null, false],
				["byhand", null, true],
				["bio1", null, false],
			],
		);
		assert.deepEqual([pdfs.get("p1")!.archivedByExam, pdfs.get("p2")!.archivedAt, pdfs.get("p3")!.archivedAt], ["e1", undefined, undefined]);
		assert.deepEqual([lessons.get("l1")!.archivedByExam, lessons.get("l2")!.archivedAt, lessons.get("l3")!.archivedByExam], ["e1", undefined, undefined]);
		assert.throws(() => archiveExam("anat", "e1", NOW, deps), (e) => e instanceof StudyInputError && e.status === 400, "twice: refused");
	});

	it("the archive lists the exam with what is in it because of it, and archiving the later exam takes the rest", () => {
		const { deps, study } = setup();
		archiveExam("anat", "e1", NOW, deps);
		assert.deepEqual(archivedExams(deps).exams, [
			{ id: "e1", courseId: "anat", course: "Anatomy", name: "Exam e1", date: "2026-12-11", archivedAt: NOW.toISOString(), cards: 2, lessons: 1, pdfs: 1 },
		]);
		const later = new Date("2027-02-02T10:00:00.000Z");
		assert.deepEqual(archiveExam("anat", "e2", later, deps), { cards: 1, lessons: 1, pdfs: 1 });
		assert.equal(byId(study.readCards()).get("both")!.archivedByExam, "e2");
		assert.deepEqual(
			archivedExams(deps).exams.map((e) => e.id),
			["e2", "e1"],
			"the one put away last first",
		);
	});

	it("restoring while a live exam has the same name adds the exam day to the name; otherwise the name stays", () => {
		const { deps, study } = setup();
		archiveExam("anat", "e1", NOW, deps);
		const course = study.readCourses().find((c) => c.id === "anat")!;
		// a new exam took the name while Exam e1 was away (the archive does not hold names)
		study.upsertCourse({ ...course, exams: [...course.exams!, exam("e9", "2027-03-01", { name: "exam E1" })] });
		restoreExam("anat", "e1", NOW, deps);
		const names = study.readCourses().find((c) => c.id === "anat")!.exams!.map((e) => [e.id, e.name, Boolean(e.archivedAt)]);
		assert.deepEqual(names.find((n) => n[0] === "e1"), ["e1", "Exam e1 (Dec 11)", false]);
		assert.deepEqual(names.find((n) => n[0] === "e9"), ["e9", "exam E1", false], "the other exam keeps its name");
		const { deps: deps2, study: study2 } = setup();
		archiveExam("anat", "e1", NOW, deps2);
		restoreExam("anat", "e1", NOW, deps2);
		assert.equal(study2.readCourses().find((c) => c.id === "anat")!.exams!.find((e) => e.id === "e1")!.name, "Exam e1", "nobody has the name: unchanged");
	});

	it("an archived exam with the same name does not make the restored one change its name", () => {
		const { deps, study } = setup();
		archiveExam("anat", "e1", NOW, deps);
		const course = study.readCourses().find((c) => c.id === "anat")!;
		study.upsertCourse({ ...course, exams: [...course.exams!, exam("e8", "2026-06-01", { name: "Exam e1", archivedAt: "2026-06-02T00:00:00.000Z" })] });
		restoreExam("anat", "e1", NOW, deps);
		assert.equal(study.readCourses().find((c) => c.id === "anat")!.exams!.find((e) => e.id === "e1")!.name, "Exam e1");
	});

	it("restoring brings back exactly what went with the exam; what was put away by hand stays", () => {
		const { deps, study, pdfs, lessons } = setup();
		archiveExam("anat", "e1", NOW, deps);
		assert.deepEqual(restoreExam("anat", "e1", NOW, deps), { cards: 2, lessons: 1, pdfs: 1 });
		const anat = study.readCourses().find((c) => c.id === "anat")!;
		assert.equal(anat.exams!.some((e) => "archivedAt" in e), false);
		const cards = byId(study.readCards());
		assert.deepEqual(
			["only1", "pdf1", "byhand"].map((id) => [Boolean(cards.get(id)!.archivedAt), cards.get(id)!.archivedByExam ?? null]),
			[
				[false, null],
				[false, null],
				[true, null],
			],
		);
		assert.deepEqual([pdfs.get("p1")!.archivedAt, pdfs.get("p1")!.archivedByExam], [undefined, undefined]);
		assert.deepEqual([lessons.get("l1")!.archivedAt, lessons.get("l3")!.archivedAt], [undefined, "2026-12-02T00:00:00.000Z"]);
		assert.deepEqual(archivedExams(deps).exams, []);
		assert.throws(() => restoreExam("anat", "e1", NOW, deps), (e) => e instanceof StudyInputError && e.status === 400, "not in the archive: refused");
	});

	it("a card brought back by hand meanwhile is not counted or touched again", () => {
		const { deps, study } = setup();
		archiveExam("anat", "e1", NOW, deps);
		study.upsertCard(cardRestored(byId(study.readCards()).get("only1")!, NOW));
		assert.equal(archivedExams(deps).exams[0]!.cards, 1);
		assert.deepEqual(restoreExam("anat", "e1", NOW, deps), { cards: 1, lessons: 1, pdfs: 1 });
	});

	it("an unknown course or exam is a 404", () => {
		const { deps } = setup();
		assert.throws(() => archiveExam("nope", "e1", NOW, deps), (e) => e instanceof StudyInputError && e.status === 404);
		assert.throws(() => examArchivePreview("anat", "nope", deps), (e) => e instanceof StudyInputError && e.status === 404);
	});
});

describe("archiving a PDF by hand", () => {
	it("puts it away and brings it back; its cards are not touched", () => {
		const study = studyStore();
		study.upsertCourse(course("anat", [exam("e1", "2026-12-11")]));
		study.upsertCards([card("c1", { inheritedExams: ["e1"], origin: { kind: "pdf", jobId: "j1" } })]);
		const { library } = things({ pdfs: [{ id: "p1", courseId: "anat", exams: ["e1"] }, { id: "p2", courseId: "anat" }] });
		const saved = setLectureArchived("p1", true, NOW, { library });
		assert.equal(saved.archivedAt, NOW.toISOString());
		assert.equal(setLectureArchived("p1", true, new Date("2026-12-13T00:00:00.000Z"), { library }).archivedAt, NOW.toISOString(), "twice keeps the first stamp");
		assert.deepEqual(archivedLectures({ library }).map((p) => p.id), ["p1"]);
		assert.equal(study.readCards()[0]!.archivedAt, undefined);
		const back = setLectureArchived("p1", false, NOW, { library });
		assert.equal("archivedAt" in back, false);
		assert.throws(() => setLectureArchived("nope", true, NOW, { library }), (e) => e instanceof StudyInputError && e.status === 404);
	});

	it("bringing back a PDF that went with its exam clears the exam's stamp", () => {
		const { library } = things({ pdfs: [{ id: "p1", courseId: "anat", archivedAt: NOW.toISOString(), archivedByExam: "e1" }] });
		const back = setLectureArchived("p1", false, NOW, { library });
		assert.equal("archivedAt" in back || "archivedByExam" in back, false);
	});
});
