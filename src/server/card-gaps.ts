/**
 * The gap editor's server side (Learnbox 2.0, 2026-11-22): one whole-figure card of a Create job shown with every gap on its big
 * picture (`gapEditorView`), the learner's changes saved in one go (`editCardGaps` — the gaps moved, taken out, added, the picture
 * drawn again), and the last save put back (`undoGapEdit`). The rules are core/card-gaps.ts.
 */

import * as fs from "node:fs";
import * as path from "node:path";
import { draftToStudyCards, legendPictureOf, mediaOf, studyCardId, withLegendPicture } from "../core/card-adopt.ts";
import { applyGapEdit, gapEditChanged, gapSpots } from "../core/card-gaps.ts";
import { CardEditError } from "../core/card-edit.ts";
import { MAX_GAPS_PER_CARD } from "../core/card-occlusion.ts";
import { isGapCard } from "../core/card-util.ts";
import { CreateInputError } from "../core/contracts.ts";
import type { CardDraft, CardPageResult, GapEditChanges, GapEditorView, GapEditResult, LegendClozeCard } from "../core/contracts/create-cards.ts";
import type { StudyCard } from "../core/contracts/study.ts";
import type { CardsJob } from "../core/contracts.ts";
import { gapCardsOf } from "./card-pages.ts";
import { pageOfCardId, requireCards, savePage, type CardsDeps, defaultCardsDeps } from "./create-cards.ts";
import { claimPage, redrawPicture } from "./create-cards-edit.ts";
import { type CreateDeps, defaultCreateDeps } from "./create-shared.ts";

/** What one save changed, kept so the save can be put back (one step per card; on globalThis like the page locks). */
interface GapSnapshot {
	/** The card as it was before the save. */
	before: LegendClozeCard;
	/** The collection's cards of the draft as they were (the ones the save changed), the ones it deleted, the ones it made. */
	study: { previous: StudyCard[]; removed: string[]; created: string[] } | null;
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
		const study = card.adopted ? followInCollection(job, card, changes, deps) : null;
		savePage(id, result, deps);
		snapshots.set(undoKey(id, cardId), { before, study: study?.undo ?? null });
		return { view: viewOf(id, page, card), changes, study: study?.counts ?? null, undo: true };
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
		if (!card.adopted) card.adopted = result.cards[at]!.adopted; // adopted after the save: that stays
		result.cards[at] = card;
		await redrawPicture(job, page, card, deps);
		if (snap.study) {
			// the collection as it was: the changed cards' old records, the deleted ones back (with their reviews), the new ones gone
			deps.study.upsertCards(snap.study.previous);
			deps.study.restoreCards(snap.study.removed);
			for (const cid of snap.study.created) deps.study.removeCard(cid);
		}
		savePage(id, result, deps);
		snapshots.delete(undoKey(id, cardId));
		return { view: viewOf(id, page, card), changes: { removed: [], added: [], moved: [], renamed: [] }, study: null, undo: false };
	} finally {
		release();
	}
}

// ─── the collection follows ──────────────────────────────────────────────────

/** The parts of a gap card's Text after its picture: one per line of gaps (the draft's lines, as HTML). */
const linesOf = (text: string): { picture: string; lines: string[] } => {
	const picture = legendPictureOf(text);
	const rest = text.slice(picture.length).replace(/^<br>/, "");
	return { picture, lines: rest === "" ? [] : rest.split("<br>") };
};
const lineWith = (lines: readonly string[], n: number): number => lines.findIndex((l) => l.includes(`{{c${n}::`));

/**
 * A collection card's Text after a save: the picture part from the draft as it is now, the lines of gaps taken out gone, the lines of
 * renamed gaps and of new gaps as the draft makes them; every other line stays as the learner left it.
 */
export function gapTextAfter(old: string, fresh: string, changes: GapEditChanges): string {
	const next = withLegendPicture(old, fresh);
	const { picture, lines } = linesOf(next);
	const made = linesOf(fresh).lines;
	let out = lines.filter((l) => !changes.removed.some((n) => l.includes(`{{c${n}::`)));
	for (const n of changes.renamed) {
		const at = lineWith(out, n);
		const line = made[lineWith(made, n)];
		if (at >= 0 && line !== undefined) out = out.map((l, i) => (i === at ? line : l));
	}
	for (const n of changes.added) {
		const line = made[lineWith(made, n)];
		if (line !== undefined && lineWith(out, n) < 0) out = [...out, line];
	}
	return picture ? `${picture}<br>${out.join("<br>")}` : out.join("<br>");
}

/**
 * The cards of the collection follow a save of an adopted draft: every gap card shows the new picture and the changed lines (its
 * learning progress stays), the card of a gap taken out is deleted (a tombstone: Undo brings it back with its reviews), a new gap is a
 * new card in the same course and subdeck. Answers with the counts and what it takes to put it back.
 */
export function followInCollection(
	job: CardsJob,
	card: LegendClozeCard,
	changes: GapEditChanges,
	deps: CardsDeps,
	/** Gaps that come back ("Bring back"): gap number → the card deleted with it, brought back (with its reviews) instead of a new one. */
	revive: ReadonlyMap<number, string> = new Map(),
): { counts: NonNullable<GapEditResult["study"]>; undo: NonNullable<GapSnapshot["study"]> } {
	const at = deps.now().toISOString();
	const revived = new Set(revive.size > 0 ? deps.study.restoreCards([...revive.values()]) : []);
	if (revived.size > 0) {
		// a card brought back belongs to the gap's card and number of today (the gap may have moved since: the gaps evened out)
		const gapOf = new Map([...revive].map(([n, cid]) => [cid, n]));
		const back = deps.study.readCards().filter((c) => revived.has(c.id));
		deps.study.upsertCards(back.map((c) => ({ ...c, origin: { ...c.origin, draftId: card.id } as StudyCard["origin"], variant: gapOf.get(c.id)! - 1 })));
	}
	const all = deps.study.readCards();
	const byGap = gapCardsOf(job, card, all);
	const removed = new Set(changes.removed.map((n) => n - 1));
	const template = [...byGap.entries()].sort((a, b) => a[0] - b[0]).find(([v, c]) => !removed.has(v) && !revived.has(c.id))?.[1] ?? [...byGap.values()].find((c) => revived.has(c.id));
	const fresh = draftToStudyCards(card, { jobId: job.id, jobName: job.name, courseId: template?.courseId ?? card.adopted!.courseId, ...(template?.topic ? { defaultTopic: template.topic } : {}), at });
	const freshText = fresh[0]?.fields.Text ?? "";

	const previous: StudyCard[] = [];
	const changed: StudyCard[] = [];
	for (const [variant, study] of byGap) {
		if (removed.has(variant) || revived.has(study.id)) continue;
		const Text = gapTextAfter(study.fields.Text ?? "", freshText, changes);
		if (Text === study.fields.Text) continue;
		previous.push(study);
		changed.push({ ...study, fields: { ...study.fields, Text }, editedAt: at });
	}
	// a card brought back shows what its siblings show now (it was put away with the Text of that day)
	for (const study of byGap.values()) {
		if (!revived.has(study.id)) continue;
		const like = changed.find((c) => c.id === template?.id && !revived.has(c.id));
		const Text = like?.fields.Text ?? gapTextAfter(study.fields.Text ?? "", freshText, changes);
		changed.push({ ...study, fields: { ...study.fields, Text }, editedAt: at });
	}
	const gone: string[] = [];
	for (const variant of removed) {
		const study = byGap.get(variant);
		if (study) gone.push(study.id);
	}
	const created: StudyCard[] = [];
	const taken = new Set(all.map((c) => c.id));
	for (const n of changes.added) {
		if (byGap.has(n - 1)) continue; // brought back with its own card
		const made = fresh.find((c) => c.variant === n - 1);
		if (!made) continue;
		let cid = `${studyCardId(job.id, card.id)}_g${n}`;
		for (let k = 2; taken.has(cid); k++) cid = `${studyCardId(job.id, card.id)}_g${n}_${k}`;
		taken.add(cid);
		const like = changed.find((c) => c.id === template?.id) ?? template;
		created.push({
			...made,
			id: cid,
			...(like ? { courseId: like.courseId, tags: [...like.tags], core: like.core, ...(like.topic ? { topic: like.topic } : {}), ...(like.tier ? { tier: like.tier } : {}) } : {}),
			fields: { ...made.fields, ...(like ? { Text: like.fields.Text ?? made.fields.Text ?? "" } : {}) },
		});
	}

	if (changed.length + created.length > 0) {
		fs.mkdirSync(deps.studyMediaDir, { recursive: true });
		const from = deps.create.mediaDir(job.id);
		for (const name of mediaOf(card)) {
			const target = path.join(deps.studyMediaDir, name);
			if (!fs.existsSync(target) && fs.existsSync(path.join(from, name))) fs.copyFileSync(path.join(from, name), target);
		}
	}
	deps.study.upsertCards([...changed, ...created]);
	for (const cid of gone) deps.study.removeCard(cid);

	// the draft names its first card still in the collection (the page view finds the draft's cards by it)
	const first = [...gapCardsOf(job, card, deps.study.readCards()).entries()].sort((a, b) => a[0] - b[0])[0]?.[1];
	if (first && card.adopted) card.adopted = { ...card.adopted, cardId: first.id };

	return { counts: { updated: changed.length - revived.size, removed: gone.length, created: created.length + revived.size }, undo: { previous, removed: gone, created: created.map((c) => c.id) } };
}
