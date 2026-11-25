/**
 * Taking the tags Claude invented off the PDF cards (src/core/strip-ai-tags.ts, src/server/strip-ai-tags.ts, scripts/strip-ai-tags.ts):
 * scratch folders only, the real data folder is never named here.
 */
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { after, describe, it } from "node:test";
import type { StudyCard } from "../src/core/contracts/study.ts";
import { isKeptPdfTag, withoutInventedTags } from "../src/core/strip-ai-tags.ts";
import { formatReport, parseStripArgs, planStripTags, runStripTags, StripUsageError, studyFilesOf } from "../src/server/strip-ai-tags.ts";
import { createStudyStore } from "../src/store/study.ts";

const root = fs.mkdtempSync(path.join(os.tmpdir(), "strip-tags-"));
after(() => fs.rmSync(root, { recursive: true, force: true }));
let n = 0;
const scratch = (): string => {
	const dir = path.join(root, `d${++n}`);
	fs.mkdirSync(dir, { recursive: true });
	return dir;
};
const NOW = new Date("2026-11-25T09:00:00Z");

const card = (id: string, tags: string[], origin: StudyCard["origin"], over: Partial<StudyCard> = {}): StudyCard => ({
	id,
	courseId: "anat",
	topic: "Skull",
	kind: "basic",
	fields: { Front: `front ${id}`, Back: "back" },
	tags,
	core: false,
	origin,
	createdAt: "2026-11-01T00:00:00.000Z",
	...over,
});
const pdf = (id: string, tags: string[], over: Partial<StudyCard> = {}) => card(id, tags, { kind: "pdf", jobId: "crt_x", page: 1, draftId: id }, over);

/** A data folder: PDF cards with Claude's tags, a vocabulary card, and an Anki, a hand-made and a lesson card with tags of their own. */
function seed() {
	const app = scratch();
	const dataDir = path.join(app, "data");
	const files = studyFilesOf(dataDir);
	fs.mkdirSync(path.dirname(files.cards), { recursive: true });
	const store = createStudyStore(files);
	store.upsertCourse({ id: "anat", name: "Anatomy", bufferDays: 5, createdAt: NOW.toISOString() });
	store.upsertCards([
		pdf("a", ["Create::Skull_pdf::S001", "Anatomie", "Hand"]),
		pdf("b", ["Create::Skull_pdf::S002", "Create::Process", "Anatomie"]),
		pdf("c", ["Create::Skull_pdf::S003"]),
		pdf("d", ["Create::Words_pdf::S001", "Vocabulary", "Body"]),
		pdf("e", ["Anatomie", "Muscles"], { archivedAt: "2026-11-10T00:00:00.000Z", suspended: true, topic: "Hand" }),
		card("f", ["Anatomie", "leech"], { kind: "anki-import", noteId: 1 }),
		card("g", ["Anatomie"], { kind: "manual" }),
		card("h", ["Anatomie", "Heart"], { kind: "graph", nodeId: "n1" }),
	]);
	return { app, dataDir, files, store };
}
const read = (f: string) => fs.readFileSync(f, "utf-8");

describe("the rule", () => {
	it("keeps where a card came from and a vocabulary card's type, nothing else", () => {
		assert.deepEqual(["Create::Skull_pdf::S001", "Create::Process", "Vocabulary", "Anatomie", "create::x", "Hand"].map(isKeptPdfTag), [true, true, true, false, false, false]);
		assert.deepEqual(withoutInventedTags(pdf("a", ["Create::Skull_pdf::S001", "Anatomie", "Hand"]))!.tags, ["Create::Skull_pdf::S001"]);
		assert.deepEqual(withoutInventedTags(pdf("d", ["Create::W::S001", "Vocabulary", "Body"]))!.tags, ["Create::W::S001", "Vocabulary"]);
	});

	it("leaves a PDF card without invented tags, and every card of another origin, alone", () => {
		assert.equal(withoutInventedTags(pdf("c", ["Create::Skull_pdf::S003"])), null);
		assert.equal(withoutInventedTags(pdf("c", [])), null);
		assert.equal(withoutInventedTags(card("f", ["Anatomie"], { kind: "manual" })), null);
		assert.equal(withoutInventedTags(card("h", ["Anatomie"], { kind: "graph", nodeId: "n1" })), null, "a lesson card is not a PDF card");
		assert.equal(withoutInventedTags(card("f", ["Anatomie"], { kind: "anki-import", noteId: 1 })), null);
	});

	it("changes only the tags: the review state, the subdeck, pausing and archiving stay, and the edit time is not stamped", () => {
		const before = pdf("e", ["Anatomie"], { archivedAt: "2026-11-10T00:00:00.000Z", suspended: true, topic: "Hand", editedAt: "2026-11-02T00:00:00.000Z" });
		const after = withoutInventedTags(before)!;
		assert.deepEqual({ ...after, tags: before.tags }, before);
		assert.equal(after.editedAt, "2026-11-02T00:00:00.000Z");
	});
});

describe("planStripTags", () => {
	it("counts the cards that change and the tags that go, most used first", () => {
		const { store } = seed();
		const { changes, report } = planStripTags(store.readCards());
		assert.deepEqual(changes.map((c) => c.id).sort(), ["a", "b", "d", "e"]);
		assert.deepEqual([report.cards, report.pdfCards, report.changedCards], [8, 5, 4]);
		assert.deepEqual(report.removedTags, [
			{ tag: "Anatomie", count: 3 },
			{ tag: "Body", count: 1 },
			{ tag: "Hand", count: 1 },
			{ tag: "Muscles", count: 1 },
		]);
	});
});

describe("runStripTags", () => {
	it("a dry run reports and changes nothing", () => {
		const { dataDir, files } = seed();
		const was = read(files.cards);
		const report = runStripTags({ dataDir, apply: false, backupDir: path.join(scratch(), "backup") });
		assert.deepEqual([report.applied, report.changedCards, report.removedTags.length], [false, 4, 4]);
		assert.equal(read(files.cards), was);
		assert.match(formatReport(report), /Nothing was changed \(dry run\)/);
	});

	it("applies: the ledger is backed up first, only the tags of the PDF cards go, the rest is as it was", () => {
		const { dataDir, files, store } = seed();
		const was = read(files.cards);
		const wasCards = new Map(store.readCards().map((c) => [c.id, c]));
		const backupDir = path.join(scratch(), "backup");
		const report = runStripTags({ dataDir, apply: true, backupDir });
		assert.deepEqual([report.applied, report.changedCards, report.backupDir], [true, 4, backupDir]);
		assert.equal(read(path.join(backupDir, "cards.jsonl")), was, "the backup is the ledger as it was");

		const now = new Map(createStudyStore(files).readCards().map((c) => [c.id, c]));
		assert.equal(now.size, 8, "no card lost or doubled");
		assert.deepEqual(now.get("a")!.tags, ["Create::Skull_pdf::S001"]);
		assert.deepEqual(now.get("b")!.tags, ["Create::Skull_pdf::S002", "Create::Process"]);
		assert.deepEqual(now.get("d")!.tags, ["Create::Words_pdf::S001", "Vocabulary"]);
		assert.deepEqual(now.get("e")!.tags, []);
		for (const id of ["c", "f", "g", "h"]) assert.deepEqual(now.get(id), wasCards.get(id), `${id} is untouched`);
		for (const id of ["a", "b", "d", "e"]) assert.deepEqual({ ...now.get(id)!, tags: [] }, { ...wasCards.get(id)!, tags: [] }, `${id} changed only its tags`);
		assert.match(formatReport(report), /Done: the invented tags are off 4 cards/);
	});

	it("a second run finds nothing to do and writes nothing", () => {
		const { dataDir, files } = seed();
		runStripTags({ dataDir, apply: true, backupDir: path.join(scratch(), "backup") });
		const was = read(files.cards);
		const again = runStripTags({ dataDir, apply: true, backupDir: path.join(scratch(), "backup2") });
		assert.deepEqual([again.applied, again.changedCards, again.backupDir], [false, 0, undefined]);
		assert.equal(read(files.cards), was);
		assert.match(formatReport(again), /Nothing to do/);
	});

	it("refuses a backup folder that is not empty and then changes nothing", () => {
		const { dataDir, files } = seed();
		const was = read(files.cards);
		const backupDir = scratch();
		fs.writeFileSync(path.join(backupDir, "something"), "x");
		assert.throws(() => runStripTags({ dataDir, apply: true, backupDir }), /not empty/);
		assert.equal(read(files.cards), was);
	});

	it("refuses to apply while the desktop app is running on the data folder", () => {
		const { app, dataDir, files } = seed();
		const was = read(files.cards);
		fs.symlinkSync(`Some-Mac.local-${process.pid}`, path.join(app, "SingletonLock"));
		assert.throws(() => runStripTags({ dataDir, apply: true, backupDir: path.join(scratch(), "backup") }), /running/);
		assert.equal(read(files.cards), was);
		assert.doesNotThrow(() => runStripTags({ dataDir, apply: false, backupDir: path.join(scratch(), "backup") }), "a look is fine while the app runs");
	});

	it("refuses a missing data folder", () => {
		assert.throws(() => runStripTags({ dataDir: path.join(scratch(), "nope"), apply: false, backupDir: "/x" }), /data folder not found/);
	});
});

describe("parseStripArgs / the program", () => {
	it("defaults to a look, with a backup folder beside the data folder", () => {
		const o = parseStripArgs(["--data-dir", "/x/Learnbox/data"], new Date("2026-11-25T10:49:05Z"));
		assert.equal(o.apply, false);
		assert.equal(o.backupDir, "/x/Learnbox/data-backup-vor-tag-aufraeumen-20261125-104905/study");
	});

	it("takes --backup-dir and --apply, and refuses the rest", () => {
		const o = parseStripArgs(["--data-dir", "/d", "--backup-dir", "/b", "--apply"]);
		assert.deepEqual([o.dataDir, o.backupDir, o.apply], ["/d", "/b", true]);
		assert.throws(() => parseStripArgs([]), StripUsageError);
		assert.throws(() => parseStripArgs(["--data-dir"]), /needs a value/);
		assert.throws(() => parseStripArgs(["--data-dir", "/d", "--wipe", "1"]), /unknown option/);
	});

	it("runs as a program: a look prints the numbers and changes nothing; a usage error exits 2", () => {
		const { dataDir, files } = seed();
		const was = read(files.cards);
		const run = (args: string[]) => spawnSync(process.execPath, ["--import", "tsx", "scripts/strip-ai-tags.ts", ...args], { encoding: "utf-8", env: { ...process.env, NODE_ENV: "test" } });
		const look = run(["--data-dir", dataDir]);
		assert.equal(look.status, 0, look.stderr);
		assert.match(look.stdout, /PDF cards with tags Claude invented: 4 — 4 different tags/);
		assert.match(look.stdout, /Nothing was changed \(dry run\)/);
		assert.equal(read(files.cards), was);
		const bad = run([]);
		assert.equal(bad.status, 2);
		assert.match(bad.stderr, /--data-dir is required/);
	});
});
