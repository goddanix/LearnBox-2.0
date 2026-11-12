/**
 * Which rows of the Cards table are selected (Learnbox 2.0, 2026-11): click selects one, ⌘/Ctrl-click toggles one, Shift-click
 * selects the range from the anchor, the arrow keys walk (Shift extends), ⌘/Ctrl-A takes all. PURE: the screen passes the rows' ids
 * in the order they are shown.
 */

export interface CardSelection {
	/** The selected ids, in the order they were taken in. */
	ids: readonly string[];
	/** Where a Shift-range starts: the last row selected by a plain or ⌘-click (or the first of an arrow walk). */
	anchor: string | null;
	/** The row the keyboard walks from: the last row touched. */
	cursor: string | null;
}

export const EMPTY_SELECTION: CardSelection = { ids: [], anchor: null, cursor: null };

const only = (id: string): CardSelection => ({ ids: [id], anchor: id, cursor: id });

/** The ids between two rows, both included, in table order. */
function range(order: readonly string[], a: string, b: string): string[] {
	const i = order.indexOf(a);
	const j = order.indexOf(b);
	if (i < 0 || j < 0) return [b];
	return order.slice(Math.min(i, j), Math.max(i, j) + 1);
}

/** A click on a row. `meta` is ⌘ (macOS) or Ctrl. */
export function clickSelect(sel: CardSelection, order: readonly string[], id: string, mods: { meta: boolean; shift: boolean }): CardSelection {
	if (mods.shift && sel.anchor !== null && order.includes(sel.anchor)) {
		return { ids: range(order, sel.anchor, id), anchor: sel.anchor, cursor: id };
	}
	if (mods.meta) {
		const has = sel.ids.includes(id);
		const ids = has ? sel.ids.filter((x) => x !== id) : [...sel.ids, id];
		return { ids, anchor: has ? sel.anchor : id, cursor: id };
	}
	return only(id);
}

/** An arrow key: one row up or down from the cursor (the first row when nothing is selected yet). `extend` keeps the anchor and selects the range. */
export function moveSelect(sel: CardSelection, order: readonly string[], delta: 1 | -1, extend: boolean): CardSelection {
	if (order.length === 0) return sel;
	const from = sel.cursor !== null ? order.indexOf(sel.cursor) : -1;
	const at = from < 0 ? (delta === 1 ? 0 : order.length - 1) : Math.min(order.length - 1, Math.max(0, from + delta));
	const id = order[at]!;
	if (extend && sel.anchor !== null && order.includes(sel.anchor)) return { ids: range(order, sel.anchor, id), anchor: sel.anchor, cursor: id };
	return only(id);
}

/** ⌘/Ctrl-A: every row shown. */
export function selectAll(order: readonly string[]): CardSelection {
	return order.length === 0 ? EMPTY_SELECTION : { ids: [...order], anchor: order[0]!, cursor: order.at(-1)! };
}

/** After the rows changed (a new search, a change): only what is still there stays selected. */
export function pruneSelection(sel: CardSelection, order: readonly string[]): CardSelection {
	if (sel.ids.length === 0) return sel;
	const present = new Set(order);
	const ids = sel.ids.filter((id) => present.has(id));
	if (ids.length === sel.ids.length) return sel;
	const anchor = sel.anchor !== null && present.has(sel.anchor) ? sel.anchor : (ids[0] ?? null);
	const cursor = sel.cursor !== null && present.has(sel.cursor) ? sel.cursor : (ids.at(-1) ?? null);
	return { ids, anchor, cursor };
}
