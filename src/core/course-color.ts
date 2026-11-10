/**
 * Course colours (Learnbox 2.0, 2026-11): every course has one of eight colours — the head of its card on the Today
 * page, its progress bar, its dot in the sidebar. A course without a stored colour takes one by its place in the
 * course list, so the first courses differ from each other without anyone choosing; a stored colour (picked on the
 * course page) wins. Pure: the names only — the screens map them to classes.
 */

import type { StudyCourse } from "./contracts/study.ts";

export const COURSE_COLORS = ["orange", "aqua", "violet", "green", "magenta", "blue", "yellow", "red"] as const;
export type CourseColor = (typeof COURSE_COLORS)[number];

export function isCourseColor(value: unknown): value is CourseColor {
	return typeof value === "string" && (COURSE_COLORS as readonly string[]).includes(value);
}

/** The course's colour: the stored one, else the palette colour of its place in the course list. */
export function courseColor(course: Pick<StudyCourse, "color">, index: number): CourseColor {
	if (isCourseColor(course.color)) return course.color;
	return COURSE_COLORS[((index % COURSE_COLORS.length) + COURSE_COLORS.length) % COURSE_COLORS.length]!;
}
