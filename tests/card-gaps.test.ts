/**
 * The gap editor's rules (src/core/card-gaps.ts): a whole-figure card read into boxes on its picture, and the learner's list of
 * gaps applied back — moved, taken out, added, renamed — with everything checked first.
 */

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { applyGapEdit, fromLocal, gapEditChanged, gapSpots, highestGap } from "../src/core/card-gaps.ts";
import { CardEditError } from "../src/core/card-edit.ts";
import type { LegendClozeCard } from "../src/core/contracts/create-cards.ts";
import type { Box } from "../src/core/contracts/page-layout.ts";

const FIG: Box = [0.1, 0.4, 0.9, 0.9];

/** Gap 1 covers a name in the picture, gap 2 rings the printed number 7, gap 3 has no place yet. */
function card(over: Partial<LegendClozeCard> = {}): LegendClozeCard {
	return {
		page: 1,
		tier: 2,
		whyType: "",
		extra: "",
		evidence: "",
		tags: [],
		warnings: ["No place in the picture for gap 3 — the term is not printed as a label inside the picture, so nothing is covered"],
		deleted: false,
		include: true,
		manual: false,
		sourceIds: [],
		sourceBbox: null,
		image: { bbox: [...FIG] as Box, where: "front", file: "img_p001-c01_abc.png" },
		id: "p001-c01",
		type: "cloze",
		text: "{{c1::Aorta}}\n7 {{c2::Vena cava}}\n{{c3::Valve}}",
		legendCloze: true,
		markerBoxes: { "1": [0.1, 0.1, 0.3, 0.2], "2": [0.5, 0.5, 0.55, 0.55] },
		markerNums: { "1": "", "2": "7" },
		labelBoxes: { "1": [0.2, 0.45, 0.34, 0.5] },
		otherLabelBoxes: { o1: [0.5, 0.8, 0.6, 0.85] },
		...over,
	} as LegendClozeCard;
}

const near = (a: readonly number[], b: readonly number[]) => a.every((v, i) => Math.abs(v - b[i]!) < 1e-3);
const keep = (c: LegendClozeCard) => gapSpots(c).gaps.map((g) => ({ n: g.n, term: g.term, number: g.number, kind: g.kind, box: g.box ?? [0.4, 0.4, 0.5, 0.5] }));

describe("reading a card into the gap editor", () => {
	it("lists every gap with its kind and its box in the picture (figure-local), and the other cards' labels in grey", () => {
		const { gaps, others, fixedGaps } = gapSpots(card());
		assert.deepEqual(
			gaps.map((g) => [g.n, g.term, g.number, g.kind]),
			[
				[1, "Aorta", "", "cover"],
				[2, "Vena cava", "7", "point"],
				[3, "Valve", "", "cover"],
			],
		);
		assert.ok(near(gaps[0]!.box!, [0.125, 0.1, 0.3, 0.2]), "the covered name, made figure-local");
		assert.deepEqual(gaps[1]!.box, [0.5, 0.5, 0.55, 0.55], "the ring around the printed number");
		assert.equal(gaps[2]!.box, null, "no place yet");
		assert.equal(others.length, 1);
		assert.ok(near(others[0]!, [0.5, 0.8, 0.625, 0.9]));
		assert.equal(fixedGaps, 0);
	});

	it("leaves a line with two gaps out and counts its gaps", () => {
		const { gaps, fixedGaps } = gapSpots(card({ text: "{{c1::Aorta}}\n{{c2::A}} and {{c3::B}}" }));
		assert.deepEqual(gaps.map((g) => g.n), [1]);
		assert.equal(fixedGaps, 2);
	});

	it("turns a figure-local box back into one on the page", () => {
		assert.deepEqual(fromLocal([0.125, 0.1, 0.3, 0.2], FIG), [0.2, 0.45, 0.34, 0.5]);
	});
});

describe("applying the gap editor's list", () => {
	it("moves a covered name: the label box follows on the page, the marker is left to the drawing", () => {
		const c = card();
		const gaps = keep(c);
		gaps[0]!.box = [0.25, 0.2, 0.5, 0.3];
		const changes = applyGapEdit(c, gaps);
		assert.deepEqual(changes, { removed: [], added: [], moved: [1, 3], renamed: [] }, "gap 3 got its first place too");
		assert.deepEqual(c.labelBoxes!["1"], fromLocal([0.25, 0.2, 0.5, 0.3], FIG));
		assert.equal(c.markerBoxes["1"], undefined);
		assert.equal(c.edited, true);
		assert.ok(!c.warnings.some((w) => w.startsWith("No place")), "every gap has a place now");
	});

	it("moves a ring around a number figure-local and keeps the number on the line", () => {
		const c = card();
		const gaps = keep(c);
		gaps[1]!.box = [0.6, 0.6, 0.66, 0.66];
		applyGapEdit(c, gaps);
		assert.deepEqual(c.markerBoxes["2"], [0.6, 0.6, 0.66, 0.66]);
		assert.equal(c.markerNums["2"], "", "placed by hand: no recognition moves it");
		assert.ok(c.text.includes("7 {{c2::Vena cava}}"));
	});

	it("takes a gap out with its line and its boxes; the other numbers stay", () => {
		const c = card();
		const changes = applyGapEdit(c, keep(c).filter((g) => g.n !== 1));
		assert.deepEqual(changes.removed, [1]);
		assert.equal(c.text, "7 {{c2::Vena cava}}\n{{c3::Valve}}");
		assert.equal(c.labelBoxes?.["1"], undefined);
		assert.equal(c.markerBoxes["1"], undefined);
	});

	it("adds a gap with a number never used on the card, also not by a gap deleted before", () => {
		const c = card();
		applyGapEdit(c, keep(c).filter((g) => g.n !== 3));
		assert.equal(c.lastGap, 3);
		const changes = applyGapEdit(c, [...keep(c), { term: "Septum", number: "12", kind: "point", box: [0.1, 0.1, 0.15, 0.15] as Box }]);
		assert.deepEqual(changes.added, [4], "3 was taken once: the new gap is 4");
		assert.ok(c.text.endsWith("\n12 {{c4::Septum}}"));
		assert.deepEqual(c.markerBoxes["4"], [0.1, 0.1, 0.15, 0.15]);
		assert.equal(highestGap(c), 4);
	});

	it("renames a term and changes the printed number on its line", () => {
		const c = card();
		const gaps = keep(c);
		gaps[1]!.term = "Superior vena cava";
		gaps[1]!.number = "8";
		const changes = applyGapEdit(c, gaps);
		assert.ok(changes.renamed.includes(2));
		assert.ok(c.text.includes("8 {{c2::Superior vena cava}}"));
	});

	it("turns a ring into a cover (and back)", () => {
		const c = card();
		const gaps = keep(c);
		gaps[1]!.kind = "cover";
		applyGapEdit(c, gaps);
		assert.ok(c.labelBoxes!["2"]);
		assert.equal(c.markerBoxes["2"], undefined);
	});

	it("reports nothing changed for the same list", () => {
		const c = card({ text: "{{c1::Aorta}}\n7 {{c2::Vena cava}}", warnings: [] });
		assert.equal(gapEditChanged(applyGapEdit(c, keep(c))), false);
	});

	it("refuses a bad list whole and changes nothing", () => {
		const bad: Array<[string, unknown]> = [
			["no list", { gaps: 1 }],
			["empty term", [{ term: " ", kind: "cover", box: [0.1, 0.1, 0.2, 0.2] }]],
			["cloze syntax in the term", [{ term: "a::b", kind: "cover", box: [0.1, 0.1, 0.2, 0.2] }]],
			["no box", [{ term: "A", kind: "cover" }]],
			["a box too small", [{ term: "A", kind: "cover", box: [0.1, 0.1, 0.101, 0.2] }]],
			["an unknown kind", [{ term: "A", kind: "ring", box: [0.1, 0.1, 0.2, 0.2] }]],
			["an unknown gap", [{ n: 9, term: "A", kind: "cover", box: [0.1, 0.1, 0.2, 0.2] }]],
			["a gap twice", [{ n: 1, term: "A", kind: "cover", box: [0.1, 0.1, 0.2, 0.2] }, { n: 1, term: "A", kind: "cover", box: [0.1, 0.1, 0.2, 0.2] }]],
			["nothing left", []],
			["more than 10", Array.from({ length: 11 }, () => ({ term: "A", kind: "cover", box: [0.1, 0.1, 0.2, 0.2] }))],
		];
		for (const [why, gaps] of bad) {
			const c = card();
			const before = JSON.stringify(c);
			assert.throws(() => applyGapEdit(c, gaps), CardEditError, why);
			assert.equal(JSON.stringify(c), before, `${why}: nothing changed`);
		}
	});
});
