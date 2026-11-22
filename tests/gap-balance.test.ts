/**
 * Evening out the gaps of a split figure (src/core/gap-balance.ts): the gaps still asked are dealt out over as few cards as the limit
 * needs, as evenly as possible, with their boxes; the names the other cards ask stay covered; gaps set aside travel with their card.
 */

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { balanceGapCards, evenSizes, MERGED_NOTE_PREFIX } from "../src/core/gap-balance.ts";
import type { LegendClozeCard } from "../src/core/contracts/create-cards.ts";
import type { Box } from "../src/core/contracts/page-layout.ts";

const FIG: Box = [0.1, 0.1, 0.9, 0.9];
const labelOf = (i: number): Box => [0.2, 0.1 + i * 0.02, 0.3, 0.11 + i * 0.02];

/** A card of the figure asking the terms `from` … `from + n − 1` (each a covered name), numbered 1 … n. */
function card(id: string, from: number, n: number, over: Partial<LegendClozeCard> = {}): LegendClozeCard {
	const labelBoxes: Record<string, Box> = {};
	const lines: string[] = [];
	for (let j = 0; j < n; j++) {
		labelBoxes[String(j + 1)] = labelOf(from + j);
		lines.push(`{{c${j + 1}::T${from + j}}}`);
	}
	return {
		page: 1,
		tier: 2,
		whyType: "",
		extra: "",
		evidence: "",
		tags: [],
		warnings: [],
		deleted: false,
		include: true,
		manual: false,
		sourceIds: [],
		sourceBbox: null,
		image: { bbox: [...FIG] as Box, where: "front", file: `img_${id}.png` },
		id,
		type: "cloze",
		text: lines.join("\n"),
		legendCloze: true,
		markerBoxes: {},
		markerNums: {},
		labelBoxes,
		...over,
	} as LegendClozeCard;
}

describe("even piles", () => {
	it("splits n gaps into k piles that differ by one at most", () => {
		assert.deepEqual(evenSizes(13, 2), [7, 6]);
		assert.deepEqual(evenSizes(21, 3), [7, 7, 7]);
		assert.deepEqual(evenSizes(11, 2), [6, 5]);
	});
});

describe("evening out a split figure", () => {
	it("deals 10 + 2 + 1 out as 7 + 6 over the first two cards and throws the empty third one away", () => {
		const a = card("p001-c01", 0, 10);
		const b = card("p001-c02", 10, 2);
		const c = card("p001-c03", 12, 1, { removedGaps: [{ n: 2, line: "{{c2::T13}}", note: "Duplicate of p002-c01 gap 1" }], labelBoxes: { "1": labelOf(12), "2": labelOf(13) } });
		const { changed, moves } = balanceGapCards([a, b, c]);
		assert.deepEqual(changed, ["p001-c01", "p001-c02", "p001-c03"]);
		assert.deepEqual(moves.find((m) => m.from === "p001-c03" && !m.aside), { from: "p001-c03", fromN: 1, to: "p001-c02", toN: 6 });
		assert.deepEqual(moves.find((m) => m.aside), { from: "p001-c03", fromN: 2, to: "p001-c01", toN: 8, aside: true });
		assert.equal(a.text.split("\n").length, 7);
		assert.equal(b.text, ["{{c1::T7}}", "{{c2::T8}}", "{{c3::T9}}", "{{c4::T10}}", "{{c5::T11}}", "{{c6::T12}}"].join("\n"), "in their order, numbered anew");
		assert.deepEqual(b.labelBoxes!["6"], labelOf(12), "each gap takes its box along");
		assert.deepEqual([c.deleted, c.note], [true, `${MERGED_NOTE_PREFIX}p001-c01, p001-c02`]);
		assert.deepEqual(a.removedGaps, [{ n: 8, line: "{{c8::T13}}", note: "Duplicate of p002-c01 gap 1" }], "the gap set aside travels, numbered above the live ones");
		assert.deepEqual(a.labelBoxes!["8"], labelOf(13), "and keeps its name covered");
		assert.equal(Object.keys(a.otherLabelBoxes ?? {}).length, 6, "the names card 2 asks stay covered on card 1");
		assert.equal(Object.keys(b.otherLabelBoxes ?? {}).length, 8, "card 1's seven and the one set aside, on card 2");
		assert.equal(a.cover, undefined, "the picture is drawn anew");
	});

	it("leaves an even figure, a single card, a card made by hand, and a figure partly in the collection as they are", () => {
		const none = (cards: LegendClozeCard[], opts = {}) => balanceGapCards(cards, opts).changed;
		assert.deepEqual(none([card("p001-c01", 0, 7), card("p001-c02", 7, 6)]), [], "already 7 + 6");
		assert.deepEqual(none([card("p001-c01", 0, 3)]), []);
		assert.deepEqual(none([card("p001-c01", 0, 10, { manual: true }), card("p001-c02", 10, 1)]), []);
		const adopted = (c: LegendClozeCard) => ({ ...c, adopted: { courseId: "x", cardId: `crt_${c.id}`, at: "" } }) as LegendClozeCard;
		assert.deepEqual(none([card("p001-c01", 0, 10), adopted(card("p001-c02", 10, 1))], { withCollection: true }), [], "partly in the collection: never");
		assert.deepEqual(none([adopted(card("p001-c01", 0, 10)), adopted(card("p001-c02", 10, 1))]), [], "in the collection: only when asked");
		assert.deepEqual(none([adopted(card("p001-c01", 0, 10)), adopted(card("p001-c02", 10, 1))], { withCollection: true }), ["p001-c01", "p001-c02"]);
	});

	it("keeps the figures of a page apart", () => {
		const other = card("p001-c03", 0, 1, { image: { bbox: [0, 0, 0.5, 0.5], where: "front", file: "x.png" } });
		const { changed } = balanceGapCards([card("p001-c01", 0, 10), card("p001-c02", 10, 1), other]);
		assert.deepEqual(changed, ["p001-c01", "p001-c02"]);
		assert.equal(other.text, "{{c1::T0}}");
	});
});
