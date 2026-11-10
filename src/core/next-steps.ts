/**
 * The guided next steps (Learnbox 2.0, 2026-11, workflow slice 3): after each piece of work the screen offers the step that
 * usually follows — pure rules here, the buttons are in the views. Today's plan decides what is due; these decide what comes
 * AFTER a study session.
 */

import { LESSON_CARDS_MAX } from "./contracts/study-link.ts";
import type { StudyCourseSummary } from "./contracts/study.ts";

/** Cards waiting in a course's queue right now (new, learning and due). */
const waiting = (c: StudyCourseSummary): number => c.counts.new + c.counts.learning + c.counts.review;

/**
 * The course to go on with once the current one is done for today: of the OTHER courses with cards waiting, the one whose exam
 * is nearest (a course without an exam ahead comes after those); equal ranks keep the list's own order. None: null.
 */
export function nextCourseToStudy(courses: readonly StudyCourseSummary[], currentId: string): StudyCourseSummary | null {
	const rank = (c: StudyCourseSummary) => (c.daysLeft === null ? Number.POSITIVE_INFINITY : c.daysLeft);
	let best: StudyCourseSummary | null = null;
	for (const c of courses) {
		if (c.id === currentId || waiting(c) === 0) continue;
		if (best === null || rank(c) < rank(best)) best = c;
	}
	return best;
}

/** The cards answered "Again" in a session, once each in the order they were first missed, with the ones undone left out. */
export function missedCards(answers: ReadonlyArray<{ cardId: string; grade: number }>): string[] {
	return [...new Set(answers.filter((a) => a.grade === 1).map((a) => a.cardId))];
}

/** The link that starts a lesson on the cards missed in a session (at most LESSON_CARDS_MAX), or null when nothing was missed. */
export function lessonOnMistakesHref(courseId: string, missed: readonly string[]): string | null {
	if (missed.length === 0) return null;
	return `/chat/new?course=${encodeURIComponent(courseId)}&cards=${missed.slice(0, LESSON_CARDS_MAX).map(encodeURIComponent).join(",")}`;
}
