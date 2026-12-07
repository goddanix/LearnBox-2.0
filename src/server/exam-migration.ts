/**
 * The one-time change of course dates into exams (Learnbox 2.0, 2026-12; the owner's choice on 2026-12-07).
 *
 * Courses have no date any more. A course that still carries one (`deadline`) is changed once, at the first start of this version:
 *  - a date after EXAM_CUTOFF becomes the exam "<course> exam" on that day, with the course's buffer days; the course's PDFs and
 *    lessons are for it from then on (so their cards inherit it, and new cards made from them join it), and every live card of the
 *    course that does not belong to it that way gets it as its own;
 *  - an earlier date is dropped, nothing else changes (nothing is archived).
 * Before anything is written, the records it may change (the course and card ledgers, the PDFs' and lessons' records) are copied into
 * a new folder beside the data folder. A course without a date is never touched, so a second start changes nothing.
 */

import * as fs from "node:fs";
import * as path from "node:path";
import { courseWithExam, examFromCourseDate, cardExamIds } from "../core/exams.ts";
import type { ChatStore, CreateStore, LibraryStore, StudyStore } from "../core/ports.ts";
import { resyncInheritedExams } from "./exam-inheritance.ts";
import { newExamId } from "./exams.ts";
import { listLecturesWithCourses } from "./library-course.ts";

/** Dates up to this day are dropped; later ones become exams (Anatomy, 11 Dec, becomes one; Biology, Biophysics and Czech do not). */
export const EXAM_CUTOFF = "2026-12-07";

export interface ExamMigrationDeps {
	study: StudyStore;
	library: LibraryStore;
	chats: Pick<ChatStore, "getChat" | "listChats" | "setChatExams">;
	create: CreateStore;
	/** The data folder; the backup goes beside it. */
	dataDir: string;
	studyFiles: { courses: string; cards: string };
	chatsDir: string;
}

export interface ExamMigrationReport {
	/** Course names whose date became an exam, and those whose date was dropped. */
	converted: string[];
	dropped: string[];
	backupDir?: string;
}

const pad = (n: number) => String(n).padStart(2, "0");
const stamp = (d: Date) => `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}`;

/** Copy the files the change may touch into `dir` (new): the two ledgers, every PDF's record (not the PDF) and every lesson record. */
function backUp(dir: string, deps: ExamMigrationDeps): void {
	fs.mkdirSync(path.join(dir, "study"), { recursive: true });
	for (const file of [deps.studyFiles.courses, deps.studyFiles.cards]) {
		if (fs.existsSync(file)) fs.copyFileSync(file, path.join(dir, "study", path.basename(file)));
	}
	const libraryDir = path.join(deps.dataDir, "library");
	if (fs.existsSync(libraryDir)) {
		for (const id of fs.readdirSync(libraryDir)) {
			const meta = path.join(libraryDir, id, "meta.json");
			if (!fs.existsSync(meta)) continue;
			fs.mkdirSync(path.join(dir, "library", id), { recursive: true });
			fs.copyFileSync(meta, path.join(dir, "library", id, "meta.json"));
		}
	}
	if (fs.existsSync(deps.chatsDir)) {
		fs.mkdirSync(path.join(dir, "chats"), { recursive: true });
		for (const f of fs.readdirSync(deps.chatsDir)) if (f.endsWith(".json")) fs.copyFileSync(path.join(deps.chatsDir, f), path.join(dir, "chats", f));
	}
}

/** Change every course that still has a date (see the file comment). Does nothing — and backs nothing up — when none has one. */
export function migrateCourseDates(deps: ExamMigrationDeps, now: Date = new Date()): ExamMigrationReport {
	const dated = deps.study.readCourses().filter((c) => c.deadline !== undefined);
	if (dated.length === 0) return { converted: [], dropped: [] };
	const backupDir = path.join(path.dirname(deps.dataDir), `data-backup-vor-pruefungen-${stamp(now)}`);
	backUp(backupDir, deps);

	const report: ExamMigrationReport = { converted: [], dropped: [], backupDir };
	for (const course of dated) {
		const exam = course.deadline! > EXAM_CUTOFF ? examFromCourseDate(course, newExamId(), now) : null;
		deps.study.upsertCourse(courseWithExam(course, exam));
		if (!exam) {
			report.dropped.push(course.name);
			continue;
		}
		report.converted.push(course.name);
		for (const pdf of listLecturesWithCourses(deps)) {
			if (pdf.courseId === course.id && !pdf.exams?.includes(exam.id)) deps.library.update(pdf.id, { exams: [...(pdf.exams ?? []), exam.id] });
		}
		for (const lesson of deps.chats.listChats()) {
			if (lesson.kind === "teach" && lesson.courseId === course.id) deps.chats.setChatExams(lesson.id, [...(lesson.exams ?? []), exam.id]);
		}
		resyncInheritedExams(deps.study, deps, (c) => c.courseId === course.id);
		const missing = deps.study.readCards().filter((c) => c.courseId === course.id && !cardExamIds(c).includes(exam.id));
		if (missing.length > 0) deps.study.upsertCards(missing.map((c) => ({ ...c, exams: [...(c.exams ?? []), exam.id] })));
	}
	return report;
}

/** The change on the live data folder (run once per server start, from instrumentation.ts); a failure is logged, never thrown. */
export async function migrateStoredCourseDates(): Promise<void> {
	try {
		const { PATHS, STUDY_FILES } = await import("../../config.ts");
		const { stores } = await import("./stores.ts");
		const report = migrateCourseDates({
			study: stores.studyStore,
			library: stores.libraryStore,
			chats: stores.chatStore,
			create: stores.createStore,
			dataDir: PATHS.data,
			studyFiles: STUDY_FILES,
			chatsDir: PATHS.chats,
		});
		if (report.backupDir) {
			console.info(`[exams] course dates changed: exams for ${report.converted.join(", ") || "none"}; dropped for ${report.dropped.join(", ") || "none"}; backup in ${report.backupDir}`);
		}
	} catch (e) {
		console.warn(`[exams] the course dates were not changed into exams: ${e instanceof Error ? e.message : String(e)}`);
	}
}
