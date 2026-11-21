/**
 * Image-occlusion cards from the model's answer (Learnbox 2.0, 2026-11): which
 * line(s) of the page each covered label sits on, which part of the page is the
 * figure, and the safety nets that keep a bad answer from becoming an ugly card —
 * guessed boxes that are too large are refused, the labels of one figure always
 * end in ONE group. Also the atlas mode's whole-figure cloze. Pure; ported from
 * MedAnki's medanki/cards.py (`_expand_occlusion` and friends).
 */

import type { CardBase, CardDraft, CardSettings, DroppedCard, LegendClozeCard, OcclusionCard } from "./contracts/create-cards.ts";
import type { Box, PageLayout, PageLine } from "./contracts/page-layout.ts";
import { bboxArea, bboxOverlapRatio, clampBbox, clampTier, cleanText, padBbox, resolveRegion, union, validBbox } from "./card-util.ts";
import { type LabelCheck, MAX_LABELS_PER_FIGURE, labelCheck, parseCensus } from "./label-census.ts";
import { toLocal } from "./mask-plan.ts";

/** Fields of a card before it gets its id. */
export type CardBaseInit = Omit<CardBase, "id">;
export type LineIndex = ReadonlyMap<string, PageLine>;

/** Header over an occlusion picture when the model gives none — in the cards' language. */
export const FALLBACK_HEADER = { de: "Benenne die markierte Struktur", en: "Name the marked structure" } as const;
export const LEGEND_HEADER = {
	de: "Benenne den verdeckten Legendeneintrag (Nummer bzw. Farbe im Bild)",
	en: "Name the hidden legend entry (number or colour in the image)",
} as const;

/** Guessed (not text-anchored) masks may take at most this much of the figure. */
export const MAX_GUESSED_BOX_FRACTION = 0.15;
/** The printed number inside a figure is tiny: a "marker box" larger than this share of the figure is a mistake. */
export const MAX_MARKER_BOX_FRACTION = 0.04;

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

export const cardLang = (settings: Pick<CardSettings, "language">): "de" | "en" => (settings.language === "de" ? "de" : "en");

export function indexLines(layout: Pick<PageLayout, "lines">): Map<string, PageLine> {
	return new Map(layout.lines.map((l) => [l.id, l]));
}

/**
 * Mask box(es) for line ids: per line the box fitted to the glyphs (`tight`, which does not reach into the
 * neighbour lines; else the line box). A label on several lines becomes ONE large mask, not several small
 * ones whose edges would cut the text.
 */
export function boxesForIds(ids: unknown, lines: LineIndex): { boxes: Box[]; idsUsed: string[] } {
	let boxes: Box[] = [];
	const idsUsed: string[] = [];
	let allTight = true;
	for (const raw of Array.isArray(ids) ? ids : []) {
		const line = lines.get(String(raw));
		if (!line) continue;
		boxes.push([...(line.tight ?? line.bbox)] as Box);
		allTight = allTight && Boolean(line.tight || line.src === "ocr" || line.src === "legend");
		idsUsed.push(String(raw));
	}
	if (boxes.length > 1) boxes = [padBbox(union(boxes), allTight ? 0.0015 : 0.004)];
	return { boxes, idsUsed };
}

/**
 * The figure itself — named by the model (`figure`), or the smallest page figure that covers the used
 * labels — WITHOUT the masks. The normal occlusion unites it with the masks afterwards (they are painted
 * over anyway); the whole-figure cloze keeps only this tight part, so no uncovered legend text with the
 * answer stays visible in the picture.
 */
export function resolveFigureHint(raw: Record<string, unknown>, layout: Pick<PageLayout, "figures">, prelimUnion: Box): Box | null {
	const hint = resolveRegion(raw.figure, layout);
	if (hint) return hint;
	const candidates = layout.figures.map((f) => f.bbox).filter((b) => bboxOverlapRatio(prelimUnion, b) > 0.6);
	if (candidates.length === 0) return null;
	return candidates.reduce((best, b) => (bboxArea(b) < bboxArea(best) ? b : best));
}

interface ResolvedLabel {
	label: string;
	boxes: Box[];
	idsUsed: string[];
	fromBbox: boolean;
	hint: string;
	markerBbox: Box | null;
	tier: ReturnType<typeof clampTier>;
	/** The part of the figure the model put the label in (whole-figure mode); null when it named none. */
	part: number | null;
}

/** The "part" of an occlusion: a whole number from 1 on; anything else is no part. */
function partOf(v: unknown): number | null {
	const n = typeof v === "string" && v.trim() !== "" ? Number(v) : v;
	return typeof n === "number" && Number.isInteger(n) && n >= 1 && n <= 99 ? n : null;
}

/** Occlusion specs of a raw card → one card per covered label. Refused labels come back in `dropped`. */
export function expandOcclusion(
	raw: Record<string, unknown>,
	base: CardBaseInit,
	layout: Pick<PageLayout, "figures">,
	lines: LineIndex,
	settings: Pick<CardSettings, "ioMode" | "language">,
): { cards: OcclusionCard[]; dropped: DroppedCard[]; check?: LabelCheck } {
	const dropped: DroppedCard[] = [];
	let resolved: ResolvedLabel[] = [];
	for (const o of Array.isArray(raw.occlusions) ? raw.occlusions : []) {
		if (!isRecord(o)) continue;
		let label = cleanText(o.label);
		const { boxes, idsUsed } = boxesForIds(o.ids, lines);
		let fromBbox = false;
		if (boxes.length === 0 && validBbox(o.bbox)) {
			boxes.push(clampBbox(o.bbox));
			fromBbox = true;
		}
		if (boxes.length === 0) {
			dropped.push({ reason: "Occlusion without a box that could be resolved", raw: o });
			continue;
		}
		// The answer is optional: without one the text of the covered lines is used.
		if (!label && idsUsed.length > 0) label = cleanText(idsUsed.map((id) => lines.get(id)!.text).join(" "));
		resolved.push({
			label,
			boxes,
			idsUsed,
			fromBbox,
			hint: cleanText(o.hint),
			markerBbox: validBbox(o.marker_bbox) ? clampBbox(o.marker_bbox) : null,
			// Every label has its own tier (not every structure of a figure is equally important); without one the group's tier counts.
			tier: "priority" in o ? clampTier(o.priority) : base.tier,
			part: partOf(o.part),
		});
	}
	if (resolved.length === 0) return { cards: [], dropped: [...dropped, { reason: "No valid occlusion", raw }] };

	const prelim = union(resolved.flatMap((r) => r.boxes));
	const figHint = resolveFigureHint(raw, layout, prelim);
	const figAreaRef = figHint ? bboxArea(figHint) : bboxArea(prelim);

	// Safety net: a GUESSED mask that takes a large part of the figure is almost never one label but a whole
	// region (a colour-coded brain lobe with no text in it) — a rectangle cannot outline that cleanly.
	const kept: ResolvedLabel[] = [];
	for (const r of resolved) {
		if (r.fromBbox && !raw.user_drawn && figAreaRef > 0 && bboxArea(r.boxes[0]!) / figAreaRef > MAX_GUESSED_BOX_FRACTION) {
			dropped.push({
				reason: `Estimated mask for “${r.label}” is too large (> ${Math.round(MAX_GUESSED_BOX_FRACTION * 100)} % of the figure) — probably a whole picture region with no text to anchor on, not one label; not created.`,
				raw: { label: r.label, bbox: r.boxes[0] },
			});
			continue;
		}
		kept.push(r);
	}
	resolved = kept;
	if (resolved.length === 0) return { cards: [], dropped };

	// A marker box should hit one tiny printed digit; a much larger one is a mix-up — better none than a wrong spot.
	for (const r of resolved) {
		if (r.markerBbox && figAreaRef > 0 && bboxArea(r.markerBbox) / figAreaRef > MAX_MARKER_BOX_FRACTION) r.markerBbox = null;
	}

	const allBoxes = resolved.flatMap((r) => r.boxes);
	const figureExact = Boolean(raw.figure_exact && figHint);
	const fig: Box = figureExact ? union([figHint!, ...allBoxes.map((b) => padBbox(b, 0.004))]) : padBbox(union(figHint ? [...allBoxes, figHint] : allBoxes), 0.015);

	let mode = String(raw.mode ?? "").toLowerCase();
	if (settings.ioMode === "one" || settings.ioMode === "all") mode = settings.ioMode;
	else if (mode !== "one" && mode !== "all") mode = "one";
	const header = cleanText(raw.header) || FALLBACK_HEADER[cardLang(settings)];

	resolved = resolved.slice(0, MAX_LABELS_PER_FIGURE);
	const cards = resolved.map(
		(r): OcclusionCard => ({
			...base,
			id: "",
			type: "image_occlusion",
			tier: r.tier,
			header,
			mode: mode as "one" | "all",
			figureBbox: [...fig] as Box,
			figureExact,
			maskExact: Boolean(raw.user_drawn),
			label: r.label,
			hint: r.hint,
			...(r.part ? { part: r.part } : {}),
			boxes: r.boxes,
			markerBbox: r.markerBbox,
			allBoxes: [...allBoxes],
			needsCheck: r.fromBbox,
			questionFile: null,
			answerFile: null,
			tags: [...base.tags],
			sourceIds: r.idsUsed,
			sourceBbox: padBbox(union(r.boxes), 0.004),
			warnings: r.fromBbox ? ["Mask from an estimated box — please check the picture"] : [],
		}),
	);
	// Count again: the model's list of labels against the masks that really came out (the index is the caller's to set).
	const census = parseCensus(raw.census, lines);
	const check = census ? labelCheck(-1, census, resolved.map((r) => ({ ids: r.idsUsed, boxes: r.boxes })), figHint, lines) : undefined;
	return { cards, dropped, ...(check ? { check } : {}) };
}

// ─── the atlas mode: one cloze card per figure ───────────────────────────────

const LEADING_NUMBER = /^(?:[•\-–*]\s*)?(\d+(?:\.\d+)*)\.?(?:\s|$)/;
/** Normalised page distance: only really adjacent numbers count. */
const NUMBER_SEARCH_MAX_DIST = 0.05;

/**
 * The leading number of a line — "1.1" from a line holding just that, as from a whole outline line
 * ("• 1.1 Intervertebral surface …"); the model often names the readable outline line instead of the tiny
 * number in the picture, bullet included.
 */
export function leadingNumber(text: string | undefined): string {
	return LEADING_NUMBER.exec((text ?? "").trim())?.[1] ?? "";
}

/** The number of a legend spot when the model did not name it by id: the nearest line with a leading number close to the mask. "" when none is near enough — better no number than a wrong one. */
export function nearbyNumberLabel(layout: Pick<PageLayout, "lines">, box: Box): string {
	const cx = (box[0] + box[2]) / 2;
	const cy = (box[1] + box[3]) / 2;
	let best = "";
	let bestDist = NUMBER_SEARCH_MAX_DIST;
	for (const line of layout.lines) {
		const n = leadingNumber(line.text);
		if (!n) continue;
		const d = Math.hypot((line.bbox[0] + line.bbox[2]) / 2 - cx, (line.bbox[1] + line.bbox[3]) / 2 - cy);
		if (d < bestDist) {
			best = n;
			bestDist = d;
		}
	}
	return best;
}

/**
 * Does this occlusion name a label the model found as a text line (L… / O… / G… id) that holds no number? Then the NAME is what
 * stands in the picture. A line that starts with a number is the printed digit of a numbered figure — that stays visible.
 */
function printedAsText(c: OcclusionCard, lines: LineIndex): boolean {
	if (c.sourceIds.length === 0) return false; // an estimated box: could be a digit as well as a name — better not cover it
	return c.sourceIds.every((id) => leadingNumber(lines.get(id)?.text) === "");
}

/** A label counts as standing IN the picture when at least this share of its box lies inside it. */
const LABEL_INSIDE_RATIO = 0.9;
/** Margin around a covered label for its marker (page-normalised, before the cut to the picture). */
const LABEL_MARKER_PAD = 0.004;

/**
 * Where the labels printed in a picture sit, for the picture `figure` (page-normalised): the boxes to cover in the shared
 * picture and the marker box of each gap (both figure-local 0..1). A label that does not lie inside the picture has no place.
 */
export function labelPlacements(
	labelBoxes: Readonly<Record<string, Box>> | undefined,
	figure: Box,
): { covers: Record<string, Box>; markers: Record<string, Box> } {
	const covers: Record<string, Box> = {};
	const markers: Record<string, Box> = {};
	for (const [key, box] of Object.entries(labelBoxes ?? {})) {
		if (!validBbox(box) || bboxOverlapRatio(box, figure) < LABEL_INSIDE_RATIO) continue;
		covers[key] = toLocal(box, figure);
		markers[key] = toLocal(padBbox(box, LABEL_MARKER_PAD), figure);
	}
	return { covers, markers };
}

/** A whole-figure card asks at most this many gaps; a figure with more labels is split into several cards. */
export const MAX_GAPS_PER_CARD = 10;

/**
 * Which labels of a figure go on the same card: indices into `labels`, at most `max` per group. The model's own parts
 * (`part`) are kept; a part with more than `max` labels is cut into pieces of nearly equal size (23 → 8 + 8 + 7), walking
 * the figure top to bottom, left to right, so each piece is a region. A label the model gave no part (all of them, when it
 * named none; the ones a recount added) joins the nearest group that still has room, else groups of its own, cut the
 * same way. Within a group the model's order stays.
 */
export function groupLabels(labels: readonly { part: number | null; box: Box }[], max = MAX_GAPS_PER_CARD): number[][] {
	const centre = (i: number): [number, number] => [(labels[i]!.box[0] + labels[i]!.box[2]) / 2, (labels[i]!.box[1] + labels[i]!.box[3]) / 2];
	/** One group, or — when it is too big — pieces of nearly equal size along the walk through the figure. */
	const cut = (members: number[]): number[][] => {
		if (members.length <= max) return [members];
		const pieces = Math.ceil(members.length / max);
		const walk = [...members].sort((a, b) => centre(a)[1] - centre(b)[1] || centre(a)[0] - centre(b)[0] || a - b);
		const out: number[][] = [];
		let from = 0;
		for (let p = 0; p < pieces; p++) {
			const size = Math.floor(walk.length / pieces) + (p < walk.length % pieces ? 1 : 0);
			out.push(walk.slice(from, from + size));
			from += size;
		}
		return out;
	};

	const byPart = new Map<number, number[]>();
	const free: number[] = [];
	labels.forEach((l, i) => {
		if (l.part === null) free.push(i);
		else byPart.set(l.part, [...(byPart.get(l.part) ?? []), i]);
	});
	const groups = [...byPart.keys()].sort((a, b) => a - b).flatMap((key) => cut(byPart.get(key)!));
	const rest: number[] = [];
	for (const i of free) {
		const [x, y] = centre(i);
		let best: number[] | null = null;
		let bestDist = Infinity;
		for (const g of groups) {
			if (g.length >= max) continue;
			const d = Math.min(...g.map((k) => Math.hypot(centre(k)[0] - x, centre(k)[1] - y)));
			if (d < bestDist) {
				best = g;
				bestDist = d;
			}
		}
		if (best) best.push(i);
		else rest.push(i);
	}
	groups.push(...(rest.length > 0 ? cut(rest) : []));
	return groups.map((g) => g.sort((a, b) => a - b));
}

/**
 * The atlas mode's alternative to single occlusions: a cloze card with the figure (always visible) and its legend
 * underneath — each structure its own gap, the printed number stays visible, only the term is hidden. One note makes
 * several cards (one per gap), so every structure is asked on its own and they all share the picture. A figure with
 * more than `MAX_GAPS_PER_CARD` labels is split into several such cards (see `groupLabels`); the names printed in the
 * picture that a card does not ask stay covered on it.
 */
export function expandWholeImage(
	raw: Record<string, unknown>,
	base: CardBaseInit,
	layout: Pick<PageLayout, "figures" | "lines">,
	lines: LineIndex,
	settings: Pick<CardSettings, "ioMode" | "language">,
): { cards: LegendClozeCard[]; dropped: DroppedCard[]; check?: LabelCheck } {
	const { cards: expanded, dropped, check } = expandOcclusion(raw, base, layout, lines, settings);
	if (expanded.length === 0) return { cards: [], dropped };
	// ONLY the figure, not the expanded figure box (which holds the masks): here that would often pull the
	// uncovered outline / legend column with the answers into the picture.
	const prelim = union(expanded.flatMap((c) => c.boxes));
	const figHint = resolveFigureHint(raw, layout, prelim);
	const fig: Box = figHint ? padBbox(figHint, 0.015) : expanded[0]!.figureBbox;

	/** What one named structure brings to a card: its gap line, and where it stands in the picture. */
	interface Entry {
		part: number | null;
		box: Box;
		label: string;
		n: string;
		estimated: boolean;
		/** Figure-local box of the printed number in the picture, when the model found it. */
		marker: Box | null;
		/** Page-normalised box of the name when it is printed in the picture as text (and so gets covered). */
		printed: Box | null;
	}
	const entries: Entry[] = [];
	for (const c of expanded) {
		if (!c.label) continue;
		let n = "";
		for (const id of c.sourceIds) {
			n = leadingNumber(lines.get(id)?.text);
			if (n) break;
		}
		// No usable leading number through the referenced lines (e.g. the model marked the digit in the picture
		// with an estimated box): look for a numbered line near the box.
		if (!n && c.boxes.length > 0) n = nearbyNumberLabel(layout, c.boxes[0]!);
		let printed: Box | null = null;
		// Figure-local to the picture SHOWN here (`fig`), not to the occlusion's figure box — they can differ.
		const marker = c.markerBbox ? toLocal(c.markerBbox, fig) : null;
		if (!marker && printedAsText(c, lines) && c.boxes.length > 0) {
			// The name stands in the picture as plain text (no printed number to point at): the picture is drawn with it covered and
			// the gap's marker sits on it — otherwise the figure would show every answer and nothing says which structure is asked.
			const box = union(c.boxes);
			if (bboxOverlapRatio(box, fig) >= LABEL_INSIDE_RATIO) printed = box;
		}
		entries.push({ part: c.part ?? null, box: union(c.boxes), label: c.label, n, estimated: c.needsCheck, marker, printed });
	}
	if (entries.length === 0) return { cards: [], dropped: [...dropped, { reason: "No named structures for a whole-figure card", raw }] };

	const cards = groupLabels(entries).map((members): LegendClozeCard => {
		const own = new Set(members);
		const gaps: string[] = [];
		const markerBoxes: Record<string, Box> = {};
		const markerNums: Record<string, string> = {};
		const labelBoxes: Record<string, Box> = {};
		members.forEach((k, j) => {
			const e = entries[k]!;
			const key = String(j + 1);
			if (e.marker) {
				markerBoxes[key] = e.marker;
				markerNums[key] = e.n;
			} else if (e.printed) labelBoxes[key] = e.printed;
			gaps.push(`${e.n ? `${e.n} ` : ""}{{c${j + 1}::${e.label}}}`);
		});
		// The names of the other cards' gaps stay covered here.
		const otherLabelBoxes: Record<string, Box> = {};
		entries.forEach((e, k) => {
			if (!own.has(k) && e.printed) otherLabelBoxes[`o${Object.keys(otherLabelBoxes).length + 1}`] = e.printed;
		});

		const placed = labelPlacements(labelBoxes, fig);
		Object.assign(markerBoxes, placed.markers);
		for (const key of Object.keys(placed.markers)) markerNums[key] = "";
		return {
			...base,
			id: "",
			type: "cloze",
			text: gaps.join("\n"),
			image: { bbox: [...fig] as Box, where: "front", file: null },
			tags: [...base.tags],
			legendCloze: true,
			markerBoxes,
			markerNums,
			...(Object.keys(labelBoxes).length > 0 ? { labelBoxes } : {}),
			...(Object.keys(otherLabelBoxes).length > 0 ? { otherLabelBoxes } : {}),
			warnings: members.some((k) => entries[k]!.estimated) ? ["Some terms are anchored on estimated boxes — please check the picture and the numbering"] : [],
		};
	});
	return { cards, dropped, ...(check ? { check } : {}) };
}

/**
 * Safety net: occlusion cards of the same figure (overlapping figure boxes) that the model delivered as
 * several groups are made ONE group — one picture, a shared mask list for the "all" mode. Works whether or
 * not the model followed "one group per figure".
 */
export function mergeOcclusionGroups(cards: readonly CardDraft[], overlapThreshold = 0.2): void {
	const occ = cards.filter((c): c is OcclusionCard => c.type === "image_occlusion" && !c.deleted);
	if (occ.length < 2) return;
	const groups: OcclusionCard[][] = occ.map((c) => [c]);
	const unionOf = (g: OcclusionCard[]) => union(g.map((c) => c.figureBbox));
	let changed = true;
	while (changed) {
		changed = false;
		for (let i = 0; i < groups.length && !changed; i++) {
			const bi = unionOf(groups[i]!);
			for (let j = i + 1; j < groups.length; j++) {
				if (bboxOverlapRatio(bi, unionOf(groups[j]!)) > overlapThreshold) {
					groups[i]!.push(...groups[j]!);
					groups.splice(j, 1);
					changed = true;
					break;
				}
			}
		}
	}
	for (const g of groups) {
		if (g.length <= 1) continue;
		const sharedFig = padBbox(unionOf(g), 0.01);
		const sharedAll = g.flatMap((c) => c.boxes);
		const sharedMode = g.some((c) => c.mode === "all") ? "all" : g[0]!.mode;
		for (const c of g) {
			c.figureBbox = [...sharedFig] as Box;
			c.allBoxes = [...sharedAll];
			c.mode = sharedMode;
		}
	}
}
