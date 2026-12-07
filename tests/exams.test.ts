import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { StudyCard, StudyCourse, StudyExam } from "../src/core/contracts/study.ts";
import {
	cardExamIds,
	cardFsrsOptions,
	cleanExamName,
	courseExamRows,
	courseWithExam,
	examDayShort,
	examFromCourseDate,
	examIdsOfCourse,
	governingExam,
	nextExamOf,
	restoredExamName,
	upcomingExams,
} from "../src/core/exams.ts";

const exam = (id: string, date: string, over: Partial<StudyExam> = {}): StudyExam => ({
	id,
	name: `Exam ${id}`,
	date,
	bufferDays: 3,
	createdAt: "2026-10-01T00:00:00.000Z",
	...over,
});

const course = (exams: StudyExam[], over: Partial<StudyCourse> = {}): StudyCourse => ({
	id: "k1",
	name: "Anatomy",
	bufferDays: 5,
	createdAt: "2026-10-01T00:00:00.000Z",
	exams,
	...over,
});

const card = (over: Partial<StudyCard> = {}): StudyCard => ({
	id: "c1",
	courseId: "k1",
	kind: "basic",
	fields: { Front: "f", Back: "b" },
	tags: [],
	core: false,
	origin: { kind: "manual" },
	createdAt: "2026-10-01T00:00:00.000Z",
	...over,
});

describe("exams", () => {
	it("cleans a name: trimmed, inner spaces folded, 1–80 characters", () => {
		assert.equal(cleanExamName("  Anatomy   exam "), "Anatomy exam");
		assert.equal(cleanExamName(""), null);
		assert.equal(cleanExamName("x".repeat(81)), null);
		assert.equal(cleanExamName(3), null);
	});

	it("a card belongs to its own exams and those of its PDF or lesson, once each", () => {
		assert.deepEqual(cardExamIds(card()), []);
		assert.deepEqual(cardExamIds(card({ exams: ["a", "b"], inheritedExams: ["b", "c"] })), ["a", "b", "c"]);
	});

	it("lists the exams ahead nearest first, today's included, without archived or past ones", () => {
		const c = course([
			exam("far", "2027-01-20"),
			exam("past", "2026-12-01"),
			exam("today", "2026-12-07"),
			exam("gone", "2026-12-10", { archivedAt: "2026-12-05T00:00:00.000Z" }),
			exam("near", "2026-12-11"),
		]);
		assert.deepEqual(
			upcomingExams(c, "2026-12-07").map((e) => e.id),
			["today", "near", "far"],
		);
		assert.deepEqual(nextExamOf(c, "2026-12-08"), { id: "near", name: "Exam near", date: "2026-12-11", daysLeft: 3, bufferDays: 3 });
		assert.equal(nextExamOf(course([]), "2026-12-08"), null);
	});

	it("learns a card for the nearest exam ahead it belongs to", () => {
		const c = course([exam("a", "2026-12-11"), exam("b", "2027-02-01")]);
		const ahead = upcomingExams(c, "2026-12-07");
		assert.equal(governingExam(card({ exams: ["b"], inheritedExams: ["a"] }), ahead)?.id, "a");
		assert.equal(governingExam(card({ exams: ["b"] }), ahead)?.id, "b");
		assert.equal(governingExam(card(), ahead), null);
		assert.equal(governingExam(card({ exams: ["a"] }), upcomingExams(c, "2026-12-12")), null);
	});

	it("hands the review fold the days of every exam of the card, archived ones too, ignoring ids the course does not have", () => {
		const c = course([exam("a", "2026-12-11"), exam("b", "2027-02-01", { archivedAt: "2026-12-01T00:00:00.000Z" }), exam("c", "2026-12-11")]);
		assert.deepEqual(cardFsrsOptions(card(), c), {});
		assert.deepEqual(cardFsrsOptions(card({ exams: ["unknown"] }), c), {});
		assert.deepEqual(cardFsrsOptions(card({ exams: ["b"], inheritedExams: ["a", "c"] }), c), { exams: ["2026-12-11", "2027-02-01"] });
	});

	it("keeps only the ids that are exams of the course", () => {
		assert.deepEqual(examIdsOfCourse(["a", "x", "a", "b"], course([exam("a", "2026-12-11"), exam("b", "2026-12-12")])), ["a", "b"]);
	});

	it("counts per exam the live cards, the PDFs and the lessons of the course that belong to it, nearest exam first", () => {
		const c = course([exam("b", "2027-02-01"), exam("a", "2026-12-11"), exam("gone", "2026-12-01", { archivedAt: "2026-12-02T00:00:00.000Z" })]);
		const rows = courseExamRows(
			c,
			[
				card({ exams: ["a"] }),
				card({ inheritedExams: ["a", "b"] }),
				card({ exams: ["a"], archivedAt: "2026-12-01T00:00:00.000Z" }),
				card({ courseId: "other", exams: ["a"] }),
				card({ exams: ["gone"] }),
			],
			{
				pdfs: [{ courseId: "k1", exams: ["a"] }, { courseId: "other", exams: ["a"] }, { courseId: "k1" }],
				lessons: [{ courseId: "k1", exams: ["b", "a"] }],
			},
			"2026-12-07",
		);
		assert.deepEqual(
			rows.map((r) => [r.id, r.daysLeft, r.cards, r.pdfs, r.lessons]),
			[
				["a", 4, 2, 1, 1],
				["b", 56, 1, 0, 1],
			],
		);
	});

	it("turns an old course date into '<course> exam' with the course's buffer, and takes the date off the course", () => {
		const now = new Date("2026-12-07T10:00:00.000Z");
		const old: StudyCourse = { id: "anatomy", name: "Anatomy", deadline: "2026-12-11", bufferDays: 3, createdAt: "2026-10-01T00:00:00.000Z" };
		const e = examFromCourseDate(old, "exam_1", now);
		assert.deepEqual(e, { id: "exam_1", name: "Anatomy exam", date: "2026-12-11", bufferDays: 3, createdAt: now.toISOString() });
		assert.deepEqual(courseWithExam(old, e), { id: "anatomy", name: "Anatomy", bufferDays: 3, createdAt: "2026-10-01T00:00:00.000Z", exams: [e] });
		const { deadline: _d, ...plain } = old;
		assert.equal(examFromCourseDate(plain, "exam_2", now), null);
		assert.deepEqual(courseWithExam(old, null), plain);
	});
});

describe("the name of an exam that comes back from the archive", () => {
	it("writes the exam day short, with or without the year; a date that is none stays as it is", () => {
		assert.equal(examDayShort("2026-12-11"), "Dec 11");
		assert.equal(examDayShort("2026-01-05"), "Jan 5");
		assert.equal(examDayShort("2026-12-11", true), "Dec 11, 2026");
		assert.equal(examDayShort("soon"), "soon");
		assert.equal(examDayShort("2026-13-01"), "2026-13-01");
	});

	it("keeps the name when nobody else has it (also with other letters or spaces in the others' names)", () => {
		assert.equal(restoredExamName("Anatomy exam", "2026-12-11", []), "Anatomy exam");
		assert.equal(restoredExamName("Anatomy exam", "2026-12-11", ["Midterm", "Anatomy exam retake"]), "Anatomy exam");
	});

	it("adds the day when another exam has the name (any letter case, any outer spaces)", () => {
		assert.equal(restoredExamName("Anatomy exam", "2026-12-11", ["anatomy EXAM "]), "Anatomy exam (Dec 11)");
	});

	it("adds the year when the day is taken too, and a number as the last resort", () => {
		assert.equal(restoredExamName("Anatomy exam", "2026-12-11", ["Anatomy exam", "Anatomy exam (Dec 11)"]), "Anatomy exam (Dec 11, 2026)");
		assert.equal(restoredExamName("Anatomy exam", "2026-12-11", ["Anatomy exam", "Anatomy exam (Dec 11)", "Anatomy exam (Dec 11, 2026)"]), "Anatomy exam (Dec 11, 2026) 2");
		assert.equal(
			restoredExamName("Anatomy exam", "2026-12-11", ["Anatomy exam", "Anatomy exam (Dec 11)", "Anatomy exam (Dec 11, 2026)", "Anatomy exam (Dec 11, 2026) 2"]),
			"Anatomy exam (Dec 11, 2026) 3",
		);
	});

	it("always fits the name limit: a long name is cut, never the day", () => {
		const long = "x".repeat(80);
		const out = restoredExamName(long, "2026-12-11", [long]);
		assert.ok(out.length <= 80, `${out.length} characters`);
		assert.ok(out.endsWith(" (Dec 11)"));
		assert.ok(cleanExamName(out) !== null);
	});
});
