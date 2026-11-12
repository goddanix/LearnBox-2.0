/**
 * The rules of the changes the Cards screen makes to one card (src/core/card-change.ts): importance, tags, place — and the server
 * function that applies them (src/server/cards.ts editCard) against a throw-away store, never data/study.
 */
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { after, describe, it } from "node:test";
import { IMPORTANCE_CHOICES, cleanTag, editTags, importanceOf, isImportance, tagList, withImportance, withPlace, withTags } from "../src/core/card-change.ts";
import { StudyInputError } from "../src/core/study-engine.ts";
import { editCard, readCard, type BrowseDeps } from "../src/server/cards.ts";
import { createStudyStore } from "../src/store/study.ts";
import { CARDS, COURSES, JOB_NAMES, NOW, card } from "./helpers/card-fixtures.ts";

describe("importance", () => {
	it("is one choice of four, each with a label", () => {
		assert.deepEqual(IMPORTANCE_CHOICES.map((c) => c.value), ["core", "good", "detail", "none"]);
		assert.ok(IMPORTANCE_CHOICES.every((c) => c.label.length > 0 && c.hint.length > 0));
		assert.ok(isImportance("good"));
		assert.ok(!isImportance("mixed"));
		assert.ok(!isImportance(2));
	});

	it("is read from tier and core; a mix is called mixed", () => {
		assert.equal(importanceOf({ tier: 1, core: true }), "core");
		assert.equal(importanceOf({ tier: undefined, core: true }), "core", "a Kernwissen card from the Anki import has no tier");
		assert.equal(importanceOf({ tier: 2, core: false }), "good");
		assert.equal(importanceOf({ tier: 3, core: false }), "detail");
		assert.equal(importanceOf({ tier: undefined, core: false }), "none");
		assert.equal(importanceOf({ tier: 1, core: false }), "mixed");
		assert.equal(importanceOf({ tier: 2, core: true }), "mixed");
	});

	it("is written as tier and core together, and every choice reads back as itself", () => {
		const base = card("x", { tier: 2, core: false });
		assert.deepEqual([withImportance(base, "core").tier, withImportance(base, "core").core], [1, true]);
		assert.deepEqual([withImportance(base, "good").tier, withImportance(base, "good").core], [2, false]);
		assert.deepEqual([withImportance(base, "detail").tier, withImportance(base, "detail").core], [3, false]);
		const none = withImportance(card("y", { tier: 1, core: true }), "none");
		assert.equal("tier" in none, false, "no tier at all, not undefined");
		assert.equal(none.core, false);
		for (const { value } of IMPORTANCE_CHOICES) assert.equal(importanceOf(withImportance(base, value)), value);
		assert.deepEqual(base.tier, 2, "the given card is left alone");
	});
});

describe("tags", () => {
	it("a tag is trimmed, its spaces collapsed, '::' kept; commas and empties are not tags", () => {
		assert.equal(cleanTag("  Exam::Ch1  "), "Exam::Ch1");
		assert.equal(cleanTag("Heat   and\tTemperature"), "Heat and Temperature");
		assert.equal(cleanTag("a,b"), "a b");
		assert.equal(cleanTag("   "), null);
		assert.equal(cleanTag(""), null);
		assert.equal(cleanTag(5), null);
		assert.equal(cleanTag("x".repeat(101)), null);
		assert.equal(cleanTag("x".repeat(100)), "x".repeat(100));
	});

	it("a list drops duplicates in any letter case and keeps the first spelling; a bad entry is a 400", () => {
		assert.deepEqual(tagList(["Exam", "exam", " Heart ", "EXAM"]), ["Exam", "Heart"]);
		assert.deepEqual(tagList([]), []);
		assert.throws(() => tagList("Exam"), (e: unknown) => e instanceof StudyInputError && e.status === 400);
		assert.throws(() => tagList(["ok", "  "]), (e: unknown) => e instanceof StudyInputError && e.status === 400 && /1-100 characters/.test(e.message));
		assert.throws(() => tagList([3]), (e: unknown) => e instanceof StudyInputError);
	});

	it("tags are set whole, added and removed", () => {
		const c = card("x", { tags: ["Exam::Ch1", "Heart"] });
		assert.deepEqual(withTags(c, ["a"]).tags, ["a"]);
		assert.deepEqual(editTags(c, ["Lungs", "heart"], []).tags, ["Exam::Ch1", "Heart", "Lungs"], "an existing tag stays as it is, any letter case");
		assert.deepEqual(editTags(c, [], ["EXAM::ch1"]).tags, ["Heart"]);
		assert.deepEqual(editTags(c, ["New"], ["Heart"]).tags, ["Exam::Ch1", "New"]);
		assert.deepEqual(c.tags, ["Exam::Ch1", "Heart"], "the given card is left alone");
		assert.throws(() => withTags(c, Array.from({ length: 51 }, (_v, i) => `t${i}`)), (e: unknown) => e instanceof StudyInputError);
	});
});

describe("place", () => {
	it("moves a card to a course and subdeck, or takes its subdeck away", () => {
		const c = card("x", { topic: "Heart" });
		assert.deepEqual(pick(withPlace(c, "physio", "Kidney")), { courseId: "physio", topic: "Kidney" });
		assert.deepEqual(pick(withPlace(c, "anatomy", undefined)), { courseId: "anatomy", topic: undefined });
		assert.equal("topic" in withPlace(c, "anatomy", undefined), false);
		assert.equal(c.topic, "Heart");
	});
});

const pick = (c: { courseId: string; topic?: string }) => ({ courseId: c.courseId, topic: c.topic });

// ─── editCard ────────────────────────────────────────────────────────────────

const root = fs.mkdtempSync(path.join(os.tmpdir(), "card-change-"));
after(() => fs.rmSync(root, { recursive: true, force: true }));

function setup(): BrowseDeps {
	const dir = fs.mkdtempSync(path.join(root, "case-"));
	const store = createStudyStore({ courses: path.join(dir, "courses.jsonl"), cards: path.join(dir, "cards.jsonl"), reviews: path.join(dir, "reviews.jsonl") });
	const mediaDir = path.join(dir, "media");
	fs.mkdirSync(mediaDir);
	for (const c of COURSES) store.upsertCourse(c);
	store.upsertCards(CARDS);
	return { store, mediaDir, jobNames: () => JOB_NAMES };
}
const stored = (deps: BrowseDeps, id: string) => deps.store.readCards().find((c) => c.id === id)!;
const refused = (status: 400 | 404, text?: RegExp) => (e: unknown) => e instanceof StudyInputError && e.status === status && (text === undefined || text.test(e.message));

describe("editCard", () => {
	it("changes the fields of the card and of the other cards of its note, and stamps them", () => {
		const deps = setup();
		const out = editCard({ id: "c2", fields: { Extra: "see p. 5" } }, NOW, deps);
		assert.equal(stored(deps, "c2").fields.Extra, "see p. 5");
		assert.equal(stored(deps, "c3").fields.Extra, "see p. 5", "the other gap of the same sentence");
		assert.equal(stored(deps, "c2").editedAt, NOW.toISOString());
		assert.equal(stored(deps, "c3").editedAt, NOW.toISOString());
		assert.equal(stored(deps, "c1").fields.Extra, "", "no other card");
		assert.equal(out.id, "c2");
		assert.equal(out.fields.Extra, "see p. 5");
	});

	it("an unknown or empty field is a 400 and changes nothing", () => {
		const deps = setup();
		const before = JSON.stringify(deps.store.readCards());
		assert.throws(() => editCard({ id: "c1", fields: { Nope: "x" } }, NOW, deps), refused(400, /Unknown field/));
		assert.throws(() => editCard({ id: "c1", fields: {} }, NOW, deps), refused(400));
		assert.throws(() => editCard({ id: "c1", fields: { Front: 4 } }, NOW, deps), refused(400, /must be text/));
		assert.equal(JSON.stringify(deps.store.readCards()), before);
	});

	it("sets the tags of this card only", () => {
		const deps = setup();
		const out = editCard({ id: "c2", tags: ["Exam::Ch2", "exam::ch2", " Core "] }, NOW, deps);
		assert.deepEqual(stored(deps, "c2").tags, ["Exam::Ch2", "Core"]);
		assert.deepEqual(stored(deps, "c3").tags, ["Create::Lecture_1::S004"], "the sibling keeps its tags");
		assert.deepEqual(out.tags, ["Exam::Ch2", "Core"]);
		editCard({ id: "c2", tags: [] }, NOW, deps);
		assert.deepEqual(stored(deps, "c2").tags, []);
	});

	it("sets the importance of this card only, in one of four ways", () => {
		const deps = setup();
		let out = editCard({ id: "c4", importance: "core" }, NOW, deps);
		assert.deepEqual([stored(deps, "c4").tier, stored(deps, "c4").core, out.tier, out.core], [1, true, 1, true]);
		out = editCard({ id: "c4", importance: "none" }, NOW, deps);
		assert.deepEqual([stored(deps, "c4").tier, stored(deps, "c4").core, out.tier, out.core], [undefined, false, null, false]);
		assert.equal(stored(deps, "c3").tier, 1, "the sibling is untouched");
		assert.throws(() => editCard({ id: "c4", importance: "mixed" }, NOW, deps), refused(400, /importance/));
	});

	it("moves a card to another subdeck of its course (reusing the stored spelling) or takes it out of its subdeck", () => {
		const deps = setup();
		// c5 (Physiology, no subdeck); "Kidney" exists through c6
		editCard({ id: "c5", subdeck: "kidney" }, NOW, deps);
		assert.equal(stored(deps, "c5").topic, "Kidney", "the existing subdeck, as it is stored");
		editCard({ id: "c5", subdeck: "  Brand   new " }, NOW, deps);
		assert.equal(stored(deps, "c5").topic, "Brand new", "a new name is cleaned and taken");
		const out = editCard({ id: "c5", subdeck: null }, NOW, deps);
		assert.equal("topic" in stored(deps, "c5"), false);
		assert.equal(out.subdeck, "");
		editCard({ id: "c5", subdeck: "Kidney" }, NOW, deps);
		editCard({ id: "c5", subdeck: "" }, NOW, deps);
		assert.equal("topic" in stored(deps, "c5"), false);
		assert.throws(() => editCard({ id: "c5", subdeck: "x".repeat(81) }, NOW, deps), refused(400));
		assert.throws(() => editCard({ id: "c5", subdeck: 7 }, NOW, deps), refused(400));
	});

	it("moves a card to another course; without a subdeck it lands with none, with one it lands there", () => {
		const deps = setup();
		let out = editCard({ id: "c1", course: "physio" }, NOW, deps);
		assert.equal(stored(deps, "c1").courseId, "physio");
		assert.equal("topic" in stored(deps, "c1"), false, "the old subdeck means nothing in the other course");
		assert.equal(out.course, "Physiology");
		out = editCard({ id: "c4", course: "physio", subdeck: "Kidney" }, NOW, deps);
		assert.deepEqual(pick(stored(deps, "c4")), { courseId: "physio", topic: "Kidney" });
		assert.equal(out.subdeck, "Kidney");
		assert.equal(stored(deps, "c3").courseId, "anatomy", "the siblings stay where they are");
		assert.throws(() => editCard({ id: "c1", course: "nope" }, NOW, deps), refused(404, /Unknown course/));
	});

	it("keeps the history: the card's reviews are still its own after a move", () => {
		const deps = setup();
		deps.store.appendReviews([{ cardId: "c1", at: new Date(NOW.getTime() - 3600_000).toISOString(), grade: 3 }]);
		editCard({ id: "c1", course: "physio" }, NOW, deps);
		const out = readCard("c1", NOW, deps);
		assert.equal(out.state.reps, 1);
		assert.equal(out.course, "Physiology");
	});

	it("does several changes in one request, and one bad part changes nothing", () => {
		const deps = setup();
		editCard({ id: "c5", fields: { Back: "120 ml/min" }, tags: ["Renal"], importance: "detail", course: "anatomy", subdeck: "Lungs" }, NOW, deps);
		const c = stored(deps, "c5");
		assert.deepEqual([c.fields.Back, c.tags, c.tier, c.core, c.courseId, c.topic], ["120 ml/min", ["Renal"], 3, false, "anatomy", "Lungs"]);
		const before = JSON.stringify(deps.store.readCards());
		assert.throws(() => editCard({ id: "c5", fields: { Back: "other" }, importance: "bogus" }, NOW, deps), refused(400));
		assert.throws(() => editCard({ id: "c5", fields: { Back: "other" }, tags: "x" }, NOW, deps), refused(400));
		assert.throws(() => editCard({ id: "c5", fields: { Back: "other" }, course: "nope" }, NOW, deps), refused(404));
		assert.equal(JSON.stringify(deps.store.readCards()), before, "not even the field that was fine");
	});

	it("needs a known card and something to change", () => {
		const deps = setup();
		assert.throws(() => editCard({}, NOW, deps), refused(400, /card id/));
		assert.throws(() => editCard({ id: "zzz", tags: [] }, NOW, deps), refused(404));
		assert.throws(() => editCard({ id: "c1" }, NOW, deps), refused(400, /Nothing to change/));
	});

	it("leaves the schedule alone: a paused card stays paused, buried stays buried", () => {
		const deps = setup();
		editCard({ id: "c4", tags: ["x"] }, NOW, deps);
		assert.equal(stored(deps, "c4").suspended, true);
		editCard({ id: "c5", importance: "core" }, NOW, deps);
		assert.equal(stored(deps, "c5").buriedUntil, "2026-11-13");
	});
});
