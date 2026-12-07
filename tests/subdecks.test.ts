/** Subdecks on the Mac (2026-11): switching one off leaves its cards out of the queue, the plan, the weak spots and the
 * summary, keeps cards and history, and never reaches the phone; the list and the name rules behind the screens. */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { StudyCard, StudyCourse, StudyReview } from "../src/core/contracts/study.ts";
import { buildPhoneDeck, forPhone } from "../src/core/phone-deck.ts";
import { createMemoryStudyStore } from "../src/core/memory-study-store.ts";
import { buildQueue, clockAt, courseOverviews, groupReviews } from "../src/core/study-queue.ts";
import { weakSpots } from "../src/core/study-link.ts";
import { cleanSubdeckName, courseSubdecks, declaredSubdecks, findSubdeck, isDeactivated, subdeckNames } from "../src/core/subdecks.ts";

const NOW = new Date(2026, 10, 9, 10, 0, 0); // 2026-11-09 10:00 local
const clock = clockAt(NOW);

const course = (over: Partial<StudyCourse> = {}): StudyCourse => ({
	id: "anatomy",
	name: "Anatomy",
	bufferDays: 3,
	createdAt: "2026-11-06T00:00:00.000Z",
	...over,
});

let n = 0;
const card = (topic: string | undefined, over: Partial<StudyCard> = {}): StudyCard => ({
	id: `c${++n}`,
	courseId: "anatomy",
	...(topic === undefined ? {} : { topic }),
	kind: "basic",
	fields: { Front: "f", Back: "b" },
	tags: [],
	core: false,
	origin: { kind: "manual" },
	createdAt: "2026-11-06T00:00:00.000Z",
	...over,
});

const review = (cardId: string, grade: 1 | 2 | 3 | 4, at = new Date(NOW.getTime() - 3 * 86_400_000)): StudyReview => ({ cardId, at: at.toISOString(), grade });

const bones = [card("Bones"), card("Bones"), card("Bones")];
const upper = [card("1 Upper limb"), card("1 Upper limb")];
const loose = [card(undefined)];
const all = [...bones, ...upper, ...loose];

describe("isDeactivated", () => {
	it("is true only for a card whose subdeck is listed", () => {
		const c = course({ inactiveTopics: ["1 Upper limb"] });
		assert.equal(isDeactivated(c, upper[0]!), true);
		assert.equal(isDeactivated(c, bones[0]!), false);
	});
	it("never switches off a card without a subdeck, whatever the list holds", () => {
		assert.equal(isDeactivated(course({ inactiveTopics: [""] }), loose[0]!), false);
	});
	it("treats a course without the field as everything on", () => {
		assert.equal(isDeactivated(course(), upper[0]!), false);
		assert.equal(isDeactivated(course({ inactiveTopics: [] }), upper[0]!), false);
	});
});

describe("the queue with a subdeck switched off", () => {
	it("leaves its cards out of total, unseen and the new cards of the day", () => {
		const on = buildQueue(course(), all, new Map(), clock);
		const off = buildQueue(course({ inactiveTopics: ["1 Upper limb"] }), all, new Map(), clock);
		assert.equal(on.total, 6);
		assert.equal(off.total, 4);
		assert.equal(off.unseen, 4);
		const ids = new Set(off.new.map((i) => i.card.id));
		for (const u of upper) assert.equal(ids.has(u.id), false, "no card of the switched-off subdeck is offered");
	});

	it("makes the new-cards plan count only what is on", () => {
		const big = [...Array.from({ length: 6 }, () => card("Bones", { exams: ["e1"] })), ...Array.from({ length: 6 }, () => card("1 Upper limb", { exams: ["e1"] }))];
		const exam = { exams: [{ id: "e1", name: "Anatomy exam", date: "2026-11-12", bufferDays: 0, createdAt: "2026-10-01T00:00:00.000Z" }] }; // 3 days left, all of them for new cards
		const full = buildQueue(course(exam), big, new Map(), clock);
		const part = buildQueue(course({ ...exam, inactiveTopics: ["1 Upper limb"] }), big, new Map(), clock);
		assert.equal(full.newQuota, Math.ceil(12 / 3));
		assert.equal(part.newQuota, Math.ceil(6 / 3));
		assert.ok(part.newQuota < full.newQuota);
	});

	it("drops a due review of a switched-off subdeck, and brings it back when the subdeck is on again", () => {
		const due = upper[0]!;
		const reviews = groupReviews([review(due.id, 3)], []);
		const c = course();
		const before = buildQueue(c, all, reviews, clock);
		const countedBefore = before.counts.review + before.counts.learning;
		const off = buildQueue({ ...c, inactiveTopics: ["1 Upper limb"] }, all, reviews, clock);
		assert.equal(off.counts.review + off.counts.learning, countedBefore - 1);
		const back = buildQueue({ ...c, inactiveTopics: [] }, all, reviews, clock);
		assert.equal(back.counts.review + back.counts.learning, countedBefore);
	});

	it("switching off the other subdecks leaves exactly one to learn", () => {
		const c = course({ inactiveTopics: ["Bones"] });
		const q = buildQueue(c, all, new Map(), clock);
		assert.equal(q.total, 3, "the two Upper limb cards and the one without a subdeck");
	});
});

describe("weak spots", () => {
	it("skip the cards of a switched-off subdeck", () => {
		const weak = upper[0]!;
		// learned, then forgotten twice after long gaps (the same shape tests/study-link.test.ts uses)
		const lines: StudyReview[] = [];
		let t = Date.UTC(2026, 8, 1);
		const push = (grade: 1 | 3, gap: number) => {
			t += gap;
			lines.push({ cardId: weak.id, at: new Date(t).toISOString(), grade });
		};
		push(3, 0);
		push(3, 11 * 60_000);
		for (let i = 0; i < 2; i++) {
			push(1, 40 * 86_400_000);
			push(3, 11 * 60_000);
			push(3, 11 * 60_000);
		}
		const reviews = groupReviews(lines, []);
		const on = weakSpots(course(), all, reviews, clock.today);
		const off = weakSpots(course({ inactiveTopics: ["1 Upper limb"] }), all, reviews, clock.today);
		assert.ok(on.some((w) => w.id === weak.id), "sanity: the card is a weak spot while its subdeck is on");
		assert.equal(off.some((w) => w.id === weak.id), false);
	});
});

describe("courseSubdecks", () => {
	it("lists the subdecks in the order of their first card, with counts, and flags the switched-off ones", () => {
		const reviews = groupReviews([review(bones[0]!.id, 3)], []);
		const list = courseSubdecks(course({ inactiveTopics: ["1 Upper limb"] }), all, reviews);
		assert.deepEqual(list, [
			{ name: "Bones", total: 3, unseen: 2, active: true },
			{ name: "1 Upper limb", total: 2, unseen: 2, active: false },
		]);
	});

	it("appends subdecks created ahead of a card, with zero cards", () => {
		const list = courseSubdecks(course({ subdecks: ["Hip and thigh", "Bones"] }), all, new Map());
		assert.deepEqual(list.map((s) => s.name), ["Bones", "1 Upper limb", "Hip and thigh"]);
		assert.deepEqual(list[2], { name: "Hip and thigh", total: 0, unseen: 0, active: true });
	});

	it("ignores suspended cards, cards of other courses and cards without a subdeck", () => {
		const list = courseSubdecks(course(), [card("Bones", { suspended: true }), card("Other", { courseId: "biology" }), card(undefined)], new Map());
		assert.deepEqual(list, []);
	});

	it("is part of the course overview, switched off or not", () => {
		const [o] = courseOverviews([course({ inactiveTopics: ["Bones"] })], all, [], clock);
		assert.deepEqual(o!.subdecks.map((s) => [s.name, s.active]), [["Bones", false], ["1 Upper limb", true]]);
		assert.equal(o!.total, 3);
	});
});

describe("the one list of subdecks", () => {
	it("folds the legacy topics into the declared subdecks, without twins", () => {
		assert.deepEqual(declaredSubdecks({ subdecks: ["A", "B"], topics: ["B", "C"] }), ["A", "B", "C"]);
		assert.deepEqual(declaredSubdecks({}), []);
	});
	it("lists the names of everything the course has: its cards' subdecks, then the declared ones", () => {
		const c = course({ subdecks: ["Later"], topics: ["Old topic"] });
		assert.deepEqual(subdeckNames(c, [card("Bones"), card("Bones"), card("Joints"), card("Away", { courseId: "other" })]), ["Bones", "Joints", "Later", "Old topic"]);
	});
});

describe("subdeck names", () => {
	it("are trimmed and have inner whitespace collapsed", () => {
		assert.equal(cleanSubdeckName("  Hip   and\tthigh "), "Hip and thigh");
	});
	it("refuse empty, over-long, control-character and non-string names", () => {
		assert.equal(cleanSubdeckName("   "), null);
		assert.equal(cleanSubdeckName("x".repeat(81)), null);
		assert.equal(cleanSubdeckName("a\u0007b"), null);
		assert.equal(cleanSubdeckName(42), null);
		assert.equal(cleanSubdeckName("x".repeat(80)), "x".repeat(80));
	});
	it("match an existing subdeck in any letter case", () => {
		const list = [{ name: "Hip and thigh" }];
		assert.equal(findSubdeck(list, "hip AND thigh"), "Hip and thigh");
		assert.equal(findSubdeck(list, "Knee"), undefined);
	});
});

describe("the phone", () => {
	it("never gets the Mac's course colour either: forPhone drops it too", () => {
		const sent = forPhone(course({ color: "violet", exams: [{ id: "e1", name: "Anatomy exam", date: "2026-11-12", bufferDays: 0, createdAt: "2026-10-01T00:00:00.000Z" }] }));
		assert.equal("color" in sent, false);
		assert.deepEqual(sent, { id: "anatomy", name: "Anatomy", bufferDays: 3, createdAt: "2026-11-06T00:00:00.000Z", exams: [{ id: "e1", name: "Anatomy exam", date: "2026-11-12", bufferDays: 0, createdAt: "2026-10-01T00:00:00.000Z" }] });
	});

	it("never gets the Mac's switches: forPhone drops both fields and keeps the rest", () => {
		const c = course({ inactiveTopics: ["Bones"], subdecks: ["New"], exams: [{ id: "e1", name: "Anatomy exam", date: "2026-11-12", bufferDays: 0, createdAt: "2026-10-01T00:00:00.000Z" }], topics: ["T"] });
		const sent = forPhone(c);
		assert.equal("inactiveTopics" in sent, false);
		assert.equal("subdecks" in sent, false);
		assert.deepEqual(sent, { id: "anatomy", name: "Anatomy", bufferDays: 3, createdAt: "2026-11-06T00:00:00.000Z", exams: [{ id: "e1", name: "Anatomy exam", date: "2026-11-12", bufferDays: 0, createdAt: "2026-10-01T00:00:00.000Z" }], topics: ["T"] });
	});

	it("a deck built for the phone carries every card of a switched-off subdeck and no switch", () => {
		const store = createMemoryStudyStore();
		store.upsertCourse(course({ inactiveTopics: ["1 Upper limb"], subdecks: ["Later"] }));
		store.upsertCards(all);
		const deck = buildPhoneDeck(store, () => null, 0, NOW);
		assert.equal(deck.cards.length, all.length, "the phone keeps its own choice, so all cards are sent");
		assert.equal("inactiveTopics" in deck.courses[0]!, false);
		assert.equal("subdecks" in deck.courses[0]!, false);
	});
});
