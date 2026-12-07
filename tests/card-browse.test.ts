/**
 * The Cards screen's derivations (core/card-browse.ts): the row of a card, the sort of every column, the counters of the left
 * pane and the detail of one card — over the small collection of tests/helpers/card-fixtures.ts.
 */

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { buildFacts, cardDetail, cardFacets, cardRow, listCards, sortRows, sourceLabel } from "../src/core/card-browse.ts";
import { parseCardQuery } from "../src/core/card-query.ts";
import { CARD_SORT_KEYS, type CardSortKey } from "../src/core/contracts/cards.ts";
import { clockAt, groupReviews } from "../src/core/study-queue.ts";
import { CARDS, COURSES, JOB_NAMES, NOW, REVIEWS, card } from "./helpers/card-fixtures.ts";

const facts = buildFacts({ courses: COURSES, cards: CARDS, reviews: REVIEWS, jobNames: JOB_NAMES, now: NOW });
const clock = clockAt(NOW);
const rows = facts.map(cardRow);
const row = (id: string) => rows.find((r) => r.id === id)!;

describe("card rows", () => {
	it("a basic card: both sides as plain text, the Anki source, a lapse", () => {
		const r = row("c1");
		assert.equal(r.question, "What pumps blood?");
		assert.equal(r.answer, "The heart", "markup is gone");
		assert.equal(r.course, "Anatomy");
		assert.equal(r.subdeck, "Heart");
		assert.equal(r.source, "Anki");
		assert.deepEqual(r.tags, ["Anki::Cardio", "Exam::Ch1"]);
		assert.equal(r.status, "review");
		assert.equal(r.lapses, 1);
		assert.equal(r.reps, 4);
		assert.ok(r.due && Date.parse(r.due) < NOW.getTime(), "overdue");
		assert.equal(r.tier, null);
		assert.equal(r.core, false);
	});

	it("a cloze card shows its own gap hidden on the question side and filled on the answer side", () => {
		assert.equal(row("c2").question, "The [...] leaves the left ventricle");
		assert.match(row("c2").answer, /^The aorta leaves the left ventricle/);
		assert.equal(row("c3").question, "The aorta leaves the [...]");
		assert.equal(row("c2").status, "learning");
		assert.equal(row("c2").source, "Cardio Lecture 1.pdf · p. 4");
		assert.equal(row("c2").tier, 1);
		assert.equal(row("c2").core, true);
	});

	it("an MCQ, an occlusion, a lesson card and a manual card read sensibly", () => {
		assert.equal(row("c6").question, "Which hormone raises BP? A. Renin B. Insulin");
		assert.equal(row("c6").answer, "Correct: A. RAAS");
		assert.equal(row("c6").source, "Lesson");
		assert.equal(row("c7").question, "Label the heart");
		assert.match(row("c7").answer, /Left atrium/);
		assert.equal(row("c4").source, "Manual");
	});

	it("a never-answered card is new: no due date, no reps; paused and buried show", () => {
		const r = row("c3");
		assert.deepEqual([r.status, r.due, r.reps, r.lapses], ["new", null, 0, 0]);
		assert.equal(row("c4").paused, true);
		assert.equal(row("c5").buried, true);
		assert.equal(row("c5").subdeck, "", "no subdeck is the empty name");
		assert.equal(row("c4").editedAt !== undefined, true);
	});

	it("long text is capped with an ellipsis", () => {
		const big = buildFacts({ courses: COURSES, cards: [card("x", { fields: { Front: "word ".repeat(100), Back: "b" } })], reviews: [], jobNames: JOB_NAMES, now: NOW });
		const r = cardRow(big[0]!);
		assert.ok(r.question.length <= 160);
		assert.ok(r.question.endsWith("…"));
	});

	it("a card of a deleted course shows the course id, a PDF whose job is gone shows 'PDF'", () => {
		const f = buildFacts({
			courses: COURSES,
			cards: [card("o", { courseId: "gone" }), card("p", { origin: { kind: "pdf", jobId: "zz", page: 2 } })],
			reviews: [],
			jobNames: JOB_NAMES,
			now: NOW,
		});
		assert.equal(cardRow(f[0]!).course, "gone");
		assert.equal(cardRow(f[1]!).source, "PDF · p. 2");
		assert.equal(sourceLabel(card("q", { origin: { kind: "pdf", jobId: "j1" } }), "Name.pdf"), "Name.pdf");
	});
});

describe("card sorting", () => {
	const ids = (key: CardSortKey, dir: "asc" | "desc") => sortRows(rows, key, dir).map((r) => r.id);

	it("every column sorts, and the order is the same twice", () => {
		for (const key of CARD_SORT_KEYS) {
			for (const dir of ["asc", "desc"] as const) {
				const out = ids(key, dir);
				assert.equal(out.length, rows.length, `${key} ${dir}`);
				assert.deepEqual(out, ids(key, dir));
				assert.deepEqual([...out].sort(), rows.map((r) => r.id).sort());
			}
		}
	});

	it("text columns sort by letters with numbers as numbers", () => {
		assert.deepEqual(ids("course", "asc").slice(0, 5).sort(), ["c1", "c2", "c3", "c4", "c7"], "Anatomy first");
		assert.deepEqual([ids("question", "asc")[0], ids("question", "asc").at(-1)], ["c7", "c6"], '"Label the heart" first, "Which hormone…" last');
		const numbered = sortRows([cardRow({ ...facts[0]!, card: card("a", { fields: { Front: "Q10", Back: "" } }) }), cardRow({ ...facts[0]!, card: card("b", { fields: { Front: "Q2", Back: "" } }) })], "question", "asc");
		assert.deepEqual(numbered.map((r) => r.id), ["b", "a"]);
	});

	it("created: newest first or oldest first", () => {
		assert.equal(ids("created", "desc")[0], "c6");
		assert.equal(ids("created", "asc")[0], "c1");
	});

	it("due: soonest first, new cards always last — also when descending", () => {
		const asc = ids("due", "asc");
		assert.deepEqual(asc.slice(0, 2), ["c1", "c2"]);
		const desc = ids("due", "desc");
		assert.deepEqual(desc.slice(0, 2), ["c2", "c1"]);
		for (const out of [asc, desc]) assert.deepEqual(out.slice(2).sort(), ["c3", "c4", "c5", "c6", "c7"]);
	});

	it("tier: 1 to 3, the cards without one last in both directions", () => {
		assert.deepEqual(ids("tier", "asc").slice(0, 4), ["c2", "c3", "c5", "c4"]);
		assert.deepEqual(ids("tier", "desc").slice(0, 4), ["c4", "c5", "c2", "c3"]);
		assert.deepEqual(ids("tier", "desc").slice(4).sort(), ["c1", "c6", "c7"]);
	});

	it("status: new, learning, relearning, review, buried, paused", () => {
		const asc = ids("status", "asc");
		assert.equal(asc.at(-1), "c4", "paused last");
		assert.equal(asc.at(-2), "c5", "buried before it");
		assert.equal(asc.at(-3), "c1", "review before those");
		assert.equal(asc.indexOf("c2") > asc.indexOf("c3"), true, "learning after new");
	});

	it("reps and lapses", () => {
		assert.equal(ids("reps", "desc")[0], "c1");
		assert.equal(ids("lapses", "desc")[0], "c1");
		assert.equal(ids("lapses", "asc")[0] !== "c1", true);
	});
});

describe("listing", () => {
	it("filters, sorts and counts", () => {
		const q = parseCardQuery("deck:Anatomy -is:suspended");
		assert.ok(q.ok);
		const out = listCards(facts, q, "created", "asc", clock);
		assert.equal(out.rows[0]!.id, "c1", "the oldest first");
		assert.deepEqual(out.rows.map((r) => r.id).sort(), ["c1", "c2", "c3", "c7"]);
		assert.equal(out.total, 4);
		assert.equal(out.all, CARDS.length);
		assert.equal(out.capped, false);
	});

	it("an empty search lists everything; no match lists nothing", () => {
		const all = parseCardQuery("");
		const none = parseCardQuery("xyzzy");
		assert.ok(all.ok && none.ok);
		assert.equal(listCards(facts, all, "created", "desc", clock).total, CARDS.length);
		assert.deepEqual(listCards(facts, none, "created", "desc", clock).rows, []);
	});

	it("more than the cap: the rows are cut, the total is not", () => {
		const many = Array.from({ length: 5003 }, (_, i) => card(`m${i}`));
		const f = buildFacts({ courses: COURSES, cards: many, reviews: [], jobNames: JOB_NAMES, now: NOW });
		const q = parseCardQuery("");
		assert.ok(q.ok);
		const out = listCards(f, q, "created", "desc", clock);
		assert.equal(out.rows.length, 5000);
		assert.equal(out.total, 5003);
		assert.equal(out.capped, true);
	});
});

describe("counters of the left pane", () => {
	const facets = cardFacets(facts, COURSES);

	it("courses with their subdecks and the cards in none", () => {
		assert.equal(facets.total, 7);
		const anatomy = facets.courses.find((c) => c.id === "anatomy")!;
		assert.equal(anatomy.total, 5);
		assert.deepEqual(anatomy.subdecks, [
			{ name: "Heart", count: 4 },
			{ name: "Lungs", count: 1 },
		]);
		assert.equal(anatomy.unfiled, 0);
		const physio = facets.courses.find((c) => c.id === "physio")!;
		assert.equal(physio.unfiled, 1);
		assert.deepEqual(physio.subdecks, [{ name: "Kidney", count: 1 }]);
		assert.deepEqual(
			facets.courses.map((c) => c.color),
			["orange", "aqua"],
			"the palette colour of the place in the list",
		);
	});

	it("a subdeck made ahead of its first card is listed with 0, once, also from the old topic list", () => {
		const made = [{ ...COURSES[0]!, subdecks: ["Muscles and Joints", "Heart"], topics: ["Valves"] }, COURSES[1]!];
		const anatomy = cardFacets(facts, made).courses.find((c) => c.id === "anatomy")!;
		assert.deepEqual(anatomy.subdecks, [
			{ name: "Heart", count: 4 },
			{ name: "Lungs", count: 1 },
			{ name: "Muscles and Joints", count: 0 },
			{ name: "Valves", count: 0 },
		]);
		assert.equal(anatomy.total, 5, "an empty subdeck adds no card");
	});

	it("status counters use the search's own meaning", () => {
		assert.deepEqual(facets.status, { new: 5, learn: 1, review: 1, due: 2, suspended: 1, buried: 1 });
	});

	it("tags count with every parent, a card once", () => {
		const count = (name: string) => facets.tags.find((t) => t.name === name)?.count;
		assert.equal(count("Exam"), 2);
		assert.equal(count("Exam::Ch1"), 2);
		assert.equal(count("Anki"), 1);
		assert.equal(count("Anki::Cardio"), 1);
		assert.equal(count("Create"), 2);
		assert.equal(count("Create::Lecture_1"), 2);
		assert.equal(count("Create::Lecture_1::S004"), 2);
	});

	it("origin, PDFs, importance and kind", () => {
		assert.deepEqual(facets.origin, { pdf: 3, anki: 1, graph: 1, manual: 2 });
		assert.deepEqual(facets.pdfs, [{ name: "Cardio Lecture 1.pdf", count: 3 }]);
		assert.deepEqual(facets.tier, { core: 2, 1: 2, 2: 1, 3: 1, none: 3 });
		assert.deepEqual(facets.kind, { basic: 3, cloze: 2, occlusion: 1, mcq: 1 });
	});

	it("a card of a course that is gone still has its place", () => {
		const f = buildFacts({ courses: COURSES, cards: [card("o", { courseId: "gone", topic: "T" })], reviews: [], jobNames: JOB_NAMES, now: NOW });
		const out = cardFacets(f, COURSES);
		const ghost = out.courses.find((c) => c.id === "gone")!;
		assert.deepEqual([ghost.name, ghost.total], ["gone", 1]);
	});
});

describe("card detail", () => {
	const resolve = (name: string) => (name === "q.png" ? "data:image/png;base64,QQ==" : name === "a.png" ? "data:image/png;base64,QQ==" : null);
	const byId = (id: string) => facts.find((f) => f.card.id === id)!;
	const detail = (id: string) => cardDetail(byId(id), CARDS, groupReviews(REVIEWS, []).get(id) ?? [], resolve);

	it("raw fields for the editor, both faces for the preview, the schedule", () => {
		const d = detail("c1");
		assert.deepEqual(d.fields, { Front: "What pumps blood?", Back: "The <b>heart</b>", Extra: "", Source: "" });
		assert.match(d.front, /What pumps blood\?/);
		assert.match(d.back, /The <b>heart<\/b>/);
		assert.equal(d.state.status, "review");
		assert.equal(d.state.lapses, 1);
		assert.deepEqual(d.state.history, [3, 3, 1, 3]);
		assert.ok(d.state.stability > 0 && d.state.difficulty > 0 && d.state.interval >= 1);
		assert.ok(d.state.lastReview);
		assert.equal(d.siblings, 0);
	});

	it("an occlusion shows its picture on both faces, media inlined; a draft's other cards are siblings", () => {
		const d = detail("c7");
		assert.match(d.front, /data:image\/png;base64/);
		assert.match(d.back, /data:image\/png;base64/);
		assert.equal(detail("c2").siblings, 1);
		assert.equal(detail("c2").split, false);
	});

	it("a card made from a PDF page names its job and page; a card from elsewhere names none", () => {
		assert.deepEqual(detail("c2").page, { jobId: "j1", page: 4 });
		assert.equal("page" in detail("c1"), false, "an Anki card");
		assert.equal("page" in detail("c4"), false, "a card made by hand");
	});

	it("a card never answered has an empty schedule", () => {
		const d = detail("c3");
		assert.deepEqual([d.state.status, d.state.due, d.state.reps, d.state.history], ["new", null, 0, []]);
		assert.equal(d.tier, 1);
		assert.equal(d.core, true);
	});
});
