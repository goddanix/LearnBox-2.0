/**
 * Duplicates among the single gaps of the atlas mode's whole-figure cards (Learnbox 2.0, 2026-11-19). One such card holds
 * a whole figure with one gap `{{cN::term}}` per structure (one per line, often with the printed number in front); the same
 * structure comes up again on other pages, and sometimes twice on one card. So the unit of the duplicate check is the GAP,
 * not the card: only the gap line is taken out, the other gaps stay, and a card left without a gap is thrown away (soft).
 * Whatever is removed is remembered on the card (`removedGaps`) so "Bring back" can put it in again.
 *
 * Pure. The picture follows the text: it covers only the labels whose gap is still in the text (see `liveLabelBoxes`).
 */

import type { CardDraft, GapGroup, GapMember, LegendClozeCard, RemovedGap } from "./contracts/create-cards.ts";
import type { Box, PageLayout } from "./contracts/page-layout.ts";
import { bboxOverlapRatio, CLOZE_RE, isGapCard, jaccard, norm, tokens } from "./card-util.ts";
import { compareRanks, keepRank } from "./card-dedupe.ts";
import { labelPlacements } from "./card-occlusion.ts";

/** Note of a card thrown away because every one of its gaps was removed. */
export const GAPS_GONE_NOTE = "All gaps were duplicates";
/** Prefix of the warning of a gap the picture has no place for. */
export const NO_PLACE_PREFIX = "No place in the picture for gap";

// ─── gap refs ────────────────────────────────────────────────────────────────

/** "cardRef#n": a gap of a card (the card's id — or, across the PDFs of a subject, its "jobId|cardId" ref). */
export const gapRef = (cardRef: string, n: number): string => `${cardRef}#${n}`;

export function splitGapRef(ref: string): { cardRef: string; n: number } | null {
	const at = ref.lastIndexOf("#");
	if (at <= 0) return null;
	const n = Number(ref.slice(at + 1));
	return Number.isInteger(n) && n >= 1 ? { cardRef: ref.slice(0, at), n } : null;
}

// ─── reading the gaps of a card ──────────────────────────────────────────────

export interface Gap {
	n: number;
	/** The hidden term. */
	answer: string;
	/** What stands before the gap on its line (the printed number), "" when nothing. */
	number: string;
	/** The whole line, as written. */
	line: string;
	lineIndex: number;
}

/** Every gap number the text mentions, as the keys the box maps use ("1", "2" …). */
export function textGapNumbers(text: string): Set<string> {
	return new Set([...text.matchAll(new RegExp(CLOZE_RE))].map((m) => String(Number(m[1]))));
}

/**
 * The gaps of a whole-figure card that can be taken out on their own: a line with exactly one gap whose number appears
 * nowhere else in the text. (A line with several gaps, or a number used twice, is left alone — removing it would take
 * something else with it.)
 */
export function gapsOf(card: LegendClozeCard): Gap[] {
	const uses = new Map<number, number>();
	for (const m of card.text.matchAll(new RegExp(CLOZE_RE))) uses.set(Number(m[1]), (uses.get(Number(m[1])) ?? 0) + 1);
	const out: Gap[] = [];
	card.text.split("\n").forEach((line, lineIndex) => {
		const found = [...line.matchAll(new RegExp(CLOZE_RE))];
		if (found.length !== 1) return;
		const m = found[0]!;
		const n = Number(m[1]);
		if (!Number.isInteger(n) || n < 1 || uses.get(n) !== 1) return;
		out.push({ n, answer: (m[2] ?? "").trim(), number: line.slice(0, m.index).trim(), line, lineIndex });
	});
	return out;
}

/** The whole-figure cards that count: not thrown away. */
const liveGapCards = (pages: readonly { cards: readonly CardDraft[] }[]): LegendClozeCard[] => pages.flatMap((p) => p.cards).filter((c): c is LegendClozeCard => isGapCard(c) && !c.deleted);

/** Every gap of the live whole-figure cards, as the review shows it. */
export function gapMembers(pages: readonly { cards: readonly CardDraft[] }[]): GapMember[] {
	return liveGapCards(pages).flatMap((card) => gapsOf(card).filter((g) => norm(g.answer) !== "").map((g) => ({ ref: gapRef(card.id, g.n), n: g.n, answer: g.answer, number: g.number, card })));
}

// ─── finding the groups ──────────────────────────────────────────────────────

const rankOf = (m: GapMember): (number | string)[] => [...keepRank(m.card).slice(0, 4), m.card.id, m.n];
const byRank = (a: GapMember, b: GapMember): number => compareRanks(rankOf(a), rankOf(b));

/** The same term (letters and digits only, any case) is the same structure — within one card as well as across cards and pages. */
export function findGapGroups(pages: readonly { cards: readonly CardDraft[] }[]): GapGroup[] {
	const byTerm = new Map<string, GapMember[]>();
	for (const m of gapMembers(pages)) byTerm.set(norm(m.answer), [...(byTerm.get(norm(m.answer)) ?? []), m]);
	const groups: Omit<GapGroup, "id">[] = [];
	for (const members of byTerm.values()) {
		if (members.length < 2) continue;
		const ordered = [...members].sort(byRank);
		groups.push({ reason: "identical", score: 1, keep: ordered[0]!.ref, gaps: ordered });
	}
	groups.sort((a, b) => compareRanks([a.gaps[0]!.card.page, a.keep], [b.gaps[0]!.card.page, b.keep]));
	return groups.map((g, i) => ({ ...g, id: `gap${i + 1}` }));
}

/** Terms that share this much of their words are worth Claude's look. */
const WEAK_JACCARD = 0.25;
/** Very common words are not used to find candidates. */
const MAX_POSTING = 200;

export interface WeakGapPair {
	a: GapMember;
	b: GapMember;
	score: number;
}

/**
 * Pairs of gaps with different terms that may still name one structure — "Orbital plate" and "Orbital plate (lamina
 * papyracea)": they share words, or one term lies inside the other. Claude judges these.
 */
export function weakGapPairs(pages: readonly { cards: readonly CardDraft[] }[]): WeakGapPair[] {
	const members = gapMembers(pages);
	const toks = members.map((m) => tokens(m.answer));
	const postings = new Map<string, number[]>();
	toks.forEach((set, i) => {
		for (const t of set) postings.set(t, [...(postings.get(t) ?? []), i]);
	});
	const seen = new Set<string>();
	const out: WeakGapPair[] = [];
	toks.forEach((set, i) => {
		const near = new Set<number>();
		for (const t of set) {
			const list = postings.get(t) ?? [];
			if (list.length > MAX_POSTING) continue;
			for (const j of list) if (j > i) near.add(j);
		}
		for (const j of near) {
			const a = members[i]!;
			const b = members[j]!;
			if (norm(a.answer) === norm(b.answer)) continue; // findGapGroups has it
			const other = toks[j]!;
			const inside = [...set].every((t) => other.has(t)) || [...other].every((t) => set.has(t));
			const score = Math.max(jaccard(set, other), inside ? 0.7 : 0);
			if (score < WEAK_JACCARD) continue;
			const key = `${a.ref}|${b.ref}`;
			if (seen.has(key)) continue;
			seen.add(key);
			out.push({ a, b, score: Math.round(score * 1000) / 1000 });
		}
	});
	return out;
}

/** What Claude sees of a gap: the term, where it stands, and the other gaps of its card (the context that tells a "plate" of the orbit from one of the pterygoid). */
export function gapBrief(m: GapMember): Record<string, unknown> {
	const others = gapsOf(m.card)
		.filter((g) => g.n !== m.n)
		.map((g) => g.answer)
		.slice(0, 12);
	return { ref: m.ref, term: m.answer, page: m.card.page, ...(m.card.tags.length > 0 ? { topic: m.card.tags.join(", ") } : {}), ...(others.length > 0 ? { same_card: others } : {}) };
}

/**
 * Claude's groups (gap refs, kept in the job's cache) as groups for the review. Gaps that are gone since (removed, their card
 * thrown away) drop out, a group left with one gap disappears, the recommended gap comes first.
 */
export function resolveSemanticGapGroups(groups: readonly { gaps: readonly string[] }[], pages: readonly { cards: readonly CardDraft[] }[]): GapGroup[] {
	const byRef = new Map(gapMembers(pages).map((m) => [m.ref, m]));
	const out: GapGroup[] = [];
	groups.forEach((g, i) => {
		const found = [...new Set(g.gaps)].flatMap((ref) => byRef.get(ref) ?? []);
		if (found.length < 2) return;
		const ordered = [...found].sort(byRank);
		out.push({ id: `gs${i + 1}`, reason: "same structure (checked by Claude)", score: 0.85, keep: ordered[0]!.ref, gaps: ordered, semantic: true });
	});
	return out;
}

// ─── removing and bringing back ──────────────────────────────────────────────

/** The text without the lines of the given gaps. */
function withoutLines(text: string, lineIndexes: ReadonlySet<number>): string {
	return text
		.split("\n")
		.filter((_, i) => !lineIndexes.has(i))
		.join("\n");
}

/**
 * Takes gaps out of the card (`notes`: gap number → why it goes; only the gap lines, the numbers of the other gaps stay as
 * they are) and remembers them. A card left without any gap is thrown away (soft). Returns how many gaps were removed.
 */
export function removeGaps(card: LegendClozeCard, notes: ReadonlyMap<number, string>): number {
	const taken = gapsOf(card).filter((g) => notes.has(g.n));
	if (taken.length === 0) return 0;
	card.text = withoutLines(card.text, new Set(taken.map((g) => g.lineIndex)));
	card.removedGaps = [...(card.removedGaps ?? []), ...taken.map((g): RemovedGap => ({ n: g.n, line: g.line, note: notes.get(g.n)! }))];
	if (textGapNumbers(card.text).size === 0) {
		card.deleted = true;
		card.note = GAPS_GONE_NOTE;
	}
	return taken.length;
}

/** Puts a line in front of the first line whose gap has a higher number (the order the card had), else at the end. */
function insertLine(card: LegendClozeCard, gapNumber: number, line: string): void {
	const lines = card.text === "" ? [] : card.text.split("\n");
	const after = gapsOf(card).find((g) => g.n > gapNumber);
	if (after) lines.splice(after.lineIndex, 0, line);
	else lines.push(line);
	card.text = lines.join("\n");
}

/**
 * Brings removed gaps back (all of them, or only those with these numbers): the line returns to its place, and a card thrown
 * away because every gap was removed is back. A number the text has taken by now stays removed. Returns how many came back.
 */
export function restoreGaps(card: LegendClozeCard, numbers?: readonly number[]): number {
	const wanted = numbers ? new Set(numbers) : null;
	const here = textGapNumbers(card.text);
	let back = 0;
	const rest: RemovedGap[] = [];
	for (const r of [...(card.removedGaps ?? [])].sort((a, b) => a.n - b.n)) {
		if ((wanted && !wanted.has(r.n)) || here.has(String(r.n))) {
			rest.push(r);
			continue;
		}
		insertLine(card, r.n, r.line);
		here.add(String(r.n));
		back++;
	}
	if (back === 0) return 0;
	// brought back by the learner: the duplicate check at the end of a run leaves these gaps alone from now on
	const kept = new Set(card.keptGaps ?? []);
	for (const r of card.removedGaps ?? []) if (!rest.includes(r)) kept.add(r.n);
	card.keptGaps = [...kept].sort((a, b) => a - b);
	if (rest.length > 0) card.removedGaps = rest;
	else delete card.removedGaps;
	if (card.deleted && card.note === GAPS_GONE_NOTE) {
		card.deleted = false;
		delete card.note;
	}
	return back;
}

// ─── the picture follows the text ────────────────────────────────────────────

/** The covered labels of the picture that belong to a gap still in the text. */
export function liveLabelBoxes(card: LegendClozeCard): Record<string, Box> {
	const live = textGapNumbers(card.text);
	return Object.fromEntries(Object.entries(card.labelBoxes ?? {}).filter(([n]) => live.has(n)));
}

/**
 * The covered labels of gaps set aside as duplicates (Learnbox 2.0, 2026-11-22): the gap is no question any more, but its name stays
 * covered in the picture — the learner asked it on another card, the picture must not give it away here. Keyed "s<n>", so the review
 * never lifts the cover (only a gap number does).
 */
export function silentLabelBoxes(card: LegendClozeCard): Record<string, Box> {
	const live = textGapNumbers(card.text);
	const out: Record<string, Box> = {};
	for (const r of card.removedGaps ?? []) {
		const key = String(r.n);
		const box = card.labelBoxes?.[key];
		if (box && !live.has(key)) out[`s${key}`] = box;
	}
	return out;
}

/** Does the picture of this card have labels to cover (the gaps still in the text, the gaps set aside, and the names other cards of the figure ask)? */
export function wantsCovers(card: LegendClozeCard): boolean {
	if (!card.image) return false;
	return Object.keys(labelPlacements({ ...liveLabelBoxes(card), ...silentLabelBoxes(card), ...(card.otherLabelBoxes ?? {}) }, card.image.bbox).covers).length > 0;
}

/** A box lies in the picture when this much of it does. */
const INSIDE = 0.9;
/** Two label boxes this much on top of each other are the same label. */
const SAME_LABEL = 0.5;

/**
 * A gap typed in by hand has no place in the picture yet: look the term up as a printed label of the page inside the picture
 * and, when it is there, cover it (and mark the gap on it). A term the page does not print inside the picture gets a warning
 * instead — the gap stays, it just has nothing to cover. Gaps that have a place (or a printed number) are left as they are.
 * Returns the numbers placed and those not found.
 */
export function placeNewGaps(card: LegendClozeCard, layout: Pick<PageLayout, "lines">): { placed: number[]; missing: number[] } {
	card.warnings = card.warnings.filter((w) => !w.startsWith(NO_PLACE_PREFIX));
	const placed: number[] = [];
	const missing: number[] = [];
	if (!card.image) return { placed, missing };
	for (const g of gapsOf(card)) {
		const key = String(g.n);
		if (card.labelBoxes?.[key] || card.markerBoxes[key]) continue;
		const term = norm(g.answer);
		const taken = [...Object.values(liveLabelBoxes(card)), ...Object.values(card.otherLabelBoxes ?? {})]; // a label of a gap that was taken out is free again; one another card of the figure asks is not
		const line = layout.lines.find((l) => {
			if (l.src === "legend" || norm(l.text) !== term) return false;
			const box = l.tight ?? l.bbox;
			return bboxOverlapRatio(box, card.image!.bbox) >= INSIDE && !taken.some((t) => bboxOverlapRatio(box, t) >= SAME_LABEL);
		});
		if (line) {
			card.labelBoxes = { ...(card.labelBoxes ?? {}), [key]: [...(line.tight ?? line.bbox)] as Box };
			placed.push(g.n);
		} else missing.push(g.n);
	}
	if (missing.length > 0) card.warnings.push(`${NO_PLACE_PREFIX}${missing.length === 1 ? "" : "s"} ${missing.join(", ")} — the term is not printed as a label inside the picture, so nothing is covered`);
	return { placed, missing };
}
