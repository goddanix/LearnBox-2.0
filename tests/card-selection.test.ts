/** Which rows of the Cards table are selected (core/card-selection.ts). */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { EMPTY_SELECTION, clickSelect, moveSelect, pruneSelection, selectAll } from "../src/core/card-selection.ts";

const order = ["a", "b", "c", "d", "e"];
const plain = { meta: false, shift: false };

describe("card selection", () => {
	it("a click selects one row and makes it the anchor", () => {
		const s = clickSelect(EMPTY_SELECTION, order, "c", plain);
		assert.deepEqual(s, { ids: ["c"], anchor: "c", cursor: "c" });
		assert.deepEqual(clickSelect(s, order, "d", plain).ids, ["d"], "another click replaces it");
	});

	it("⌘-click toggles one row", () => {
		let s = clickSelect(EMPTY_SELECTION, order, "a", plain);
		s = clickSelect(s, order, "c", { meta: true, shift: false });
		assert.deepEqual(s.ids, ["a", "c"]);
		assert.equal(s.anchor, "c");
		s = clickSelect(s, order, "a", { meta: true, shift: false });
		assert.deepEqual(s.ids, ["c"]);
	});

	it("Shift-click selects the range from the anchor, in either direction, and keeps the anchor", () => {
		let s = clickSelect(EMPTY_SELECTION, order, "b", plain);
		s = clickSelect(s, order, "d", { meta: false, shift: true });
		assert.deepEqual(s.ids, ["b", "c", "d"]);
		s = clickSelect(s, order, "a", { meta: false, shift: true });
		assert.deepEqual(s.ids, ["a", "b"], "the range follows the click, from the same anchor");
		assert.equal(s.anchor, "b");
	});

	it("Shift-click with no anchor is a plain click", () => {
		assert.deepEqual(clickSelect(EMPTY_SELECTION, order, "c", { meta: false, shift: true }).ids, ["c"]);
	});

	it("the arrows walk from the cursor, stop at the ends, and start at the ends when nothing is selected", () => {
		assert.deepEqual(moveSelect(EMPTY_SELECTION, order, 1, false).ids, ["a"]);
		assert.deepEqual(moveSelect(EMPTY_SELECTION, order, -1, false).ids, ["e"]);
		let s = clickSelect(EMPTY_SELECTION, order, "b", plain);
		s = moveSelect(s, order, 1, false);
		assert.deepEqual(s.ids, ["c"]);
		assert.deepEqual(moveSelect(clickSelect(EMPTY_SELECTION, order, "e", plain), order, 1, false).ids, ["e"]);
		assert.deepEqual(moveSelect(clickSelect(EMPTY_SELECTION, order, "a", plain), order, -1, false).ids, ["a"]);
	});

	it("Shift + arrow extends from the anchor", () => {
		let s = clickSelect(EMPTY_SELECTION, order, "b", plain);
		s = moveSelect(s, order, 1, true);
		s = moveSelect(s, order, 1, true);
		assert.deepEqual(s.ids, ["b", "c", "d"]);
		s = moveSelect(s, order, -1, true);
		assert.deepEqual(s.ids, ["b", "c"]);
	});

	it("no rows: nothing moves", () => {
		assert.equal(moveSelect(EMPTY_SELECTION, [], 1, false), EMPTY_SELECTION);
		assert.equal(selectAll([]), EMPTY_SELECTION);
	});

	it("select all takes every row", () => {
		assert.deepEqual(selectAll(order).ids, order);
	});

	it("after the rows change, only the rows still there stay selected", () => {
		const s = selectAll(order);
		const next = pruneSelection(s, ["b", "c", "x"]);
		assert.deepEqual(next.ids, ["b", "c"]);
		assert.equal(next.anchor, "b");
		assert.equal(next.cursor, "c");
		assert.equal(pruneSelection(s, order), s, "nothing gone: the same selection");
		assert.deepEqual(pruneSelection(s, ["q"]).ids, []);
	});
});
