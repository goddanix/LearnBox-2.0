import type { CourseColor } from "@/src/core";

/**
 * The classes of each course colour (Learnbox 2.0, 2026-11). Tailwind needs the class names written out in full, so the
 * palette lives here as literals: `head` tints the course card's head and the course page's head, `bar` fills the progress
 * bar, `dot` is the sidebar dot and the swatch, `text` colours small accents, `ring` outlines a chosen swatch.
 */
export const COURSE_STYLE: Record<CourseColor, { head: string; bar: string; dot: string; text: string; ring: string }> = {
	orange: { head: "bg-orange-500/15 border-orange-500/30", bar: "bg-orange-400", dot: "bg-orange-400", text: "text-orange-300", ring: "ring-orange-400" },
	aqua: { head: "bg-cyan-500/15 border-cyan-500/30", bar: "bg-cyan-400", dot: "bg-cyan-400", text: "text-cyan-300", ring: "ring-cyan-400" },
	violet: { head: "bg-violet-500/15 border-violet-500/30", bar: "bg-violet-400", dot: "bg-violet-400", text: "text-violet-300", ring: "ring-violet-400" },
	green: { head: "bg-emerald-500/15 border-emerald-500/30", bar: "bg-emerald-400", dot: "bg-emerald-400", text: "text-emerald-300", ring: "ring-emerald-400" },
	magenta: { head: "bg-fuchsia-500/15 border-fuchsia-500/30", bar: "bg-fuchsia-400", dot: "bg-fuchsia-400", text: "text-fuchsia-300", ring: "ring-fuchsia-400" },
	blue: { head: "bg-blue-500/15 border-blue-500/30", bar: "bg-blue-400", dot: "bg-blue-400", text: "text-blue-300", ring: "ring-blue-400" },
	yellow: { head: "bg-yellow-500/15 border-yellow-500/30", bar: "bg-yellow-400", dot: "bg-yellow-400", text: "text-yellow-300", ring: "ring-yellow-400" },
	red: { head: "bg-red-500/15 border-red-500/30", bar: "bg-red-400", dot: "bg-red-400", text: "text-red-300", ring: "ring-red-400" },
};

/** The colour of each kind of task's icon: cards blue, lessons violet, weak spots red, material green, exam practice amber. */
export const TASK_TONE = {
	cards: "bg-blue-500/15 text-blue-300",
	lesson: "bg-violet-500/15 text-violet-300",
	weak: "bg-red-500/15 text-red-300",
	material: "bg-emerald-500/15 text-emerald-300",
	exam: "bg-amber-500/15 text-amber-300",
} as const;

/** "in 2 days" / "tomorrow" / "today" for a course's days to the exam. */
export function daysLabel(days: number): string {
	return days <= 0 ? "today" : days === 1 ? "tomorrow" : `in ${days} days`;
}

/** An exam day as "Thu 12 Nov". */
export function examLabel(day: string): string {
	const d = new Date(`${day}T12:00:00`);
	return Number.isNaN(d.getTime()) ? day : d.toLocaleDateString("en-GB", { weekday: "short", day: "numeric", month: "short" });
}
