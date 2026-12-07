/**
 * The small pure parts of the Cards screen: which columns there are and how they are remembered, how a sort click turns,
 * what the Status / Due / Tier cells say, and the tag tree of the left pane.
 */
import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, it } from "node:test";
import {
	CARD_COLUMNS,
	DEFAULT_COLUMNS,
	DEFAULT_SORT,
	cellText,
	cleanColumns,
	dueLabel,
	loadColumns,
	loadSort,
	nextSort,
	saveColumns,
	saveSort,
	statusLabel,
	tierLabel,
} from "../components/cards/card-columns.ts";
import { buildTagTree, filterTags } from "../components/cards/tag-tree.ts";
import type { CardRow } from "../src/core/contracts/cards.ts";
import { CARD_SORT_KEYS } from "../src/core/contracts/cards.ts";

const NOW = new Date("2026-11-12T10:00:00");

describe("columns", () => {
	it("there is one column per sort key, and the defaults are among them", () => {
		assert.deepEqual(CARD_COLUMNS.map((c) => c.key).sort(), [...CARD_SORT_KEYS].sort());
		for (const key of DEFAULT_COLUMNS) assert.ok(CARD_COLUMNS.some((c) => c.key === key), key);
	});

	it("a chosen set comes back in the table's own order; junk falls back to the default", () => {
		assert.deepEqual(cleanColumns(["tier", "question", "nonsense", "answer"]), ["question", "answer", "tier"]);
		assert.deepEqual(cleanColumns([]), [...DEFAULT_COLUMNS]);
		assert.deepEqual(cleanColumns(["nonsense"]), [...DEFAULT_COLUMNS]);
		assert.deepEqual(cleanColumns("question"), [...DEFAULT_COLUMNS]);
		assert.deepEqual(cleanColumns(null), [...DEFAULT_COLUMNS]);
	});

	describe("remembered in the browser", () => {
		const store = new Map<string, string>();
		beforeEach(() => {
			store.clear();
			(globalThis as Record<string, unknown>).localStorage = {
				getItem: (k: string) => store.get(k) ?? null,
				setItem: (k: string, v: string) => void store.set(k, v),
			};
		});
		afterEach(() => {
			delete (globalThis as Record<string, unknown>).localStorage;
		});

		it("columns and sort round-trip", () => {
			assert.deepEqual(loadColumns(), [...DEFAULT_COLUMNS]);
			saveColumns(["question", "lapses"]);
			assert.deepEqual(loadColumns(), ["question", "lapses"]);
			assert.deepEqual(loadSort(), DEFAULT_SORT);
			saveSort({ key: "due", dir: "asc" });
			assert.deepEqual(loadSort(), { key: "due", dir: "asc" });
		});

		it("a damaged entry is ignored", () => {
			store.set("lh:cards-columns", "{not json");
			store.set("lh:cards-sort", JSON.stringify({ key: "bogus", dir: "asc" }));
			assert.deepEqual(loadColumns(), [...DEFAULT_COLUMNS]);
			assert.deepEqual(loadSort(), DEFAULT_SORT);
			store.set("lh:cards-sort", JSON.stringify({ key: "due", dir: "sideways" }));
			assert.deepEqual(loadSort(), DEFAULT_SORT);
		});

		it("without any storage the screen still works", () => {
			delete (globalThis as Record<string, unknown>).localStorage;
			assert.deepEqual(loadColumns(), [...DEFAULT_COLUMNS]);
			assert.deepEqual(loadSort(), DEFAULT_SORT);
			assert.doesNotThrow(() => saveColumns(["question"]));
			assert.doesNotThrow(() => saveSort(DEFAULT_SORT));
		});
	});
});

describe("sort clicks", () => {
	it("the same column turns round", () => {
		assert.deepEqual(nextSort({ key: "question", dir: "asc" }, "question"), { key: "question", dir: "desc" });
		assert.deepEqual(nextSort({ key: "question", dir: "desc" }, "question"), { key: "question", dir: "asc" });
	});
	it("a new column starts the way that reads naturally", () => {
		assert.deepEqual(nextSort(DEFAULT_SORT, "question"), { key: "question", dir: "asc" });
		assert.deepEqual(nextSort(DEFAULT_SORT, "due"), { key: "due", dir: "asc" });
		assert.deepEqual(nextSort({ key: "question", dir: "asc" }, "created"), { key: "created", dir: "desc" });
		assert.deepEqual(nextSort({ key: "question", dir: "asc" }, "lapses"), { key: "lapses", dir: "desc" });
		assert.deepEqual(nextSort({ key: "question", dir: "asc" }, "reps"), { key: "reps", dir: "desc" });
	});
});

describe("cells", () => {
	const row: CardRow = {
		id: "c1",
		courseId: "anatomy",
		exams: ["Anatomy exam"],
		question: "What pumps blood?",
		answer: "The heart",
		course: "Anatomy",
		subdeck: "Heart",
		kind: "cloze",
		tags: ["Exam::Ch1", "Core"],
		status: "review",
		paused: false,
		buried: false,
		due: "2026-11-15T04:00:00.000Z",
		reps: 4,
		lapses: 1,
		source: "Anki",
		tier: 1,
		core: true,
		createdAt: "2026-11-01T09:00:00.000Z",
	};

	it("status: paused and buried win over the learning stage", () => {
		assert.equal(statusLabel({ status: "review", paused: false, buried: false }), "Review");
		assert.equal(statusLabel({ status: "new", paused: false, buried: false }), "New");
		assert.equal(statusLabel({ status: "learning", paused: false, buried: false }), "Learning");
		assert.equal(statusLabel({ status: "relearning", paused: false, buried: false }), "Relearning");
		assert.equal(statusLabel({ status: "review", paused: true, buried: true }), "Paused");
		assert.equal(statusLabel({ status: "review", paused: false, buried: true }), "Buried");
	});

	it("due: today, tomorrow, in N days, overdue, none", () => {
		const at = (iso: string) => dueLabel(iso, NOW);
		assert.deepEqual(at("2026-11-12T08:00:00"), { text: "Today", overdue: false });
		assert.deepEqual(at("2026-11-13T08:00:00"), { text: "Tomorrow", overdue: false });
		assert.deepEqual(at("2026-11-17T08:00:00"), { text: "in 5d", overdue: false });
		assert.deepEqual(at("2026-11-09T08:00:00"), { text: "3d overdue", overdue: true });
		assert.deepEqual(dueLabel(null, NOW), { text: "—", overdue: false });
	});

	it("tier: a star for core knowledge, a dash when not set", () => {
		assert.equal(tierLabel({ tier: 2, core: false }), "2");
		assert.equal(tierLabel({ tier: 1, core: true }), "★ 1");
		assert.equal(tierLabel({ tier: null, core: false }), "—");
		assert.equal(tierLabel({ tier: null, core: true }), "★ —");
	});

	it("every column has a cell text", () => {
		assert.equal(cellText(row, "question", NOW), "What pumps blood?");
		assert.equal(cellText(row, "kind", NOW), "Cloze");
		assert.equal(cellText(row, "tags", NOW), "Exam::Ch1, Core");
		assert.equal(cellText(row, "reps", NOW), "4");
		assert.equal(cellText(row, "lapses", NOW), "1");
		assert.equal(cellText(row, "source", NOW), "Anki");
		assert.equal(cellText(row, "tier", NOW), "★ 1");
		assert.match(cellText(row, "created", NOW), /^1 Nov 2026$/);
		assert.equal(cellText({ ...row, createdAt: "garbage" }, "created", NOW), "");
		for (const c of CARD_COLUMNS) assert.equal(typeof cellText(row, c.key, NOW), "string", c.key);
	});
});

describe("tag tree", () => {
	const tags = [
		{ name: "Exam", count: 5 },
		{ name: "Exam::Ch1", count: 3 },
		{ name: "Exam::Ch10", count: 1 },
		{ name: "Exam::Ch2", count: 2 },
		{ name: "Core", count: 4 },
		{ name: "Exam::Ch1::Heart", count: 1 },
	];

	it("nests by '::' and sorts naturally (Ch2 before Ch10)", () => {
		const tree = buildTagTree(tags);
		assert.deepEqual(tree.map((n) => n.name), ["Core", "Exam"]);
		const exam = tree[1]!;
		assert.equal(exam.count, 5);
		assert.deepEqual(exam.children.map((n) => n.name), ["Ch1", "Ch2", "Ch10"]);
		assert.equal(exam.children[0]!.path, "Exam::Ch1");
		assert.deepEqual(exam.children[0]!.children.map((n) => n.path), ["Exam::Ch1::Heart"]);
	});

	it("a tag whose parent is not listed stands at the top", () => {
		const tree = buildTagTree([{ name: "A::B", count: 1 }]);
		assert.deepEqual(tree.map((n) => [n.name, n.path]), [["B", "A::B"]]);
	});

	it("the filter matches anywhere in the whole name, in any case", () => {
		assert.deepEqual(filterTags(tags, "ch1").map((t) => t.name), ["Exam::Ch1", "Exam::Ch10", "Exam::Ch1::Heart"]);
		assert.deepEqual(filterTags(tags, "  HEART ").map((t) => t.name), ["Exam::Ch1::Heart"]);
		assert.equal(filterTags(tags, "").length, tags.length);
		assert.equal(filterTags(tags, "zzz").length, 0);
	});
});
