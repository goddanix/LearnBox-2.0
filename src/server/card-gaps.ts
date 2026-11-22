/**
 * The gap editor's server side (Learnbox 2.0, 2026-11-22): one whole-figure card of a Create job shown with every gap on its big
 * picture (`gapEditorView`), the learner's changes saved in one go (`editCardGaps` — the gaps moved, taken out, added, the picture
 * drawn again), and the last save put back (`undoGapEdit`). The rules are core/card-gaps.ts.
 */

import { applyGapEdit, gapEditChanged, gapSpots } from "../core/card-gaps.ts";
import { CardEditError } from "../core/card-edit.ts";
import { MAX_GAPS_PER_CARD } from "../core/card-occlusion.ts";
import { isGapCard } from "../core/card-util.ts";
import { CreateInputError } from "../core/contracts.ts";
import type { CardDraft, CardPageResult, GapEditChanges, GapEditorView, GapEditResult, LegendClozeCard } from "../core/contracts/create-cards.ts";
import { pageOfCardId, requireCards, savePage, type CardsDeps, defaultCardsDeps } from "./create-cards.ts";
import { claimPage, redrawPicture } from "./create-cards-edit.ts";
import { type CreateDeps, defaultCreateDeps } from "./create-shared.ts";

/** What one save changed, kept so the save can be put back (one step per card; on globalThis like the page locks). */
interface GapSnapshot {
	/** The card as it was before the save. */
	before: LegendClozeCard;
}
const held = globalThis as typeof globalThis & { __lbGapUndo?: Map<string, GapSnapshot> };
const snapshots = (held.__lbGapUndo ??= new Map<string, GapSnapshot>());
const undoKey = (id: string, cardId: string) => `${id}:${cardId}`;

const clone = <T>(v: T): T => JSON.parse(JSON.stringify(v)) as T;

function gapCardOf(result: CardPageResult, cardId: string): LegendClozeCard {
	const card = result.cards.find((c) => c.id === cardId);
	if (!card) throw new CreateInputError("Unknown card", 404);
	if (!isGapCard(card) || !card.image) throw new CreateInputError("This card has no gaps on a picture", 400);
	if (card.deleted) throw new CreateInputError("This card was thrown away — bring it back first", 409);
	return card;
}

function viewOf(id: string, page: number, card: LegendClozeCard): GapEditorView {
	const { gaps, others, fixedGaps } = gapSpots(card);
	return {
		jobId: id,
		cardId: card.id,
		page,
		imageUrl: `/api/create/jobs/${encodeURIComponent(id)}/pages/${page}/image`,
		figure: [...card.image!.bbox] as GapEditorView["figure"],
		gaps,
		others,
		fixedGaps,
		max: MAX_GAPS_PER_CARD,
		adopted: Boolean(card.adopted),
	};
}

/** The gap editor's view of one whole-figure card of a job. */
export function gapEditorView(id: string, cardId: string, deps: CreateDeps = defaultCreateDeps()): GapEditorView {
	requireCards(id, deps);
	const page = pageOfCardId(cardId);
	if (page === null) throw new CreateInputError("Unknown card", 404);
	const result = deps.create.readCardPage(id, page);
	if (!result) throw new CreateInputError("Unknown card", 404);
	return viewOf(id, page, gapCardOf(result, cardId));
}

/** Is there a save of this card to put back? */
export const gapUndoHeld = (id: string, cardId: string): boolean => snapshots.has(undoKey(id, cardId));

/**
 * Saves the gap editor's list of gaps for one whole-figure card (see `applyGapEdit`): the gaps not in the list go, the others take their
 * new term and place, new ones are added; the picture is drawn again when a place changed. A refused list changes nothing (400); a page
 * being worked on is a 409. The card as it was is kept for one Undo.
 */
export async function editCardGaps(id: string, cardId: string, gaps: unknown, deps: CardsDeps = defaultCardsDeps()): Promise<GapEditResult> {
	const page = pageOfCardId(cardId);
	if (page === null) throw new CreateInputError("Unknown card", 404);
	const { job, result, release } = claimPage(id, page, deps);
	try {
		const card = gapCardOf(result, cardId);
		if (card.adopted) throw new CreateInputError("This card is already a study card — change its gaps from the Cards screen", 409);
		const before = clone(card);
		let changes: GapEditChanges;
		try {
			changes = applyGapEdit(card, gaps);
		} catch (err) {
			if (err instanceof CardEditError) throw new CreateInputError(err.message, 400);
			throw err;
		}
		if (!gapEditChanged(changes)) {
			Object.assign(card, before); // nothing to save: not even the "edited" mark
			return { view: viewOf(id, page, card), changes, study: null, undo: gapUndoHeld(id, cardId) };
		}
		if (changes.moved.length + changes.added.length + changes.removed.length > 0) await redrawPicture(job, page, card, deps);
		savePage(id, result, deps);
		snapshots.set(undoKey(id, cardId), { before });
		return { view: viewOf(id, page, card), changes, study: null, undo: true };
	} finally {
		release();
	}
}

/** Puts the card's last save in the gap editor back: the gaps, their places and the picture as they were. */
export async function undoGapEdit(id: string, cardId: string, deps: CardsDeps = defaultCardsDeps()): Promise<GapEditResult> {
	const page = pageOfCardId(cardId);
	if (page === null) throw new CreateInputError("Unknown card", 404);
	const snap = snapshots.get(undoKey(id, cardId));
	if (!snap) throw new CreateInputError("There is no change of these gaps to put back", 409);
	const { job, result, release } = claimPage(id, page, deps);
	try {
		const at = result.cards.findIndex((c) => c.id === cardId);
		if (at < 0) throw new CreateInputError("Unknown card", 404);
		const card = clone(snap.before) as CardDraft as LegendClozeCard;
		card.adopted = result.cards[at]!.adopted; // adopting since is not undone here
		result.cards[at] = card;
		await redrawPicture(job, page, card, deps);
		savePage(id, result, deps);
		snapshots.delete(undoKey(id, cardId));
		return { view: viewOf(id, page, card), changes: { removed: [], added: [], moved: [], renamed: [] }, study: null, undo: false };
	} finally {
		release();
	}
}
