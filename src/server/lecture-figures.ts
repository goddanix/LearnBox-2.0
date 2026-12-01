/**
 * Cutting the figures out of lecture pages (Learnbox 2.0, 2026-12; rules in core/lesson-figures.ts). They are made when a lesson
 * reads pages and kept beside the lecture: data/library/<id>/figures/<page>-<n>.png plus index.json, so removing a lecture
 * removes them too. A page is looked at once. No model is involved.
 */

import * as fs from "node:fs";
import * as path from "node:path";
import type { LectureFigure } from "../core/contracts.ts";
import { cutClinicalBox, figureLabels } from "../core/lesson-figures.ts";
import type { LibraryStore } from "../core/ports.ts";
import { openPdfSession } from "../agent/create/card-media.ts";
import { pdfLayouts } from "../agent/layout/pdf-raw.ts";
import { rasterToPng } from "../agent/layout/render.ts";
import { stores } from "./stores.ts";

/** Long side of a cut-out in pixels: enough to read printed names when zoomed. */
const FIGURE_PIXELS = 1600;
const VERSION = 1;

interface FigureIndex {
	v: typeof VERSION;
	/** Page number → its figures (an empty list = looked at, nothing there). */
	pages: Record<string, Array<{ n: number; labels: string[] }>>;
}

type Library = Pick<LibraryStore, "pdfPath">;

const dirOf = (pdf: string): string => path.join(path.dirname(pdf), "figures");
const figureFileIn = (dir: string, page: number, n: number): string => path.join(dir, `${page}-${n}.png`);

function readIndex(dir: string): FigureIndex {
	try {
		const index = JSON.parse(fs.readFileSync(path.join(dir, "index.json"), "utf-8")) as FigureIndex;
		if (index.v === VERSION && index.pages) return index;
	} catch {
		// missing or half-written: start over
	}
	return { v: VERSION, pages: {} };
}

function writeAtomic(file: string, data: Uint8Array | string): void {
	fs.writeFileSync(`${file}.tmp`, data);
	fs.renameSync(`${file}.tmp`, file);
}

/** The lecture a stored PDF belongs to; null for any other file. */
export function lectureIdOfPdf(file: string, library: Library = stores.libraryStore): string | null {
	const id = path.basename(path.dirname(path.resolve(file)));
	if (!/^[A-Za-z0-9_-]+$/.test(id)) return null;
	const stored = library.pdfPath(id);
	return stored && path.resolve(stored) === path.resolve(file) ? id : null;
}

async function cutPages(pdf: string, dir: string, index: FigureIndex, pages: readonly number[]): Promise<void> {
	const layouts = await pdfLayouts(pdf, pages);
	const session = await openPdfSession(pdf);
	try {
		fs.mkdirSync(dir, { recursive: true });
		for (const [page, layout] of layouts) {
			const found: Array<{ n: number; labels: string[] }> = [];
			// Text recognition failing only costs names inside scanned pictures, never the cut-out itself.
			for (const figure of layout.figures) {
				const box = cutClinicalBox(figure.bbox, layout.lines);
				if (!box) continue;
				const n = found.length + 1;
				writeAtomic(figureFileIn(dir, page, n), await rasterToPng(await session.renderRegion(page, box, FIGURE_PIXELS)));
				found.push({ n, labels: figureLabels(box, layout.lines) });
			}
			index.pages[String(page)] = found;
		}
		writeAtomic(path.join(dir, "index.json"), JSON.stringify(index));
	} finally {
		await session.close();
	}
}

/** Reads of one lecture can run side by side; its index is written by one at a time. */
const queues = new Map<string, Promise<unknown>>();

/** The figures on these pages of a stored lecture PDF, cutting out what is not there yet. Any other file has none. */
export async function ensureLectureFigures(file: string, pages: readonly number[], library: Library = stores.libraryStore): Promise<LectureFigure[]> {
	const lecture = lectureIdOfPdf(file, library);
	if (!lecture || pages.length === 0) return [];
	const pdf = library.pdfPath(lecture)!;
	const dir = dirOf(pdf);
	const work = async (): Promise<LectureFigure[]> => {
		const index = readIndex(dir);
		const missing = pages.filter((p) => !index.pages[String(p)]);
		if (missing.length > 0) await cutPages(pdf, dir, index, missing);
		return [...new Set(pages)]
			.sort((a, b) => a - b)
			.flatMap((page) => (index.pages[String(page)] ?? []).map((f) => ({ lecture, page, n: f.n, labels: f.labels })));
	};
	const run = (queues.get(lecture) ?? Promise.resolve()).then(work, work);
	queues.set(lecture, run.catch(() => undefined));
	return run;
}

/** The picture of one figure; null when there is none. */
export function lectureFigure(lecture: string, page: number, n: number, library: Library = stores.libraryStore): Uint8Array | null {
	if (!/^[A-Za-z0-9_-]+$/.test(lecture) || !Number.isInteger(page) || !Number.isInteger(n) || page < 1 || n < 1) return null;
	const pdf = library.pdfPath(lecture);
	if (!pdf) return null;
	try {
		return fs.readFileSync(figureFileIn(dirOf(pdf), page, n));
	} catch {
		return null;
	}
}
