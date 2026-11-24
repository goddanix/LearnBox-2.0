/**
 * The study day — shared by the review fold (fsrs.ts, which limits intervals by the days left on a review's day)
 * and the queue (study-queue.ts, which re-exports these).
 *
 * PURE: a moment in, a calendar day out. The runtime's local time zone decides what "day" means.
 */

/** The study day ends at 04:00 local time, like Anki: whoever learns after midnight is still in the same day. */
export const DAY_ROLLOVER_HOUR = 4;

const pad = (n: number): string => String(n).padStart(2, "0");
const fmt = (d: Date): string => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;

/** Local midnight of the study day that contains `d`. */
function studyDate(d: Date): Date {
	const day = d.getHours() < DAY_ROLLOVER_HOUR ? d.getDate() - 1 : d.getDate();
	return new Date(d.getFullYear(), d.getMonth(), day);
}

/** The study day "YYYY-MM-DD" of a moment. */
export function localDay(d: Date): string {
	return fmt(studyDate(d));
}

/** A study day plus `n` days ("2026-11-04", 1 → "2026-11-05"). */
export function addDays(day: string, n: number): string {
	const [y, m, d] = day.split("-").map(Number) as [number, number, number];
	return fmt(new Date(y, m - 1, d + n));
}

/** The last millisecond of the study day containing `d`. */
export function endOfStudyDay(d: Date): Date {
	const s = studyDate(d);
	return new Date(s.getFullYear(), s.getMonth(), s.getDate() + 1, DAY_ROLLOVER_HOUR, 0, 0, -1);
}
