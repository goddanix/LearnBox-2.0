/**
 * Which course a library PDF belongs to (Learnbox 2.0, 2026-11). A PDF has a course (`courseId`) and, optionally, a subdeck
 * of it. `courseId` undefined means "never decided": the PDF then takes the course of the flashcard jobs made from it (the
 * newest one that has a course). `null` means the learner chose "no course" and stays. Pure: the server and the screens
 * read the same decision from here.
 */

import type { CreateJob, CreateJobSummary } from "./contracts/create.ts";
import type { LectureSource } from "./contracts/library.ts";

/** The course of the newest cards job made from the PDF that has one, or undefined. */
export function courseFromJobs(lectureId: string, jobs: readonly CreateJob[]): string | undefined {
	let best: { at: string; courseId: string } | undefined;
	for (const j of jobs) {
		if (j.kind !== "cards" || j.lectureId !== lectureId || !j.courseId) continue;
		if (!best || j.createdAt > best.at) best = { at: j.createdAt, courseId: j.courseId };
	}
	return best?.courseId;
}

/** The PDFs that belong to a course, in the order given. */
export function lecturesOfCourse(courseId: string, lectures: readonly LectureSource[]): LectureSource[] {
	return lectures.filter((l) => l.courseId === courseId);
}

/** Does the PDF still need flashcards? No cards job was ever made from it (a finished, stopped or failed one all count as made). */
export function needsCards(lectureId: string, jobs: readonly Pick<CreateJobSummary, "kind" | "lectureId">[]): boolean {
	return !jobs.some((j) => j.kind === "cards" && j.lectureId === lectureId);
}

/** A PDF of a course as the course page lists it. */
export interface CourseLecture {
	id: string;
	title: string;
	pages: number | null;
	/** The subdeck the PDF is for (its cards land there unless sorted elsewhere). */
	subdeck?: string;
	/** No flashcards were made from it yet. */
	needsCards: boolean;
	/** The ids of the course's exams the PDF is for (its cards belong to them too). */
	exams: string[];
}

/** The course's PDFs for its page, in the order given. */
export function courseLectures(courseId: string, lectures: readonly LectureSource[], jobs: readonly Pick<CreateJobSummary, "kind" | "lectureId">[]): CourseLecture[] {
	return lecturesOfCourse(courseId, lectures).map((l) => ({
		id: l.id,
		title: l.title,
		pages: l.pages,
		...(l.subdeck ? { subdeck: l.subdeck } : {}),
		needsCards: needsCards(l.id, jobs),
		exams: l.exams ?? [],
	}));
}
