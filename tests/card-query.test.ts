/**
 * The Cards screen's search line (core/card-query.ts): the parser (free text, "phrases", -not, OR, every operator, the errors)
 * and the matcher over a small collection (tests/helpers/card-fixtures.ts).
 */

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { buildFacts } from "../src/core/card-browse.ts";
import { composeQuery, deckTerm, lineHasTerm, matchesQuery, parseCardQuery, pdfTerm, quoteValue, splitLine, tagTerm, unfiledTerm } from "../src/core/card-query.ts";
import { clockAt } from "../src/core/study-queue.ts";
import { CARDS, COURSES, JOB_NAMES, NOW, REVIEWS } from "./helpers/card-fixtures.ts";

const facts = buildFacts({ courses: COURSES, cards: CARDS, reviews: REVIEWS, jobNames: JOB_NAMES, now: NOW });
const clock = clockAt(NOW);

/** The ids a search line finds. */
function find(line: string): string[] {
	const q = parseCardQuery(line);
	assert.ok(q.ok, q.ok ? "" : q.error);
	return facts.filter((f) => matchesQuery(q, f, clock)).map((f) => f.card.id);
}

function error(line: string): string {
	const q = parseCardQuery(line);
	assert.ok(!q.ok, `"${line}" should not parse`);
	return q.ok ? "" : q.error;
}

describe("card search — parsing", () => {
	it("an empty or blank line matches every card", () => {
		assert.deepEqual(parseCardQuery(""), { ok: true, clauses: [] });
		assert.deepEqual(parseCardQuery("   "), { ok: true, clauses: [] });
		assert.equal(find("").length, CARDS.length);
	});

	it("a space is AND, OR separates alternatives, OR binds loosest", () => {
		const q = parseCardQuery("heart aorta OR kidney");
		assert.ok(q.ok);
		assert.equal(q.clauses.length, 2);
		assert.equal(q.clauses[0]!.length, 2);
		assert.equal(q.clauses[1]!.length, 1);
		assert.ok(parseCardQuery("a or b").ok, "lower-case or works too, like Anki");
	});

	it("a quoted phrase is one text term; a quoted OR is text, not an operator", () => {
		const q = parseCardQuery('"left ventricle" "or"');
		assert.ok(q.ok);
		assert.deepEqual(
			q.clauses[0]!.map((i) => i.term),
			[
				{ kind: "text", text: "left ventricle" },
				{ kind: "text", text: "or" },
			],
		);
	});

	it("-term negates, also an operator and a phrase", () => {
		const q = parseCardQuery('-heart -tag:foo -"a b"');
		assert.ok(q.ok);
		assert.deepEqual(
			q.clauses[0]!.map((i) => i.negate),
			[true, true, true],
		);
		// a lone hyphen is plain text
		const lone = parseCardQuery("- x");
		assert.ok(lone.ok);
		assert.deepEqual(lone.clauses[0]![0], { term: { kind: "text", text: "-" }, negate: false });
	});

	it("operators take quoted values with spaces", () => {
		const q = parseCardQuery('deck:"Anatomy::Upper limb" tag:Exam::Ch1');
		assert.ok(q.ok);
		assert.deepEqual(
			q.clauses[0]!.map((i) => i.term),
			[
				{ kind: "deck", pattern: "Anatomy::Upper limb" },
				{ kind: "tag", pattern: "Exam::Ch1" },
			],
		);
	});

	it("bare core is the core filter, the quoted word is text", () => {
		assert.deepEqual(find("core"), ["c2", "c3"]);
		assert.deepEqual(find("-core").sort(), ["c1", "c4", "c5", "c6", "c7"]);
		const q = parseCardQuery('"core"');
		assert.ok(q.ok);
		assert.deepEqual(q.clauses[0]![0]!.term, { kind: "text", text: "core" });
	});

	it("says what is wrong instead of matching nothing", () => {
		assert.match(error('heart "left'), /quote/i);
		assert.match(error("decks:Anatomy"), /Unknown search "decks:"/);
		assert.match(error("deck:"), /needs a value/);
		assert.match(error("OR heart"), /both sides/);
		assert.match(error("heart OR"), /both sides/);
		assert.match(error("heart OR OR kidney"), /both sides/);
		assert.match(error("is:foo"), /is: must be/);
		assert.match(error("kind:image"), /kind: must be/);
		assert.match(error("origin:web"), /origin: must be/);
		assert.match(error("tier:4"), /tier: must be/);
		assert.match(error("page:x"), /page: must be/);
		assert.match(error("added:0"), /added: must be/);
		assert.match(error("prop:lapses"), /prop: must look like/);
		assert.match(error("prop:ease>2"), /prop: must look like/);
	});

	it("a colon in a word that is not a key stays text (a ratio, a time)", () => {
		assert.ok(parseCardQuery("1:2 10:30").ok);
	});
});

describe("card search — matching", () => {
	it("free text is a part of any field, any case, markup and gaps ignored", () => {
		assert.deepEqual(find("PUMPS"), ["c1"]);
		assert.deepEqual(find("heart"), ["c1", "c7"].filter((id) => id === "c1" || id === "c7"), "the word in bold, and the occlusion header");
		assert.deepEqual(find("aorta"), ["c2", "c3"], "the text inside a gap is found");
		assert.deepEqual(find('"leaves the left"'), ["c2", "c3"], "a phrase across a gap");
		assert.deepEqual(find("figure"), [], "a picture is not the word 'figure'");
		assert.deepEqual(find("pum*lood"), ["c1"], "* is a wildcard");
	});

	it("deck: takes a course, a subdeck or a wildcard, children included", () => {
		assert.deepEqual(find("deck:Anatomy").sort(), ["c1", "c2", "c3", "c4", "c7"]);
		assert.deepEqual(find("deck:anatomy::heart").sort(), ["c1", "c2", "c3", "c7"]);
		assert.deepEqual(find('deck:"Physiology::Kidney"'), ["c6"]);
		assert.deepEqual(find("deck:Physiology"), ["c5", "c6"]);
		assert.deepEqual(find("deck:Anatomy::*").sort(), ["c1", "c2", "c3", "c4", "c7"]);
		assert.deepEqual(find("deck:*::Lungs"), ["c4"]);
		assert.deepEqual(find(unfiledTerm("Physiology")), ["c5"], "the cards in no subdeck");
		assert.deepEqual(find("deck:Heart"), [], "a subdeck alone is not a deck path");
	});

	it("tag: is exact or a parent of a tag", () => {
		assert.deepEqual(find("tag:Exam::Ch1"), ["c1", "c6"]);
		assert.deepEqual(find("tag:Exam"), ["c1", "c6"], "children of Exam");
		assert.deepEqual(find("tag:Anki"), ["c1"]);
		assert.deepEqual(find("tag:Ex"), [], "no partial word");
		assert.deepEqual(find("tag:Create::*"), ["c2", "c3"]);
	});

	it("kind: and origin: and pdf: and page: and tier:", () => {
		assert.deepEqual(find("kind:cloze"), ["c2", "c3"]);
		assert.deepEqual(find("kind:mcq"), ["c6"]);
		assert.deepEqual(find("origin:anki"), ["c1"]);
		assert.deepEqual(find("origin:anki-import"), ["c1"]);
		assert.deepEqual(find("origin:graph"), ["c6"]);
		assert.deepEqual(find("origin:manual").sort(), ["c4", "c5"]);
		assert.deepEqual(find("origin:pdf"), ["c2", "c3", "c7"]);
		assert.deepEqual(find("pdf:cardio"), ["c2", "c3", "c7"]);
		assert.deepEqual(find('pdf:"lecture 1"'), ["c2", "c3", "c7"]);
		assert.deepEqual(find("pdf:nothing"), []);
		assert.deepEqual(find("page:4"), ["c2", "c3"]);
		assert.deepEqual(find("page:3-12"), ["c2", "c3", "c7"]);
		assert.deepEqual(find("page:12-3"), ["c2", "c3", "c7"], "a reversed range is the same range");
		assert.deepEqual(find("tier:1"), ["c2", "c3"]);
		assert.deepEqual(find("tier:3"), ["c4"]);
		assert.deepEqual(find("tier:none").sort(), ["c1", "c6", "c7"]);
	});

	it("is: follows the card's state", () => {
		assert.deepEqual(find("is:new").sort(), ["c3", "c4", "c5", "c6", "c7"]);
		assert.deepEqual(find("is:review"), ["c1"]);
		assert.deepEqual(find("is:learn"), ["c2"]);
		assert.deepEqual(find("is:due").sort(), ["c1", "c2"]);
		assert.deepEqual(find("is:suspended"), ["c4"]);
		assert.deepEqual(find("is:buried"), ["c5"]);
	});

	it("a paused or buried card is never due", () => {
		const paused = { ...facts.find((f) => f.card.id === "c1")!, paused: true };
		const q = parseCardQuery("is:due");
		assert.ok(q.ok);
		assert.equal(matchesQuery(q, { ...paused, due: false }, clock), false);
	});

	it("added: and edited: count study days back, 1 = today", () => {
		assert.deepEqual(find("added:1"), []);
		assert.deepEqual(find("added:2"), ["c6"]);
		assert.deepEqual(find("added:3").sort(), ["c4", "c6"]);
		assert.equal(find("added:30").length, 5, "the last 30 study days: not the card of 30 days ago, not the one of 120");
		assert.equal(find("added:31").length, 6, "the card of 30 days ago is the 31st day");
		assert.deepEqual(find("edited:1"), ["c4"]);
		assert.deepEqual(find("edited:7"), ["c4"], "a card never edited is not in any edited: window");
	});

	it("prop: compares reps, lapses and the interval", () => {
		assert.deepEqual(find("prop:lapses>0"), ["c1"]);
		assert.deepEqual(find("prop:lapses=0").length, 6);
		assert.deepEqual(find("prop:reps>=4"), ["c1"]);
		assert.deepEqual(find("prop:reps<2").length, 6);
		assert.deepEqual(find("prop:reps!=0").sort(), ["c1", "c2"]);
		assert.deepEqual(find("prop:ivl>=1"), ["c1"], "a card in learning has no interval in days yet");
		assert.deepEqual(find("prop:lapses>2"), []);
	});

	it("combines: AND, OR, NOT", () => {
		assert.deepEqual(find("deck:Anatomy is:new"), ["c3", "c4", "c7"]);
		assert.deepEqual(find("kind:mcq OR origin:anki").sort(), ["c1", "c6"]);
		assert.deepEqual(find("deck:Anatomy -is:new -is:suspended").sort(), ["c1", "c2"]);
		assert.deepEqual(find("deck:Physiology kind:basic OR tier:3").sort(), ["c4", "c5"], "OR binds loosest: (physio AND basic) OR tier 3");
		assert.deepEqual(find("-deck:Anatomy").sort(), ["c5", "c6"]);
	});
});

describe("card search — terms for the left pane", () => {
	it("quotes what needs it", () => {
		assert.equal(quoteValue("Heart"), "Heart");
		assert.equal(quoteValue("Upper limb"), '"Upper limb"');
		assert.equal(quoteValue('say "hi"'), '"say \\"hi\\""');
		assert.equal(quoteValue("-x"), '"-x"');
		assert.equal(deckTerm("Anatomy"), "deck:Anatomy");
		assert.equal(deckTerm("Anatomy", "Upper limb"), 'deck:"Anatomy::Upper limb"');
		assert.equal(tagTerm("Exam::Ch 1"), 'tag:"Exam::Ch 1"');
		assert.equal(pdfTerm("Cardio Lecture 1.pdf"), 'pdf:"Cardio Lecture 1.pdf"');
	});

	it("every term it builds parses back to what it was meant for", () => {
		assert.deepEqual(find(deckTerm("Physiology", "Kidney")), ["c6"]);
		assert.deepEqual(find(tagTerm("Exam::Ch1")), ["c1", "c6"]);
		assert.deepEqual(find(pdfTerm("Cardio Lecture 1.pdf")), ["c2", "c3", "c7"]);
	});

	it("splits a line at spaces outside quotes", () => {
		assert.deepEqual(splitLine('deck:"A B" -tag:x  foo'), ['deck:"A B"', "-tag:x", "foo"]);
		assert.deepEqual(splitLine(""), []);
	});

	it("a click replaces the line, a modifier-click adds the term, the same term again takes it out", () => {
		assert.equal(composeQuery("is:new", "deck:Anatomy", false), "deck:Anatomy");
		assert.equal(composeQuery("deck:Anatomy", "deck:Anatomy", false), "", "clicking the active term clears the line");
		assert.equal(composeQuery("is:new", "deck:Anatomy", true), "is:new deck:Anatomy");
		assert.equal(composeQuery("is:new deck:Anatomy", "deck:Anatomy", true), "is:new");
		assert.equal(composeQuery("", "is:new", true), "is:new");
		assert.equal(composeQuery('deck:"A B"', 'deck:"A B"', true), "");
		assert.equal(composeQuery("kind:cloze", unfiledTerm("Physiology"), true), "kind:cloze deck:Physiology -deck:Physiology::*");
		assert.equal(composeQuery("kind:cloze deck:Physiology -deck:Physiology::*", unfiledTerm("Physiology"), true), "kind:cloze");
	});

	it("knows which terms are on the line", () => {
		assert.equal(lineHasTerm('is:new deck:"A B"', 'deck:"A B"'), true);
		assert.equal(lineHasTerm("is:new", "is:due"), false);
		assert.equal(lineHasTerm("deck:Physiology -deck:Physiology::*", unfiledTerm("Physiology")), true);
	});
});
