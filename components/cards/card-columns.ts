import { CARD_SORT_KEYS, daysUntil, localDay } from "@/src/core";
import type { CardRow, CardSortDir, CardSortKey } from "@/src/core";

/** One column of the Cards table: its label, its width in px, and whether it is a number (right-aligned). */
export interface CardColumn {
	key: CardSortKey;
	label: string;
	width: number;
	numeric?: boolean;
}

export const CARD_COLUMNS: readonly CardColumn[] = [
	{ key: "question", label: "Question", width: 300 },
	{ key: "answer", label: "Answer", width: 240 },
	{ key: "course", label: "Course", width: 130 },
	{ key: "subdeck", label: "Subdeck", width: 130 },
	{ key: "exams", label: "Exams", width: 150 },
	{ key: "kind", label: "Kind", width: 84 },
	{ key: "tags", label: "Tags", width: 180 },
	{ key: "status", label: "Status", width: 96 },
	{ key: "due", label: "Due", width: 104 },
	{ key: "reps", label: "Reps", width: 64, numeric: true },
	{ key: "lapses", label: "Lapses", width: 72, numeric: true },
	{ key: "source", label: "Source", width: 200 },
	{ key: "tier", label: "Tier", width: 64 },
	{ key: "created", label: "Created", width: 110 },
];

/** What the table shows until the learner chooses (all 14 can be switched on in the column menu). */
export const DEFAULT_COLUMNS: readonly CardSortKey[] = ["question", "answer", "course", "subdeck", "exams", "status", "due", "tier"];

const COLUMNS_KEY = "lh:cards-columns";
const SORT_KEY = "lh:cards-sort";

/** The chosen columns, in the table's own order (never the order they were switched on). Anything unusable falls back to the default. */
export function cleanColumns(raw: unknown): CardSortKey[] {
	if (!Array.isArray(raw)) return [...DEFAULT_COLUMNS];
	const chosen = new Set(raw.filter((k): k is CardSortKey => (CARD_SORT_KEYS as readonly string[]).includes(k as string)));
	const ordered = CARD_COLUMNS.map((c) => c.key).filter((k) => chosen.has(k));
	return ordered.length > 0 ? ordered : [...DEFAULT_COLUMNS];
}

export function loadColumns(): CardSortKey[] {
	try {
		return cleanColumns(JSON.parse(localStorage.getItem(COLUMNS_KEY) ?? "null"));
	} catch {
		return [...DEFAULT_COLUMNS];
	}
}

export function saveColumns(keys: readonly CardSortKey[]): void {
	try {
		localStorage.setItem(COLUMNS_KEY, JSON.stringify(keys));
	} catch {
		// private mode / full storage: the choice just does not persist
	}
}

export interface CardSort {
	key: CardSortKey;
	dir: CardSortDir;
}

export const DEFAULT_SORT: CardSort = { key: "created", dir: "desc" };

export function loadSort(): CardSort {
	try {
		const raw = JSON.parse(localStorage.getItem(SORT_KEY) ?? "null") as Partial<CardSort> | null;
		if (raw && (CARD_SORT_KEYS as readonly string[]).includes(raw.key as string) && (raw.dir === "asc" || raw.dir === "desc")) return { key: raw.key as CardSortKey, dir: raw.dir };
	} catch {
		// fall through
	}
	return DEFAULT_SORT;
}

export function saveSort(sort: CardSort): void {
	try {
		localStorage.setItem(SORT_KEY, JSON.stringify(sort));
	} catch {
		// the choice just does not persist
	}
}

/** A click on a column head: the same column flips the direction, a new one starts the way that reads naturally (text and dates up, numbers and "newest" down). */
export function nextSort(current: CardSort, key: CardSortKey): CardSort {
	if (current.key === key) return { key, dir: current.dir === "asc" ? "desc" : "asc" };
	return { key, dir: key === "created" || key === "reps" || key === "lapses" ? "desc" : "asc" };
}

// ─── cells ───────────────────────────────────────────────────────────────────

/** The Status cell: paused and buried win over the learning stage. */
export function statusLabel(r: Pick<CardRow, "status" | "paused" | "buried">): string {
	if (r.paused) return "Paused";
	if (r.buried) return "Buried";
	return { new: "New", learning: "Learning", relearning: "Relearning", review: "Review" }[r.status];
}

/** The Due cell: "Today", "3d overdue", "Tomorrow", "in 5d"; a card never answered has none. */
export function dueLabel(due: string | null, now: Date): { text: string; overdue: boolean } {
	if (due === null) return { text: "—", overdue: false };
	const days = daysUntil(localDay(new Date(due)), localDay(now));
	if (days < 0) return { text: `${-days}d overdue`, overdue: true };
	if (days === 0) return { text: "Today", overdue: false };
	if (days === 1) return { text: "Tomorrow", overdue: false };
	return { text: `in ${days}d`, overdue: false };
}

/** The Tier cell: the tier number, a star for core knowledge, a dash when not set. */
export function tierLabel(r: Pick<CardRow, "tier" | "core">): string {
	const tier = r.tier === null ? "—" : String(r.tier);
	return r.core ? `★ ${tier}` : tier;
}

const KIND_LABEL: Record<CardRow["kind"], string> = { basic: "Basic", cloze: "Cloze", occlusion: "Occlusion", mcq: "MCQ" };
export const kindLabel = (kind: CardRow["kind"]): string => KIND_LABEL[kind];

/** "12 Nov 2026". */
export function dateLabel(iso: string): string {
	const d = new Date(iso);
	return Number.isNaN(d.getTime()) ? "" : d.toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" });
}

/** The cell text of a column, for sorting-independent display and the tests. */
export function cellText(r: CardRow, key: CardSortKey, now: Date): string {
	switch (key) {
		case "question":
			return r.question;
		case "answer":
			return r.answer;
		case "course":
			return r.course;
		case "subdeck":
			return r.subdeck;
		case "exams":
			return r.exams.join(", ");
		case "kind":
			return kindLabel(r.kind);
		case "tags":
			return r.tags.join(", ");
		case "status":
			return statusLabel(r);
		case "due":
			return dueLabel(r.due, now).text;
		case "reps":
			return String(r.reps);
		case "lapses":
			return String(r.lapses);
		case "source":
			return r.source;
		case "tier":
			return tierLabel(r);
		case "created":
			return dateLabel(r.createdAt);
	}
}
