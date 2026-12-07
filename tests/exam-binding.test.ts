/**
 * Which exams PDFs, lessons and cards are for (Learnbox 2.0, 2026-12, part 2): the `exam:` search and the Exams column, a move to
 * another course, the bulk "Exams" action, the card editor's own exams, a PDF's and a lesson's exams with their cards following at
 * once. Throw-away folders and in-memory stand-ins only.
 */

import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { after, describe, it } from "node:test";
import { buildFacts, listCards } from "../src/core/card-browse.ts";
import { bulkEdit, withPlace } from "../src/core/card-change.ts";
import { parseCardQuery } from "../src/core/card-query.ts";
import type { LectureSource } from "../src/core/contracts/library.ts";
import type { StudyCard, StudyCourse, StudyExam } from "../src/core/contracts/study.ts";
import { bulkCards, editCard, readCard, type BrowseDeps } from "../src/server/cards.ts";
import { inheritingStudyStore } from "../src/server/exam-inheritance.ts";
import { lessonLeftCourse, setLessonExams, type ExamDeps } from "../src/server/exams.ts";
import { assignLecture } from "../src/server/library-course.ts";
import { StudyInputError } from "../src/server/study.ts";
import { createStudyStore } from "../src/store/study.ts";

const root = fs.mkdtempSync(path.join(os.tmpdir(), "exam-binding-"));
after(() => fs.rmSync(root, { recursive: true, force: true }));

const NOW = new Date("2026-12-07T10:00:00.000Z");
let n = 0;

const exam = (id: string, date: string, name = `Exam ${id}`, over: Partial<StudyExam> = {}): StudyExam => ({ id, name, date, bufferDays: 3, createdAt: NOW.toISOString(), ...over });
const course = (id: string, exams: StudyExam[] = []): StudyCourse => ({ id, name: id === "anat" ? "Anatomy" : "Biology", bufferDays: 5, createdAt: "2026-10-01T00:00:00.000Z", ...(exams.length ? { exams } : {}) });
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

const ANAT = course("anat", [exam("e1", "2026-12-11", "Anatomy exam"), exam("e2", "2027-02-01", "Anatomy final")]);
const BIO = course("bio", [exam("b1", "2026-12-20", "Biology exam")]);

/** PDFs, lessons and jobs in memory, and a study store on a throw-away folder that stamps inherited exams like the real one. */
function world(pdfs: Array<Partial<LectureSource> & { id: string }> = [], lessons: Array<{ id: string; courseId?: string; kind?: "teach" | "practice"; exams?: string[] }> = []) {
	const dir = path.join(root, `w${++n}`);
	const plain = createStudyStore({ courses: path.join(dir, "courses.jsonl"), cards: path.join(dir, "cards.jsonl"), reviews: path.join(dir, "reviews.jsonl") });
	plain.upsertCourse(ANAT);
	plain.upsertCourse(BIO);
	const lib = new Map(pdfs.map((p) => [p.id, { title: p.id, pages: 3, ...p } as LectureSource]));
	const chats = new Map(lessons.map((l) => [l.id, { kind: "teach" as const, ...l }]));
	const jobs = [
		{ id: "j1", kind: "cards", lectureId: "pdf1", name: "Lecture 4.pdf" },
		{ id: "jl", kind: "lesson", chatId: "chat1", lectureId: "", name: "Lesson" },
	];
	const library = {
		get: (id: string) => lib.get(id) ?? null,
		list: () => [...lib.values()],
		update: (id: string, patch: Partial<LectureSource>) => {
			const old = lib.get(id);
			if (!old) return null;
			const next = { ...old, ...patch } as Record<string, unknown>;
			for (const k of Object.keys(patch)) if ((patch as Record<string, unknown>)[k] === undefined) delete next[k];
			lib.set(id, next as unknown as LectureSource);
			return next as unknown as LectureSource;
		},
	};
	const chatStore = {
		getChat: (id: string) => (chats.get(id) as never) ?? null,
		listChats: () => [...chats.values()] as never[],
		setChatExams: (id: string, exams: string[]) => {
			const { exams: _e, ...rest } = chats.get(id)!;
			const next = exams.length > 0 ? { ...rest, exams } : rest;
			chats.set(id, next);
			return next as never;
		},
	};
	const create = { get: (id: string) => (jobs.find((j) => j.id === id) as never) ?? null, list: () => jobs as never[] };
	const study = inheritingStudyStore(plain, { create, library, chats: chatStore });
	const browse: BrowseDeps = { store: study, mediaDir: path.join(dir, "media"), jobNames: () => new Map(jobs.map((j) => [j.id, j.name])) };
	const examDeps: ExamDeps = { study, library, chats: chatStore, create };
	const libDeps = { library: library as never, study, create: create as never, chats: chatStore };
	const cardOf = (id: string) => plain.readCards().find((c) => c.id === id)!;
	return { plain, study, lib, chats, browse, examDeps, libDeps, cardOf };
}

const fails = (fn: () => unknown): string => {
	try {
		fn();
	} catch (e) {
		return e instanceof StudyInputError ? `${e.status} ${e.message}` : String(e);
	}
	return "no error";
};

describe("searching and listing cards by exam", () => {
	it("finds the cards of an exam by its name, own or inherited, and lists the names nearest day first", () => {
		const cards = [card("a", { exams: ["e2", "e1"] }), card("b", { inheritedExams: ["e1"] }), card("c"), card("x", { courseId: "bio", exams: ["b1"] }), card("gone", { exams: ["nope"] })];
		const facts = buildFacts({ courses: [ANAT, BIO], cards, reviews: [], jobNames: new Map(), now: NOW });
		const run = (line: string) => {
			const q = parseCardQuery(line);
			assert.ok(q.ok, line);
			return listCards(facts, q, "question", "asc", { today: "2026-12-07" }).rows.map((r) => r.id);
		};
		assert.deepEqual(run('exam:"Anatomy exam"'), ["a", "b"]);
		assert.deepEqual(run("exam:anatomy*"), ["a", "b"]);
		assert.deepEqual(run('-exam:"Anatomy exam"'), ["c", "gone", "x"]);
		assert.deepEqual(run("exam:*"), ["a", "b", "x"], "an id the course does not have is no exam");
		const q = parseCardQuery("");
		assert.ok(q.ok);
		const rowA = listCards(facts, q, "question", "asc", { today: "2026-12-07" }).rows.find((r) => r.id === "a")!;
		assert.deepEqual(rowA.exams, ["Anatomy exam", "Anatomy final"]);
	});
});

describe("the rules of a card's own exams", () => {
	it("a card that moves to another course leaves its own exams; in the same course it keeps them", () => {
		const c = card("a", { exams: ["e1"], topic: "Bones" });
		assert.deepEqual(withPlace(c, "anat", "Skull").exams, ["e1"]);
		assert.equal(withPlace(c, "bio", undefined).exams, undefined);
	});

	it("bulk: adds only the exams of the card's own course, takes out only its own ones", () => {
		const edit = (action: "exams-add" | "exams-remove") => ({ action, exams: { anat: ["e2"], bio: ["b1"] } });
		const a = bulkEdit(card("a", { exams: ["e1"] }), edit("exams-add"), NOW)!;
		assert.deepEqual(a.exams, ["e1", "e2"]);
		assert.equal(a.editedAt, NOW.toISOString());
		assert.equal(bulkEdit(card("b", { exams: ["e2"] }), edit("exams-add"), NOW), null, "already in it");
		assert.deepEqual(bulkEdit(card("x", { courseId: "bio" }), edit("exams-add"), NOW)!.exams, ["b1"]);
		assert.equal(bulkEdit(card("c", { exams: ["e2"] }), edit("exams-remove"), NOW)!.exams, undefined);
		assert.equal(bulkEdit(card("d", { inheritedExams: ["e2"] }), edit("exams-remove"), NOW), null, "an inherited exam stays");
	});
});

describe("exams of a card on the Cards screen", () => {
	it("saves the card's own exams, checks them against its course, and a move leaves them", () => {
		const w = world();
		w.study.upsertCards([card("a"), card("b", { exams: ["e1"] })]);
		const detail = editCard({ id: "a", exams: ["e2", "e1"] }, NOW, w.browse);
		assert.deepEqual(w.cardOf("a").exams, ["e2", "e1"]);
		assert.deepEqual(detail.exams.map((e) => [e.name, e.inherited]), [["Anatomy exam", false], ["Anatomy final", false]]);
		assert.deepEqual(detail.examChoices.map((e) => e.id), ["e1", "e2"]);
		assert.match(fails(() => editCard({ id: "a", exams: ["b1"] }, NOW, w.browse)), /^400 Not an exam of Anatomy/);
		assert.match(fails(() => editCard({ id: "a", exams: "e1" }, NOW, w.browse)), /^400 /);
		editCard({ id: "b", course: "bio" }, NOW, w.browse);
		assert.equal(w.cardOf("b").exams, undefined, "moved: out of the old course's exams");
		editCard({ id: "a", course: "bio", exams: ["b1"] }, NOW, w.browse);
		assert.deepEqual(w.cardOf("a").exams, ["b1"], "moved with exams of the new course");
		editCard({ id: "a", exams: [] }, NOW, w.browse);
		assert.equal(w.cardOf("a").exams, undefined);
	});

	it("bulk: adds and takes out exams across courses, leaves exams from a PDF alone, refuses an unknown exam", () => {
		const w = world([{ id: "pdf1", courseId: "anat", exams: ["e1"] }]);
		w.study.upsertCards([card("a"), card("p", { origin: { kind: "pdf", jobId: "j1", page: 1 } }), card("x", { courseId: "bio" })]);
		assert.deepEqual(w.cardOf("p").inheritedExams, ["e1"]);
		const added = bulkCards({ action: "exams-add", ids: ["a", "p", "x"], exams: ["e1", "b1"] }, NOW, w.browse);
		assert.deepEqual([added.action, added.changed, added.unchanged], ["exams-add", 3, 0]);
		assert.deepEqual(w.cardOf("a").exams, ["e1"]);
		assert.deepEqual(w.cardOf("x").exams, ["b1"]);
		const removed = bulkCards({ action: "exams-remove", ids: ["a", "p", "x"], exams: ["e1"] }, NOW, w.browse);
		assert.deepEqual([removed.changed, removed.unchanged], [2, 1]);
		assert.deepEqual(w.cardOf("p").inheritedExams, ["e1"], "the PDF's exam stays");
		assert.match(fails(() => bulkCards({ action: "exams-add", ids: ["a"], exams: ["nope"] }, NOW, w.browse)), /^404 Unknown exam/);
		assert.match(fails(() => bulkCards({ action: "exams-add", ids: ["a"], exams: [] }, NOW, w.browse)), /^400 /);
	});

	it("the right pane says which exams come from the card's PDF", () => {
		const w = world([{ id: "pdf1", courseId: "anat", exams: ["e1"] }]);
		w.study.upsertCards([card("p", { origin: { kind: "pdf", jobId: "j1", page: 2 }, exams: ["e2"] })]);
		const d = readCard("p", NOW, w.browse);
		assert.deepEqual(d.exams, [
			{ id: "e1", name: "Anatomy exam", date: "2026-12-11", inherited: true, from: "Lecture 4.pdf" },
			{ id: "e2", name: "Anatomy final", date: "2027-02-01", inherited: false },
		]);
	});
});

describe("a PDF's exams", () => {
	it("are saved with the PDF, and its cards follow at once", () => {
		const w = world([{ id: "pdf1", courseId: "anat" }]);
		w.study.upsertCards([card("p", { origin: { kind: "pdf", jobId: "j1", page: 1 } }), card("m")]);
		const saved = assignLecture("pdf1", { exams: ["e2", "e1", "e2"] }, w.libDeps);
		assert.deepEqual(saved.exams, ["e2", "e1"]);
		assert.deepEqual(w.cardOf("p").inheritedExams, ["e2", "e1"]);
		assert.equal(w.cardOf("m").inheritedExams, undefined);
		assignLecture("pdf1", { subdeck: null }, w.libDeps);
		assert.deepEqual(w.lib.get("pdf1")!.exams, ["e2", "e1"], "another change keeps the exams");
		assignLecture("pdf1", { exams: [] }, w.libDeps);
		assert.equal(w.lib.get("pdf1")!.exams, undefined);
		assert.equal(w.cardOf("p").inheritedExams, undefined);
	});

	it("go when the PDF moves to another course, unless exams of the new one are named; others are refused", () => {
		const w = world([{ id: "pdf1", courseId: "anat", exams: ["e1"] }]);
		w.study.upsertCard(card("p", { origin: { kind: "pdf", jobId: "j1", page: 1 } }));
		assert.match(fails(() => assignLecture("pdf1", { exams: ["b1"] }, w.libDeps)), /^400 Not an exam of Anatomy/);
		assignLecture("pdf1", { courseId: "bio" }, w.libDeps);
		assert.equal(w.lib.get("pdf1")!.exams, undefined);
		assert.equal(w.cardOf("p").inheritedExams, undefined, "the card stays in Anatomy: Biology's exams are not its course's");
		assignLecture("pdf1", { courseId: "anat", exams: ["e2"] }, w.libDeps);
		assert.deepEqual(w.lib.get("pdf1")!.exams, ["e2"]);
		assert.match(fails(() => assignLecture("pdf1", { courseId: null, exams: ["e2"] }, w.libDeps)), /^400 Exams need a course/);
	});
});

describe("a lesson's exams", () => {
	it("are saved with the lesson and its cards follow; another course clears them", () => {
		const w = world([], [{ id: "chat1", courseId: "anat" }, { id: "p1", courseId: "anat", kind: "practice" }, { id: "free" }]);
		w.study.upsertCard(card("g", { origin: { kind: "graph", nodeId: "n1", jobId: "jl" } }));
		assert.deepEqual(setLessonExams("chat1", ["e1"], w.examDeps), ["e1"]);
		assert.deepEqual(w.chats.get("chat1")!.exams, ["e1"]);
		assert.deepEqual(w.cardOf("g").inheritedExams, ["e1"]);
		assert.match(fails(() => setLessonExams("chat1", ["b1"], w.examDeps)), /^400 Not an exam of Anatomy/);
		assert.match(fails(() => setLessonExams("p1", ["e1"], w.examDeps)), /^400 A practice session/);
		assert.match(fails(() => setLessonExams("free", ["e1"], w.examDeps)), /^400 Exams need a course/);
		assert.match(fails(() => setLessonExams("nope", [], w.examDeps)), /^404 /);
		lessonLeftCourse("chat1", w.examDeps);
		assert.equal(w.chats.get("chat1")!.exams, undefined);
		assert.equal(w.cardOf("g").inheritedExams, undefined);
	});
});
