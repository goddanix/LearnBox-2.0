/**
 * The deletion log (data/study/deletions.jsonl, "Deleted" in the Archive): the fold of its lines (core/deletions.ts) and the fs adapter
 * (store/deletions.ts) in a temp dir. An item is listed under its MOST RECENT deletion only, and not at all once a later restored /
 * purged line names it; a torn last line is skipped like in the other JSONL stores. Never data/study.
 */
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { after, describe, it } from "node:test";
import { DELETION_CAUSE_LABELS, DELETION_CAUSES, type DeletionLine } from "../src/core/contracts/deleted.ts";
import { foldDeletions, readDeletionLine } from "../src/core/deletions.ts";
import { createDeletionLog } from "../src/store/deletions.ts";

const root = fs.mkdtempSync(path.join(os.tmpdir(), "deletions-log-"));
after(() => fs.rmSync(root, { recursive: true, force: true }));
const fresh = () => path.join(fs.mkdtempSync(path.join(root, "case-")), "deletions.jsonl");

const del = (id: string, at: string, over: Partial<Extract<DeletionLine, { kind: "deleted" }>> = {}): DeletionLine => ({ v: 1, kind: "deleted", id, at, cause: "cards-screen", cards: [], lessons: [], pdfs: [], quizzes: [], ...over });

describe("the fold", () => {
	it("lists what was deleted, the newest deletion first", () => {
		const out = foldDeletions([del("a", "2026-12-01T10:00:00Z", { cards: [{ id: "c1", courseId: "x" }] }), del("b", "2026-12-02T10:00:00Z", { lessons: [{ id: "l1" }] })]);
		assert.deepEqual(out.map((e) => e.id), ["b", "a"]);
		assert.deepEqual(out[1]!.cards, [{ id: "c1", courseId: "x" }]);
	});

	it("an item is listed only under its most recent deletion — the older entry loses it and, when empty, goes", () => {
		const out = foldDeletions([
			del("a", "2026-12-01T10:00:00Z", { cards: [{ id: "c1" }, { id: "c2" }] }),
			{ v: 1, kind: "restored", at: "2026-12-01T11:00:00Z", cards: ["c1"] },
			del("b", "2026-12-02T10:00:00Z", { cause: "duplicates", cards: [{ id: "c1" }] }),
		]);
		assert.deepEqual(out.map((e) => [e.id, e.cards.map((c) => c.id)]), [["b", ["c1"]], ["a", ["c2"]]]);
		const again = foldDeletions([del("a", "t1", { cards: [{ id: "c1" }] }), del("b", "t2", { cards: [{ id: "c1" }] })]);
		assert.deepEqual(again.map((e) => e.id), ["b"], "deleted twice without a restore in between: the latest entry owns it");
	});

	it("a later restored or purged line takes the items off; deleting again lists them again", () => {
		const lines: DeletionLine[] = [
			del("a", "t1", { cards: [{ id: "c1" }, { id: "c2" }], lessons: [{ id: "l1" }], pdfs: [{ id: "p1" }] }),
			{ v: 1, kind: "restored", at: "t2", cards: ["c1"], lessons: ["l1"] },
			{ v: 1, kind: "purged", at: "t3", pdfs: ["p1"] },
		];
		const out = foldDeletions(lines);
		assert.equal(out.length, 1);
		assert.deepEqual([out[0]!.cards.map((c) => c.id), out[0]!.lessons, out[0]!.pdfs], [["c2"], [], []]);
		assert.deepEqual(foldDeletions([...lines, { v: 1, kind: "purged", at: "t4", cards: ["c2"] }]), []);
		const back = foldDeletions([...lines, del("b", "t5", { cards: [{ id: "c1" }] })]);
		assert.deepEqual(back.map((e) => e.id), ["b", "a"]);
	});

	it("follows line order, not the stamps", () => {
		const out = foldDeletions([del("a", "2026-12-09T00:00:00Z", { cards: [{ id: "c1" }] }), { v: 1, kind: "restored", at: "2026-12-01T00:00:00Z", cards: ["c1"] }]);
		assert.deepEqual(out, []);
	});

	it("reads a line only when it has the shape; anything else is skipped", () => {
		assert.equal(readDeletionLine({ v: 2, kind: "deleted" }), null);
		assert.equal(readDeletionLine({ v: 1, kind: "deleted", id: "a", at: "t", cause: "nonsense", cards: [] }), null);
		assert.equal(readDeletionLine({ v: 1, kind: "restored", at: "t", cards: "c1" }), null);
		assert.equal(readDeletionLine(null), null);
		assert.deepEqual(readDeletionLine({ v: 1, kind: "purged", at: "t", cards: ["c1"] }), { v: 1, kind: "purged", at: "t", cards: ["c1"] });
	});

	it("reads an old line without quizzes, and folds quizzes like the other items", () => {
		const old = readDeletionLine({ v: 1, kind: "deleted", id: "a", at: "t", cause: "lesson", cards: [], lessons: [{ id: "l1" }], pdfs: [] });
		assert.deepEqual(old, { v: 1, kind: "deleted", id: "a", at: "t", cause: "lesson", cards: [], lessons: [{ id: "l1" }], pdfs: [], quizzes: [] });
		assert.deepEqual(foldDeletions([old!])[0]!.quizzes, []);
		const lines = [del("q", "t1", { cause: "quiz", quizzes: [{ id: "qz1", courseId: "x" }, { id: "qz2" }] })];
		assert.deepEqual(foldDeletions(lines)[0]!.quizzes, [{ id: "qz1", courseId: "x" }, { id: "qz2" }]);
		const back = foldDeletions([...lines, { v: 1, kind: "restored", at: "t2", quizzes: ["qz1"] }]);
		assert.deepEqual(back[0]!.quizzes, [{ id: "qz2" }]);
		assert.deepEqual(foldDeletions([...lines, { v: 1, kind: "purged", at: "t2", quizzes: ["qz1", "qz2"] }]), []);
		assert.equal(readDeletionLine({ v: 1, kind: "purged", at: "t", quizzes: "qz1" }), null);
	});

	it("every cause has its label", () => {
		assert.deepEqual(
			DELETION_CAUSES.map((c) => DELETION_CAUSE_LABELS[c]),
			["Deleted on the Cards screen", "Duplicates removed", "Deleted with their drafts (Library)", "Duplicate gaps removed", "Lesson deleted", "PDF deleted", "Practice quiz deleted", "Deleted in the Archive"],
		);
	});
});

describe("the log file", () => {
	it("appends one line per action and reads it back folded", () => {
		const file = fresh();
		const log = createDeletionLog(file);
		const entry = log.logDeleted({ cause: "create-delete", cards: [{ id: "c1", courseId: "anat" }, { id: "c1", courseId: "anat" }, { id: "c2" }] }, new Date("2026-12-03T10:00:00Z"));
		assert.match(entry!.id, /^del_/);
		assert.deepEqual(entry!.cards, [{ id: "c1", courseId: "anat" }, { id: "c2" }], "no id twice");
		assert.equal(fs.readFileSync(file, "utf-8").trim().split("\n").length, 1);
		log.logRestored({ cards: ["c2"] }, new Date("2026-12-03T11:00:00Z"));
		assert.deepEqual(log.readEntries().map((e) => [e.id, e.at, e.cause, e.cards.map((c) => c.id)]), [[entry!.id, "2026-12-03T10:00:00.000Z", "create-delete", ["c1"]]]);
	});

	it("writes nothing for an action without items", () => {
		const file = fresh();
		const log = createDeletionLog(file);
		assert.equal(log.logDeleted({ cause: "lesson", cards: [], lessons: [] }), null);
		log.logRestored({});
		log.logPurged({ cards: [] });
		assert.equal(fs.existsSync(file), false);
		assert.deepEqual(log.readEntries(), []);
	});

	it("skips a torn last line and any other broken line", () => {
		const file = fresh();
		const log = createDeletionLog(file);
		log.logDeleted({ cause: "pdf", pdfs: [{ id: "p1" }] });
		fs.appendFileSync(file, "not json at all\n{\"v\":1,\"kind\":\"purged\",\"at\":\"t\",\"pdfs\":[\"p");
		assert.deepEqual(log.readEntries().map((e) => e.pdfs.map((p) => p.id)), [["p1"]], "the torn purge did not happen");
	});
});
