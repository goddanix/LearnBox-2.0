/**
 * Counting the labels of a figure (Learnbox 2.0, 2026-11-19). A labelled atlas figure (a skull with 36 names) lost
 * about half of its labels: the model picked "the important ones" and stopped at 16. So for every occlusion group the
 * model first COUNTS: a list of every label of the figure (each with the ids of the text lines it is written on,
 * several lines = one label), plus the lines it leaves out on purpose (title, caption, page number, table). Only then
 * does it make one occlusion per listed label. This module counts again afterwards, in code — the lists against the
 * occlusions that really came out, and against the text lines inside the figure — so nothing can be missing quietly.
 *
 * Pure. The model's answer is untrusted: ids it invented are ignored.
 */

import type { Box, PageLine } from "./contracts/page-layout.ts";
import { bboxOverlapRatio, union } from "./card-util.ts";

/** Safety limit for the labels of ONE figure (a runaway answer, a table taken for a figure). Far above any atlas page. */
export const MAX_LABELS_PER_FIGURE = 100;

/** A label this much covered by a mask (by area of the smaller box) counts as hidden even if the ids differ. */
const COVERED_OVERLAP = 0.5;
/** A text line with more words than this is running text, not a label. */
const LABEL_MAX_WORDS = 6;
/** How many names a warning spells out. */
const NAMES_SHOWN = 6;

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

export interface Census {
	/** The number the model counted. */
	claimed: number | null;
	/** Every label of the figure, as the ids of its text line(s). */
	labels: string[][];
	/** Lines of the figure that are no label (title, caption, page number, table …). */
	excluded: string[];
}

export interface LabelCheck {
	/** Index of the group in the answer's "cards". */
	rawIndex: number;
	/** The group came with the model's count of the labels. */
	counted: boolean;
	claimed: number | null;
	/** Entries in the model's list of labels. */
	listed: number;
	/** Of those, how many have a mask. */
	covered: number;
	/** The listed labels without a mask: their line ids and their text. */
	missing: { ids: string[]; text: string }[];
	/** Short text lines inside the figure that are in neither list nor under a mask. */
	unchecked: { id: string; text: string }[];
}

/** What a mask of the group covers. */
export interface MaskCover {
	ids: readonly string[];
	boxes: readonly Box[];
}

const wordCount = (text: string): number => text.split(/\s+/).filter(Boolean).length;
const boxOf = (ln: PageLine): Box => ln.tight ?? ln.bbox;

function idList(value: unknown): string[] {
	if (Array.isArray(value)) return value.filter((v): v is string => typeof v === "string");
	if (isRecord(value) && Array.isArray(value.ids)) return value.ids.filter((v): v is string => typeof v === "string");
	return [];
}

/** The model's "census" object of one occlusion group; null when there is none. */
export function parseCensus(raw: unknown, lines: ReadonlyMap<string, PageLine>): Census | null {
	if (!isRecord(raw)) return null;
	const seen = new Set<string>();
	const labels: string[][] = [];
	for (const entry of Array.isArray(raw.labels) ? raw.labels : []) {
		const ids = [...new Set(idList(entry).filter((id) => lines.has(id) && !seen.has(id)))];
		if (ids.length === 0) continue;
		for (const id of ids) seen.add(id);
		labels.push(ids);
	}
	const claimed = typeof raw.count === "number" && Number.isFinite(raw.count) ? Math.max(0, Math.round(raw.count)) : null;
	const excluded = [...new Set(idList(raw.excluded).filter((id) => lines.has(id)))];
	return { claimed, labels: labels.slice(0, MAX_LABELS_PER_FIGURE), excluded };
}

const textOf = (ids: readonly string[], lines: ReadonlyMap<string, PageLine>): string =>
	ids
		.map((id) => lines.get(id)?.text ?? "")
		.join(" ")
		.replace(/\s+/g, " ")
		.trim();

/**
 * Count again: does every listed label have a mask, and is there any short text line in the figure that nobody
 * accounted for? `figure` is the figure's box (null: the lines flagged as inside a figure count).
 */
export function labelCheck(
	rawIndex: number,
	census: Census,
	covers: readonly MaskCover[],
	figure: Box | null,
	lines: ReadonlyMap<string, PageLine>,
): LabelCheck {
	const coveredIds = new Set(covers.flatMap((c) => c.ids));
	const masks = covers.flatMap((c) => c.boxes);
	const isCovered = (ids: readonly string[]): boolean => {
		if (ids.some((id) => coveredIds.has(id))) return true;
		const boxes = ids.map((id) => lines.get(id)).filter((l): l is PageLine => Boolean(l)).map(boxOf);
		if (boxes.length === 0) return false;
		const area = union(boxes);
		return masks.some((m) => bboxOverlapRatio(area, m) >= COVERED_OVERLAP);
	};

	const missing = census.labels.filter((ids) => !isCovered(ids)).map((ids) => ({ ids, text: textOf(ids, lines) }));

	// Lines that legend entries were read from stand in for those entries (their own "G…" lines are checked instead).
	const legendSources = new Set([...lines.values()].filter((l) => l.src === "legend" && l.line).map((l) => l.line as string));
	const accounted = new Set([...census.labels.flat(), ...census.excluded, ...coveredIds]);
	// A legend counts only if the group works with it (names one of its entries): the legend detector also takes
	// a table or a caption for a legend now and then, and that must not turn into a "label nobody counted".
	const legendsInUse = new Set([...accounted].map((id) => lines.get(id)).filter((l): l is PageLine => l?.src === "legend" && Boolean(l.legend)).map((l) => l.legend as string));
	const unchecked: LabelCheck["unchecked"] = [];
	for (const ln of lines.values()) {
		if (accounted.has(ln.id) || legendSources.has(ln.id)) continue;
		if (ln.src === "legend" && !(ln.legend && legendsInUse.has(ln.legend))) continue;
		if (wordCount(ln.text) > LABEL_MAX_WORDS) continue;
		const box = boxOf(ln);
		const inside = figure ? box[0] + (box[2] - box[0]) / 2 >= figure[0] && box[0] + (box[2] - box[0]) / 2 <= figure[2] && box[1] + (box[3] - box[1]) / 2 >= figure[1] && box[1] + (box[3] - box[1]) / 2 <= figure[3] : ln.inFigure;
		if (!inside) continue;
		if (masks.some((m) => bboxOverlapRatio(box, m) >= COVERED_OVERLAP)) continue;
		unchecked.push({ id: ln.id, text: ln.text });
	}
	return { rawIndex, counted: true, claimed: census.claimed, listed: census.labels.length, covered: census.labels.length - missing.length, missing, unchecked };
}

/** The check of a group that came without any count. */
export const notCounted = (rawIndex: number): LabelCheck => ({ rawIndex, counted: false, claimed: null, listed: 0, covered: 0, missing: [], unchecked: [] });

/** Is anything wrong with the count? */
export const hasGap = (c: LabelCheck): boolean => !c.counted || c.missing.length > 0 || c.unchecked.length > 0 || (c.claimed !== null && c.claimed !== c.listed);

const names = (texts: readonly string[]): string => {
	const shown = texts.slice(0, NAMES_SHOWN).map((t) => `“${t}”`);
	return texts.length > NAMES_SHOWN ? `${shown.join(", ")} and ${texts.length - NAMES_SHOWN} more` : shown.join(", ");
};

/** The learner-facing warnings of a count that does not come out (English, like the other card warnings). */
export function labelWarnings(c: LabelCheck): string[] {
	if (!c.counted) return [NOT_COUNTED_WARNING];
	const out: string[] = [];
	if (c.missing.length > 0) out.push(`${c.covered} of ${c.listed} labels hidden — missing: ${names(c.missing.map((m) => m.text))}`);
	if (c.claimed !== null && c.claimed !== c.listed) out.push(`Counted ${c.claimed} labels but listed ${c.listed} — please check that every label is hidden`);
	if (c.unchecked.length > 0) out.push(`${c.unchecked.length} text line${c.unchecked.length === 1 ? "" : "s"} in the figure not checked: ${names(c.unchecked.map((u) => u.text))}`);
	return out;
}

/** The warning of a group that came without any count. */
export const NOT_COUNTED_WARNING = "The labels of this figure were not counted — please check that every label is hidden";

// ─── asking for what is missing ──────────────────────────────────────────────

/** A group whose count does not come out, described for the follow-up question. */
export interface CompletionGroup {
	rawIndex: number;
	header: string;
	figure: string;
	check: LabelCheck;
	/** The masks the group has so far. */
	occluded: { label: string; ids: string[] }[];
}

const clean = (v: unknown): string => (typeof v === "string" ? v.replace(/\s+/g, " ").trim() : "");

/** The groups of the model's answer that need a second look, in the order of their checks. */
export function completionGroups(raw: Record<string, unknown>, checks: readonly LabelCheck[]): CompletionGroup[] {
	const cards = Array.isArray(raw.cards) ? raw.cards : [];
	const out: CompletionGroup[] = [];
	for (const check of checks) {
		if (!hasGap(check)) continue;
		const group = cards[check.rawIndex];
		if (!isRecord(group)) continue;
		const figure = isRecord(group.figure) && typeof group.figure.ref === "string" ? group.figure.ref : "";
		const occluded = (Array.isArray(group.occlusions) ? group.occlusions : []).filter(isRecord).map((o) => ({ label: clean(o.label), ids: idList(o.ids) }));
		out.push({ rawIndex: check.rawIndex, header: clean(group.header), figure, check, occluded });
	}
	return out;
}

/**
 * The answer with the follow-up's additions: per group the corrected list of labels replaces the old one and the
 * masks that were missing are appended (a mask whose lines already have one is not added twice). The original is
 * left alone.
 */
export function applyCompletion(
	raw: Record<string, unknown>,
	groups: readonly CompletionGroup[],
	reply: unknown,
	lines: ReadonlyMap<string, PageLine>,
): Record<string, unknown> {
	const next = structuredClone(raw);
	const cards = Array.isArray(next.cards) ? next.cards : [];
	const answered = isRecord(reply) && Array.isArray(reply.groups) ? reply.groups : [];
	for (const entry of answered) {
		if (!isRecord(entry)) continue;
		const group = groups[Number(entry.group) - 1];
		const target = group ? cards[group.rawIndex] : undefined;
		if (!group || !isRecord(target)) continue;
		const census = parseCensus(entry.census, lines);
		if (census) target.census = { count: census.claimed ?? census.labels.length, labels: census.labels, excluded: census.excluded };
		const occlusions = Array.isArray(target.occlusions) ? target.occlusions : [];
		const used = new Set(occlusions.filter(isRecord).flatMap((o) => idList(o.ids)));
		for (const o of Array.isArray(entry.occlusions) ? entry.occlusions : []) {
			if (!isRecord(o) || occlusions.length >= MAX_LABELS_PER_FIGURE) continue;
			const ids = idList(o.ids);
			if (ids.length > 0 && ids.every((id) => used.has(id))) continue;
			for (const id of ids) used.add(id);
			occlusions.push(o);
		}
		target.occlusions = occlusions;
	}
	return next;
}
