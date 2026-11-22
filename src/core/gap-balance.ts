/**
 * Evening out the gaps of a split figure (Learnbox 2.0, 2026-11-22): a figure with more than 10 labels is asked on several whole-figure
 * cards, and after the duplicate check has set gaps aside the cards can be very uneven (10 + 2 + 1). The learner wants an even field:
 * the gaps still asked are dealt out again over as few cards as the limit needs, as evenly as possible (13 → 7 + 6), in the order they
 * had (card by card, line by line — the model's regions stay together). Pure; drawing the pictures again is the server's job.
 *
 * Drafts are dealt out; a figure whose cards are ALL in the collection only with `withCollection` (the learner's clean-up: the server then
 * moves each gap's study card along, see `moves`). A figure partly in the collection, with a card made by hand, or with a line of two gaps
 * is left as it is.
 */

import { bboxOverlapRatio, isGapCard } from "./card-util.ts";
import { MAX_GAPS_PER_CARD } from "./card-occlusion.ts";
import { gapsOf, textGapNumbers } from "./gap-dedupe.ts";
import type { CardDraft, LegendClozeCard, RemovedGap } from "./contracts/create-cards.ts";
import type { Box } from "./contracts/page-layout.ts";

/** The note on a card that gave all its gaps to the other cards of its figure. */
export const MERGED_NOTE_PREFIX = "Gaps evened out into ";

/** One gap still asked, with everything that goes with it. */
interface Dealt {
	line: string;
	/** The printed name in the picture (page-normalised), for a gap that covers it. */
	label?: Box;
	/** The ring around a printed number (figure-local), for a gap that points at it. */
	marker?: Box;
	markerNum?: string;
}

/** A gap set aside, with its picture boxes, moving with the card it is on. */
interface Aside {
	gap: RemovedGap;
	label?: Box;
	marker?: Box;
	markerNum?: string;
}

const sameBox = (a: readonly number[], b: readonly number[]): boolean => a.every((v, i) => Math.abs(v - b[i]!) < 1e-6);
const figKey = (c: LegendClozeCard): string => JSON.stringify(c.image?.bbox ?? null);
const renumber = (line: string, n: number): string => line.replace(/\{\{c\d+::/, `{{c${n}::`);

/** The sizes of `k` piles for `n` gaps, as even as can be (13, 2 → [7, 6]). */
export const evenSizes = (n: number, k: number): number[] => Array.from({ length: k }, (_, i) => Math.floor(n / k) + (i < n % k ? 1 : 0));

/** Where a gap went: from gap `fromN` of card `from` to gap `toN` of card `to` (`aside`: a gap set aside, travelling with its card). */
export interface GapMove {
	from: string;
	fromN: number;
	to: string;
	toN: number;
	aside?: true;
}

/** Can this figure's cards be dealt out again? Returns the live cards in their order, or null. */
function dealable(cards: readonly LegendClozeCard[], withCollection: boolean): LegendClozeCard[] | null {
	if (cards.some((c) => c.manual)) return null;
	const live = cards.filter((c) => !c.deleted);
	const adopted = live.filter((c) => c.adopted).length;
	// drafts only, unless asked; and never a figure partly in the collection (its gaps could not all keep their cards)
	if (adopted > 0 && (!withCollection || adopted < live.length)) return null;
	if (live.length < 2) return null;
	for (const c of live) if (gapsOf(c).length !== textGapNumbers(c.text).size) return null; // a line the dealing cannot take apart
	return live;
}

/**
 * Deals the gaps of each split figure of a page out again (see the file's comment). Changes the cards in place and returns the ids of the
 * cards whose pictures must be drawn again (the live ones of every figure that changed, and the ones left empty and thrown away).
 */
export function balanceGapCards(pageCards: readonly CardDraft[], opts: { max?: number; withCollection?: boolean } = {}): { changed: string[]; moves: GapMove[] } {
	const max = opts.max ?? MAX_GAPS_PER_CARD;
	const byFigure = new Map<string, LegendClozeCard[]>();
	for (const c of pageCards) {
		if (!isGapCard(c) || !c.image) continue;
		const key = figKey(c);
		byFigure.set(key, [...(byFigure.get(key) ?? []), c]);
	}
	const changed: string[] = [];
	const moves: GapMove[] = [];
	for (const cards of byFigure.values()) {
		const live = dealable(cards, opts.withCollection === true);
		if (!live) continue;

		// every gap still asked, in order; every gap set aside, with the card it is on
		const dealt: (Dealt & { from: string; fromN: number })[] = live.flatMap((c) =>
			gapsOf(c).map((g) => {
				const key = String(g.n);
				const label = c.labelBoxes?.[key];
				if (label) return { from: c.id, fromN: g.n, line: g.line, label: [...label] as Box };
				const marker = c.markerBoxes[key];
				return { from: c.id, fromN: g.n, line: g.line, ...(marker ? { marker: [...marker] as Box, markerNum: c.markerNums[key] ?? "" } : {}) };
			}),
		);
		const k = Math.ceil(dealt.length / max);
		const sizes = evenSizes(dealt.length, k);
		const now = live.map((c) => gapsOf(c).length);
		if (k === live.length && now.every((n, i) => n === sizes[i])) continue; // already even

		// every name printed in the picture (to cover on the cards that do not ask it)
		const printed: Box[] = [];
		const addPrinted = (b: readonly number[] | undefined) => {
			if (b && !printed.some((p) => bboxOverlapRatio(p, b as Box) >= 0.5 || bboxOverlapRatio(b as Box, p) >= 0.5)) printed.push([...b] as Box);
		};
		for (const c of cards) {
			for (const b of Object.values(c.labelBoxes ?? {})) addPrinted(b);
			for (const b of Object.values(c.otherLabelBoxes ?? {})) addPrinted(b);
		}
		const asides = new Map<string, (Aside & { from: string })[]>(
			live.map((c) => [
				c.id,
				(c.removedGaps ?? []).map((gap): Aside & { from: string } => {
					const key = String(gap.n);
					return { from: c.id, gap, ...(c.labelBoxes?.[key] ? { label: [...c.labelBoxes[key]!] as Box } : {}), ...(c.markerBoxes[key] ? { marker: [...c.markerBoxes[key]!] as Box, markerNum: c.markerNums[key] ?? "" } : {}) };
				}),
			]),
		);

		let at = 0;
		const keep = live.slice(0, k);
		const gone = live.slice(k);
		// the gaps set aside on a card that goes travel with the first card
		for (const c of gone) asides.set(keep[0]!.id, [...(asides.get(keep[0]!.id) ?? []), ...(asides.get(c.id) ?? [])]);
		keep.forEach((card, i) => {
			const mine = dealt.slice(at, at + sizes[i]!);
			at += sizes[i]!;
			const labelBoxes: Record<string, Box> = {};
			const markerBoxes: Record<string, Box> = {};
			const markerNums: Record<string, string> = {};
			const place = (n: number, d: { label?: Box; marker?: Box; markerNum?: string }) => {
				if (d.label) labelBoxes[String(n)] = d.label;
				else if (d.marker) {
					markerBoxes[String(n)] = d.marker;
					markerNums[String(n)] = d.markerNum ?? "";
				}
			};
			const lines = mine.map((d, j) => {
				place(j + 1, d);
				moves.push({ from: d.from, fromN: d.fromN, to: card.id, toN: j + 1 });
				return renumber(d.line, j + 1);
			});
			const removed = (asides.get(card.id) ?? []).map((a, j) => {
				const n = mine.length + j + 1;
				place(n, a);
				moves.push({ from: a.from, fromN: a.gap.n, to: card.id, toN: n, aside: true });
				return { ...a.gap, n, line: renumber(a.gap.line, n) };
			});
			const own = [...Object.values(labelBoxes)];
			const others = printed.filter((p) => !own.some((o) => sameBox(o, p) || bboxOverlapRatio(o, p) >= 0.5));
			card.text = lines.join("\n");
			card.labelBoxes = labelBoxes;
			card.markerBoxes = markerBoxes;
			card.markerNums = markerNums;
			if (Object.keys(labelBoxes).length === 0) delete card.labelBoxes;
			card.otherLabelBoxes = Object.fromEntries(others.map((b, j) => [`o${j + 1}`, b]));
			if (others.length === 0) delete card.otherLabelBoxes;
			if (removed.length > 0) card.removedGaps = removed;
			else delete card.removedGaps;
			card.lastGap = mine.length + removed.length;
			delete card.keptGaps;
			delete card.cover; // drawn anew
			changed.push(card.id);
		});
		for (const c of gone) {
			c.deleted = true;
			c.note = `${MERGED_NOTE_PREFIX}${keep.map((x) => x.id).join(", ")}`;
			delete c.removedGaps;
			changed.push(c.id);
		}
	}
	return { changed, moves };
}
