/**
 * Archiving an exam and archiving a PDF, the server side (Learnbox 2.0, 2026-12). The rules — what goes with an exam, what comes back —
 * are core/exam-archive.ts; a card in the archive is core/card-archive.ts. Nothing here deletes anything.
 */

import { cardArchivedByExam, cardRestored } from "../core/card-archive.ts";
import { cardStartedAsNew } from "../core/card-progress.ts";
import type { ArchivedExamRow, ArchivedExams, ExamArchiveCounts, ExamRestoreResult, RestoreProgress } from "../core/contracts/cards.ts";
import type { LectureSource } from "../core/contracts/library.ts";
import type { StudyCourse, StudyExam } from "../core/contracts/study.ts";
import { cameWithExam, examArchiveTargets } from "../core/exam-archive.ts";
import { liveExams, restoredExamName } from "../core/exams.ts";
import type { ChatStore, LibraryStore, StudyStore } from "../core/ports.ts";
import { stores } from "./stores.ts";
import { StudyInputError } from "./study.ts";

export interface ExamArchiveDeps {
	study: StudyStore;
	library: Pick<LibraryStore, "get" | "list" | "update">;
	chats: Pick<ChatStore, "listChats" | "setChatArchived">;
}

export const defaultExamArchiveDeps = (): ExamArchiveDeps => ({ study: stores.studyStore, library: stores.libraryStore, chats: stores.chatStore });

/** Lessons and PDFs the learner deleted (2026-12) wait in Deleted: the exam archive neither counts nor moves them. */
const notDeleted = (item: { deletedAt?: string }): boolean => !item.deletedAt;

function courseAndExam(courseId: string, examId: string, deps: Pick<ExamArchiveDeps, "study">): { course: StudyCourse; exam: StudyExam } {
	const course = deps.study.readCourses().find((c) => c.id === courseId);
	if (!course) throw new StudyInputError("Unknown course", 404);
	const exam = (course.exams ?? []).find((e) => e.id === examId);
	if (!exam) throw new StudyInputError("Unknown exam", 404);
	return { course, exam };
}

function targets(course: StudyCourse, examId: string, deps: ExamArchiveDeps) {
	return examArchiveTargets(course, examId, { cards: deps.study.readCards(), lessons: deps.chats.listChats().filter(notDeleted), pdfs: deps.library.list().filter(notDeleted) });
}

/** What would go into the archive with the exam now (the course page asks before archiving an exam early). Reads only. */
export function examArchivePreview(courseId: string, examId: string, deps: ExamArchiveDeps = defaultExamArchiveDeps()): ExamArchiveCounts {
	const { course, exam } = courseAndExam(courseId, examId, deps);
	if (exam.archivedAt) return { cards: 0, lessons: 0, pdfs: 0 };
	const t = targets(course, examId, deps);
	return { cards: t.cards.length, lessons: t.lessons.length, pdfs: t.pdfs.length };
}

/**
 * Put an exam into the archive, and with it the course's cards, lessons and PDFs that belong to it and whose exams are then all archived;
 * each is stamped with the exam. Returns how many of each went. An exam in the archive already: 400.
 */
export function archiveExam(courseId: string, examId: string, now: Date = new Date(), deps: ExamArchiveDeps = defaultExamArchiveDeps()): ExamArchiveCounts {
	const { course, exam } = courseAndExam(courseId, examId, deps);
	if (exam.archivedAt) throw new StudyInputError(`${exam.name} is in the archive already`, 400);
	const t = targets(course, examId, deps);
	const at = now.toISOString();
	deps.study.upsertCourse({ ...course, exams: (course.exams ?? []).map((e) => (e.id === examId ? { ...e, archivedAt: at } : e)) });
	if (t.cards.length > 0) deps.study.upsertCards(t.cards.map((c) => cardArchivedByExam(c, examId, now)));
	for (const lesson of t.lessons) deps.chats.setChatArchived(lesson.id, true, examId);
	for (const pdf of t.pdfs) deps.library.update(pdf.id, { archivedAt: at, archivedByExam: examId });
	return { cards: t.cards.length, lessons: t.lessons.length, pdfs: t.pdfs.length };
}

/**
 * Bring an exam back from the archive, and exactly the cards, lessons and PDFs that went with it (those still in the archive); what the
 * learner put away by hand stays there. Returns how many of each came back. An exam that is not in the archive: 400. With `progress: "reset"`
 * the cards that come back start as new (core/card-progress.ts) and their ids are returned (`reset`), which the Undo needs.
 */
export function restoreExam(courseId: string, examId: string, now: Date = new Date(), deps: ExamArchiveDeps = defaultExamArchiveDeps(), progress: RestoreProgress = "keep"): ExamRestoreResult {
	const { course, exam } = courseAndExam(courseId, examId, deps);
	if (!exam.archivedAt) throw new StudyInputError(`${exam.name} is not in the archive`, 400);
	// a new exam may have taken this one's name while it was away: then its day is added ("Anatomy exam (Dec 11)")
	const name = restoredExamName(exam.name, exam.date, liveExams(course).filter((e) => e.id !== examId).map((e) => e.name));
	deps.study.upsertCourse({
		...course,
		exams: (course.exams ?? []).map((e) => {
			if (e.id !== examId) return e;
			const { archivedAt: _at, ...rest } = e;
			return { ...rest, name };
		}),
	});
	const cards = deps.study.readCards().filter((c) => c.courseId === courseId && cameWithExam(c, examId));
	const asNew = progress === "reset";
	if (cards.length > 0) deps.study.upsertCards(cards.map((c) => (asNew ? cardStartedAsNew(cardRestored(c, now), now) : cardRestored(c, now))));
	const lessons = deps.chats.listChats().filter((l) => notDeleted(l) && cameWithExam(l, examId));
	for (const lesson of lessons) deps.chats.setChatArchived(lesson.id, false);
	const pdfs = deps.library.list().filter((p) => notDeleted(p) && cameWithExam(p, examId));
	for (const pdf of pdfs) deps.library.update(pdf.id, { archivedAt: undefined, archivedByExam: undefined });
	return { cards: cards.length, lessons: lessons.length, pdfs: pdfs.length, ...(asNew && cards.length > 0 ? { reset: cards.map((c) => c.id) } : {}) };
}

/** The exams in the archive, the one put away last first, each with the cards, lessons and PDFs still in the archive because of it. */
export function archivedExams(deps: ExamArchiveDeps = defaultExamArchiveDeps()): ArchivedExams {
	const cards = deps.study.readCards();
	const lessons = deps.chats.listChats().filter(notDeleted);
	const pdfs = deps.library.list().filter(notDeleted);
	const count = (items: readonly { archivedAt?: string; archivedByExam?: string }[], examId: string) => items.filter((i) => cameWithExam(i, examId)).length;
	const exams: ArchivedExamRow[] = [];
	for (const course of deps.study.readCourses()) {
		for (const e of course.exams ?? []) {
			if (!e.archivedAt) continue;
			exams.push({
				id: e.id,
				courseId: course.id,
				course: course.name,
				name: e.name,
				date: e.date,
				archivedAt: e.archivedAt,
				cards: count(cards.filter((c) => c.courseId === course.id), e.id),
				lessons: count(lessons, e.id),
				pdfs: count(pdfs, e.id),
			});
		}
	}
	exams.sort((a, b) => b.archivedAt.localeCompare(a.archivedAt) || a.name.localeCompare(b.name));
	return { exams };
}

/**
 * Put a PDF into the archive by hand, or bring it back (from the archive, whatever put it there). The cards made from it are not touched:
 * they are learned on. Unknown PDF: 404. Returns the saved record.
 */
export function setLectureArchived(id: string, archived: boolean, now: Date = new Date(), deps: Pick<ExamArchiveDeps, "library"> = defaultExamArchiveDeps()): LectureSource {
	const pdf = deps.library.get(id);
	if (!pdf) throw new StudyInputError("Unknown PDF", 404);
	const patch: Partial<LectureSource> = archived ? { archivedAt: pdf.archivedAt ?? now.toISOString() } : { archivedAt: undefined, archivedByExam: undefined };
	return deps.library.update(id, patch) ?? pdf;
}

/** The PDFs in the archive, the one put away last first. */
export function archivedLectures(deps: Pick<ExamArchiveDeps, "library"> = defaultExamArchiveDeps()): LectureSource[] {
	return deps.library
		.list()
		.filter((p) => p.archivedAt && !p.deletedAt)
		.sort((a, b) => (b.archivedAt ?? "").localeCompare(a.archivedAt ?? "") || a.title.localeCompare(b.title));
}
