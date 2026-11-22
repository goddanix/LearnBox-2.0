/**
 * Duplicates among the single gaps of whole-figure cards (src/core/gap-dedupe.ts): finding them within a card and across
 * cards, removing only the gap line, bringing it back, and the picture that follows the text.
 */

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { AUTO_THRESHOLD, autoMark, findGroups, weakCandidates } from "../src/core/card-dedupe.ts";
import { applyCardEdit } from "../src/core/card-edit.ts";
import type { CardDraft, LegendClozeCard } from "../src/core/contracts/create-cards.ts";
import type { Box, PageLine } from "../src/core/contracts/page-layout.ts";
import {
	findGapGroups,
	GAPS_GONE_NOTE,
	gapBrief,
	gapMembers,
	gapRef,
	gapsOf,
	liveLabelBoxes,
	NO_PLACE_PREFIX,
	placeNewGaps,
	removeGaps,
	resolveSemanticGapGroups,
	restoreGaps,
	silentLabelBoxes,
	splitGapRef,
	textGapNumbers,
	wantsCovers,
	weakGapPairs,
} from "../src/core/gap-dedupe.ts";

const baseInit = (over: Record<string, unknown> = {}) => ({
	page: 1,
	tier: 2 as const,
	whyType: "",
	extra: "",
	evidence: "",
	tags: [] as string[],
	warnings: [] as string[],
	deleted: false,
	include: true,
	manual: false,
	sourceIds: [] as string[],
	sourceBbox: null,
	image: { bbox: [0.1, 0.4, 0.9, 0.9] as Box, where: "front" as const, file: null },
	...over,
});

/** A whole-figure card: `terms` are the gaps c1, c2 … (a printed number in front of each when `numbers`). */
function gapCard(id: string, terms: string[], over: Partial<LegendClozeCard> = {}, numbers = false): LegendClozeCard {
	return {
		...baseInit({ page: Number(/^p(\d+)/.exec(id)?.[1] ?? 1) }),
		id,
		type: "cloze",
		text: terms.map((t, i) => `${numbers ? `${i + 10} ` : ""}{{c${i + 1}::${t}}}`).join("\n"),
		legendCloze: true,
		markerBoxes: {},
		markerNums: {},
		...over,
	} as LegendClozeCard;
}

const pages = (...cards: CardDraft[]) => [{ cards }];

describe("reading the gaps of a card", () => {
	it("takes one gap per line, with the printed number in front", () => {
		const card = gapCard("p001-c01", ["Aorta", "Vena cava"], {}, true);
		assert.deepEqual(gapsOf(card).map((g) => [g.n, g.answer, g.number, g.lineIndex]), [[1, "Aorta", "10", 0], [2, "Vena cava", "11", 1]]);
	});

	it("leaves out a line with several gaps and a number that is used twice", () => {
		const card = gapCard("p001-c01", [], { text: "{{c1::Aorta}} and {{c2::Vena cava}}\n{{c3::Heart}}\n{{c3::Lung}}\nplain line\n{{c4::Valve}}" });
		assert.deepEqual(gapsOf(card).map((g) => g.n), [4]);
	});

	it("names a gap by its card and number", () => {
		assert.equal(gapRef("p001-c01", 3), "p001-c01#3");
		assert.deepEqual(splitGapRef("p001-c01#3"), { cardRef: "p001-c01", n: 3 });
		assert.deepEqual(splitGapRef("job1|p001-c01#12"), { cardRef: "job1|p001-c01", n: 12 });
		assert.equal(splitGapRef("p001-c01"), null);
		assert.equal(splitGapRef("p001-c01#x"), null);
		assert.equal(splitGapRef("p001-c01#0"), null);
	});

	it("lists the gap numbers the text mentions", () => {
		assert.deepEqual([...textGapNumbers("1 {{c1::a}}\n{{c3::b}} and {{c3::c}}")].sort(), ["1", "3"]);
	});
});

describe("finding duplicate gaps", () => {
	it("groups the same term across cards and pages, however it is written", () => {
		const a = gapCard("p001-c01", ["Orbital plate", "Maxilla"]);
		const b = gapCard("p004-c01", ["Zygomatic bone", "orbital  PLATE"]);
		const groups = findGapGroups(pages(a, b));
		assert.equal(groups.length, 1);
		assert.equal(groups[0]!.reason, "identical");
		assert.deepEqual(groups[0]!.gaps.map((g) => g.ref), ["p001-c01#1", "p004-c01#2"]);
		assert.equal(groups[0]!.keep, "p001-c01#1");
	});

	it("also finds the same term twice on ONE card", () => {
		const card = gapCard("p009-c01", ["Orbital plate", "Maxilla", "Orbital plate"]);
		const [group] = findGapGroups(pages(card));
		assert.deepEqual(group!.gaps.map((g) => g.ref), ["p009-c01#1", "p009-c01#3"]);
	});

	it("keeps the gap of the card the learner made or edited, then the more important tier", () => {
		const plain = gapCard("p001-c01", ["Aorta"], { tier: 1 });
		const mine = gapCard("p002-c01", ["Aorta"], { tier: 3, edited: true });
		assert.equal(findGapGroups(pages(plain, mine))[0]!.keep, "p002-c01#1", "protected beats tier");
		const core = gapCard("p003-c01", ["Aorta"], { tier: 1 });
		const detail = gapCard("p004-c01", ["Aorta"], { tier: 3 });
		assert.equal(findGapGroups(pages(detail, core))[0]!.keep, "p003-c01#1");
	});

	it("ignores cards thrown away, ordinary cards and gaps without a term", () => {
		const gone = gapCard("p001-c01", ["Aorta"], { deleted: true });
		const live = gapCard("p002-c01", ["Aorta", ""]);
		const plain = { ...baseInit(), id: "p003-c01", type: "basic", front: "Aorta", back: "Aorta" } as CardDraft;
		assert.equal(findGapGroups(pages(gone, live, plain)).length, 0);
		assert.deepEqual(gapMembers(pages(live)).map((m) => m.ref), ["p002-c01#1"]);
	});

	it("is left to the gap check: the card review does not list whole-figure cards", () => {
		const a = gapCard("p001-c01", ["Aorta", "Maxilla"]);
		const b = gapCard("p002-c01", ["Aorta", "Maxilla"]);
		assert.equal(findGroups(pages(a, b), 0.3).length, 0);
		assert.equal(weakCandidates(pages(a, b), 0.9).length, 0);
		assert.equal(findGapGroups(pages(a, b)).length, 2);
	});

	it("still throws away a whole-figure card that is a copy of another, automatically", () => {
		const a = gapCard("p001-c01", ["Aorta", "Maxilla"]);
		const copy = gapCard("p002-c01", ["Aorta", "Maxilla"]);
		assert.equal(autoMark(pages(a, copy), AUTO_THRESHOLD), 1);
		assert.equal(copy.deleted, true);
	});

	it("offers terms that share words, or lie inside each other, to Claude", () => {
		const a = gapCard("p001-c01", ["Orbital plate", "Maxilla", "Aorta"]);
		const b = gapCard("p002-c01", ["Orbital plate (lamina papyracea)", "Upper jaw (maxilla)", "Vena cava"]);
		const pairs = weakGapPairs(pages(a, b));
		assert.deepEqual(pairs.map((p) => [p.a.ref, p.b.ref]).sort(), [["p001-c01#1", "p002-c01#1"], ["p001-c01#2", "p002-c01#2"]]);
		assert.ok(pairs.every((p) => p.score >= 0.25));
	});

	it("does not offer the same terms again (the comparison has them) or unrelated ones", () => {
		const a = gapCard("p001-c01", ["Aorta", "Femur"]);
		const b = gapCard("p002-c01", ["aorta", "Skull"]);
		assert.deepEqual(weakGapPairs(pages(a, b)), []);
	});

	it("tells Claude the term, the page and the other gaps of the card", () => {
		const card = gapCard("p003-c02", ["Orbital plate", "Maxilla", "Zygomatic bone"], { tags: ["Skull"] });
		const [member] = gapMembers(pages(card));
		assert.deepEqual(gapBrief(member!), { ref: "p003-c02#1", term: "Orbital plate", page: 3, topic: "Skull", same_card: ["Maxilla", "Zygomatic bone"] });
	});

	it("turns Claude's groups of refs into groups: gaps that are gone drop out, the recommended one comes first", () => {
		const a = gapCard("p001-c01", ["Orbital plate", "Maxilla"], { tier: 3 });
		const b = gapCard("p002-c01", ["Orbital plate (lamina papyracea)"], { tier: 1 });
		const groups = resolveSemanticGapGroups([{ gaps: ["p001-c01#1", "p002-c01#1", "p009-c09#1"] }, { gaps: ["p001-c01#2", "p009-c09#1"] }], pages(a, b));
		assert.equal(groups.length, 1);
		assert.equal(groups[0]!.semantic, true);
		assert.deepEqual(groups[0]!.gaps.map((g) => g.ref), ["p002-c01#1", "p001-c01#1"]);
		assert.equal(groups[0]!.keep, "p002-c01#1");
		removeGaps(a, new Map([[1, "x"]]));
		assert.equal(resolveSemanticGapGroups([{ gaps: ["p001-c01#1", "p002-c01#1"] }], pages(a, b)).length, 0);
	});
});

describe("taking gaps out and bringing them back", () => {
	it("removes only the gap line, keeps the other numbers, and remembers it", () => {
		const card = gapCard("p001-c01", ["Aorta", "Maxilla", "Femur"], {}, true);
		assert.equal(removeGaps(card, new Map([[2, "Duplicate of p002-c01 gap 1"]])), 1);
		assert.equal(card.text, "10 {{c1::Aorta}}\n12 {{c3::Femur}}", "c3 stays c3");
		assert.deepEqual(card.removedGaps, [{ n: 2, line: "11 {{c2::Maxilla}}", note: "Duplicate of p002-c01 gap 1" }]);
		assert.equal(card.deleted, false);
	});

	it("throws a card away when its last gap goes, and says why", () => {
		const card = gapCard("p001-c01", ["Aorta", "Maxilla"]);
		assert.equal(removeGaps(card, new Map([[1, "a"], [2, "b"]])), 2);
		assert.equal(card.deleted, true);
		assert.equal(card.note, GAPS_GONE_NOTE);
		assert.equal(card.removedGaps!.length, 2);
	});

	it("takes nothing for a number that is no single gap", () => {
		const card = gapCard("p001-c01", [], { text: "{{c1::a}} {{c2::b}}\n{{c3::c}}" });
		assert.equal(removeGaps(card, new Map([[1, "x"], [9, "x"]])), 0);
		assert.equal(card.text, "{{c1::a}} {{c2::b}}\n{{c3::c}}");
		assert.equal(card.removedGaps, undefined);
	});

	it("brings a gap back to its place, one or all, and the card with it", () => {
		const card = gapCard("p001-c01", ["Aorta", "Maxilla", "Femur"], {}, true);
		removeGaps(card, new Map([[2, "n"]]));
		assert.equal(restoreGaps(card, [2]), 1);
		assert.equal(card.text, "10 {{c1::Aorta}}\n11 {{c2::Maxilla}}\n12 {{c3::Femur}}", "back between c1 and c3");
		assert.equal(card.removedGaps, undefined);

		removeGaps(card, new Map([[1, "n"], [3, "n"]]));
		assert.equal(restoreGaps(card, [3]), 1);
		assert.equal(card.text, "11 {{c2::Maxilla}}\n12 {{c3::Femur}}");
		assert.deepEqual(card.removedGaps!.map((r) => r.n), [1]);
		assert.equal(restoreGaps(card), 1);
		assert.equal(card.text, "10 {{c1::Aorta}}\n11 {{c2::Maxilla}}\n12 {{c3::Femur}}");

		removeGaps(card, new Map([[1, "n"], [2, "n"], [3, "n"]]));
		assert.equal(card.deleted, true);
		assert.equal(restoreGaps(card), 3);
		assert.deepEqual([card.deleted, card.note], [false, undefined]);
		assert.equal(card.text, "10 {{c1::Aorta}}\n11 {{c2::Maxilla}}\n12 {{c3::Femur}}");
	});

	it("does not bring back a number the text has taken by now", () => {
		const card = gapCard("p001-c01", ["Aorta", "Maxilla"]);
		removeGaps(card, new Map([[2, "n"]]));
		card.text += "\n{{c2::Something else}}";
		assert.equal(restoreGaps(card), 0);
		assert.equal(card.removedGaps!.length, 1);
		assert.equal(restoreGaps(gapCard("p002-c01", ["Aorta"])), 0, "nothing removed, nothing back");
	});

	it("brings a card back with its gaps when the learner restores it from the page", () => {
		const card = gapCard("p001-c01", ["Aorta", "Maxilla"]);
		removeGaps(card, new Map([[1, "n"], [2, "n"]]));
		applyCardEdit(card, { deleted: false });
		assert.equal(card.deleted, false);
		assert.equal(card.restored, true);
		assert.equal(card.note, undefined);
		assert.equal(card.text, "{{c1::Aorta}}\n{{c2::Maxilla}}");
		// a card thrown away by hand has nothing to put back
		const mine = gapCard("p002-c01", ["Aorta"]);
		applyCardEdit(mine, { deleted: true });
		applyCardEdit(mine, { deleted: false });
		assert.equal(mine.text, "{{c1::Aorta}}");
	});
});

describe("the picture follows the text", () => {
	const boxes: Record<string, Box> = { "1": [0.2, 0.5, 0.3, 0.52], "2": [0.6, 0.6, 0.7, 0.62], "3": [0.4, 0.7, 0.5, 0.72] };

	it("covers only the labels whose gap is still in the text", () => {
		const card = gapCard("p001-c01", ["Aorta", "Maxilla", "Femur"], { labelBoxes: boxes });
		assert.deepEqual(Object.keys(liveLabelBoxes(card)), ["1", "2", "3"]);
		removeGaps(card, new Map([[2, "n"]]));
		assert.deepEqual(Object.keys(liveLabelBoxes(card)), ["1", "3"]);
		restoreGaps(card);
		assert.deepEqual(Object.keys(liveLabelBoxes(card)), ["1", "2", "3"]);
		card.text = "{{c1::Aorta}}"; // typed away by hand
		assert.deepEqual(Object.keys(liveLabelBoxes(card)), ["1"]);
		assert.deepEqual(liveLabelBoxes(gapCard("p002-c01", ["Aorta"])), {});
	});

	it("wants covers for the labels of the gaps still in the text, of the gaps set aside, and for the names other cards of the figure ask", () => {
		const image = { bbox: [0, 0, 1, 1] as Box, where: "front" as const, file: "a.png" };
		assert.equal(wantsCovers(gapCard("p001-c01", ["Aorta"], { image })), false, "no label printed in the picture");
		assert.equal(wantsCovers(gapCard("p001-c01", ["Aorta"], { image, labelBoxes: { "1": boxes["1"]! } })), true);
		const gone = gapCard("p001-c01", ["Aorta", "Maxilla"], { image, labelBoxes: { "2": boxes["2"]! } });
		removeGaps(gone, new Map([[2, "n"]]));
		assert.equal(wantsCovers(gone), true, "a gap set aside as a duplicate keeps its name covered");
		assert.deepEqual(silentLabelBoxes(gone), { s2: boxes["2"] }, "keyed apart from the gaps, so the review never lifts it");
		restoreGaps(gone, [2]);
		assert.deepEqual([silentLabelBoxes(gone), gone.keptGaps], [{}, [2]], "brought back: a question again, and the check leaves it alone");
		delete gone.labelBoxes;
		assert.equal(wantsCovers(gone), false, "nothing printed in the picture any more");
		assert.equal(wantsCovers({ ...gone, otherLabelBoxes: { o1: boxes["3"]! } }), true, "a name another card asks stays covered");
		assert.equal(wantsCovers(gapCard("p001-c01", ["Aorta"], { image, labelBoxes: { "1": [0.2, 1.4, 0.3, 1.5] } })), false, "a label outside the picture");
		assert.equal(wantsCovers(gapCard("p001-c01", ["Aorta"], { image: null, labelBoxes: { "1": boxes["1"]! } })), false);
	});

	const label = (id: string, text: string, bbox: Box, over: Partial<PageLine> = {}): PageLine => ({ id, text, bbox, tight: null, size: 10, src: "pdf", bold: false, italic: false, underline: false, inFigure: true, ...over });

	it("finds a gap typed in by hand as a printed label inside the picture and covers it", () => {
		const card = gapCard("p001-c01", ["Aorta", "Maxilla"], { labelBoxes: { "1": boxes["1"]! } });
		card.text += "\n{{c3::Vena cava}}";
		const layout = { lines: [label("L1", "Aorta", boxes["1"]!), label("L2", "Vena  cava", boxes["2"]!)] };
		const out = placeNewGaps(card, layout);
		assert.deepEqual(out.placed, [3]);
		assert.deepEqual(out.missing, [2], "the old Maxilla gap never had a place and the page has no such label");
		assert.deepEqual(card.labelBoxes!["3"], boxes["2"]);
		assert.ok(card.warnings.some((w) => w.startsWith(NO_PLACE_PREFIX)));
	});

	it("warns about a term the page does not print inside the picture — and clears the warning once it is fine", () => {
		const card = gapCard("p001-c01", ["Aorta"], { labelBoxes: { "1": boxes["1"]! } });
		card.text += "\n{{c2::Nothing like it}}";
		const layout = {
			lines: [
				label("L1", "Aorta", boxes["1"]!),
				label("L9", "Nothing like it", [0.1, 0.1, 0.4, 0.12], { inFigure: false }), // outside the picture
				label("G1", "Nothing like it", boxes["2"]!, { src: "legend" }), // a legend entry is no label
			],
		};
		assert.deepEqual(placeNewGaps(card, layout), { placed: [], missing: [2] });
		assert.match(card.warnings[0]!, /No place in the picture for gap 2/);
		card.text = "{{c1::Aorta}}";
		assert.deepEqual(placeNewGaps(card, layout), { placed: [], missing: [] });
		assert.deepEqual(card.warnings, []);
	});

	it("does not give one printed label to two gaps", () => {
		const card = gapCard("p001-c01", ["Aorta", "Aorta"], { labelBoxes: { "1": boxes["1"]! } });
		const out = placeNewGaps(card, { lines: [label("L1", "Aorta", boxes["1"]!)] });
		assert.deepEqual(out, { placed: [], missing: [2] });
	});

	it("leaves a card without a picture alone", () => {
		const card = gapCard("p001-c01", ["Aorta"], { image: null });
		assert.deepEqual(placeNewGaps(card, { lines: [label("L1", "Aorta", boxes["1"]!)] }), { placed: [], missing: [] });
	});
});
