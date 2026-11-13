/**
 * A card typed in by hand (Learnbox 2.0, 2026-11): the plain-text rule and the cards of one question/answer note (src/core/card-new.ts),
 * and the server function behind the Cards screen's "New card" (createCard) on a throw-away store — never data/study.
 */

import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { after, describe, it } from "node:test";
import { newNoteCards, NEW_FIELD_MAX_CHARS, plainToHtml } from "../src/core/card-new.ts";
import { findStudyDuplicates } from "../src/core/study-dedupe.ts";
import { siblingsOf, StudyInputError } from "../src/core/study-engine.ts";
import { createCard, editCard, readCard, searchCards, type BrowseDeps } from "../src/server/cards.ts";
import { createStudyStore } from "../src/store/study.ts";
import { COURSES, JOB_NAMES, NOW } from "./helpers/card-fixtures.ts";

const root = fs.mkdtempSync(path.join(os.tmpdir(), "card-new-"));
after(() => fs.rmSync(root, { recursive: true, force: true }));

function setup() {
	const dir = fs.mkdtempSync(path.join(root, "case-"));
	const files = { courses: path.join(dir, "courses.jsonl"), cards: path.join(dir, "cards.jsonl"), reviews: path.join(dir, "reviews.jsonl") };
	const store = createStudyStore(files);
	for (const c of COURSES) store.upsertCourse(c);
	const deps: BrowseDeps = { store, mediaDir: path.join(dir, "media"), jobNames: () => JOB_NAMES };
	return { deps, store, files };
}

const refused = (input: Record<string, unknown>, status: number, deps: BrowseDeps, text?: RegExp) =>
	assert.throws(
		() => createCard(input, NOW, deps),
		(e) => e instanceof StudyInputError && e.status === status && (!text || text.test(e.message)),
		JSON.stringify(input).slice(0, 80),
	);

describe("plain text to card HTML", () => {
	it("escapes what was typed, keeps **bold** and line breaks, and adds nothing", () => {
		assert.equal(plainToHtml("Na+ < K+ & Ca2+ > Mg2+"), "Na+ &lt; K+ &amp; Ca2+ &gt; Mg2+");
		assert.equal(plainToHtml("The **aorta** leaves\nthe left ventricle"), "The <b>aorta</b> leaves<br>the left ventricle");
		assert.equal(plainToHtml("  a\r\nb \n"), "a<br>b");
		assert.equal(plainToHtml("<script>alert(1)</script>"), "&lt;script&gt;alert(1)&lt;/script&gt;");
		assert.equal(plainToHtml("musculus biceps"), "musculus biceps", "no English gloss for Latin terms");
		assert.equal(plainToHtml(""), "");
	});
});

describe("the cards of a new note", () => {
	const note = { courseId: "anatomy", front: "What pumps blood?", back: "The **heart**", extra: "", reverse: false, tags: ["Exam"], importance: "good" as const, id: "man_x", at: "2026-11-13T10:00:00.000Z" };

	it("one card: basic fields, the importance, no sibling link", () => {
		const [card, ...rest] = newNoteCards(note);
		assert.equal(rest.length, 0);
		assert.deepEqual(card!.fields, { Front: "What pumps blood?", Back: "The <b>heart</b>", Extra: "", Source: "", Reverse: "" });
		assert.deepEqual([card!.id, card!.kind, card!.tier, card!.core, card!.origin, card!.variant, card!.topic], ["man_x", "basic", 2, false, { kind: "manual" }, undefined, undefined]);
		assert.deepEqual(card!.tags, ["Exam"]);
	});

	it("both ways: two cards, one note, the forward card first", () => {
		const cards = newNoteCards({ ...note, reverse: true, subdeck: "Heart", importance: "core" });
		assert.deepEqual(cards.map((c) => [c.id, c.variant, c.topic, c.tier, c.core]), [["man_x", 0, "Heart", 1, true], ["man_x_v1", 1, "Heart", 1, true]]);
		assert.ok(cards.every((c) => c.fields.Reverse === "y" && c.origin.kind === "manual" && c.origin.noteId === "man_x"));
		assert.equal(siblingsOf(cards[0]!, cards).length, 1);
		assert.equal(siblingsOf(newNoteCards(note)[0]!, newNoteCards(note)).length, 0);
	});
});

describe("createCard", () => {
	it("makes a card in the course: due as new, with its tags, subdeck and importance", () => {
		const { deps } = setup();
		const out = createCard({ course: "anatomy", front: "What pumps blood?", back: "The heart", extra: "Four chambers", tags: ["Exam", "exam", "Ch1"], importance: "core", subdeck: "Heart" }, NOW, deps);
		assert.equal(out.ids.length, 1);
		assert.match(out.ids[0]!, /^man_[0-9a-z]+_[0-9a-f]{8}$/);
		assert.deepEqual([out.courseId, out.subdeck], ["anatomy", "Heart"]);
		const card = deps.store.readCards().find((c) => c.id === out.ids[0])!;
		assert.deepEqual([card.courseId, card.topic, card.tier, card.core, card.createdAt], ["anatomy", "Heart", 1, true, NOW.toISOString()]);
		assert.deepEqual(card.tags, ["Exam", "Ch1"]);
		assert.equal(card.fields.Extra, "Four chambers");
		const detail = readCard(card.id, NOW, deps);
		assert.deepEqual([detail.source, detail.state.status, detail.siblings, detail.course, detail.subdeck], ["Manual", "new", 0, "Anatomy", "Heart"]);
		assert.equal(searchCards({ q: "origin:manual" }, NOW, deps).total, 1);
	});

	it("reuses a subdeck in another letter case, and makes a new one with the card", () => {
		const { deps } = setup();
		const first = createCard({ course: "anatomy", front: "A?", back: "a", subdeck: "Heart" }, NOW, deps);
		const again = createCard({ course: "anatomy", front: "B?", back: "b", subdeck: "  hEART " }, NOW, deps);
		assert.equal(again.subdeck, "Heart");
		assert.deepEqual(readCard(again.ids[0]!, NOW, deps).subdeck, "Heart");
		assert.equal(readCard(first.ids[0]!, NOW, deps).subdeck, "Heart");
		const none = createCard({ course: "anatomy", front: "C?", back: "c" }, NOW, deps);
		assert.equal(none.subdeck, "");
		assert.equal(deps.store.readCards().find((c) => c.id === none.ids[0])!.topic, undefined);
	});

	it("asked both ways: two cards of one note — an edit changes both, the duplicate check does not pair them", () => {
		const { deps, files } = setup();
		const out = createCard({ course: "anatomy", front: "Which nerve moves the diaphragm?", back: "The phrenic nerve", reverse: true }, NOW, deps);
		assert.equal(out.ids.length, 2);
		const [fwd, rev] = out.ids.map((id) => readCard(id, NOW, deps));
		assert.deepEqual([fwd!.siblings, rev!.siblings], [1, 1]);
		assert.match(fwd!.front, /Which nerve moves/);
		assert.match(rev!.front, /The phrenic nerve/, "the reverse card asks the answer");
		assert.match(rev!.back, /Which nerve moves/);

		editCard({ id: out.ids[0], fields: { Back: "The phrenic nerve (C3–C5)" } }, new Date(NOW.getTime() + 60_000), deps);
		assert.equal(deps.store.readCards().find((c) => c.id === out.ids[1])!.fields.Back, "The phrenic nerve (C3–C5)", "the other direction follows");

		assert.deepEqual(findStudyDuplicates(deps.store.readCards(), new Map(), 0.5), []);
		// the note link survives a re-read of the ledger
		const reread = createStudyStore(files).readCards().find((c) => c.id === out.ids[1])!;
		assert.deepEqual(reread.origin, { kind: "manual", noteId: out.ids[0] });
	});

	it("refuses a missing or unknown course, an empty or too long text, a bad subdeck, tag, importance or reverse — and writes nothing", () => {
		const { deps } = setup();
		const ok = { course: "anatomy", front: "Q?", back: "A" };
		refused({ front: "Q?", back: "A" }, 400, deps, /course is required/);
		refused({ ...ok, course: "nope" }, 404, deps, /Unknown course/);
		refused({ ...ok, front: "   " }, 400, deps, /question is empty/);
		refused({ ...ok, back: "" }, 400, deps, /answer is empty/);
		refused({ ...ok, back: undefined }, 400, deps, /answer is empty/);
		refused({ ...ok, front: 5 }, 400, deps, /must be text/);
		refused({ ...ok, extra: "x".repeat(NEW_FIELD_MAX_CHARS + 1) }, 400, deps, /too long/);
		refused({ ...ok, subdeck: 5 }, 400, deps);
		refused({ ...ok, tags: "Exam" }, 400, deps, /list of tags/);
		refused({ ...ok, tags: ["a,b"].concat([""]) }, 400, deps, /tag needs/);
		refused({ ...ok, importance: "huge" }, 400, deps, /importance must be/);
		refused({ ...ok, reverse: "yes" }, 400, deps, /reverse must be/);
		assert.equal(deps.store.readCards().length, 0);
	});
});
