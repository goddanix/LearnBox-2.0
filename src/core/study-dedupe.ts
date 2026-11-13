/**
 * Duplicate and near-duplicate cards in a course's live collection (Learnbox 2.0, 2026-11, the Cards screen's duplicate dialog).
 * PURE. The draft-level dedupe (core/card-dedupe.ts) works on cards that are not adopted yet; this one works on study cards, using the same
 * helpers (norm / tokens / jaccard) and the same default threshold.
 *
 * Deliberately careful, because what it finds the learner may delete:
 *  - cards of ONE note or PDF draft are never duplicates of each other (a basic card and its reverse, the gaps of one cloze sentence),
 *  - a cloze sentence with ANOTHER gap asks something else, so it is not a duplicate,
 *  - an image occlusion counts only with the very same picture AND the same label (the same label in two places stays),
 *  - cards of different kinds are never compared,
 *  - cards whose texts hold other numbers, or that show other pictures, are other cards (found on the real collection: "swing phase … 40%"
 *    next to "stance phase … 60%", and one legend text over two different figures).
 * Groups come with a keep suggestion: the card with the most reviews (its history is the part that cannot be remade), else one that is not
 * paused (a paused card is not being learned), else the older one.
 */

import type { StudyCard } from "./contracts/study.ts";
import { CLOZE_RE, clozePlain, jaccard, norm, tokens } from "./card-util.ts";
import { DEFAULT_THRESHOLD } from "./card-dedupe.ts";
import { cardFaces, plainText } from "./study-link.ts";

export const DUPLICATE_DEFAULT_THRESHOLD = DEFAULT_THRESHOLD;
/** Below this two cards are not "similar", they merely share a topic. */
export const DUPLICATE_MIN_THRESHOLD = 0.5;
/** Very common words are not used to find candidates. */
const MAX_POSTING = 200;

export interface DuplicateGroup {
	/** The cards, the suggested keeper first. */
	ids: string[];
	/** The weakest link between two of them (1 = identical text). */
	score: number;
	reason: "identical" | "similar";
	/** The card to keep: most reviews, else not paused, else the older. */
	keep: string;
}

/** Cards that share a key are of one note or draft: never duplicates of each other. */
export function noteKeyOf(card: StudyCard): string {
	const o = card.origin;
	if (o.kind === "anki-import") return `anki:${o.noteId}`;
	if ((o.kind === "pdf" || o.kind === "graph") && o.jobId && o.draftId) return `${o.kind}:${o.jobId}:${o.draftId}`;
	if (o.kind === "manual" && o.noteId) return `manual:${o.noteId}`;
	return `card:${card.id}`;
}

interface Profile {
	card: StudyCard;
	norm: string;
	tokens: Set<string>;
	/** Cloze: the gap this card asks (normalised) and its words. */
	gap: string | null;
	gapTokens: Set<string>;
	/** Occlusion: the picture file. */
	image: string | null;
	/** The numbers in the text, and the picture files the card shows. */
	numbers: Set<string>;
	pics: Set<string>;
}

const imageOf = (html: string | undefined): string | null => /<img\b[^>]*\bsrc\s*=\s*["']([^"']+)["']/i.exec(html ?? "")?.[1] ?? null;

const IMG_TAG = /<img\b[^>]*?\bsrc\s*=\s*["']([^"']*)["'][^>]*>/gi;
const fileOf = (src: string): string => src.split("/").pop() ?? src;

/**
 * A field as plain words for comparing, and the pictures it shows (file names). The pictures are kept apart from the words: a card whose
 * question is a picture is another card when the picture is another, however alike the words.
 */
function face(html: string): { text: string; pics: string[] } {
	const pics: string[] = [];
	const text = plainText(html.replace(IMG_TAG, (_m, src: string) => (pics.push(fileOf(src)), " ")));
	return { text, pics };
}

/** The numbers in a text: "60%" and "40%" are different facts however alike the words around them. */
const numbersOf = (text: string): Set<string> => new Set(text.match(/\d+(?:[.,]\d+)?/g) ?? []);
const sameSet = (a: ReadonlySet<string>, b: ReadonlySet<string>): boolean => a.size === b.size && [...a].every((x) => b.has(x));

function profile(card: StudyCard): Profile {
	const base = { card, gap: null, gapTokens: new Set<string>(), image: null };
	const build = (text: string, pics: readonly string[], extra: Partial<Profile> = {}): Profile => ({
		...base,
		norm: norm(text),
		tokens: tokens(text),
		numbers: numbersOf(text),
		pics: new Set(pics),
		...extra,
	});
	if (card.kind === "cloze") {
		const raw = card.fields.Text ?? "";
		const { text, pics } = face(clozePlain(raw));
		const active = (card.variant ?? 0) + 1;
		const gaps = [...raw.matchAll(CLOZE_RE)].filter((m) => Number(m[1]) === active).map((m) => m[2]!);
		return build(text, pics, { gap: norm(gaps.join(" ")), gapTokens: tokens(gaps.join(" ")) });
	}
	if (card.kind === "occlusion") {
		// the picture decides (below); its answer picture is a masked copy of it
		return build(face(`${card.fields.Header ?? ""} ${card.fields.Answer ?? ""}`).text, [], { image: imageOf(card.fields.QuestionImage) });
	}
	const { front, back } = cardFaces(card);
	const { text, pics } = face(`${front} ${back}`);
	return build(text, pics);
}

type Verdict = { score: number; reason: DuplicateGroup["reason"] } | null;

function compare(a: Profile, b: Profile, threshold: number): Verdict {
	if (a.card.kind !== b.card.kind || a.card.courseId !== b.card.courseId) return null;
	if (noteKeyOf(a.card) === noteKeyOf(b.card)) return null;
	if (a.tokens.size === 0 || b.tokens.size === 0) return null;
	if (a.card.kind === "occlusion" && (a.image === null || a.image !== b.image)) return null;
	// other numbers, other pictures: other facts to learn, however alike the words (swing phase 40% vs stance phase 60%)
	if (!sameSet(a.numbers, b.numbers) || !sameSet(a.pics, b.pics)) return null;
	if (a.card.kind === "cloze") {
		// the same sentence with another gap is another thing to learn
		const sameGap = a.gap === b.gap;
		if (!sameGap && !(a.gapTokens.size > 0 && b.gapTokens.size > 0 && jaccard(a.gapTokens, b.gapTokens) >= 0.6)) return null;
	}
	if (a.norm === b.norm) return { score: 1, reason: "identical" };
	const j = jaccard(a.tokens, b.tokens);
	return j >= threshold ? { score: Math.round(j * 1000) / 1000, reason: "similar" } : null;
}

/**
 * The groups of duplicate / similar cards among these cards (the cards of ONE course: pass them already filtered). `reviews` is how many
 * reviews each card has (for the keep suggestion). A group is a chain of pairs at or above the threshold; its score is its weakest pair.
 * Most certain first.
 */
export function findStudyDuplicates(cards: readonly StudyCard[], reviews: ReadonlyMap<string, number>, threshold: number = DUPLICATE_DEFAULT_THRESHOLD): DuplicateGroup[] {
	const th = Math.min(1, Math.max(DUPLICATE_MIN_THRESHOLD, threshold));
	const profiles = cards.map(profile);

	// candidate pairs: identical text, and cards that share rare words
	const edges = new Map<string, number>();
	const edge = (i: number, j: number, verdict: Verdict) => {
		if (verdict) edges.set(i < j ? `${i}|${j}` : `${j}|${i}`, verdict.score);
	};
	const byNorm = new Map<string, number[]>();
	const postings = new Map<string, number[]>();
	profiles.forEach((p, i) => {
		if (p.norm !== "") byNorm.set(p.norm, [...(byNorm.get(p.norm) ?? []), i]);
		for (const t of p.tokens) {
			const list = postings.get(t);
			if (list) list.push(i);
			else postings.set(t, [i]);
		}
	});
	for (const same of byNorm.values()) {
		for (let x = 0; x < same.length; x++) for (let y = x + 1; y < same.length; y++) edge(same[x]!, same[y]!, compare(profiles[same[x]!]!, profiles[same[y]!]!, th));
	}
	profiles.forEach((p, i) => {
		const shared = new Map<number, number>();
		for (const t of p.tokens) {
			const list = postings.get(t)!;
			if (list.length > MAX_POSTING) continue;
			for (const j of list) if (j > i) shared.set(j, (shared.get(j) ?? 0) + 1);
		}
		for (const [j, n] of shared) {
			// two cards that share one word are not candidates, unless that is all the words one of them has
			if (n < Math.min(2, p.tokens.size, profiles[j]!.tokens.size)) continue;
			edge(i, j, compare(p, profiles[j]!, th));
		}
	});

	// groups = connected components of the pairs
	const parent = profiles.map((_p, i) => i);
	const find = (x: number): number => (parent[x] === x ? x : (parent[x] = find(parent[x]!)));
	for (const key of edges.keys()) {
		const [a, b] = key.split("|").map(Number) as [number, number];
		parent[find(a)] = find(b);
	}
	const members = new Map<number, number[]>();
	const weakest = new Map<number, number>();
	if (edges.size > 0) {
		profiles.forEach((_p, i) => {
			const root = find(i);
			members.set(root, [...(members.get(root) ?? []), i]);
		});
		for (const [key, s] of edges) {
			const root = find(Number(key.split("|")[0]));
			weakest.set(root, Math.min(weakest.get(root) ?? 1, s));
		}
	}
	const groups: DuplicateGroup[] = [];
	for (const [root, m] of members) {
		if (m.length < 2) continue;
		const score = weakest.get(root) ?? 1;
		const ordered = m
			.map((i) => profiles[i]!.card)
			.sort(
				(a, b) =>
					(reviews.get(b.id) ?? 0) - (reviews.get(a.id) ?? 0) ||
					Number(a.suspended === true) - Number(b.suspended === true) ||
					Date.parse(a.createdAt) - Date.parse(b.createdAt) ||
					a.id.localeCompare(b.id),
			);
		groups.push({ ids: ordered.map((c) => c.id), score, reason: score === 1 ? "identical" : "similar", keep: ordered[0]!.id });
	}
	return groups.sort((a, b) => b.score - a.score || b.ids.length - a.ids.length || a.keep.localeCompare(b.keep));
}
