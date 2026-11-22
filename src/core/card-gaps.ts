/**
 * The gap editor of a whole-figure card (Learnbox 2.0, 2026-11-22): every gap of the card as a box on the big picture, moved,
 * taken out or added by hand. Pure: reads a card into what the editor shows (`gapSpots`) and applies what the editor sends
 * back (`applyGapEdit`). Drawing the picture again is the server's job.
 *
 * Two kinds of gap: "cover" — the name stands in the picture as text, the picture covers it grey and the marker sits on it
 * (`labelBoxes`, page-normalised); "point" — the picture shows a printed number, the marker rings it and the number stays
 * visible (`markerBoxes`, figure-local). The editor works figure-local for both.
 */

import { CardEditError } from "./card-edit.ts";
import { MAX_GAPS_PER_CARD } from "./card-occlusion.ts";
import { CLOZE_RE, clampBbox, cleanText, clozeOk, validBbox } from "./card-util.ts";
import { gapsOf, NO_PLACE_PREFIX, silentLabelBoxes } from "./gap-dedupe.ts";
import { toLocal } from "./mask-plan.ts";
import type { GapEditChanges, GapEditInput, GapSpot, LegendClozeCard } from "./contracts/create-cards.ts";
import type { Box } from "./contracts/page-layout.ts";

/** The smallest side a gap box may have (figure-local): smaller is a slip of the mouse, not a box. */
const MIN_GAP_SIDE = 0.004;

const round4 = (v: number) => Math.round(v * 1e4) / 1e4;

/** A figure-local box → page-normalised. */
export function fromLocal(box: readonly number[], fig: readonly number[]): Box {
	const fw = fig[2]! - fig[0]!;
	const fh = fig[3]! - fig[1]!;
	return [round4(fig[0]! + box[0]! * fw), round4(fig[1]! + box[1]! * fh), round4(fig[0]! + box[2]! * fw), round4(fig[1]! + box[3]! * fh)];
}

const local = (box: readonly number[], fig: readonly number[]): Box => clampBbox(toLocal(box, fig));

/** Every gap number the text uses, the ones on lines the editor cannot take apart too. */
const allNumbers = (text: string): number[] => [...text.matchAll(new RegExp(CLOZE_RE))].map((m) => Number(m[1]));

/**
 * What the gap editor shows of a card: each gap the editor can take apart (a line with one gap whose number is used once), with
 * its box in the picture (figure-local) when it has one; the labels the other cards of the figure ask; and how many gaps stay out
 * of reach. A card without a picture has nothing to show.
 */
export function gapSpots(card: LegendClozeCard): { gaps: GapSpot[]; others: Box[]; fixedGaps: number } {
	const fig = card.image?.bbox;
	if (!fig) return { gaps: [], others: [], fixedGaps: 0 };
	const gaps = gapsOf(card).map((g): GapSpot => {
		const key = String(g.n);
		const label = card.labelBoxes?.[key];
		if (label) return { n: g.n, term: g.answer, number: g.number, kind: "cover", box: local(label, fig) };
		const marker = card.markerBoxes[key];
		if (marker) return { n: g.n, term: g.answer, number: g.number, kind: "point", box: clampBbox(marker) };
		return { n: g.n, term: g.answer, number: g.number, kind: g.number ? "point" : "cover", box: null };
	});
	const editable = new Set(gaps.map((g) => g.n));
	const fixedGaps = new Set(allNumbers(card.text).filter((n) => !editable.has(n))).size;
	// the names other cards of the figure ask, and the ones set aside as duplicates: covered, but no gap here
	const others = [...Object.values(card.otherLabelBoxes ?? {}), ...Object.values(silentLabelBoxes(card))].map((b) => local(b, fig));
	return { gaps, others, fixedGaps };
}

/** One gap of the editor's answer, checked. */
function readInput(raw: unknown, i: number): GapEditInput {
	const o = typeof raw === "object" && raw !== null && !Array.isArray(raw) ? (raw as Record<string, unknown>) : null;
	if (!o) throw new CardEditError(`Gap ${i + 1} is not valid.`);
	const term = cleanText(o.term).replace(/\s*\n\s*/g, " ");
	if (!term) throw new CardEditError(`Gap ${i + 1} has no term.`);
	if (/\{\{|\}\}|::/.test(term)) throw new CardEditError(`The term of gap ${i + 1} must not contain "{{", "}}" or "::".`);
	const number = cleanText(o.number).replace(/\s+/g, " ");
	if (/\{\{|\}\}/.test(number)) throw new CardEditError(`The number of gap ${i + 1} must not contain "{{" or "}}".`);
	if (o.kind !== "cover" && o.kind !== "point") throw new CardEditError(`Gap ${i + 1} must cover a name or point at a number.`);
	if (!validBbox(o.box)) throw new CardEditError(`Gap ${i + 1} has no valid place in the picture.`);
	const box = clampBbox(o.box);
	if (box[2] - box[0] < MIN_GAP_SIDE || box[3] - box[1] < MIN_GAP_SIDE) throw new CardEditError(`The box of gap ${i + 1} is too small.`);
	let n: number | undefined;
	if (o.n !== undefined && o.n !== null) {
		if (typeof o.n !== "number" || !Number.isInteger(o.n) || o.n < 1) throw new CardEditError(`Gap ${i + 1} has an invalid number.`);
		n = o.n;
	}
	return { ...(n === undefined ? {} : { n }), term, number, kind: o.kind, box };
}

/** The line of a gap: its printed number (if any), then the gap. */
const gapLine = (n: number, term: string, number: string): string => `${number ? `${number} ` : ""}{{c${n}::${term}}}`;

/** The highest gap number the card has used (its text, its boxes, the gaps the duplicate check took out, the editor's record). */
export function highestGap(card: LegendClozeCard): number {
	const keys = [...Object.keys(card.markerBoxes), ...Object.keys(card.labelBoxes ?? {})].map(Number).filter(Number.isInteger);
	return Math.max(0, card.lastGap ?? 0, ...allNumbers(card.text), ...keys, ...(card.removedGaps ?? []).map((g) => g.n));
}

/**
 * Applies the gap editor's answer to a card: `gaps` is the whole list as the learner left it. A gap of the card that is not in it is
 * taken out (its line and its boxes); a gap with `n` keeps its number and takes the term, the printed number, the kind and the box sent;
 * a gap without `n` is new and gets the next number never used on this card. Gaps the editor cannot take apart stay as they are.
 * Everything is checked first, so a refused edit changes nothing. The card is marked edited.
 */
export function applyGapEdit(card: LegendClozeCard, raw: unknown): GapEditChanges {
	if (!card.image) throw new CardEditError("This card has no picture.");
	if (!Array.isArray(raw)) throw new CardEditError("The gaps must be a list.");
	const inputs = raw.map(readInput);
	const fig = card.image.bbox;
	const { gaps } = gapSpots(card);
	const byN = new Map(gaps.map((g) => [g.n, g]));
	const seen = new Set<number>();
	for (const g of inputs) {
		if (g.n === undefined) continue;
		if (!byN.has(g.n)) throw new CardEditError(`This card has no gap ${g.n} to change.`);
		if (seen.has(g.n)) throw new CardEditError(`Gap ${g.n} is listed twice.`);
		seen.add(g.n);
	}
	const fixed = new Set(allNumbers(card.text).filter((n) => !byN.has(n))).size;
	const total = inputs.length + fixed;
	if (total === 0) throw new CardEditError("A card needs at least one gap — delete the card instead.");
	if (total > MAX_GAPS_PER_CARD) throw new CardEditError(`A card may have at most ${MAX_GAPS_PER_CARD} gaps.`);

	const changes: GapEditChanges = { removed: [], added: [], moved: [], renamed: [] };
	const lines = card.text.split("\n");
	const lineOf = new Map(gapsOf(card).map((g) => [g.n, g.lineIndex]));
	const drop = new Set<number>();
	const placeAt = (n: number, g: GapEditInput) => {
		const key = String(n);
		if (g.kind === "cover") {
			card.labelBoxes = { ...(card.labelBoxes ?? {}), [key]: fromLocal(g.box, fig) };
			delete card.markerBoxes[key]; // the marker follows the covered name when the picture is drawn
			delete card.markerNums[key];
		} else {
			if (card.labelBoxes) delete card.labelBoxes[key];
			card.markerBoxes[key] = [...g.box] as Box;
			card.markerNums[key] = ""; // placed by hand: no text recognition moves it
		}
	};

	// taken out
	for (const g of gaps) {
		if (seen.has(g.n)) continue;
		drop.add(lineOf.get(g.n)!);
		const key = String(g.n);
		delete card.markerBoxes[key];
		delete card.markerNums[key];
		if (card.labelBoxes) delete card.labelBoxes[key];
		changes.removed.push(g.n);
	}
	// kept: term, number, place
	for (const g of inputs) {
		if (g.n === undefined) continue;
		const old = byN.get(g.n)!;
		if (old.term !== g.term || old.number !== (g.number ?? "")) {
			lines[lineOf.get(g.n)!] = gapLine(g.n, g.term, g.number ?? "");
			changes.renamed.push(g.n);
		}
		const sameBox = old.box !== null && old.box.every((v, i) => Math.abs(v - g.box[i]!) < 1e-4);
		if (!sameBox || old.kind !== g.kind) {
			placeAt(g.n, g);
			changes.moved.push(g.n);
		}
	}
	// new
	let next = highestGap(card);
	const added: string[] = [];
	for (const g of inputs) {
		if (g.n !== undefined) continue;
		next++;
		added.push(gapLine(next, g.term, g.number ?? ""));
		placeAt(next, g);
		changes.added.push(next);
	}

	const text = [...lines.filter((_, i) => !drop.has(i)), ...added].join("\n").replace(/\n{3,}/g, "\n\n").trim();
	const { ok, why } = clozeOk(text);
	if (!ok) throw new CardEditError(`The gap text is invalid: ${why}`);
	card.text = text;
	card.lastGap = Math.max(next, highestGap(card));
	if (card.labelBoxes && Object.keys(card.labelBoxes).length === 0) delete card.labelBoxes;
	card.warnings = card.warnings.filter((w) => !w.startsWith(NO_PLACE_PREFIX) && !w.startsWith("Some terms are anchored on estimated boxes"));
	card.edited = true;
	return changes;
}

/** Did the save change anything at all? */
export const gapEditChanged = (c: GapEditChanges): boolean => c.removed.length + c.added.length + c.moved.length + c.renamed.length > 0;
