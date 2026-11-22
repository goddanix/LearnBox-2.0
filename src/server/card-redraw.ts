/**
 * Drawing the masks again (Learnbox 2.0, 2026-11): the pictures of a PDF page are drawn with the rules of the day (Create's `realizeMedia`),
 * and the cards of the collection that were made from them are pointed at the new pictures. The old pictures stay in the collection's media
 * folder, so a redraw can be put back (`undoRedraw`).
 *
 * Two kinds of pictures: the masks of picture-mask cards, and the figure of a whole-figure gap card whose labels are covered (it keeps
 * the clean picture and the covers as separate pieces now, so the covers can lift when the card is turned). Only what is made of the
 * page's own files can be drawn again: a card whose PDF or Create job is gone is out of reach, and an old Atlas card that never stored
 * the printed labels of its figure looks the same as before. A gap card keeps its gap lines, ids and learning progress — only the
 * picture part of its Text changes.
 */

import * as fs from "node:fs";
import * as path from "node:path";
import { draftToStudyCards, mediaOf, withLegendPicture } from "../core/card-adopt.ts";
import type { CardRedrawResult, CardRedrawUndo, CardRedrawUndone } from "../core/contracts/cards.ts";
import type { CardDraft, CardPageResult } from "../core/contracts/create-cards.ts";
import type { CardsJob } from "../core/contracts.ts";
import type { StudyCard } from "../core/contracts/study.ts";
import { pageNumbers } from "../core/create.ts";
import { StudyInputError } from "../core/study-engine.ts";
import { type CardsDeps, defaultCardsDeps, requireCards } from "./create-cards.ts";
import { pageIsFree, redrawPage } from "./create-cards-edit.ts";
import { asStudyErrorAsync, gapCardsOf, isRedrawable, studyCardOf } from "./card-pages.ts";
import { errorText } from "./create-shared.ts";

/** The most cards one undo may name (a whole PDF of picture cards is far below it). */
const UNDO_MAX = 5000;

const masksOf = (result: CardPageResult | null): CardDraft[] => (result?.cards ?? []).filter(isRedrawable);

/**
 * Point the collection's cards of one drawn-again page at the new pictures. The new files are copied into the collection's media folder
 * first, then the cards are written; only the two picture fields change (the answer text, tags, place … stay as the learner left them).
 */
export function repoint(job: CardsJob, result: CardPageResult, deps: CardsDeps, at: string, undo: CardRedrawUndo[]): number {
	const studyById = new Map(deps.study.readCards().map((c) => [c.id, c]));
	const changed: StudyCard[] = [];
	const files = new Set<string>();
	for (const draft of masksOf(result)) {
		if (draft.type === "cloze") {
			// A whole-figure gap card: one study card per gap, all showing the same picture — only its part of the Text changes.
			const fresh = draftToStudyCards(draft, { jobId: job.id, jobName: job.name, courseId: "", at });
			const byGap = gapCardsOf(job, draft, studyById.values());
			const first = studyCardOf(job, draft, studyById);
			let any = false;
			fresh.forEach((f, k) => {
				// by gap; a card that does not name its draft (older imports) only by its id, as before
				const study = byGap.size > 0 ? byGap.get(f.variant ?? -1) : k === 0 ? (first ?? studyById.get(f.id)) : studyById.get(f.id);
				if (!study || study.kind !== "cloze" || study.fields.LegendCloze !== "1") return;
				const Text = withLegendPicture(study.fields.Text ?? "", f.fields.Text ?? "");
				if (Text === study.fields.Text) return;
				undo.push({ id: study.id, QuestionImage: "", AnswerImage: "", Text: study.fields.Text ?? "" });
				changed.push({ ...study, fields: { ...study.fields, Text }, editedAt: at });
				any = true;
			});
			if (any) for (const name of mediaOf(draft)) files.add(name);
			continue;
		}
		const study = studyCardOf(job, draft, studyById);
		if (!study || study.kind !== "occlusion") continue;
		const [fresh] = draftToStudyCards(draft, { jobId: job.id, jobName: job.name, courseId: study.courseId, at });
		if (!fresh) continue;
		const { QuestionImage = "", AnswerImage = "" } = fresh.fields;
		if (study.fields.QuestionImage === QuestionImage && study.fields.AnswerImage === AnswerImage) continue;
		undo.push({ id: study.id, QuestionImage: study.fields.QuestionImage ?? "", AnswerImage: study.fields.AnswerImage ?? "" });
		for (const name of mediaOf(draft)) files.add(name);
		changed.push({ ...study, fields: { ...study.fields, QuestionImage, AnswerImage }, editedAt: at });
	}
	if (changed.length === 0) return 0;
	fs.mkdirSync(deps.studyMediaDir, { recursive: true });
	const from = deps.create.mediaDir(job.id);
	for (const name of files) {
		const target = path.join(deps.studyMediaDir, name);
		if (!fs.existsSync(target)) fs.copyFileSync(path.join(from, name), target);
	}
	deps.study.upsertCards(changed);
	return changed.length;
}

/**
 * Draw the masks of one page (`page`) or of every page that has some (no `page`) again. A page that is being worked on is left alone and
 * listed in `busy`; a page that cannot be drawn is listed in `failed` and the others go on. Answers with what it takes to put it back.
 */
export function redrawMasks(input: { job?: unknown; page?: unknown }, deps: CardsDeps = defaultCardsDeps()): Promise<CardRedrawResult> {
	return asStudyErrorAsync(async () => {
		if (typeof input.job !== "string" || input.job === "") throw new StudyInputError("A job id is required", 400);
		const job = requireCards(input.job, deps);
		const all = pageNumbers(job);
		let pages: number[];
		if (input.page === undefined || input.page === null) {
			pages = all.filter((n) => masksOf(deps.create.readCardPage(job.id, n)).length > 0);
		} else {
			const page = Number(input.page);
			if (!Number.isInteger(page) || page < 1) throw new StudyInputError("A page number is required", 400);
			if (!all.includes(page)) throw new StudyInputError("Unknown page", 404);
			if (masksOf(deps.create.readCardPage(job.id, page)).length === 0) throw new StudyInputError("This page has no picture masks to draw again", 400);
			pages = [page];
		}

		const out: CardRedrawResult = { jobId: job.id, pages: [], pictures: 0, cards: 0, busy: [], failed: [], undo: [] };
		const at = deps.now().toISOString();
		for (const page of pages) {
			if (!pageIsFree(requireCards(job.id, deps), page)) {
				out.busy.push(page);
				continue;
			}
			try {
				await redrawPage(job.id, page, deps);
			} catch (err) {
				out.failed.push({ page, error: errorText(err) });
				continue;
			}
			try {
				const result = deps.create.readCardPage(job.id, page)!;
				out.cards += repoint(job, result, deps, at, out.undo);
				out.pictures += masksOf(result).length;
				out.pages.push(page);
			} catch (err) {
				out.failed.push({ page, error: errorText(err) });
			}
		}
		return out;
	});
}

/** The `cards` of an undo request, checked: a list of { id, QuestionImage, AnswerImage } strings. */
function undoList(raw: unknown): CardRedrawUndo[] {
	if (!Array.isArray(raw) || raw.length === 0 || raw.length > UNDO_MAX) throw new StudyInputError("cards must be a list of cards to put back", 400);
	return raw.map((x): CardRedrawUndo => {
		const o = typeof x === "object" && x !== null ? (x as Record<string, unknown>) : {};
		if (typeof o.id !== "string" || o.id === "" || typeof o.QuestionImage !== "string" || typeof o.AnswerImage !== "string" || ("Text" in o && typeof o.Text !== "string")) {
			throw new StudyInputError("cards must be a list of cards to put back", 400);
		}
		return { id: o.id, QuestionImage: o.QuestionImage, AnswerImage: o.AnswerImage, ...(typeof o.Text === "string" ? { Text: o.Text } : {}) };
	});
}

/** Put the pictures the collection's cards showed before a redraw back (the old files are still in the media folder). */
export function undoRedraw(input: { cards?: unknown }, deps: Pick<CardsDeps, "study" | "now"> = defaultCardsDeps()): CardRedrawUndone {
	const list = undoList(input.cards);
	const byId = new Map(deps.study.readCards().map((c) => [c.id, c]));
	const at = deps.now().toISOString();
	const restored: StudyCard[] = [];
	let missing = 0;
	for (const u of list) {
		const card = byId.get(u.id);
		if (card?.kind === "cloze" && u.Text !== undefined) {
			restored.push({ ...card, fields: { ...card.fields, Text: u.Text }, editedAt: at });
		} else if (card?.kind === "occlusion" && u.Text === undefined) {
			restored.push({ ...card, fields: { ...card.fields, QuestionImage: u.QuestionImage, AnswerImage: u.AnswerImage }, editedAt: at });
		} else {
			missing++;
		}
	}
	if (restored.length > 0) deps.study.upsertCards(restored);
	return { restored: restored.length, missing };
}
