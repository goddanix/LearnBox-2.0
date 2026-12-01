/**
 * Figures of the lecture PDFs inside a lesson (Learnbox 2.0, 2026-12). The rules, owner-approved:
 * - The teacher places a figure next to its explanation: `![caption](figure:<lecture>/<page>/<n>)`.
 * - A teacher message that cites a page with figures but shows none gets them attached: at most two, each figure only once on its own.
 * - Questions carry no figure; after the answer the figures of the question's pages appear with the feedback (names are printed in them).
 * - Several lectures: a figure is attached only where the page is unambiguous.
 * Everything here is pure: the figures themselves are cut out by server/lecture-figures.ts.
 */

import type { LectureFigure } from "./contracts/jobs.ts";
import type { LectureContextData } from "./contracts/library.ts";
import type { Box } from "./contracts/page-layout.ts";
import { parsePageSpec } from "./lecture-coverage.ts";

export const MAX_FIGURES_PER_MESSAGE = 2;
export const MAX_FIGURE_LABELS = 12;
const MAX_LABEL_CHARS = 60;
const MAX_CITED_RANGE = 30;

/** What a lesson shows: the figure, who it belongs to and the teacher's caption (empty when the app attached it). */
export interface ShownFigure {
	lecture: string;
	page: number;
	n: number;
	caption: string;
	/** Title of the lecture, for the line under the picture. */
	title: string;
}

export const figureKey = (f: { lecture: string; page: number; n: number }): string => `${f.lecture}/${f.page}/${f.n}`;

/** One address segment naming a figure (the phone's route): `<lecture>.<page>.<n>`. */
export const figureName = (f: { lecture: string; page: number; n: number }): string => `${f.lecture}.${f.page}.${f.n}`;

export function parseFigureName(name: string): { lecture: string; page: number; n: number } | null {
	const m = /^([A-Za-z0-9_-]+)\.([1-9]\d{0,4})\.([1-9]\d{0,2})$/.exec(name);
	return m ? { lecture: m[1]!, page: Number(m[2]), n: Number(m[3]) } : null;
}

// ─── references in the teacher's text ───────────────────────────────────────

const REF = /!\[([^\]\n]*)\]\(figure:([A-Za-z0-9_-]+)\/(\d{1,5})\/(\d{1,3})\)/g;
/** A reference still being written at the end of a streaming message: not shown as raw text. */
const OPEN_REF = /!\[[^\]\n]*(\](\((f(i(g(u(r(e(:[^)\s]*)?)?)?)?)?)?)?)?)?$/;

export type FigureSegment = { kind: "text"; text: string } | { kind: "figure"; lecture: string; page: number; n: number; caption: string };

/** The message cut at its figure references; text pieces that are only blank space are left out. */
export function splitFigureRefs(text: string, streaming = false): FigureSegment[] {
	const out: FigureSegment[] = [];
	const push = (piece: string) => {
		if (piece.trim() !== "") out.push({ kind: "text", text: piece });
	};
	let from = 0;
	for (const m of text.matchAll(REF)) {
		push(text.slice(from, m.index));
		out.push({ kind: "figure", caption: m[1]!.trim(), lecture: m[2]!, page: Number(m[3]), n: Number(m[4]) });
		from = m.index + m[0].length;
	}
	const rest = text.slice(from);
	push(streaming ? rest.replace(OPEN_REF, "") : rest);
	return out;
}

/** The text with each reference replaced by a short note, for places that cannot show pictures (the Markdown export). */
export function figureRefsAsText(text: string): string {
	return text.replace(REF, (_all, caption: string, _lecture: string, page: string) => `*[Figure, p. ${page}${caption.trim() ? `: ${caption.trim()}` : ""}]*`);
}

// ─── page citations ─────────────────────────────────────────────────────────

const NUM = String.raw`\d{1,5}(?:\s*[-–]\s*\d{1,5})?`;
/** "p. 12", "page 12-14" — one page or one range. */
const ONE = new RegExp(String.raw`\b(?:p\.|page)\s*(${NUM})`, "gi");
/** "pp. 12, 14 and 15" — only the plural takes a list ("p. 12, 3 of them" is one page). */
const MANY = new RegExp(String.raw`\b(?:pp\.|pages)\s*(${NUM}(?:\s*(?:,|&|and)\s*(?:pp?\.\s*)?${NUM})*)`, "gi");

/** The pages a text cites, in the order it names them. */
export function citedPages(text: string): number[] {
	const found: Array<{ at: number; spec: string }> = [];
	for (const re of [ONE, MANY]) for (const m of text.matchAll(re)) found.push({ at: m.index, spec: m[1]! });
	const pages = new Set<number>();
	for (const { spec } of found.sort((a, b) => a.at - b.at)) {
		for (const part of spec.split(/\s*(?:,|&|and)\s*/i)) {
			const list = parsePageSpec(part);
			if (!list || list.length > MAX_CITED_RANGE) continue;
			for (const p of list) pages.add(p);
		}
	}
	return [...pages];
}

// ─── what the lesson knows ──────────────────────────────────────────────────

export interface FigureLecture {
	id: string;
	title: string;
	/** Pages of the chosen topics. */
	pages: ReadonlySet<number>;
}

interface MessageLike {
	role?: string;
	customType?: string;
	details?: unknown;
}

/** The lectures of a lesson, in the order of the pick (`L1`, `L2`, … in the tools' topic keys). */
export function figureLectures(message: unknown): FigureLecture[] | null {
	const m = message as MessageLike;
	if (m?.role !== "custom" || m.customType !== "lecture-context") return null;
	const lectures = (m.details as LectureContextData | null)?.lectures ?? [];
	return lectures.map((l) => {
		const pages = new Set<number>();
		for (const t of l.topics ?? []) for (let p = t.pageStart; p <= t.pageEnd; p++) pages.add(p);
		return { id: l.id, title: l.title, pages };
	});
}

/** The figures a finished lecture read brought along. */
export function figuresOfRead(message: unknown): LectureFigure[] {
	const m = message as MessageLike;
	if (m?.role !== "custom" || m.customType !== "subagent-steer") return [];
	const details = m.details as { kind?: string; result?: { figures?: LectureFigure[] } } | undefined;
	return details?.kind === "pdf" && Array.isArray(details.result?.figures) ? details.result.figures : [];
}

/** The state a lesson's transcript builds up, message by message: which figures exist so far and which were shown. */
export interface FigureBook {
	lectures: FigureLecture[];
	/** key → figure, for every read so far. */
	known: Map<string, LectureFigure>;
	shown: Set<string>;
}

export const emptyFigureBook = (): FigureBook => ({ lectures: [], known: new Map(), shown: new Set() });

/** Take a marker message into the book (the lecture pick, or a finished read). Figures of PDFs outside the pick are left out. */
export function recordFigures(book: FigureBook, message: unknown): void {
	const lectures = figureLectures(message);
	if (lectures) book.lectures = lectures;
	for (const f of figuresOfRead(message)) {
		if (book.lectures.some((l) => l.id === f.lecture)) book.known.set(figureKey(f), f);
	}
}

function shownFigure(book: FigureBook, f: { lecture: string; page: number; n: number }, caption: string): ShownFigure {
	book.shown.add(figureKey(f));
	return { lecture: f.lecture, page: f.page, n: f.n, caption, title: book.lectures.find((l) => l.id === f.lecture)?.title ?? "" };
}

/** A reference the teacher wrote; null when the lesson has no such figure (a made-up reference shows nothing). */
export function placedFigure(book: FigureBook, ref: { lecture: string; page: number; n: number; caption: string }): ShownFigure | null {
	return book.known.has(figureKey(ref)) ? shownFigure(book, ref, ref.caption) : null;
}

/** The figures of one page, when the page can only mean one lecture. */
function figuresOnPage(book: FigureBook, page: number, lecture?: string): LectureFigure[] {
	let owner = lecture;
	if (!owner) {
		const owners = book.lectures.length === 1 ? book.lectures : book.lectures.filter((l) => l.pages.has(page));
		if (owners.length !== 1) return [];
		owner = owners[0]!.id;
	}
	return [...book.known.values()].filter((f) => f.lecture === owner && f.page === page).sort((a, b) => a.n - b.n);
}

/** What to attach to a teacher message that shows no figure of its own: unseen figures of the pages it cites. */
export function attachedFigures(book: FigureBook, text: string): ShownFigure[] {
	const out: ShownFigure[] = [];
	for (const page of citedPages(text)) {
		for (const f of figuresOnPage(book, page)) {
			if (out.length === MAX_FIGURES_PER_MESSAGE) return out;
			if (!book.shown.has(figureKey(f))) out.push(shownFigure(book, f, ""));
		}
	}
	return out;
}

/** The figures shown with an answered question: those of the pages it names (seen before or not — this is the feedback). */
export function questionFigures(book: FigureBook, input: unknown): ShownFigure[] {
	const q = input as { pages?: unknown; topic?: unknown } | null | undefined;
	const pages = parsePageSpec(q?.pages);
	if (!pages) return [];
	const prefix = typeof q?.topic === "string" ? /^L(\d+):/.exec(q.topic) : null;
	const lecture = prefix ? book.lectures[Number(prefix[1]) - 1]?.id : undefined;
	const out: ShownFigure[] = [];
	for (const page of pages) {
		for (const f of figuresOnPage(book, page, lecture)) {
			if (out.length === MAX_FIGURES_PER_MESSAGE) return out;
			out.push(shownFigure(book, f, ""));
		}
	}
	return out;
}

// ─── what the teacher is told ───────────────────────────────────────────────

/** The list appended to a lecture read's brief (owner-approved wording, 2026-12-01). */
export function figureListText(figures: readonly LectureFigure[]): string {
	if (figures.length === 0) return "";
	const lines = figures.map((f) => {
		const names = f.labels.length > 0 ? `\n  names in it: ${f.labels.join(", ")}` : "";
		return `- p. ${f.page}: ![caption](figure:${figureKey(f)})${names}`;
	});
	return `Figures found on these pages. To show one, put its reference on a line of its own in your message, with your own short caption:\n${lines.join("\n")}`;
}

// ─── cutting out ────────────────────────────────────────────────────────────

const CLINICAL = /^\s*clinical\s+box\b/i;
const MIN_FIGURE_HEIGHT = 0.12;

interface LayoutLine {
	text: string;
	bbox: Box;
	inFigure?: boolean;
}

/** A figure without the "Clinical box" at its foot (owner, as for cards); null when too little would be left. */
export function cutClinicalBox(box: Box, lines: readonly LayoutLine[]): Box | null {
	const tops = lines
		.filter((l) => CLINICAL.test(l.text) && l.bbox[1] > box[1] && l.bbox[1] < box[3] && l.bbox[2] > box[0] && l.bbox[0] < box[2])
		.map((l) => l.bbox[1]);
	if (tops.length === 0) return box;
	const bottom = Math.min(...tops) - 0.01;
	return bottom - box[1] >= MIN_FIGURE_HEIGHT ? [box[0], box[1], box[2], bottom] : null;
}

/** The names printed inside a figure: its short lines with letters, each once. */
export function figureLabels(box: Box, lines: readonly LayoutLine[]): string[] {
	const out: string[] = [];
	for (const line of lines) {
		const x = (line.bbox[0] + line.bbox[2]) / 2;
		const y = (line.bbox[1] + line.bbox[3]) / 2;
		if (!line.inFigure || x < box[0] || x > box[2] || y < box[1] || y > box[3]) continue;
		const text = line.text.replace(/\s+/g, " ").trim();
		if (text.length > MAX_LABEL_CHARS || !/\p{L}{3}/u.test(text) || /^(fig\.|table\b)/i.test(text) || out.includes(text)) continue;
		out.push(text);
		if (out.length === MAX_FIGURE_LABELS) break;
	}
	return out;
}
