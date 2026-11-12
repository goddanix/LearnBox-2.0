/**
 * Duplicate and near-duplicate cards of a course (core/study-dedupe.ts) and the server function that shapes them for the screen
 * (src/server/cards.ts findDuplicates) — on a throw-away store, never data/study.
 */
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { after, describe, it } from "node:test";
import type { StudyCard } from "../src/core/contracts/study.ts";
import { DUPLICATE_DEFAULT_THRESHOLD, DUPLICATE_MIN_THRESHOLD, findStudyDuplicates, noteKeyOf } from "../src/core/study-dedupe.ts";
import { StudyInputError } from "../src/core/study-engine.ts";
import { DUPLICATE_GROUPS_MAX, findDuplicates, type BrowseDeps } from "../src/server/cards.ts";
import { createStudyStore } from "../src/store/study.ts";
import { COURSES, JOB_NAMES, NOW, card, review } from "./helpers/card-fixtures.ts";

const basic = (id: string, front: string, back: string, over: Partial<StudyCard> = {}) => card(id, { fields: { Front: front, Back: back }, ...over });
const cloze = (id: string, text: string, variant: number, over: Partial<StudyCard> = {}) => card(id, { kind: "cloze", fields: { Text: text, Extra: "" }, variant, ...over });
const ids = (groups: ReturnType<typeof findStudyDuplicates>) => groups.map((g) => [...g.ids].sort());
const none = new Map<string, number>();

describe("finding duplicates", () => {
	it("finds the same text in another spelling: case, punctuation, a full stop", () => {
		const groups = findStudyDuplicates([basic("a", "What pumps blood through the body?", "The heart"), basic("b", "what pumps blood through the body", "The heart."), basic("c", "Name the largest artery", "The aorta")], none);
		assert.deepEqual(ids(groups), [["a", "b"]]);
		assert.deepEqual([groups[0]!.score, groups[0]!.reason], [1, "identical"]);
	});

	it("a paused card is not the keeper when an active one is there, whatever their age (reviews still count first)", () => {
		const old = basic("old", "What pumps blood?", "Heart", { createdAt: "2026-01-01T00:00:00.000Z", suspended: true });
		const young = basic("young", "What pumps blood?", "Heart", { createdAt: "2026-03-01T00:00:00.000Z" });
		assert.equal(findStudyDuplicates([old, young], none)[0]!.keep, "young");
		assert.equal(findStudyDuplicates([old, young], new Map([["old", 3]]))[0]!.keep, "old", "a history outweighs it");
	});

	it("keeps the card with the most reviews, then the older, then the lower id", () => {
		const a = basic("a", "What pumps blood?", "Heart", { createdAt: "2026-01-02T00:00:00.000Z" });
		const b = basic("b", "What pumps blood?", "Heart", { createdAt: "2026-01-01T00:00:00.000Z" });
		const c = basic("c", "What pumps blood?", "Heart", { createdAt: "2026-01-01T00:00:00.000Z" });
		assert.equal(findStudyDuplicates([a, b], new Map([["a", 5]]))[0]!.keep, "a", "a has the history");
		assert.equal(findStudyDuplicates([a, b], none)[0]!.keep, "b", "no history: the older");
		assert.equal(findStudyDuplicates([a, c, b], none)[0]!.keep, "b", "same age: the lower id");
		assert.deepEqual(findStudyDuplicates([a, b, c], new Map([["a", 2]]))[0]!.ids, ["a", "b", "c"], "the keeper first, the rest in the same order");
	});

	it("finds similar cards by their words, and the threshold decides", () => {
		const a = basic("a", "What pumps the blood through the whole body?", "The heart pumps it");
		const b = basic("b", "Which organ pumps blood through the body?", "The heart does");
		assert.deepEqual(findStudyDuplicates([a, b], none, 0.5).length, 1);
		const loose = findStudyDuplicates([a, b], none, 0.5)[0]!;
		assert.equal(loose.reason, "similar");
		assert.ok(loose.score >= 0.5 && loose.score < 1);
		assert.equal(findStudyDuplicates([a, b], none, 0.95).length, 0, "a strict threshold lets them be");
		assert.equal(findStudyDuplicates([a, b], none).length, findStudyDuplicates([a, b], none, DUPLICATE_DEFAULT_THRESHOLD).length, "the default is the draft dedupe's 0.8");
	});

	it("a threshold below the minimum is read as the minimum (two cards that merely share a topic are not duplicates)", () => {
		const a = basic("a", "The aorta leaves the left ventricle", "Yes");
		const b = basic("b", "The pulmonary trunk leaves the right ventricle", "Yes");
		assert.equal(findStudyDuplicates([a, b], none, 0).length, findStudyDuplicates([a, b], none, DUPLICATE_MIN_THRESHOLD).length);
	});

	it("never groups the cards of one note or one PDF draft, however alike they are", () => {
		const anki = [basic("a1", "Heart", "Organ", { origin: { kind: "anki-import", noteId: 7 } }), basic("a2", "Heart", "Organ", { origin: { kind: "anki-import", noteId: 7 }, variant: 1 })];
		assert.deepEqual(findStudyDuplicates(anki, none), []);
		const pdf = [basic("p1", "Heart", "Organ", { origin: { kind: "pdf", jobId: "j", draftId: "d" } }), basic("p2", "Heart", "Organ", { origin: { kind: "pdf", jobId: "j", draftId: "d" } })];
		assert.deepEqual(findStudyDuplicates(pdf, none), []);
		assert.equal(noteKeyOf(anki[0]!), noteKeyOf(anki[1]!));
		const other = basic("p3", "Heart", "Organ", { origin: { kind: "pdf", jobId: "j", draftId: "d2" } });
		assert.deepEqual(ids(findStudyDuplicates([pdf[0]!, other], none)), [["p1", "p3"]], "another draft of the same job is another card");
	});

	it("cloze: the same sentence with ANOTHER gap is not a duplicate; with the same gap it is", () => {
		const text = "The {{c1::aorta}} leaves the {{c2::left ventricle}}";
		const a = cloze("a", text, 0, { origin: { kind: "anki-import", noteId: 1 } });
		const b = cloze("b", text, 1, { origin: { kind: "anki-import", noteId: 2 } });
		assert.deepEqual(findStudyDuplicates([a, b], none), [], "the first asks the aorta, the second the ventricle");
		const c = cloze("c", text, 0, { origin: { kind: "anki-import", noteId: 3 } });
		assert.deepEqual(ids(findStudyDuplicates([a, b, c], none)), [["a", "c"]]);
		const d = cloze("d", "The {{c1::aorta}} leaves the {{c2::left ventricle}}!", 0, { origin: { kind: "anki-import", noteId: 4 } });
		assert.deepEqual(ids(findStudyDuplicates([a, d], none)), [["a", "d"]], "spelling does not matter");
	});

	it("occlusion: the same label in two pictures stays; the same picture with the same label is a duplicate", () => {
		const occ = (id: string, image: string, answer: string) => card(id, { kind: "occlusion", fields: { Header: "Label the heart", QuestionImage: `<img src="${image}">`, AnswerImage: "", Answer: answer, Extra: "", Source: "" } });
		assert.deepEqual(findStudyDuplicates([occ("a", "one.png", "Left atrium"), occ("b", "two.png", "Left atrium")], none), []);
		assert.deepEqual(ids(findStudyDuplicates([occ("a", "one.png", "Left atrium"), occ("b", "one.png", "Left atrium")], none)), [["a", "b"]]);
		assert.deepEqual(findStudyDuplicates([occ("a", "one.png", "Left atrium"), occ("b", "one.png", "Right ventricle")], none), []);
		const noPicture = card("c", { kind: "occlusion", fields: { Header: "Label the heart", QuestionImage: "", Answer: "Left atrium" } });
		assert.deepEqual(findStudyDuplicates([noPicture, { ...noPicture, id: "d" }], none), [], "without a picture there is nothing to compare");
	});

	it("never compares cards of different kinds or different courses", () => {
		const text = "Left atrium receives blood from the pulmonary veins";
		assert.deepEqual(findStudyDuplicates([basic("a", text, "Yes"), cloze("b", `${text} {{c1::Yes}}`, 0)], none), []);
		assert.deepEqual(findStudyDuplicates([basic("a", text, "Yes"), basic("b", text, "Yes", { courseId: "physio" })], none), []);
	});

	it("a chain of similar cards is one group, scored by its weakest link", () => {
		const a = basic("a", "alpha beta gamma delta epsilon zeta eta theta", "x");
		const b = basic("b", "alpha beta gamma delta epsilon zeta eta iota", "x");
		const c = basic("c", "alpha beta gamma delta epsilon zeta kappa iota", "x");
		const groups = findStudyDuplicates([a, b, c], none, 0.7);
		assert.equal(groups.length, 1);
		assert.deepEqual([...groups[0]!.ids].sort(), ["a", "b", "c"]);
		assert.ok(groups[0]!.score < 1);
		assert.equal(groups[0]!.reason, "similar");
	});

	it("other pictures, other cards: the same words over another figure (or with none) are not duplicates", () => {
		const pic = (id: string, file: string | null) => basic(id, `${file ? `<img src="${file}"><br>` : ""}Which muscles form the rotator cuff`, "Supraspinatus infraspinatus subscapularis teres minor");
		assert.deepEqual(findStudyDuplicates([pic("a", "p132.jpg"), pic("b", "p133.jpg")], none), [], "another figure");
		assert.deepEqual(findStudyDuplicates([pic("a", "p132.jpg"), pic("b", null)], none), [], "one has a figure, the other none");
		assert.deepEqual(ids(findStudyDuplicates([pic("a", "p132.jpg"), pic("b", "media/p132.jpg")], none)), [["a", "b"]], "the same file, wherever it is kept");
		assert.deepEqual(ids(findStudyDuplicates([pic("a", null), pic("b", null)], none)), [["a", "b"]], "no figures at all");
	});

	it("cloze cards with the same legend over two different pictures are not duplicates", () => {
		const legend = (id: string, file: string, noteId: number) => cloze(id, `<img src="${file}"><br>{{c1::Musculus adductor pollicis}}<br>{{c2::Musculus abductor pollicis brevis}}<br>Thenar muscles of the hand`, 0, { origin: { kind: "anki-import", noteId } });
		assert.deepEqual(findStudyDuplicates([legend("a", "p132.jpg", 1), legend("b", "p133.jpg", 2)], none), []);
		assert.deepEqual(ids(findStudyDuplicates([legend("a", "p132.jpg", 1), legend("b", "p132.jpg", 2)], none)), [["a", "b"]]);
	});

	it("cards with nothing but pictures are never duplicates (there are no words to compare)", () => {
		const pic = (id: string, q: string, a: string) => basic(id, `<img src="${q}">`, `<img src="${a}">`);
		assert.deepEqual(findStudyDuplicates([pic("a", "x.png", "y.png"), pic("b", "x.png", "y.png")], none), []);
	});

	it("other numbers, other facts: stance phase 60% and swing phase 40% are not duplicates, however alike the words", () => {
		const gait = (id: string, phase: string, pct: string) => basic(id, `Gait cycle – When does the ${phase} phase begin and end, and what percentage of the cycle does it take`, `${pct} of the gait cycle`);
		assert.deepEqual(findStudyDuplicates([gait("a", "stance", "60%"), gait("b", "swing", "40%")], none, 0.5), []);
		assert.deepEqual(ids(findStudyDuplicates([gait("a", "stance", "60%"), gait("b", "stance", "60 %")], none)), [["a", "b"]], "the same numbers, another spelling");
		assert.deepEqual(findStudyDuplicates([gait("a", "stance", "60%"), gait("b", "stance", "about 60% (1–4)")], none), [], "a number only one of them has");
		const plain = (id: string, b: string) => basic(id, "Name the nerve that moves the diaphragm", b);
		assert.deepEqual(ids(findStudyDuplicates([plain("a", "Phrenic nerve"), plain("b", "The phrenic nerve")], none)), [["a", "b"]], "no numbers at all");
	});

	it("the most certain groups come first", () => {
		const groups = findStudyDuplicates(
			[basic("a", "alpha beta gamma delta epsilon zeta eta theta", "x"), basic("b", "alpha beta gamma delta epsilon zeta eta iota", "x"), basic("c", "Same words here", "Same"), basic("d", "same words here", "same")],
			none,
			0.7,
		);
		assert.deepEqual([groups[0]!.score, groups[1]!.reason], [1, "similar"]);
	});

	it("handles a real-sized course quickly: 2000 cards, 25 duplicate pairs", () => {
		const words = (n: number) => Array.from({ length: 6 }, (_v, k) => `w${(n * 7 + k * 131) % 5000}x${k}`).join(" ");
		const cards: StudyCard[] = Array.from({ length: 2000 }, (_v, i) => basic(`n${i}`, words(i), `answer ${i}`));
		for (let i = 0; i < 25; i++) cards.push(basic(`dup${i}`, words(i * 3), `answer ${i * 3}`));
		const started = Date.now();
		const groups = findStudyDuplicates(cards, none);
		assert.equal(groups.length, 25);
		assert.ok(groups.every((g) => g.ids.length === 2));
		assert.ok(Date.now() - started < 3000, `took ${Date.now() - started} ms`);
	});
});

// ─── the server ──────────────────────────────────────────────────────────────

const root = fs.mkdtempSync(path.join(os.tmpdir(), "study-dedupe-"));
after(() => fs.rmSync(root, { recursive: true, force: true }));

function setup(cards: readonly StudyCard[]): BrowseDeps {
	const dir = fs.mkdtempSync(path.join(root, "case-"));
	const store = createStudyStore({ courses: path.join(dir, "courses.jsonl"), cards: path.join(dir, "cards.jsonl"), reviews: path.join(dir, "reviews.jsonl") });
	const mediaDir = path.join(dir, "media");
	fs.mkdirSync(mediaDir);
	for (const c of COURSES) store.upsertCourse(c);
	store.upsertCards(cards);
	store.appendReviews([review("d2", 60, 3), review("d2", 30, 3)]);
	return { store, mediaDir, jobNames: () => JOB_NAMES };
}
const refused = (status: 400 | 404, text?: RegExp) => (e: unknown) => e instanceof StudyInputError && e.status === status && (text === undefined || text.test(e.message));

describe("findDuplicates", () => {
	const cards = [
		basic("d1", "What pumps blood?", "The heart", { topic: "Heart", createdAt: "2026-01-01T00:00:00.000Z" }),
		basic("d2", "what pumps blood", "The heart.", { topic: "Heart", createdAt: "2026-02-01T00:00:00.000Z" }),
		basic("d3", "What is the GFR?", "120 ml/min"),
		basic("e1", "What pumps blood?", "The heart", { courseId: "physio" }),
	];

	it("groups the course's duplicates as rows, the keeper first, and leaves the other courses out", () => {
		const out = findDuplicates({ course: "anatomy" }, NOW, setup(cards));
		assert.deepEqual([out.courseId, out.course, out.threshold, out.scanned, out.total], ["anatomy", "Anatomy", DUPLICATE_DEFAULT_THRESHOLD, 3, 1]);
		const g = out.groups[0]!;
		assert.deepEqual(g.cards.map((c) => c.id), ["d2", "d1"], "d2 has the reviews, so it is the keeper and comes first");
		assert.equal(g.keep, "d2");
		assert.deepEqual([g.score, g.reason], [1, "identical"]);
		assert.deepEqual([g.cards[0]!.question, g.cards[0]!.subdeck, g.cards[0]!.reps], ["what pumps blood", "Heart", 2]);
	});

	it("takes the threshold from the request and refuses a bad one", () => {
		const deps = setup(cards);
		assert.equal(findDuplicates({ course: "anatomy", threshold: "0.9" }, NOW, deps).threshold, 0.9);
		assert.equal(findDuplicates({ course: "anatomy", threshold: "" }, NOW, deps).threshold, DUPLICATE_DEFAULT_THRESHOLD);
		for (const bad of ["abc", "0.2", "1.5", "-1"]) assert.throws(() => findDuplicates({ course: "anatomy", threshold: bad }, NOW, deps), refused(400, /threshold/), bad);
	});

	it("needs a known course", () => {
		const deps = setup(cards);
		assert.throws(() => findDuplicates({}, NOW, deps), refused(404, /Unknown course/));
		assert.throws(() => findDuplicates({ course: "nope" }, NOW, deps), refused(404));
		assert.throws(() => findDuplicates({ course: 4 }, NOW, deps), refused(404));
	});

	it("changes nothing", () => {
		const deps = setup(cards);
		const before = JSON.stringify(deps.store.readCards());
		findDuplicates({ course: "anatomy" }, NOW, deps);
		assert.equal(JSON.stringify(deps.store.readCards()), before);
	});

	it("an empty course has no groups; a huge answer is cut at a screenful but says how many there are", () => {
		assert.deepEqual(findDuplicates({ course: "physio" }, NOW, setup([])).groups, []);
		const many = Array.from({ length: DUPLICATE_GROUPS_MAX + 20 }, (_v, i) => [basic(`m${i}a`, `uniqueword${i}q alpha${i}`, "x"), basic(`m${i}b`, `uniqueword${i}q alpha${i}`, "x")]).flat();
		const out = findDuplicates({ course: "anatomy" }, NOW, setup(many));
		assert.equal(out.total, DUPLICATE_GROUPS_MAX + 20);
		assert.equal(out.groups.length, DUPLICATE_GROUPS_MAX);
	});
});
