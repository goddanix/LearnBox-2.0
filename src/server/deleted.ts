/**
 * "Deleted", the server side (Learnbox 2.0, 2026-12): the trash for cards, lessons, PDFs and practice quizzes. A deleted card is a tombstone in the study
 * ledger (src/store/study.ts), a deleted lesson or PDF keeps its record and carries `deletedAt` (and is hidden from every list); what the
 * learner deleted when, and why, is the log in data/study/deletions.jsonl (src/store/deletions.ts, folded by core/deletions.ts). Restoring
 * brings an item back; "delete for good" ends it: a card's tombstone stays but the app offers no restore afterwards, a lesson goes through
 * DELETE /api/chats/:id (graph question included), a PDF through DELETE /api/library/:id (its cards stay), a practice quiz by removing its file (the cards adopted from it stay).
 *
 * Machine deletions (the gap editor, redraw, imports, undo internals) never come here: only the paths that name a cause are logged.
 */

import { ROW_TEXT_CAP } from "../core/card-browse.ts";
import type { LectureSource } from "../core/contracts/library.ts";
import { DELETION_CAUSE_LABELS, type DeletedGroup, type DeletedList, type DeletedRef } from "../core/contracts/deleted.ts";
import type { ChatStore, DeletionLog, LibraryStore, StudyStore } from "../core/ports.ts";
import { StudyInputError } from "../core/study-engine.ts";
import { cardFaces, plainText } from "../core/study-link.ts";
import { quizTitle } from "../core/quiz.ts";
import { quizStore, type QuizStore } from "../store/quizzes.ts";
import { requireSettledQuiz } from "./create-quiz.ts";
import { runningWorkBlocker, type ChatDeleteOutcome } from "./chats.ts";
import { listLecturesWithCourses } from "./library-course.ts";
import { removeLecture } from "./library.ts";
import { stores } from "./stores.ts";

export interface DeletedDeps {
	study: StudyStore;
	chats: Pick<ChatStore, "getChat" | "setChatDeleted">;
	library: Pick<LibraryStore, "get" | "update">;
	deletions: DeletionLog;
	quizzes: QuizStore;
}

export const defaultDeletedDeps = (): DeletedDeps => ({ study: stores.studyStore, chats: stores.chatStore, library: stores.libraryStore, deletions: stores.deletionLog, quizzes: quizStore });

/** What PUT /api/chats/:id/deleted answers: the refusals carry the status the route sends. */
export type LessonDeleteOutcome = { ok: true; deleted: boolean } | Exclude<Extract<ChatDeleteOutcome, { ok: false }>, { status: 503 }>;

/**
 * Move a lesson to Deleted, or bring it back. The same running-work gate as deleting it for good (a turn in flight or a background job:
 * 409); unlike that it does not touch the lesson's extraction or its knowledge in the graph — nothing is removed, so there is nothing to
 * wind down (and no 503). Logs a `lesson` deletion with the lesson's course, or `restored`.
 */
export function setLessonDeleted(chatId: string, deleted: boolean, now: Date = new Date(), deps: DeletedDeps = defaultDeletedDeps()): LessonDeleteOutcome {
	const chat = deps.chats.getChat(chatId);
	if (!chat) return { ok: false, status: 404, code: "not_found", error: "No such session" };
	if (deleted) {
		if (chat.deletedAt) return { ok: true, deleted: true }; // deleting twice keeps the first stamp and does not log again
		const blocker = runningWorkBlocker(chatId);
		if (blocker) return blocker;
		deps.chats.setChatDeleted(chatId, true);
		deps.deletions.logDeleted({ cause: "lesson", lessons: [{ id: chatId, courseId: chat.courseId }] }, now);
	} else {
		if (!chat.deletedAt) return { ok: true, deleted: false };
		deps.chats.setChatDeleted(chatId, false);
		deps.deletions.logRestored({ lessons: [chatId] }, now);
	}
	return { ok: true, deleted };
}

/** Move a PDF to Deleted, or bring it back. The cards made from it are not touched. Unknown PDF: 404. Returns the saved record. */
export function setLectureDeleted(id: string, deleted: boolean, now: Date = new Date(), deps: DeletedDeps = defaultDeletedDeps()): LectureSource {
	const pdf = deps.library.get(id);
	if (!pdf) throw new StudyInputError("Unknown PDF", 404);
	if (deleted === Boolean(pdf.deletedAt)) return pdf;
	// the PDF's course as the library shows it (a PDF whose course was never decided takes that of its card jobs)
	const course = listLecturesWithCourses().find((l) => l.id === id)?.courseId ?? pdf.courseId;
	const saved = deps.library.update(id, { deletedAt: deleted ? now.toISOString() : undefined }) ?? pdf;
	if (deleted) deps.deletions.logDeleted({ cause: "pdf", pdfs: [{ id, courseId: course ?? undefined }] }, now);
	else deps.deletions.logRestored({ pdfs: [id] }, now);
	return saved;
}

/**
 * Move a practice quiz to Deleted, or bring it back. A run still being written cannot be deleted (409). Nothing is removed and the cards
 * adopted from it are not touched; a run that was in the archive keeps its stamp, so it comes back into the archive. Logs a `quiz` deletion
 * with the run's course, or `restored`.
 */
export function setQuizDeleted(id: string, deleted: boolean, now: Date = new Date(), deps: DeletedDeps = defaultDeletedDeps()): { deleted: boolean } {
	const run = requireSettledQuiz(id, deps);
	if (deleted === Boolean(run.deletedAt)) return { deleted };
	deps.quizzes.update(id, (r) => {
		if (deleted) r.deletedAt = now.toISOString();
		else delete r.deletedAt;
	});
	if (deleted) deps.deletions.logDeleted({ cause: "quiz", quizzes: [{ id, courseId: run.courseId }] }, now);
	else deps.deletions.logRestored({ quizzes: [id] }, now);
	return { deleted };
}

const NO_COURSE = "No course";

/** The one-line question of a card, the way the Cards screen shows it. */
function questionOf(card: Parameters<typeof cardFaces>[0]): string {
	const text = plainText(cardFaces(card).front);
	return text.length > ROW_TEXT_CAP ? `${text.slice(0, ROW_TEXT_CAP - 1).trimEnd()}…` : text;
}

/**
 * Everything waiting in Deleted: one group per deletion action AND course (an action over two courses gives two groups; items without a
 * course form a group with `courseId: null`), the newest action first. An item that is not deleted any more (its tombstone or `deletedAt`
 * is gone, or the lesson was removed some other way) is left out, and a group left empty with it.
 */
export function deletedList(deps: DeletedDeps = defaultDeletedDeps()): DeletedList {
	const entries = deps.deletions.readEntries();
	const courses = new Map(deps.study.readCourses().map((c) => [c.id, c.name]));
	const cards = new Map(deps.study.readRemovedCards(entries.flatMap((e) => e.cards.map((c) => c.id))).map((c) => [c.id, c]));
	const groups: DeletedGroup[] = [];
	for (const entry of entries) {
		const byCourse = new Map<string | null, DeletedGroup>();
		const group = (ref: DeletedRef): DeletedGroup => {
			const courseId = ref.courseId ?? null;
			let g = byCourse.get(courseId);
			if (!g) {
				g = { deletionId: entry.id, at: entry.at, cause: entry.cause, causeLabel: DELETION_CAUSE_LABELS[entry.cause], courseId, course: courseId === null ? NO_COURSE : (courses.get(courseId) ?? courseId), cards: [], lessons: [], pdfs: [], quizzes: [] };
				byCourse.set(courseId, g);
			}
			return g;
		};
		for (const ref of entry.cards) {
			const card = cards.get(ref.id);
			if (card) group(ref).cards.push({ id: ref.id, question: questionOf(card) });
		}
		for (const ref of entry.lessons) {
			const chat = deps.chats.getChat(ref.id);
			if (chat?.deletedAt) group(ref).lessons.push({ id: ref.id, title: chat.title });
		}
		for (const ref of entry.pdfs) {
			const pdf = deps.library.get(ref.id);
			if (pdf?.deletedAt) group(ref).pdfs.push({ id: ref.id, title: pdf.title });
		}
		for (const ref of entry.quizzes) {
			const run = deps.quizzes.read(ref.id);
			if (run?.deletedAt) group(ref).quizzes.push({ id: ref.id, title: quizTitle(run.scope, run.createdAt) });
		}
		// a course's groups by name, "No course" last
		groups.push(...[...byCourse.values()].sort((a, b) => (a.courseId === null ? 1 : 0) - (b.courseId === null ? 1 : 0) || a.course.localeCompare(b.course)));
	}
	return { groups };
}

/** A list of ids from a request body: absent = none; anything but strings is a 400. */
function idList(raw: unknown, name: string): string[] {
	if (raw === undefined || raw === null) return [];
	if (!Array.isArray(raw) || !raw.every((v) => typeof v === "string" && v !== "")) throw new StudyInputError(`${name} must be a list of ids`, 400);
	return [...new Set(raw as string[])];
}

export interface DeletedChanged {
	cards: number;
	lessons: number;
	pdfs: number;
	quizzes: number;
}

/**
 * Bring things back from Deleted: `{ cards?, lessons?, pdfs?, quizzes? }` (ids). A card comes back exactly as it was (its reviews never left), a lesson,
 * PDF or practice quiz loses its `deletedAt` (a quiz that was archived before comes back into the archive). Ids that are not deleted are skipped. Returns how many of each came back; they leave the list.
 */
export function restoreDeleted(input: Record<string, unknown>, now: Date = new Date(), deps: DeletedDeps = defaultDeletedDeps()): DeletedChanged {
	const cards = idList(input.cards, "cards");
	const lessons = idList(input.lessons, "lessons");
	const pdfs = idList(input.pdfs, "pdfs");
	const quizzes = idList(input.quizzes, "quizzes");
	if (cards.length + lessons.length + pdfs.length + quizzes.length === 0) throw new StudyInputError("Give cards, lessons, pdfs and/or quizzes to restore", 400);
	const backCards = deps.study.restoreCards(cards);
	const backLessons = lessons.filter((id) => deps.chats.getChat(id)?.deletedAt);
	for (const id of backLessons) deps.chats.setChatDeleted(id, false);
	const backPdfs = pdfs.filter((id) => deps.library.get(id)?.deletedAt);
	for (const id of backPdfs) deps.library.update(id, { deletedAt: undefined });
	const backQuizzes = quizzes.filter((id) => deps.quizzes.read(id)?.deletedAt);
	for (const id of backQuizzes) deps.quizzes.update(id, (r) => void delete r.deletedAt);
	deps.deletions.logRestored({ cards: backCards, lessons: backLessons, pdfs: backPdfs, quizzes: backQuizzes }, now);
	return { cards: backCards.length, lessons: backLessons.length, pdfs: backPdfs.length, quizzes: backQuizzes.length };
}

/**
 * Delete cards, PDFs and practice quizzes for good: `{ cards?, pdfs?, quizzes? }`. A card's tombstone stays in the ledger (its reviews stay too) but it leaves the list
 * and the app offers no restore afterwards; a PDF is removed with its pages (its cards stay); a quiz's file is removed with its questions and answers (the cards adopted from it stay). Only things that ARE in Deleted are touched —
 * a live card, PDF or quiz is skipped. Lessons are deleted for good only through DELETE /api/chats/:id (it asks what happens to their knowledge): 400 here.
 */
export function purgeDeleted(input: Record<string, unknown>, now: Date = new Date(), deps: DeletedDeps = defaultDeletedDeps()): { cards: number; pdfs: number; quizzes: number } {
	if (input.lessons !== undefined) throw new StudyInputError("Lessons are deleted for good through DELETE /api/chats/:id", 400);
	const cards = idList(input.cards, "cards");
	const pdfs = idList(input.pdfs, "pdfs");
	const quizzes = idList(input.quizzes, "quizzes");
	if (cards.length + pdfs.length + quizzes.length === 0) throw new StudyInputError("Give cards, pdfs and/or quizzes to delete for good", 400);
	const gone = deps.study.readRemovedCards(cards).map((c) => c.id);
	const goneQuizzes = quizzes.filter((id) => deps.quizzes.read(id)?.deletedAt);
	for (const id of goneQuizzes) deps.quizzes.remove(id);
	deps.deletions.logPurged({ cards: gone, quizzes: goneQuizzes }, now);
	const doomed = pdfs.filter((id) => deps.library.get(id)?.deletedAt);
	for (const id of doomed) removeLecture(id); // logs the PDF as purged
	return { cards: gone.length, pdfs: doomed.length, quizzes: goneQuizzes.length };
}
