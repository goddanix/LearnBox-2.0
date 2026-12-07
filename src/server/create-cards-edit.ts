/**
 * The focus screen's server side (Learnbox 2.0, 2026-11): changing a draft card, making one by hand, moving a
 * mask or the part of the page a picture shows, choosing the cards to adopt, the duplicate review with Claude's
 * content check, and the focus topics of a job. Ported from MedAnki's app.py routes and pipeline.py
 * (`edit_occlusion_mask`, `edit_image_bbox`, `semantic_dedupe_advance`). The rules and the geometry are
 * core/card-edit.ts and core/card-dedupe.ts; here: the page files, the pictures, and Claude.
 *
 * Drafts of a page are changed one operation at a time. While a page is being processed, or its pictures are being
 * drawn again, a change to it is refused (409) rather than lost.
 */

import * as fs from "node:fs";
import * as path from "node:path";
import { PAGE_IMAGE_LONG_SIDE, realizeImage, realizeMedia } from "../agent/create/card-media.ts";
import { DEDUPE_SYSTEM, GAP_DEDUPE_SYSTEM, dedupePrompt, gapDedupePrompt } from "../agent/create/card-prompts.ts";
import { DEFAULT_THRESHOLD, DUPLICATE_NOTE, dedupeBrief, findGroups, resolveSemanticGroups, weakCandidates } from "../core/card-dedupe.ts";
import { applyCardEdit, applyImageEdit, applyMaskEdit, buildManualCard, CardEditError, nextCardIndex } from "../core/card-edit.ts";
import { isGapCard } from "../core/card-util.ts";
import { readRunSubdeck } from "../core/run-subdeck.ts";
import { findGapGroups, gapBrief, liveLabelBoxes, silentLabelBoxes, placeNewGaps, removeGaps, resolveSemanticGapGroups, restoreGaps, splitGapRef, textGapNumbers, weakGapPairs, type WeakGapPair } from "../core/gap-dedupe.ts";
import { followInCollection } from "./card-gaps.ts";
import { balanceGapCards, type GapMove } from "../core/gap-balance.ts";
import { draftToStudyCards, mediaOf } from "../core/card-adopt.ts";
import type { StudyCard } from "../core/contracts/study.ts";
import { gapCardsOf } from "./card-pages.ts";
import { CreateInputError, type CardsJob } from "../core/contracts.ts";
import type { CardDraft, CardPageResult, DuplicateGroup, DuplicateReview, GapGroup, LegendClozeCard, SemanticStep } from "../core/contracts/create-cards.ts";
import type { PageLayout } from "../core/contracts/page-layout.ts";
import { pageNumbers } from "../core/create.ts";
import { FAST_MODEL, pageOfCardId, requireCards, savePage, type CardsDeps, defaultCardsDeps } from "./create-cards.ts";
import { type CreateDeps, askJson, defaultCreateDeps, errorText, pad } from "./create-shared.ts";

/** Pages whose pictures are being drawn right now ("job:page"). On globalThis for the same reason as the live runs. */
const drawing = globalThis as typeof globalThis & { __lbCardPagesDrawing?: Set<string> };
const busy = (drawing.__lbCardPagesDrawing ??= new Set<string>());
const pageKey = (id: string, page: number) => `${id}:${page}`;

/** Is the page free to change — neither being processed nor having its pictures drawn? */
export function pageIsFree(job: CardsJob, page: number): boolean {
	return job.pages[String(page)]?.status !== "running" && !busy.has(pageKey(job.id, page));
}

/** A page of a job that may be changed now: its record and its drafts. */
function editablePage(id: string, page: number, deps: CreateDeps): { job: CardsJob; result: CardPageResult } {
	const job = requireCards(id, deps);
	const meta = job.pages[String(page)];
	if (!meta) throw new CreateInputError("Unknown page", 404);
	if (meta.status === "running" || busy.has(pageKey(id, page))) throw new CreateInputError("This page is being worked on — try again in a moment", 409);
	const result = deps.create.readCardPage(id, page);
	if (!result) throw new CreateInputError("This page has no cards yet — process it first", 409);
	return { job, result };
}

/** `editablePage`, held for the length of an async operation (released by the caller). */
export function claimPage(id: string, page: number, deps: CreateDeps): { job: CardsJob; result: CardPageResult; release: () => void } {
	const held = editablePage(id, page, deps);
	const key = pageKey(id, page);
	busy.add(key);
	return { ...held, release: () => void busy.delete(key) };
}

function cardAt(id: string, cardId: string, deps: CreateDeps): { result: CardPageResult; card: CardDraft } {
	const page = pageOfCardId(cardId);
	if (page === null) throw new CreateInputError("Unknown card", 404);
	const { result } = editablePage(id, page, deps);
	const card = result.cards.find((c) => c.id === cardId);
	if (!card) throw new CreateInputError("Unknown card", 404);
	return { result, card };
}

const notAdopted = (card: CardDraft): void => {
	if (card.adopted) throw new CreateInputError("This card is already a study card — change it in Study", 409);
};

// ─── a card's fields ─────────────────────────────────────────────────────────

/**
 * Change a draft card: its texts, importance, tags, whether it is selected, throw it away or bring it back.
 * A card that is a study card now has to be changed in Study. An invalid change (empty side, broken gap text) is refused whole.
 */
export function patchCard(id: string, cardId: string, body: Record<string, unknown>, deps: CreateDeps = defaultCreateDeps()): CardDraft {
	const { result, card } = cardAt(id, cardId, deps);
	notAdopted(card);
	try {
		applyCardEdit(card, body);
	} catch (err) {
		if (err instanceof CardEditError) throw new CreateInputError(err.message, 400);
		throw err;
	}
	savePage(id, result, deps);
	return card;
}

/** Draws the picture of a card again; the file it had goes when the new one has another name. */
export async function redrawPicture(job: CardsJob, page: number, card: CardDraft, deps: CardsDeps): Promise<void> {
	const old = card.image?.file;
	await withPdf(job, page, deps, (io) => realizeImage(card, io));
	if (old && old !== card.image?.file) fs.rmSync(path.join(deps.create.mediaDir(job.id), path.basename(old)), { force: true });
}

/** What of a whole-figure card's picture depends on its text: which labels are covered, and where. */
const coverKey = (card: CardDraft): string => (isGapCard(card) ? JSON.stringify([liveLabelBoxes(card), silentLabelBoxes(card)]) : "");

/**
 * `patchCard`, and the picture follows the text: when the change moves the covered labels of a whole-figure card — a gap
 * added, taken out, or brought back — the picture is drawn again. A gap typed in by hand is looked up as a printed label
 * of the page and covered when it is found (else the card says so). Returns the card.
 */
export async function patchCardLive(id: string, cardId: string, body: Record<string, unknown>, deps: CardsDeps = defaultCardsDeps()): Promise<CardDraft> {
	const page = pageOfCardId(cardId);
	if (page === null) throw new CreateInputError("Unknown card", 404);
	const { job, result, release } = claimPage(id, page, deps);
	try {
		const card = result.cards.find((c) => c.id === cardId);
		if (!card) throw new CreateInputError("Unknown card", 404);
		notAdopted(card);
		const before = coverKey(card);
		try {
			applyCardEdit(card, body);
		} catch (err) {
			if (err instanceof CardEditError) throw new CreateInputError(err.message, 400);
			throw err;
		}
		if (isGapCard(card) && !card.deleted && card.image) {
			const layout = deps.create.readLayout(id, page);
			if (layout && ("text" in body || "deleted" in body)) placeNewGaps(card, layout);
			if (coverKey(card) !== before) await redrawPicture(job, page, card, deps);
		}
		savePage(id, result, deps);
		return card;
	} finally {
		release();
	}
}

/** Select or unselect many cards at once (the checklist). Returns how many changed. */
export function setInclude(id: string, input: { cardIds: readonly string[]; include: boolean }, deps: CreateDeps = defaultCreateDeps()): number {
	const byPage = new Map<number, Set<string>>();
	for (const cardId of input.cardIds) {
		const page = pageOfCardId(cardId);
		if (page === null) continue;
		byPage.set(page, (byPage.get(page) ?? new Set()).add(cardId));
	}
	const pages = [...byPage].map(([page, ids]) => ({ ...editablePage(id, page, deps), ids })); // all pages must be free before one is changed
	let changed = 0;
	for (const { result, ids } of pages) {
		let touched = false;
		for (const card of result.cards) {
			if (!ids.has(card.id) || card.adopted || card.include === input.include) continue;
			card.include = input.include;
			changed++;
			touched = true;
		}
		if (touched) savePage(id, result, deps);
	}
	return changed;
}

// ─── pictures ────────────────────────────────────────────────────────────────

/** The cached layout of a page; read from the PDF (and kept) when the page was never processed. */
async function layoutFor(job: CardsJob, page: number, deps: CardsDeps): Promise<PageLayout> {
	const cached = deps.create.readLayout(job.id, page);
	if (cached) return cached;
	const pdf = deps.library.pdfPath(job.lectureId);
	if (!pdf) throw new CreateInputError("The PDF is no longer in the library.", 409);
	const layout = (await deps.layouts(pdf, [page])).get(page);
	if (!layout) throw new Error(`page ${page} could not be read`);
	// a reading whose text recognition failed serves this once and is not kept: the next one tries again
	if (!layout.ocrError) deps.create.writeLayout(job.id, page, layout);
	return layout;
}

/** Runs `draw` with the PDF open and the card pictures' folder; the PDF is closed afterwards. */
async function withPdf<T>(
	job: CardsJob,
	page: number,
	deps: CardsDeps,
	draw: (io: Parameters<typeof realizeMedia>[1]) => Promise<T>,
): Promise<T> {
	const pdf = deps.library.pdfPath(job.lectureId);
	if (!pdf) throw new CreateInputError("The PDF is no longer in the library.", 409);
	const session = await deps.openPdf(pdf);
	try {
		return await draw({ region: (box, px) => session.renderRegion(page, box, px), mediaDir: deps.create.mediaDir(job.id), recognize: deps.recognize });
	} finally {
		await session.close().catch(() => undefined);
	}
}

/**
 * Make a card yourself: question/answer (also both ways), or an image occlusion over an area drawn on the page
 * (`bbox`, page-normalised; `figure` = the part of the page the picture shows, else it is found). The page's
 * pictures are drawn again when it is an occlusion, since a card on a shared figure changes its siblings'.
 * Returns the page's cards.
 */
export async function addManualCard(id: string, page: number, payload: Record<string, unknown>, deps: CardsDeps = defaultCardsDeps()): Promise<CardDraft[]> {
	const { job, result, release } = claimPage(id, page, deps);
	try {
		const layout = await layoutFor(job, page, deps);
		const { card, reason } = buildManualCard(payload, layout, page, nextCardIndex(result.cards), job.settings);
		if (!card) throw new CreateInputError(reason, 400);
		result.cards.push(card);
		if (card.type === "image_occlusion") await withPdf(job, page, deps, (io) => realizeMedia(result, io));
		savePage(id, result, deps);
		return result.cards;
	} finally {
		release();
	}
}

/** Move or scale one card's mask and/or change the part of the page its picture shows; the page's pictures are drawn again. Returns the page's cards. */
export async function editMask(id: string, cardId: string, edit: { bbox?: unknown; figure?: unknown }, deps: CardsDeps = defaultCardsDeps()): Promise<CardDraft[]> {
	const page = pageOfCardId(cardId);
	if (page === null) throw new CreateInputError("Unknown card", 404);
	const { job, result, release } = claimPage(id, page, deps);
	try {
		const card = result.cards.find((c) => c.id === cardId);
		if (!card) throw new CreateInputError("Unknown card", 404);
		notAdopted(card);
		if (card.type !== "image_occlusion") throw new CreateInputError("This card has no mask", 400);
		if (!applyMaskEdit(result.cards, cardId, edit)) throw new CreateInputError("The mask or the picture box is not valid", 400);
		await withPdf(job, page, deps, (io) => realizeMedia(result, io));
		savePage(id, result, deps);
		return result.cards;
	} finally {
		release();
	}
}

/** Draw the pictures of a page again with today's drawing rules (the masks, and the figure pictures). Returns the page's cards. Cards already in the collection keep their pictures — see card-redraw.ts. */
export async function redrawPage(id: string, page: number, deps: CardsDeps = defaultCardsDeps()): Promise<CardDraft[]> {
	const { job, result, release } = claimPage(id, page, deps);
	try {
		await withPdf(job, page, deps, (io) => realizeMedia(result, io));
		savePage(id, result, deps);
		return result.cards;
	} finally {
		release();
	}
}

/** Change the part of the page a card's context picture shows (a picture question, a process, a gap text over a figure). */
export async function editImage(id: string, cardId: string, bbox: unknown, deps: CardsDeps = defaultCardsDeps()): Promise<CardDraft> {
	const page = pageOfCardId(cardId);
	if (page === null) throw new CreateInputError("Unknown card", 404);
	const { job, result, release } = claimPage(id, page, deps);
	try {
		const card = result.cards.find((c) => c.id === cardId);
		if (!card) throw new CreateInputError("Unknown card", 404);
		notAdopted(card);
		const changed = applyImageEdit(result.cards, cardId, bbox);
		if (!changed) throw new CreateInputError("This card has no picture, or the box is not valid", 400);
		await withPdf(job, page, deps, (io) => realizeImage(card, io));
		if (changed.oldFile && changed.oldFile !== card.image?.file) fs.rmSync(path.join(deps.create.mediaDir(id), path.basename(changed.oldFile)), { force: true });
		savePage(id, result, deps);
		return card;
	} finally {
		release();
	}
}

/** The rendered page the focus screen shows (made by the run; 404 for a page not processed yet). */
export function pageImageFile(id: string, page: number, deps: CreateDeps = defaultCreateDeps()): string {
	const job = requireCards(id, deps);
	if (!job.pages[String(page)]) throw new CreateInputError("Unknown page", 404);
	const file = path.join(deps.create.workDir(id), "pages", `p${pad(page)}.png`);
	if (!fs.existsSync(file)) throw new CreateInputError("This page has not been processed yet", 404);
	return file;
}

/** The long side of a page's thumbnail in the page list (pixels). */
export const THUMB_LONG_SIDE = 360;

/** Renders in flight, by file: the list asks for many thumbnails at once, and the same one must not be drawn twice. */
const rendering = new Map<string, Promise<void>>();

/**
 * The page as a picture for the screens — also for a page the run has not reached yet, so the learner can look through the PDF before
 * anything is made. `full` is the run's own page picture when the run made it, else a preview of the same size kept apart (the
 * run's file is what "processed" is judged by, see `pageImageFile`); `thumb` is a small one for the page list. Both are kept in the job's folder.
 */
export async function pageImage(id: string, page: number, size: "full" | "thumb", deps: CardsDeps = defaultCardsDeps()): Promise<string> {
	const job = requireCards(id, deps);
	if (!job.pages[String(page)]) throw new CreateInputError("Unknown page", 404);
	const pages = path.join(deps.create.workDir(id), "pages");
	if (size === "full") {
		const made = path.join(pages, `p${pad(page)}.png`);
		if (fs.existsSync(made)) return made;
	}
	const file = path.join(pages, size === "full" ? "preview" : "thumbs", `p${pad(page)}.png`);
	if (fs.existsSync(file)) return file;
	const pdf = deps.library.pdfPath(job.lectureId);
	if (!pdf) throw new CreateInputError("The PDF is no longer in the library.", 409);
	let work = rendering.get(file);
	if (!work) {
		work = (async () => {
			const session = await deps.openPdf(pdf);
			try {
				const png = await session.renderPage(page, size === "full" ? PAGE_IMAGE_LONG_SIDE : THUMB_LONG_SIDE);
				fs.mkdirSync(path.dirname(file), { recursive: true });
				const part = `${file}.part`;
				fs.writeFileSync(part, png);
				fs.renameSync(part, file); // never a half-written picture under the real name
			} finally {
				await session.close().catch(() => undefined);
			}
		})().finally(() => rendering.delete(file));
		rendering.set(file, work);
	}
	await work;
	return file;
}

// ─── leaving a page out ──────────────────────────────────────────────────────

/**
 * Leave a page out of the job (`excluded: true`) or take it back in. A page can be left out while it waits or has failed — also while a
 * run is going, which then passes it by. Not one Claude is working on, and not one that is made already (its cards are there: throw them
 * away instead).
 */
export function setPageExcluded(id: string, page: number, excluded: boolean, deps: CreateDeps = defaultCreateDeps()): { page: number; excluded: boolean } {
	const job = requireCards(id, deps);
	const meta = job.pages[String(page)];
	if (!meta) throw new CreateInputError("Unknown page", 404);
	if (excluded && meta.status === "running") throw new CreateInputError("Claude is working on this page right now", 409);
	if (excluded && meta.status === "done") throw new CreateInputError("This page is already made — throw its cards away instead", 409);
	deps.create.update(id, (j) => {
		const target = j.pages[String(page)];
		if (!target) return;
		if (excluded) target.excluded = true;
		else delete target.excluded;
	});
	return { page, excluded };
}

// ─── the focus topics of a job ───────────────────────────────────────────────

/** Change the run's subdeck (one topic: where its cards go, and what the cards favour or are limited to); the focus counts for the pages processed from now on. */
export function setFocus(id: string, input: { focusTopics?: unknown; focusStrict?: unknown }, deps: CreateDeps = defaultCreateDeps()): { focusTopics: string[]; focusStrict: boolean } {
	requireCards(id, deps);
	const typed = "focusTopics" in input ? readRunSubdeck(input.focusTopics) : null;
	if (typed?.error) throw new CreateInputError(typed.error, 400);
	const job = deps.create.update(id, (j) => {
		if (j.kind !== "cards") return;
		if (typed) j.settings.focusTopics = typed.topics;
		if ("focusStrict" in input) j.settings.focusStrict = input.focusStrict === true;
	});
	if (!job || job.kind !== "cards") throw new CreateInputError("Unknown job", 404);
	return { focusTopics: job.settings.focusTopics, focusStrict: job.settings.focusStrict };
}

// ─── duplicates ──────────────────────────────────────────────────────────────

function allPages(job: CardsJob, deps: CreateDeps): CardPageResult[] {
	return pageNumbers(job).flatMap((n) => {
		const result = deps.create.readCardPage(job.id, n);
		return result ? [result] : [];
	});
}

/** Groups of duplicate or similar cards of a job (the quick text/position comparison), and how many were removed on their own already. */
export function reviewDuplicates(id: string, threshold = DEFAULT_THRESHOLD, deps: CreateDeps = defaultCreateDeps()): DuplicateReview {
	const job = requireCards(id, deps);
	const pages = allPages(job, deps);
	const autoRemoved = pages.reduce((n, p) => n + p.cards.filter((c) => c.deleted && (c.note ?? "").startsWith(DUPLICATE_NOTE)).length, 0);
	const setAsideGaps = pages.reduce((n, p) => n + p.cards.reduce((k, c) => k + (isGapCard(c) && !c.deleted ? (c.removedGaps ?? []).filter((r) => r.note.startsWith(DUPLICATE_NOTE)).length : 0), 0), 0);
	return { groups: findGroups(pages, Math.min(1, Math.max(0.3, threshold))), gapGroups: findGapGroups(pages), autoRemoved, setAsideGaps };
}

/** Claude's groups found so far (the check is done step by step, see `semanticDedupeStep`). */
export function semanticGroups(id: string, deps: CreateDeps = defaultCreateDeps()): DuplicateGroup[] {
	const job = requireCards(id, deps);
	return resolveSemanticGroups(deps.create.readDedupeCache(id).groups, allPages(job, deps).flatMap((p) => p.cards));
}

/** What Claude found among the single gaps so far. */
export function semanticGapGroups(id: string, deps: CreateDeps = defaultCreateDeps()): GapGroup[] {
	const job = requireCards(id, deps);
	return resolveSemanticGapGroups(deps.create.readDedupeCache(id).gapGroups ?? [], allPages(job, deps));
}

/** The pages holding the cards to remove, all of them free (nothing is changed unless every page can be). */
export function pagesToClear(id: string, cardIds: Iterable<string>, deps: CreateDeps): CardPageResult[] {
	const pageNos = new Set([...cardIds].flatMap((cardId) => pageOfCardId(cardId) ?? []));
	return [...pageNos].map((page) => editablePage(id, page, deps).result);
}

/** Throw the named cards of already freed pages away (soft; the note names the card kept). Study cards stay. Returns how many were removed. */
export function clearCards(id: string, pages: readonly CardPageResult[], keepOf: ReadonlyMap<string, string>, deps: CreateDeps): number {
	let removed = 0;
	for (const result of pages) {
		let touched = false;
		for (const card of result.cards) {
			const keep = keepOf.get(card.id);
			if (!keep || card.deleted || card.adopted) continue;
			card.deleted = true;
			card.note = `${DUPLICATE_NOTE}${keep}`;
			removed++;
			touched = true;
		}
		if (touched) savePage(id, result, deps);
	}
	return removed;
}

/**
 * Throw the cards of duplicate groups away (soft, restorable; the note names the card kept). Cards that are study
 * cards already stay, and so does every card some group keeps — groups overlap (the quick comparison and Claude's
 * check can name the same card), and two groups keeping each other's cards must not remove both. Returns how many were removed.
 */
export function removeDuplicates(id: string, groups: readonly { keep: string; remove: readonly string[] }[], deps: CreateDeps = defaultCreateDeps()): number {
	const kept = new Set(groups.map((g) => g.keep));
	const keepOf = new Map<string, string>();
	for (const g of groups) for (const cardId of g.remove) if (!kept.has(cardId)) keepOf.set(cardId, g.keep);
	return clearCards(id, pagesToClear(id, keepOf.keys(), deps), keepOf, deps);
}

/**
 * Takes single gaps out of whole-figure cards of ONE job: `plan` is card id → (gap number → why it goes). Only the gap lines
 * go; a card left without a gap is thrown away (soft); a card whose picture covered a removed label gets the picture drawn
 * again. On a card already in the collection the card of each removed gap is deleted too (a tombstone; "Bring back" brings it back
 * with its progress). Every page must be free, else nothing is changed (409). Returns the gaps removed, the cards gone, and the
 * collection's cards deleted.
 */
export async function removeGapsOf(
	id: string,
	plan: ReadonlyMap<string, ReadonlyMap<number, string>>,
	deps: CardsDeps = defaultCardsDeps(),
	opts: { draftsOnly?: boolean; onStudyGone?: (ids: string[]) => void } = {},
): Promise<{ removed: number; cardsGone: number; studyRemoved: number }> {
	const pages = [...new Set([...plan.keys()].flatMap((cardId) => pageOfCardId(cardId) ?? []))].sort((a, b) => a - b);
	const claims: ReturnType<typeof claimPage>[] = [];
	try {
		for (const page of pages) claims.push(claimPage(id, page, deps)); // one busy page stops it before anything is changed
		let removed = 0;
		let cardsGone = 0;
		let studyRemoved = 0;
		const studyGone: string[] = []; // the collection's cards tombstoned here (`onStudyGone` tells the caller, which decides whether they are logged)
		for (const { job, result } of claims) {
			let touched = false;
			for (const card of result.cards) {
				const notes = plan.get(card.id);
				if (!notes || card.deleted || !isGapCard(card) || (opts.draftsOnly && card.adopted)) continue;
				const before = coverKey(card);
				const had = textGapNumbers(card.text);
				const n = removeGaps(card, notes);
				if (n === 0) continue;
				removed += n;
				touched = true;
				if (card.deleted) cardsGone++;
				else if (card.image && coverKey(card) !== before) await redrawPicture(job, result.page, card, deps);
				if (card.adopted) {
					// a card of the collection: the card of each gap taken out goes too (a tombstone — "Bring back" brings it back)
					const now = textGapNumbers(card.text);
					const gone = [...had].filter((k) => !now.has(k)).map(Number);
					const byGap = gapCardsOf(job, card, deps.study.readCards());
					const out = followInCollection(job, card, { removed: gone, added: [], moved: [], renamed: [] }, deps);
					studyRemoved += out.counts.removed;
					studyGone.push(...out.undo.removed);
					for (const r of card.removedGaps ?? []) {
						const study = gone.includes(r.n) ? byGap.get(r.n - 1) : undefined;
						if (study && !r.studyCardId) r.studyCardId = study.id;
					}
				}
			}
			if (touched) savePage(id, result, deps);
		}
		if (studyGone.length > 0) opts.onStudyGone?.(studyGone);
		return { removed, cardsGone, studyRemoved };
	} finally {
		for (const claim of claims) claim.release();
	}
}

/** The note a removed gap carries: which gap was kept (`where`: the card it is on, "" for the same card). */
export const gapNote = (keepN: number, where: string): string => `${DUPLICATE_NOTE}${where ? `${where} ` : ""}gap ${keepN}`;

/**
 * Takes the other gaps of gap groups out of their cards (only the gap, the rest of the card stays; see `removeGapsOf`).
 * A gap some group keeps stays, even if another group names it for removal — groups overlap (the comparison and Claude's
 * check can name the same gap), and two groups keeping each other's gaps must not remove both.
 */
export async function removeGapDuplicates(
	id: string,
	groups: readonly { keep: string; remove: readonly string[] }[],
	deps: CardsDeps = defaultCardsDeps(),
): Promise<{ removed: number; cardsGone: number; studyRemoved: number }> {
	requireCards(id, deps);
	const kept = new Set(groups.map((g) => g.keep));
	const plan = new Map<string, Map<number, string>>();
	for (const g of groups) {
		const keep = splitGapRef(g.keep);
		if (!keep) continue;
		for (const ref of g.remove) {
			const at = splitGapRef(ref);
			if (!at || kept.has(ref)) continue;
			plan.set(at.cardRef, (plan.get(at.cardRef) ?? new Map()).set(at.n, gapNote(keep.n, keep.cardRef === at.cardRef ? "" : keep.cardRef)));
		}
	}
	return removeGapsOf(id, plan, deps);
}

/**
 * The duplicate check at the end of a run (Learnbox 2.0, 2026-11-22): the gaps of the job's whole-figure DRAFTS that name a structure
 * another gap of the same PDF asks already are set aside — the gap is no question any more, its name stays covered in the picture (see
 * `silentLabelBoxes`), and "Bring back" makes it a question again. Cards in the collection are never touched, and in a group with one
 * of them that one is kept. Gaps the learner brought back are left alone. Returns how many gaps were set aside.
 */
export async function setAsideGapDuplicates(id: string, deps: CardsDeps = defaultCardsDeps()): Promise<number> {
	const job = requireCards(id, deps);
	const pages = allPages(job, deps);
	const cards = new Map(pages.flatMap((p) => p.cards).map((c) => [c.id, c]));
	const plan = new Map<string, Map<number, string>>();
	for (const g of findGapGroups(pages)) {
		const keepRef = g.gaps.find((m) => cards.get(splitGapRef(m.ref)?.cardRef ?? "")?.adopted)?.ref ?? g.keep;
		const keep = splitGapRef(keepRef);
		if (!keep) continue;
		for (const m of g.gaps) {
			if (m.ref === keepRef) continue;
			const at = splitGapRef(m.ref);
			const card = at ? cards.get(at.cardRef) : undefined;
			if (!at || !card || card.adopted || card.deleted || !isGapCard(card) || card.keptGaps?.includes(at.n)) continue;
			plan.set(at.cardRef, (plan.get(at.cardRef) ?? new Map()).set(at.n, gapNote(keep.n, keep.cardRef === at.cardRef ? "" : keep.cardRef)));
		}
	}
	if (plan.size === 0) return 0;
	return (await removeGapsOf(id, plan, deps, { draftsOnly: true })).removed;
}

/**
 * Evens out the gaps of the split figures of a job (see core/gap-balance.ts): the pages whose cards changed get their pictures drawn
 * again. Drafts only, unless `withCollection` (the learner's clean-up of cards already in the collection): then each moved gap takes its
 * study card along — same id, same reviews — to the card and number it has now, and those cards show the new picture and lines. A page
 * being worked on is left as it is. Returns how many cards were dealt out again and how many study cards moved.
 */
export async function balanceGapsOf(id: string, deps: CardsDeps = defaultCardsDeps(), opts: { withCollection?: boolean } = {}): Promise<{ cards: number; studyMoved: number }> {
	const job = requireCards(id, deps);
	let cards = 0;
	let studyMoved = 0;
	for (const page of pageNumbers(job)) {
		if (!pageIsFree(requireCards(id, deps), page) || !deps.create.readCardPage(id, page)) continue;
		const { result, release } = claimPage(id, page, deps);
		try {
			// the study cards of the page's gap drafts, by draft and gap, read before anything moves
			const before = new Map<string, StudyCard>();
			if (opts.withCollection) {
				for (const c of deps.study.readCards()) {
					if (c.origin.kind === "pdf" && c.origin.jobId === id && c.origin.draftId && c.variant !== undefined && c.kind === "cloze") before.set(`${c.origin.draftId}#${c.variant + 1}`, c);
				}
			}
			const { changed, moves } = balanceGapCards(result.cards, { withCollection: opts.withCollection === true });
			if (changed.length === 0) continue;
			const changedSet = new Set(changed);
			for (const card of result.cards) if (changedSet.has(card.id) && !card.deleted && card.image) await redrawPicture(job, page, card, deps);
			if (opts.withCollection) studyMoved += moveStudyCards(job, result, moves, before, deps);
			savePage(id, result, deps);
			cards += changed.length;
		} finally {
			release();
		}
	}
	return { cards, studyMoved };
}

/** The study cards of moved gaps follow their gap (see `balanceGapsOf`); the drafts name their first card. Returns how many moved. */
function moveStudyCards(job: CardsJob, result: CardPageResult, moves: readonly GapMove[], before: ReadonlyMap<string, StudyCard>, deps: CardsDeps): number {
	const at = deps.now().toISOString();
	const byId = new Map(result.cards.map((c) => [c.id, c]));
	const textOf = new Map<string, string>();
	const freshText = (draftId: string): string => {
		if (!textOf.has(draftId)) {
			const draft = byId.get(draftId)!;
			textOf.set(draftId, draftToStudyCards(draft, { jobId: job.id, jobName: job.name, courseId: "", at })[0]?.fields.Text ?? "");
		}
		return textOf.get(draftId)!;
	};
	const out: StudyCard[] = [];
	const media = new Set<string>();
	for (const m of moves) {
		const draft = byId.get(m.to);
		if (!draft || !isGapCard(draft)) continue;
		if (m.aside) {
			// a gap set aside: its deleted card is brought back (by "Bring back") to where the gap is now
			const r = draft.removedGaps?.find((x) => x.n === m.toN);
			const study = before.get(`${m.from}#${m.fromN}`);
			if (r && study && !r.studyCardId) r.studyCardId = study.id;
			continue;
		}
		const study = before.get(`${m.from}#${m.fromN}`);
		if (!study) continue;
		out.push({ ...study, origin: { ...study.origin, draftId: m.to } as StudyCard["origin"], variant: m.toN - 1, fields: { ...study.fields, Text: freshText(m.to) }, editedAt: at });
		for (const name of mediaOf(draft)) media.add(name);
	}
	if (out.length === 0) return 0;
	fs.mkdirSync(deps.studyMediaDir, { recursive: true });
	for (const name of media) {
		const target = path.join(deps.studyMediaDir, name);
		const from = path.join(deps.create.mediaDir(job.id), name);
		if (!fs.existsSync(target) && fs.existsSync(from)) fs.copyFileSync(from, target);
	}
	deps.study.upsertCards(out);
	// each draft names its first card in the collection again (the page view finds the draft's cards by it)
	for (const draft of result.cards) {
		if (!isGapCard(draft) || !draft.adopted || draft.deleted) continue;
		const first = out.filter((c) => c.origin.kind === "pdf" && c.origin.draftId === draft.id).sort((a, b) => (a.variant ?? 0) - (b.variant ?? 0))[0];
		if (first) draft.adopted = { ...draft.adopted, cardId: first.id };
	}
	return out.length;
}

/** "Bring back": puts removed gaps of a whole-figure card in again (all, or only these numbers); the picture follows. Returns the card. */
export async function restoreCardGaps(id: string, cardId: string, numbers?: readonly number[], deps: CardsDeps = defaultCardsDeps()): Promise<CardDraft> {
	const page = pageOfCardId(cardId);
	if (page === null) throw new CreateInputError("Unknown card", 404);
	const { job, result, release } = claimPage(id, page, deps);
	try {
		const card = result.cards.find((c) => c.id === cardId);
		if (!card) throw new CreateInputError("Unknown card", 404);
		if (!isGapCard(card)) throw new CreateInputError("This card has no gaps to bring back", 400);
		const before = coverKey(card);
		const had = textGapNumbers(card.text);
		const cardsOf = new Map((card.removedGaps ?? []).flatMap((r) => (r.studyCardId ? [[r.n, r.studyCardId] as const] : [])));
		if (restoreGaps(card, numbers) === 0) throw new CreateInputError("There is nothing to bring back", 409);
		if (!card.deleted && card.image && coverKey(card) !== before) await redrawPicture(job, page, card, deps);
		if (card.adopted) {
			// a card of the collection: each gap comes back with the card it had (its progress too), or a new one
			const back = [...textGapNumbers(card.text)].filter((k) => !had.has(k)).map(Number);
			const revive = new Map(back.flatMap((n) => (cardsOf.has(n) ? [[n, cardsOf.get(n)!] as const] : [])));
			followInCollection(job, card, { removed: [], added: back, moved: [], renamed: [] }, deps, revive);
		}
		savePage(id, result, deps);
		return card;
	} finally {
		release();
	}
}

/** Cards per call of the content check. */
const SEMANTIC_BATCH_CARDS = 30;
/** Gaps per call of the content check of the gaps. */
const SEMANTIC_BATCH_GAPS = 40;

/**
 * ONE step of the content check over some drafts (a job's, or — with refs — a subject's): the next not-yet-checked
 * candidate cards go to Claude, which says which of them ask for the same thing; when no card is left, the same for the
 * single gaps of the whole-figure cards (which of them name the same structure). What was checked is kept under
 * `cacheKey` — a card or gap is asked about once, never again — so repeating the step works through the whole backlog.
 * Finds what the quick comparison misses: the same question worded differently, one label at quite another place of a
 * figure, one structure under two names. Nothing is removed on its own. A failed call (sign-in, network, unreadable
 * answer) leaves the progress untouched and reports the error.
 */
export async function semanticStepOver(
	scope: { pages: readonly { cards: readonly CardDraft[] }[]; cacheKey: string; cwd: string; threshold?: number; signal?: AbortSignal },
	deps: Pick<CreateDeps, "create" | "ask" | "retryDelayMs">,
): Promise<SemanticStep> {
	const { pages } = scope;
	const cache = deps.create.readDedupeCache(scope.cacheKey);
	const checked = new Set(cache.checked);
	const gapChecked = new Set(cache.gapChecked ?? []);
	const groupsNow = () => resolveSemanticGroups(cache.groups, pages.flatMap((p) => p.cards));
	const gapGroupsNow = () => resolveSemanticGapGroups(cache.gapGroups ?? [], pages);

	const weak = weakCandidates(pages, scope.threshold ?? DEFAULT_THRESHOLD);
	const unchecked = (w: { a: CardDraft; b: CardDraft }) => !checked.has(w.a.id) || !checked.has(w.b.id);
	const weakGaps = weakGapPairs(pages);
	const uncheckedGaps = (w: WeakGapPair) => !gapChecked.has(w.a.ref) || !gapChecked.has(w.b.ref);
	const pending = weak.filter(unchecked).sort((x, y) => y.score - x.score);
	const pendingGaps = weakGaps.filter(uncheckedGaps).sort((x, y) => y.score - x.score);
	const left = () => weak.filter(unchecked).length + weakGaps.filter(uncheckedGaps).length;
	const failed = (err: unknown): SemanticStep => ({ checkedNow: 0, remaining: pending.length + pendingGaps.length, groups: groupsNow(), gapGroups: gapGroupsNow(), done: false, error: errorText(err).slice(0, 200) });
	if (pending.length === 0 && pendingGaps.length === 0) return { checkedNow: 0, remaining: 0, groups: groupsNow(), gapGroups: gapGroupsNow(), done: true, error: null };
	const signal = scope.signal ?? new AbortController().signal;

	if (pending.length > 0) {
		const batch: typeof pending = [];
		const byId = new Map<string, CardDraft>();
		for (const w of pending) {
			if (byId.size >= SEMANTIC_BATCH_CARDS && !byId.has(w.a.id) && !byId.has(w.b.id)) continue;
			byId.set(w.a.id, w.a);
			byId.set(w.b.id, w.b);
			batch.push(w);
			if (byId.size >= SEMANTIC_BATCH_CARDS) break;
		}

		let raw: Record<string, unknown>;
		try {
			raw = await askJson(deps, {
				prompt: dedupePrompt([...byId.values()].map(dedupeBrief), batch.map((w) => [w.a.id, w.b.id] as const)),
				system: DEDUPE_SYSTEM,
				cwd: scope.cwd,
				model: FAST_MODEL,
				signal,
			});
		} catch (err) {
			return failed(err);
		}

		const found = (Array.isArray(raw.groups) ? raw.groups : [])
			.map((ids) => (Array.isArray(ids) ? ids : []).filter((x): x is string => typeof x === "string" && byId.has(x)))
			.filter((ids) => ids.length >= 2)
			.map((ids) => ({ cards: ids }));
		for (const cardId of byId.keys()) checked.add(cardId);
		cache.checked = [...checked].sort();
		cache.groups = [...cache.groups, ...found];
		deps.create.writeDedupeCache(scope.cacheKey, cache);

		const remaining = left();
		return { checkedNow: byId.size, remaining, groups: groupsNow(), gapGroups: gapGroupsNow(), done: remaining === 0, error: null };
	}

	const batch: WeakGapPair[] = [];
	const byRef = new Map<string, WeakGapPair["a"]>();
	for (const w of pendingGaps) {
		if (byRef.size >= SEMANTIC_BATCH_GAPS && !byRef.has(w.a.ref) && !byRef.has(w.b.ref)) continue;
		byRef.set(w.a.ref, w.a);
		byRef.set(w.b.ref, w.b);
		batch.push(w);
		if (byRef.size >= SEMANTIC_BATCH_GAPS) break;
	}
	let raw: Record<string, unknown>;
	try {
		raw = await askJson(deps, {
			prompt: gapDedupePrompt([...byRef.values()].map(gapBrief), batch.map((w) => [w.a.ref, w.b.ref] as const)),
			system: GAP_DEDUPE_SYSTEM,
			cwd: scope.cwd,
			model: FAST_MODEL,
			signal,
		});
	} catch (err) {
		return failed(err);
	}
	const found = (Array.isArray(raw.groups) ? raw.groups : [])
		.map((refs) => (Array.isArray(refs) ? refs : []).filter((x): x is string => typeof x === "string" && byRef.has(x)))
		.filter((refs) => refs.length >= 2)
		.map((refs) => ({ gaps: refs }));
	for (const ref of byRef.keys()) gapChecked.add(ref);
	cache.gapChecked = [...gapChecked].sort();
	cache.gapGroups = [...(cache.gapGroups ?? []), ...found];
	deps.create.writeDedupeCache(scope.cacheKey, cache);

	const remaining = left();
	return { checkedNow: byRef.size, remaining, groups: groupsNow(), gapGroups: gapGroupsNow(), done: remaining === 0, error: null };
}

/** The content check of one job's drafts (see `semanticStepOver`). */
export async function semanticDedupeStep(
	id: string,
	opts: { threshold?: number; signal?: AbortSignal } = {},
	deps: CardsDeps = defaultCardsDeps(),
): Promise<SemanticStep> {
	const job = requireCards(id, deps);
	return semanticStepOver({ pages: allPages(job, deps), cacheKey: job.id, cwd: deps.create.workDir(job.id), ...opts }, deps);
}
