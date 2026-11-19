/**
 * Counting the labels of a figure (src/core/label-census.ts): the model's list of labels against the masks that really
 * came out, the lines nobody accounted for, the warnings, and the merge of the follow-up answer.
 */

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
	applyCompletion,
	completionGroups,
	hasGap,
	labelCheck,
	labelWarnings,
	MAX_LABELS_PER_FIGURE,
	NOT_COUNTED_WARNING,
	notCounted,
	parseCensus,
} from "../src/core/label-census.ts";
import type { Box, PageLine } from "../src/core/contracts/page-layout.ts";

function line(id: string, text: string, bbox: Box, extra: Partial<PageLine> = {}): PageLine {
	return { id, text, bbox, tight: null, size: 10, src: "pdf", bold: false, italic: false, underline: false, inFigure: true, ...extra };
}

const FIGURE: Box = [0.1, 0.1, 0.9, 0.7];

const lines = new Map<string, PageLine>(
	[
		line("L1", "Frontal bone", [0.2, 0.2, 0.3, 0.22]),
		line("L2", "Lambdoid", [0.7, 0.3, 0.78, 0.32]),
		line("L3", "suture", [0.7, 0.32, 0.76, 0.34]),
		line("L4", "Pterion", [0.4, 0.15, 0.46, 0.17]),
		line("L5", "Fig. 38.1 Lateral skull", [0.12, 0.12, 0.4, 0.14]),
		line("L6", "542", [0.12, 0.66, 0.15, 0.68]),
		line("L7", "The skull is subdivided into the neurocranium and the viscerocranium, which houses the facial regions.", [0.12, 0.5, 0.88, 0.54]),
		line("L8", "Mandible", [0.3, 0.85, 0.4, 0.87], { inFigure: false }),
	].map((l) => [l.id, l]),
);

describe("parseCensus", () => {
	it("keeps the known line ids of each label, one entry per label, and the excluded lines", () => {
		const c = parseCensus({ count: 3, labels: [["L1"], ["L2", "L3"], ["L4"]], excluded: ["L5", "L6"] }, lines);
		assert.deepEqual(c, { claimed: 3, labels: [["L1"], ["L2", "L3"], ["L4"]], excluded: ["L5", "L6"] });
	});

	it("ignores invented ids and ids that were already used, takes entries written as objects", () => {
		const c = parseCensus({ count: 3.4, labels: [["L1", "L99"], ["L1"], { ids: ["L4"] }, ["L98"], "L2", []], excluded: ["L5", "L5", "L97"] }, lines);
		assert.deepEqual(c, { claimed: 3, labels: [["L1"], ["L4"]], excluded: ["L5"] });
	});

	it("is null for anything that is not an object, and has no number when none was given", () => {
		assert.equal(parseCensus(undefined, lines), null);
		assert.equal(parseCensus("36", lines), null);
		assert.equal(parseCensus([["L1"]], lines), null);
		assert.deepEqual(parseCensus({ labels: [["L1"]] }, lines), { claimed: null, labels: [["L1"]], excluded: [] });
	});

	it("stops at the safety limit of labels per figure", () => {
		const many = new Map<string, PageLine>();
		for (let i = 1; i <= MAX_LABELS_PER_FIGURE + 20; i++) many.set(`L${i}`, line(`L${i}`, `Label ${i}`, [0.2, 0.2, 0.3, 0.22]));
		const c = parseCensus({ labels: [...many.keys()].map((id) => [id]) }, many)!;
		assert.equal(c.labels.length, MAX_LABELS_PER_FIGURE);
	});
});

describe("labelCheck", () => {
	const census = parseCensus({ count: 3, labels: [["L1"], ["L2", "L3"], ["L4"]], excluded: ["L5", "L6", "L7"] }, lines)!;
	const mask = (ids: string[]) => ({ ids, boxes: ids.map((id) => lines.get(id)!.bbox) });

	it("finds nothing missing when every listed label has a mask", () => {
		const c = labelCheck(2, census, [mask(["L1"]), mask(["L2", "L3"]), mask(["L4"])], FIGURE, lines);
		assert.deepEqual([c.rawIndex, c.counted, c.claimed, c.listed, c.covered], [2, true, 3, 3, 3]);
		assert.deepEqual(c.missing, []);
		assert.deepEqual(c.unchecked, []);
		assert.equal(hasGap(c), false);
		assert.deepEqual(labelWarnings(c), []);
	});

	it("names the labels without a mask, with their ids and text (a label on two lines is one label)", () => {
		const c = labelCheck(0, census, [mask(["L1"])], FIGURE, lines);
		assert.equal(c.covered, 1);
		assert.deepEqual(c.missing, [{ ids: ["L2", "L3"], text: "Lambdoid suture" }, { ids: ["L4"], text: "Pterion" }]);
		assert.equal(hasGap(c), true);
		assert.deepEqual(labelWarnings(c), ["1 of 3 labels hidden — missing: “Lambdoid suture”, “Pterion”"]);
	});

	it("counts a label as hidden when a mask sits on it, even if the ids differ (a mask drawn by hand)", () => {
		const c = labelCheck(0, census, [mask(["L1"]), { ids: [], boxes: [[0.69, 0.29, 0.79, 0.35] as Box] }, mask(["L4"])], FIGURE, lines);
		assert.equal(c.covered, 3);
		assert.deepEqual(c.missing, []);
	});

	it("flags short text lines inside the figure that are in neither list, and nothing else", () => {
		const open = parseCensus({ count: 3, labels: [["L1"], ["L2", "L3"], ["L4"]], excluded: [] }, lines)!;
		const c = labelCheck(0, open, [mask(["L1"]), mask(["L2", "L3"]), mask(["L4"])], FIGURE, lines);
		assert.deepEqual(c.unchecked.map((u) => u.id), ["L5", "L6"], "caption and page number — not the long paragraph, not the line outside the figure");
		assert.equal(hasGap(c), true);
		assert.deepEqual(labelWarnings(c), ["2 text lines in the figure not checked: “Fig. 38.1 Lateral skull”, “542”"]);
	});

	it("uses the lines flagged as inside a figure when the model gave no figure box", () => {
		const open = parseCensus({ count: 3, labels: [["L1"], ["L2", "L3"], ["L4"]], excluded: [] }, lines)!;
		const c = labelCheck(0, open, [mask(["L1"]), mask(["L2", "L3"]), mask(["L4"])], null, lines);
		assert.deepEqual(c.unchecked.map((u) => u.id), ["L5", "L6"], "L8 is not flagged as inside a figure");
	});

	it("does not ask about the line a legend entry was read from (its G line stands in for it)", () => {
		const withLegend = new Map([...lines].filter(([id]) => ["L1", "L5", "L6", "L7"].includes(id)));
		withLegend.set("G1", line("G1", "Frontal bone", [0.2, 0.2, 0.3, 0.22], { src: "legend", marker: "1", legend: "A1", line: "L1" }));
		const c = labelCheck(0, parseCensus({ count: 1, labels: [["G1"]], excluded: ["L5", "L6", "L7"] }, withLegend)!, [{ ids: ["G1"], boxes: [[0.2, 0.2, 0.3, 0.22] as Box] }], FIGURE, withLegend);
		assert.deepEqual(c.unchecked, []);
		assert.equal(c.covered, 1);
	});

	it("ignores the entries of a legend the group does not use, but asks about the unused entries of one it does use", () => {
		const base = new Map([...lines].filter(([id]) => ["L1", "L5", "L6", "L7"].includes(id)));
		base.set("G1", line("G1", "Frontal bone", [0.2, 0.2, 0.3, 0.22], { src: "legend", marker: "1", legend: "A1", line: "L1" }));
		base.set("G2", line("G2", "Table 38.1", [0.5, 0.6, 0.6, 0.62], { src: "legend", marker: "2", legend: "A1", line: "L7" }));
		base.set("G3", line("G3", "Table row", [0.5, 0.62, 0.6, 0.64], { src: "legend", marker: "1", legend: "B2", line: "L6" }));
		const used = parseCensus({ count: 1, labels: [["G1"]], excluded: ["L5", "L6", "L7"] }, base)!;
		const c = labelCheck(0, used, [{ ids: ["G1"], boxes: [[0.2, 0.2, 0.3, 0.22] as Box] }], FIGURE, base);
		assert.deepEqual(c.unchecked.map((u) => u.id), ["G2"], "G2 belongs to the legend the group works with, G3 to one it does not touch");
		const other = parseCensus({ count: 1, labels: [["L1"]], excluded: ["L5", "L6", "L7"] }, base)!;
		assert.deepEqual(labelCheck(0, other, [{ ids: ["L1"], boxes: [[0.2, 0.2, 0.3, 0.22] as Box] }], FIGURE, base).unchecked, [], "no legend in use: none of the G lines is asked about");
	});

	it("warns when the model's count and its list differ", () => {
		const off = parseCensus({ count: 5, labels: [["L1"], ["L2", "L3"], ["L4"]], excluded: ["L5", "L6", "L7"] }, lines)!;
		const c = labelCheck(0, off, [mask(["L1"]), mask(["L2", "L3"]), mask(["L4"])], FIGURE, lines);
		assert.equal(hasGap(c), true);
		assert.deepEqual(labelWarnings(c), ["Counted 5 labels but listed 3 — please check that every label is hidden"]);
	});

	it("names at most six labels in a warning", () => {
		const big = new Map<string, PageLine>();
		for (let i = 1; i <= 10; i++) big.set(`L${i}`, line(`L${i}`, `Name ${i}`, [0.2, 0.1 + i * 0.03, 0.3, 0.11 + i * 0.03]));
		const c = labelCheck(0, parseCensus({ count: 10, labels: [...big.keys()].map((id) => [id]), excluded: [] }, big)!, [], FIGURE, big);
		assert.equal(c.missing.length, 10);
		assert.equal(labelWarnings(c)[0], "0 of 10 labels hidden — missing: “Name 1”, “Name 2”, “Name 3”, “Name 4”, “Name 5”, “Name 6” and 4 more");
	});

	it("treats a group without a count as a gap with its own warning", () => {
		const c = notCounted(4);
		assert.equal(hasGap(c), true);
		assert.deepEqual(labelWarnings(c), [NOT_COUNTED_WARNING]);
	});
});

describe("asking for what is missing", () => {
	const mask = (ids: string[]) => ({ ids, boxes: ids.map((id) => lines.get(id)!.bbox) });
	const answer = (): Record<string, unknown> => ({
		cards: [
			{ type: "basic", front: "Q", back: "A" },
			{
				type: "image_occlusion",
				header: "Name it",
				figure: { ref: "F1" },
				census: { count: 3, labels: [["L1"], ["L2", "L3"], ["L4"]], excluded: ["L5", "L6", "L7"] },
				occlusions: [{ label: "Frontal bone", ids: ["L1"], priority: 1 }],
			},
		],
	});
	const checks = () => {
		const census = parseCensus((answer().cards as Record<string, unknown>[])[1]!.census, lines)!;
		return [labelCheck(1, census, [mask(["L1"])], FIGURE, lines)];
	};

	it("describes the groups with a gap: header, figure, what is hidden already", () => {
		const groups = completionGroups(answer(), checks());
		assert.equal(groups.length, 1);
		const g = groups[0]!;
		assert.deepEqual([g.rawIndex, g.header, g.figure], [1, "Name it", "F1"]);
		assert.deepEqual(g.occluded, [{ label: "Frontal bone", ids: ["L1"] }]);
		assert.deepEqual(g.check.missing.map((m) => m.text), ["Lambdoid suture", "Pterion"]);
	});

	it("leaves out groups that came out right", () => {
		const census = parseCensus({ count: 3, labels: [["L1"], ["L2", "L3"], ["L4"]], excluded: ["L5", "L6", "L7"] }, lines)!;
		assert.deepEqual(completionGroups(answer(), [labelCheck(1, census, [mask(["L1"]), mask(["L2", "L3"]), mask(["L4"])], FIGURE, lines)]), []);
	});

	it("adds the missing masks and takes the corrected list, without touching the original answer", () => {
		const before = answer();
		const groups = completionGroups(before, checks());
		const reply = {
			groups: [
				{
					group: 1,
					census: { count: 3, labels: [["L1"], ["L2", "L3"], ["L4"]], excluded: ["L5", "L6", "L7"] },
					occlusions: [
						{ label: "Lambdoid suture", ids: ["L2", "L3"], priority: 2 },
						{ label: "Pterion", ids: ["L4"], priority: 1 },
						{ label: "Frontal bone", ids: ["L1"], priority: 1 },
					],
				},
			],
		};
		const after = applyCompletion(before, groups, reply, lines);
		const group = (after.cards as Record<string, unknown>[])[1]!;
		assert.deepEqual((group.occlusions as { label: string }[]).map((o) => o.label), ["Frontal bone", "Lambdoid suture", "Pterion"], "a mask for lines that already have one is not added twice");
		assert.deepEqual(group.census, { count: 3, labels: [["L1"], ["L2", "L3"], ["L4"]], excluded: ["L5", "L6", "L7"] });
		assert.equal(((before.cards as Record<string, unknown>[])[1]!.occlusions as unknown[]).length, 1, "the original answer is unchanged");
	});

	it("fills in a missing count from the list, and ignores answers for groups it did not ask about", () => {
		const bare = answer();
		delete (bare.cards as Record<string, unknown>[])[1]!.census;
		const groups = completionGroups(bare, [notCounted(1)]);
		const after = applyCompletion(bare, groups, { groups: [{ group: 1, census: { labels: [["L1"], ["L4"]], excluded: [] }, occlusions: [] }, { group: 7, occlusions: [{ label: "x", ids: ["L4"] }] }, "junk"] }, lines);
		assert.deepEqual((after.cards as Record<string, unknown>[])[1]!.census, { count: 2, labels: [["L1"], ["L4"]], excluded: [] });
		assert.equal(((after.cards as Record<string, unknown>[])[1]!.occlusions as unknown[]).length, 1);
	});

	it("survives an answer that is not what was asked for", () => {
		const groups = completionGroups(answer(), checks());
		for (const reply of [null, "text", { groups: "no" }, { groups: [] }]) {
			assert.deepEqual(applyCompletion(answer(), groups, reply, lines), answer());
		}
	});
});
