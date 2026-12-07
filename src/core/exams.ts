/**
 * Exams (Learnbox 2.0, 2026-12) — the rules, pure.
 *
 * A course has exams (name, day, buffer days); PDFs, lessons and cards belong to none, one or several of them. A card belongs
 * to its own exams and to those of the PDF or lesson it was made from (StudyCard.exams + inheritedExams). The queue learns a
 * card for the nearest exam ahead it belongs to (`governingExam`); its review intervals are limited by every exam day it
 * belongs to, each review by the nearest one on or after its own day (`cardFsrsOptions`, core/fsrs.ts).
 */

import type { StudyCard, StudyCourse, StudyExam, StudyExamChoice, StudyNextExam } from "./contracts/study.ts";
import { daysUntil } from "./deadline.ts";
import type { FsrsOptions } from "./fsrs.ts";

/** The buffer days a new exam starts with. */
export const DEFAULT_EXAM_BUFFER_DAYS = 3;
/** The most exams one course keeps (archived ones included). */
export const EXAMS_MAX = 40;
export const EXAM_NAME_MAX = 80;
export const EXAM_BUFFER_MAX = 60;

/** A name an exam can have (trimmed, inner whitespace folded, 1–EXAM_NAME_MAX characters), else null. */
export function cleanExamName(raw: unknown): string | null {
	if (typeof raw !== "string") return null;
	const name = raw.replace(/\s+/g, " ").trim();
	return name.length > 0 && name.length <= EXAM_NAME_MAX ? name : null;
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"] as const;

/** An exam day for a name: "Dec 11" for 2026-12-11 (and "Dec 11, 2026" with the year). A date that is none comes back as it is. */
export function examDayShort(date: string, withYear = false): string {
	const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date);
	const month = m ? MONTHS[Number(m[2]) - 1] : undefined;
	if (!m || !month) return date;
	return `${month} ${Number(m[3])}${withYear ? `, ${m[1]}` : ""}`;
}

const sameName = (a: string, b: string): boolean => a.trim().toLowerCase() === b.trim().toLowerCase();

/**
 * The name an exam has when it comes back from the archive (2026-12). A new exam may take the name of an archived one, so when another exam
 * of the course that is not archived has the name already, the exam's day is appended: "Anatomy exam (Dec 11)"; if that is taken too, the year
 * as well, and as the last resort a number. The result always fits EXAM_NAME_MAX (the old name is cut for it). `others` are the names of the
 * course's other exams that are not archived. A name nobody has comes back unchanged.
 */
export function restoredExamName(name: string, date: string, others: readonly string[]): string {
	const taken = (candidate: string) => others.some((o) => sameName(o, candidate));
	if (!taken(name)) return name;
	const fit = (suffix: string): string => `${name.slice(0, Math.max(1, EXAM_NAME_MAX - suffix.length)).trimEnd()}${suffix}`;
	for (const day of [examDayShort(date), examDayShort(date, true)]) {
		const candidate = fit(` (${day})`);
		if (!taken(candidate)) return candidate;
	}
	for (let n = 2; ; n++) {
		const candidate = fit(` (${examDayShort(date, true)}) ${n}`);
		if (!taken(candidate)) return candidate;
	}
}

/** Every exam a card belongs to — its own and those of its PDF or lesson — once each, own ones first. */
export function cardExamIds(card: Pick<StudyCard, "exams" | "inheritedExams">): string[] {
	return [...new Set([...(card.exams ?? []), ...(card.inheritedExams ?? [])])];
}

/** The course's exams that are not archived, in their stored order. */
export function liveExams(course: Pick<StudyCourse, "exams">): StudyExam[] {
	return (course.exams ?? []).filter((e) => !e.archivedAt);
}

/** The exams that are ahead on `today` (today's included) and not archived, nearest first; one day keeps the stored order. */
export function upcomingExams(course: Pick<StudyCourse, "exams">, today: string): StudyExam[] {
	return liveExams(course)
		.filter((e) => e.date >= today)
		.map((e, i) => ({ e, i }))
		.sort((a, b) => (a.e.date === b.e.date ? a.i - b.i : a.e.date < b.e.date ? -1 : 1))
		.map(({ e }) => e);
}

/** An exam as the screens show it, with the days left on `today`. */
export function examView(exam: StudyExam, today: string): StudyNextExam {
	return { id: exam.id, name: exam.name, date: exam.date, daysLeft: daysUntil(exam.date, today), bufferDays: exam.bufferDays };
}

/** The nearest exam ahead of the course, or null. */
export function nextExamOf(course: Pick<StudyCourse, "exams">, today: string): StudyNextExam | null {
	const next = upcomingExams(course, today)[0];
	return next ? examView(next, today) : null;
}

/** The exam ahead a card is learned for: the nearest of `upcoming` (nearest first, see `upcomingExams`) it belongs to; null = none. */
export function governingExam(card: Pick<StudyCard, "exams" | "inheritedExams">, upcoming: readonly StudyExam[]): StudyExam | null {
	const ids = new Set(cardExamIds(card));
	if (ids.size === 0) return null;
	return upcoming.find((e) => ids.has(e.id)) ?? null;
}

/**
 * The FSRS options of a card: the days of every exam of its course it belongs to, archived ones too — a review made before an exam
 * stays limited by it, so a card's schedule does not move when the exam goes to the archive. Ids that are no exam of the course are
 * ignored. No exam: no options (nothing is limited).
 */
export function cardFsrsOptions(card: Pick<StudyCard, "exams" | "inheritedExams">, course: Pick<StudyCourse, "exams">): FsrsOptions {
	const ids = new Set(cardExamIds(card));
	if (ids.size === 0) return {};
	const days = [...new Set((course.exams ?? []).filter((e) => ids.has(e.id)).map((e) => e.date))].sort();
	return days.length > 0 ? { exams: days } : {};
}

/** The exam ids of `ids` that are exams of the course, in the given order, once each. */
export function examIdsOfCourse(ids: readonly string[], course: Pick<StudyCourse, "exams">): string[] {
	const known = new Set((course.exams ?? []).map((e) => e.id));
	return [...new Set(ids.filter((id) => known.has(id)))];
}

/** What the course page lists about one exam (see core/today.ts CourseExam). */
export interface ExamCounts {
	cards: number;
	pdfs: number;
	lessons: number;
}

/**
 * The exams of a course that are not archived, nearest day first (past ones too, until they are archived), each with the live cards
 * of the course that belong to it and the PDFs and lessons that are for it.
 */
export function courseExamRows(
	course: Pick<StudyCourse, "id" | "exams">,
	cards: readonly Pick<StudyCard, "courseId" | "exams" | "inheritedExams" | "suspended" | "archivedAt">[],
	sources: { pdfs: readonly { courseId?: string | null; exams?: string[] }[]; lessons: readonly { courseId?: string; exams?: string[] }[] },
	today: string,
): Array<StudyNextExam & ExamCounts> {
	const rows = liveExams(course)
		.map((e, i) => ({ e, i }))
		.sort((a, b) => (a.e.date === b.e.date ? a.i - b.i : a.e.date < b.e.date ? -1 : 1))
		.map(({ e }) => ({ ...examView(e, today), cards: 0, pdfs: 0, lessons: 0 }));
	const byId = new Map(rows.map((r) => [r.id, r]));
	for (const card of cards) {
		if (card.courseId !== course.id || card.archivedAt) continue;
		for (const id of cardExamIds(card)) {
			const row = byId.get(id);
			if (row) row.cards++;
		}
	}
	for (const pdf of sources.pdfs) if (pdf.courseId === course.id) for (const id of new Set(pdf.exams ?? [])) if (byId.has(id)) byId.get(id)!.pdfs++;
	for (const lesson of sources.lessons) if (lesson.courseId === course.id) for (const id of new Set(lesson.exams ?? [])) if (byId.has(id)) byId.get(id)!.lessons++;
	return rows;
}

/**
 * The exam an old single course date becomes (2026-12, courses have no date any more): "<course> exam" on that day with the course's
 * buffer days; null without a date. Used by the one-time conversion of the stored courses and by the Anki import (a Deadline Scheduler
 * date). `id` comes from the caller (ids are not made here).
 */
export function examFromCourseDate(course: Pick<StudyCourse, "name" | "deadline" | "bufferDays">, id: string, now: Date): StudyExam | null {
	if (!course.deadline) return null;
	return {
		id,
		name: `${course.name.slice(0, EXAM_NAME_MAX - 5).trim()} exam`,
		date: course.deadline,
		bufferDays: Math.min(EXAM_BUFFER_MAX, Math.max(0, Math.trunc(course.bufferDays))),
		createdAt: now.toISOString(),
	};
}

/** The course without its old date, with `exam` added to its exams (when there is one). */
export function courseWithExam(course: StudyCourse, exam: StudyExam | null): StudyCourse {
	const { deadline: _date, ...rest } = course;
	return exam ? { ...rest, exams: [...(course.exams ?? []), exam] } : rest;
}

/** The exams of a course one can pick (a card, a PDF, a lesson): those not archived, nearest day first (then by name). */
export function examChoices(course: Pick<StudyCourse, "exams"> | undefined): StudyExamChoice[] {
	return liveExams(course ?? {})
		.sort((a, b) => a.date.localeCompare(b.date) || a.name.localeCompare(b.name))
		.map((e) => ({ id: e.id, name: e.name, date: e.date }));
}
