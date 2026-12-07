/**
 * Exams on the server (Learnbox 2.0, 2026-12): the exams a card inherits from its PDF or lesson (src/server/exam-inheritance.ts),
 * adding, changing and deleting an exam (src/server/exams.ts) and the one-time change of course dates into exams
 * (src/server/exam-migration.ts). Everything runs on throw-away folders and in-memory stand-ins for the PDFs, lessons and jobs.
 */

import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { after, describe, it } from "node:test";
import type { LectureSource } from "../src/core/contracts/library.ts";
import type { StudyCard, StudyCourse, StudyExam } from "../src/core/contracts/study.ts";
import type { StudyStore } from "../src/core/ports.ts";
import { inheritingStudyStore, resyncInheritedExams } from "../src/server/exam-inheritance.ts";
import { EXAM_CUTOFF, migrateCourseDates, type ExamMigrationDeps } from "../src/server/exam-migration.ts";
import { addExam, deleteExam, updateExam, type ExamDeps } from "../src/server/exams.ts";
import { StudyInputError } from "../src/server/study.ts";
import { createStudyStore } from "../src/store/study.ts";

const root = fs.mkdtempSync(path.join(os.tmpdir(), "exam-server-"));
after(() => fs.rmSync(root, { recursive: true, force: true }));

let n = 0;
/** A fresh data folder with an empty study store in it. */
function dataDir() {
	const dir = path.join(root, `data-${++n}`);
	fs.mkdirSync(path.join(dir, "study"), { recursive: true });
	const files = { courses: path.join(dir, "study", "courses.jsonl"), cards: path.join(dir, "study", "cards.jsonl"), reviews: path.join(dir, "study", "reviews.jsonl") };
	return { dir, files, study: createStudyStore(files) };
}

const NOW = new Date("2026-12-07T10:00:00.000Z");

const exam = (id: string, date: string, over: Partial<StudyExam> = {}): StudyExam => ({ id, name: `Exam ${id}`, date, bufferDays: 3, createdAt: NOW.toISOString(), ...over });
const course = (id: string, over: Partial<StudyCourse> = {}): StudyCourse => ({ id, name: id, bufferDays: 5, createdAt: "2026-10-01T00:00:00.000Z", ...over });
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
const fromJob = (id: string, jobId: string, over: Partial<StudyCard> = {}) => card(id, { origin: { kind: "pdf", jobId }, ...over });

/** PDFs, lessons and Create jobs held in memory, shaped like the stores the server uses. */
function sources(init: { pdfs?: Array<Partial<LectureSource> & { id: string }>; lessons?: Array<{ id: string; courseId?: string; kind?: "teach" | "practice"; exams?: string[] }>; jobs?: Array<Record<string, unknown> & { id: string }> } = {}) {
	const pdfs = new Map(init.pdfs?.map((p) => [p.id, { ...p } as LectureSource]));
	const lessons = new Map(init.lessons?.map((l) => [l.id, { kind: "teach" as const, ...l }]));
	const jobs = new Map(init.jobs?.map((j) => [j.id, j]));
	return {
		library: {
			get: (id: string) => pdfs.get(id) ?? null,
			list: () => [...pdfs.values()],
			update: (id: string, patch: Partial<LectureSource>) => {
				const old = pdfs.get(id);
				if (!old) return null;
				const next = { ...old, ...patch } as Record<string, unknown>;
				for (const k of Object.keys(patch)) if ((patch as Record<string, unknown>)[k] === undefined) delete next[k];
				pdfs.set(id, next as unknown as LectureSource);
				return next as unknown as LectureSource;
			},
		},
		chats: {
			getChat: (id: string) => (lessons.has(id) ? (lessons.get(id) as never) : null),
			listChats: () => [...lessons.values()] as never[],
			setChatExams: (id: string, exams: string[]) => {
				const old = lessons.get(id);
				if (!old) throw new Error(`unknown lesson ${id}`);
				const { exams: _e, ...rest } = old;
				const next = exams.length > 0 ? { ...rest, exams } : rest;
				lessons.set(id, next);
				return next as never;
			},
		},
		create: { get: (id: string) => (jobs.get(id) as never) ?? null, list: () => [...jobs.values()] as never[] },
		pdfs,
		lessons,
	};
}

const byId = (store: StudyStore) => new Map(store.readCards().map((c) => [c.id, c]));

describe("exams a card inherits", () => {
	const setup = () => {
		const { study } = dataDir();
		study.upsertCourse(course("anat", { exams: [exam("e1", "2026-12-11"), exam("e2", "2027-02-01")] }));
		const src = sources({
			pdfs: [{ id: "pdf1", courseId: "anat", exams: ["e1", "other-course-exam"] }, { id: "pdf2", courseId: "anat" }],
			lessons: [{ id: "chat1", courseId: "anat", exams: ["e2"] }],
			jobs: [
				{ id: "j1", kind: "cards", lectureId: "pdf1" },
				{ id: "j2", kind: "cards", lectureId: "pdf2" },
				{ id: "jl", kind: "lesson", chatId: "chat1", lectureId: "" },
				{ id: "jg", kind: "lesson", lectureId: "" },
				{ id: "jgone", kind: "cards", lectureId: "pdf-deleted" },
			],
		});
		return { plain: study, src, store: inheritingStudyStore(study, src) };
	};

	it("stamps every card written with the exams of its PDF or lesson, only those of its course", () => {
		const { plain, store } = setup();
		store.upsertCards([fromJob("a", "j1"), fromJob("b", "j2"), fromJob("c", "jl"), card("m", { exams: ["e2"] })]);
		const cards = byId(plain);
		assert.deepEqual(cards.get("a")!.inheritedExams, ["e1"]);
		assert.equal(cards.get("b")!.inheritedExams, undefined, "a PDF without exams gives none");
		assert.deepEqual(cards.get("c")!.inheritedExams, ["e2"], "a lesson job gives the lesson's exams");
		assert.equal(cards.get("m")!.inheritedExams, undefined, "a card of no job inherits nothing");
		assert.deepEqual(cards.get("m")!.exams, ["e2"], "its own exams stay");
	});

	it("takes away an inherited exam the source no longer has, but keeps the copy when the source is gone", () => {
		const { plain, store } = setup();
		store.upsertCard(fromJob("x", "j2", { inheritedExams: ["e1"] }));
		store.upsertCard(fromJob("y", "jg", { inheritedExams: ["e1"] }));
		store.upsertCard(fromJob("z", "jgone", { inheritedExams: ["e1"] }));
		const cards = byId(plain);
		assert.equal(cards.get("x")!.inheritedExams, undefined);
		assert.equal(cards.get("y")!.inheritedExams, undefined, "a lesson job from the graph has no lesson to inherit from");
		assert.deepEqual(cards.get("z")!.inheritedExams, ["e1"], "nothing to ask: the copy stays");
	});

	it("brings the cards in step after a PDF's exams changed, writing only those that change", () => {
		const { plain, store, src } = setup();
		store.upsertCards([fromJob("a", "j1"), fromJob("b", "j1"), fromJob("c", "j2"), card("m")]);
		src.library.update("pdf1", { exams: ["e1", "e2"] });
		assert.equal(resyncInheritedExams(plain, src), 2);
		assert.deepEqual(byId(plain).get("a")!.inheritedExams, ["e1", "e2"]);
		assert.equal(resyncInheritedExams(plain, src), 0, "a second pass changes nothing");
		src.library.update("pdf1", { exams: undefined });
		assert.equal(resyncInheritedExams(plain, src, (c) => c.id === "a"), 1, "only the cards picked");
		assert.equal(byId(plain).get("a")!.inheritedExams, undefined);
		assert.deepEqual(byId(plain).get("b")!.inheritedExams, ["e1", "e2"]);
	});
});

describe("adding, changing and deleting an exam", () => {
	const deps = () => {
		const { study } = dataDir();
		study.upsertCourse(course("anat"));
		return { study };
	};
	const code = (fn: () => unknown) => {
		try {
			fn();
		} catch (e) {
			return e instanceof StudyInputError ? `${e.status} ${e.message}` : String(e);
		}
		return "no error";
	};

	it("adds an exam with a clean name, its day and 3 buffer days unless given", () => {
		const d = deps();
		const a = addExam("anat", { name: "  Anatomy   exam ", date: "2026-12-11" }, NOW, d);
		assert.equal(a.name, "Anatomy exam");
		assert.equal(a.date, "2026-12-11");
		assert.equal(a.bufferDays, 3);
		assert.equal(a.createdAt, NOW.toISOString());
		assert.match(a.id, /^exam_/);
		const b = addExam("anat", { name: "Midterm", date: "2027-01-20", bufferDays: 99.7 }, NOW, d);
		assert.equal(b.bufferDays, 60, "buffer days are capped");
		assert.deepEqual(d.study.readCourses()[0]!.exams!.map((e) => e.name), ["Anatomy exam", "Midterm"]);
	});

	it("refuses a second exam of the same name, a bad day, a bad buffer and an unknown course", () => {
		const d = deps();
		addExam("anat", { name: "Anatomy exam", date: "2026-12-11" }, NOW, d);
		assert.match(code(() => addExam("anat", { name: "anatomy EXAM", date: "2026-12-12" }, NOW, d)), /^400 .*already exists/);
		assert.match(code(() => addExam("anat", { name: "Other", date: "11.12.2026" }, NOW, d)), /^400 /);
		assert.match(code(() => addExam("anat", { name: "Other", date: "2026-12-11", bufferDays: -1 }, NOW, d)), /^400 /);
		assert.match(code(() => addExam("anat", { name: "", date: "2026-12-11" }, NOW, d)), /^400 /);
		assert.match(code(() => addExam("nope", { name: "Other", date: "2026-12-11" }, NOW, d)), /^404 /);
	});

	it("an exam in the archive does not hold its name: a new exam may take it, and a live exam may be renamed to it", () => {
		const d = deps();
		const old = addExam("anat", { name: "Anatomy exam", date: "2026-12-11" }, NOW, d);
		const other = addExam("anat", { name: "Midterm", date: "2027-01-20" }, NOW, d);
		const course = d.study.readCourses()[0]!;
		d.study.upsertCourse({ ...course, exams: course.exams!.map((e) => (e.id === old.id ? { ...e, archivedAt: NOW.toISOString() } : e)) });
		const again = addExam("anat", { name: "anatomy exam", date: "2027-02-01" }, NOW, d);
		assert.notEqual(again.id, old.id);
		assert.equal(updateExam("anat", other.id, { name: "Anatomy exam retake" }, d).name, "Anatomy exam retake");
		assert.match(code(() => addExam("anat", { name: "ANATOMY EXAM", date: "2027-03-01" }, NOW, d)), /^400 .*already exists/, "the live one still holds it");
	});

	it("changes the name, the day and the buffer of one exam, nothing else", () => {
		const d = deps();
		const a = addExam("anat", { name: "Anatomy exam", date: "2026-12-11" }, NOW, d);
		const b = addExam("anat", { name: "Midterm", date: "2027-01-20" }, NOW, d);
		assert.deepEqual(updateExam("anat", a.id, { date: "2026-12-14", bufferDays: 2 }, d), { ...a, date: "2026-12-14", bufferDays: 2 });
		assert.equal(updateExam("anat", a.id, { name: "anatomy exam" }, d).name, "anatomy exam", "its own name in other letters is fine");
		assert.match(code(() => updateExam("anat", a.id, { name: "MIDTERM" }, d)), /^400 .*already exists/);
		assert.match(code(() => updateExam("anat", "exam_gone", { name: "X" }, d)), /^404 /);
		assert.deepEqual(d.study.readCourses()[0]!.exams!.find((e) => e.id === b.id), b);
	});

	it("deletes an exam: it leaves the course, its PDFs, lessons and cards, and nothing else is touched", () => {
		const { study } = dataDir();
		study.upsertCourse(course("anat", { exams: [exam("e1", "2026-12-11"), exam("e2", "2027-02-01")] }));
		const src = sources({
			pdfs: [{ id: "pdf1", courseId: "anat", exams: ["e1"] }, { id: "pdf2", courseId: "anat", exams: ["e1", "e2"] }],
			lessons: [{ id: "chat1", courseId: "anat", exams: ["e1"] }, { id: "chat2", courseId: "anat", exams: ["e2"] }],
			jobs: [{ id: "j1", kind: "cards", lectureId: "pdf1" }],
		});
		const store = inheritingStudyStore(study, src);
		store.upsertCards([fromJob("a", "j1"), card("m", { exams: ["e1"] }), card("k", { exams: ["e1", "e2"] })]);
		const d: ExamDeps = { study: store, library: src.library, chats: src.chats, create: src.create };
		deleteExam("anat", "e1", d);
		assert.deepEqual(study.readCourses()[0]!.exams!.map((e) => e.id), ["e2"]);
		assert.equal(src.pdfs.get("pdf1")!.exams, undefined);
		assert.deepEqual(src.pdfs.get("pdf2")!.exams, ["e2"]);
		assert.equal(src.lessons.get("chat1")!.exams, undefined);
		assert.deepEqual(src.lessons.get("chat2")!.exams, ["e2"]);
		const cards = byId(study);
		assert.equal(cards.size, 3, "no card is deleted");
		assert.equal(cards.get("a")!.inheritedExams, undefined);
		assert.equal(cards.get("m")!.exams, undefined);
		assert.deepEqual(cards.get("k")!.exams, ["e2"]);
		assert.ok([...cards.values()].every((c) => !c.archivedAt), "and none is archived");
		deleteExam("anat", "e2", d);
		assert.equal(study.readCourses()[0]!.exams, undefined, "the last exam takes the list with it");
	});
});

describe("changing course dates into exams (once)", () => {
	function setup() {
		const { dir, files, study } = dataDir();
		study.upsertCourse(course("anat", { name: "Anatomy", deadline: "2026-12-11", bufferDays: 3 }));
		study.upsertCourse(course("bio", { name: "Biology", deadline: "2026-12-04", bufferDays: 3 }));
		study.upsertCourse(course("czech", { name: "Czech", deadline: EXAM_CUTOFF, bufferDays: 5 }));
		study.upsertCourse(course("free", { name: "Free" }));
		const chatsDir = path.join(dir, "chats");
		fs.mkdirSync(chatsDir);
		fs.writeFileSync(path.join(chatsDir, "chat1.json"), "{}");
		fs.mkdirSync(path.join(dir, "library", "pdf1"), { recursive: true });
		fs.writeFileSync(path.join(dir, "library", "pdf1", "meta.json"), "{}");
		const src = sources({
			pdfs: [{ id: "pdf1", courseId: "anat" }, { id: "pdf2", courseId: "bio" }],
			lessons: [{ id: "chat1", courseId: "anat" }, { id: "chat2", courseId: "anat", kind: "practice" }, { id: "chat3", courseId: "bio" }],
			jobs: [{ id: "j1", kind: "cards", lectureId: "pdf1" }],
		});
		const store = inheritingStudyStore(study, src);
		store.upsertCards([fromJob("p", "j1"), card("m"), card("old", { archivedAt: "2026-11-01T00:00:00.000Z" }), card("b", { courseId: "bio" })]);
		const deps: ExamMigrationDeps = { study: store, library: src.library as never, chats: src.chats, create: src.create as never, dataDir: dir, studyFiles: files, chatsDir };
		return { dir, files, study, src, deps };
	}

	it("backs up first, then makes the later date an exam with everything of the course in it and drops the earlier ones", () => {
		const { dir, study, src, deps } = setup();
		const coursesBefore = fs.readFileSync(deps.studyFiles.courses, "utf8");
		const report = migrateCourseDates(deps, NOW);
		assert.deepEqual(report.converted, ["Anatomy"]);
		assert.deepEqual(report.dropped.sort(), ["Biology", "Czech"]);

		assert.equal(path.dirname(report.backupDir!), path.dirname(dir), "the backup sits beside the data folder");
		assert.match(path.basename(report.backupDir!), /^data-backup-vor-pruefungen-\d{8}-\d{6}$/);
		assert.equal(fs.readFileSync(path.join(report.backupDir!, "study", "courses.jsonl"), "utf8"), coursesBefore, "the course ledger as it was");
		assert.ok(fs.existsSync(path.join(report.backupDir!, "study", "cards.jsonl")));
		assert.ok(fs.existsSync(path.join(report.backupDir!, "library", "pdf1", "meta.json")));
		assert.ok(fs.existsSync(path.join(report.backupDir!, "chats", "chat1.json")));

		const courses = new Map(study.readCourses().map((c) => [c.id, c]));
		assert.ok([...courses.values()].every((c) => c.deadline === undefined), "no course keeps a date");
		const anat = courses.get("anat")!;
		assert.equal(anat.exams!.length, 1);
		const e = anat.exams![0]!;
		assert.deepEqual({ name: e.name, date: e.date, bufferDays: e.bufferDays }, { name: "Anatomy exam", date: "2026-12-11", bufferDays: 3 });
		assert.equal(courses.get("bio")!.exams, undefined);
		assert.equal(courses.get("czech")!.exams, undefined, "a date on the cut-off day is dropped");

		assert.deepEqual(src.pdfs.get("pdf1")!.exams, [e.id]);
		assert.equal(src.pdfs.get("pdf2")!.exams, undefined);
		assert.deepEqual(src.lessons.get("chat1")!.exams, [e.id]);
		assert.equal(src.lessons.get("chat2")!.exams, undefined, "a practice session is no lesson");
		assert.equal(src.lessons.get("chat3")!.exams, undefined);

		const cards = byId(study);
		assert.deepEqual(cards.get("p")!.inheritedExams, [e.id], "a PDF card has it from its PDF");
		assert.equal(cards.get("p")!.exams, undefined);
		assert.deepEqual(cards.get("m")!.exams, [e.id], "a card of no PDF gets it as its own");
		assert.deepEqual(cards.get("old")!.exams, [e.id], "archived cards too");
		assert.equal(cards.get("b")!.exams, undefined);
	});

	it("changes nothing, and backs nothing up, the second time", () => {
		const { study, deps } = setup();
		migrateCourseDates(deps, NOW);
		const courses = fs.readFileSync(deps.studyFiles.courses, "utf8");
		const cards = fs.readFileSync(deps.studyFiles.cards, "utf8");
		const again = migrateCourseDates(deps, new Date(NOW.getTime() + 60_000));
		assert.deepEqual(again, { converted: [], dropped: [] });
		assert.equal(fs.readFileSync(deps.studyFiles.courses, "utf8"), courses);
		assert.equal(fs.readFileSync(deps.studyFiles.cards, "utf8"), cards);
		assert.equal(study.readCourses().length, 4);
	});
});
