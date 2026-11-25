/**
 * The card prompts are MedAnki's, word for word: tests/fixtures/medanki-card-prompts.json holds what MedAnki's own
 * Python code produces (regenerate with tests/fixtures/gen-medanki-card-prompts.py). Every text is compared here.
 */

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import {
	CLINICAL_HINT,
	cardPagePrompt,
	cardSystemPrompt,
	CRITIC_SYSTEM,
	criticPrompt,
	DEDUPE_SYSTEM,
	dedupePrompt,
	fixed3,
	focusHint,
	GAP_ONLY_HINT,
	gapOnlyHint,
	glossaryHint,
	glossaryPrompt,
	glossarySystemPrompt,
	kindHint,
	labelCompletionPrompt,
	labelCompletionSystem,
	vocabSystemPrompt,
} from "../src/agent/create/card-prompts.ts";
import { repairSuffix } from "../src/agent/create/mcq-prompts.ts";
import { cleanTopics } from "../src/core/card-util.ts";
import { VOCAB_MAX_PER_PAGE } from "../src/core/contracts/create-cards.ts";
import type { PageLayout } from "../src/core/contracts/page-layout.ts";

const golden = JSON.parse(readFileSync(new URL("./fixtures/medanki-card-prompts.json", import.meta.url), "utf-8"));

/**
 * The one place where Learnbox's card prompts are NOT MedAnki's (2026-11): Claude invents no tags. MedAnki asked for 0–3 topic
 * keywords per card, which gave 166 different tags across 4433 cards; the learner's one subdeck replaces them. So the golden text is
 * compared after the same three changes: no "tags" in the JSON examples, and the rule says so instead of asking for tags.
 */
const NO_TAGS = "Vergib keine Tags, Schlagwörter oder Themen für die Karten";
const withoutTags = (text: string): string =>
	text
		.replace(/, "tags": \[[^\]]*\]/g, "")
		.replace(' "tags": 0–3 kurze Fach-/Themen-Schlagwörter ohne Leerzeichen.', ` ${NO_TAGS}: Das Unterthema bestimmt der Nutzer.`)
		.replace('- "tags": ["Vocabulary"] plus höchstens ein kurzes Thema ohne Leerzeichen (z. B. "Body").', `- ${NO_TAGS} (das Typ-Tag der Vokabelkarten setzt das Programm).`);

describe("card prompts match MedAnki's", () => {
	for (const s of golden.systems) {
		it(`system prompt (${s.density}, ${s.language}, latin ${s.latin}, atlas ${s.atlas})`, () => {
			assert.equal(cardSystemPrompt({ density: s.density, language: s.language, latin: s.latin, atlas: s.atlas }), withoutTags(s.text));
		});
	}

	it("no prompt asks for tags", () => {
		for (const s of golden.systems) assert.doesNotMatch(cardSystemPrompt({ density: s.density, language: s.language, latin: s.latin, atlas: s.atlas }), /"tags"/);
		for (const v of golden.vocab) assert.doesNotMatch(vocabSystemPrompt(v.lang, VOCAB_MAX_PER_PAGE), /"tags"/);
	});

	for (const v of golden.vocab) {
		it(`vocabulary sheet prompt (${v.lang})`, () => {
			assert.equal(vocabSystemPrompt(v.lang, VOCAB_MAX_PER_PAGE), withoutTags(v.text));
		});
	}

	it("glossary prompts", () => {
		assert.equal(glossarySystemPrompt(false), golden.glossarySystem.plain);
		assert.equal(glossarySystemPrompt(true), golden.glossarySystem.latin);
		assert.equal(glossaryPrompt("Anatomie Vorlesung 3.pdf", "=== Seite 1 ===\nHerz\n\n=== Seite 4 ===\n★ Aorta"), golden.glossaryPrompt);
		assert.equal(glossaryHint(golden.glossaryHint.terms), golden.glossaryHint.text);
		assert.equal(glossaryHint([]), golden.glossaryHint.empty);
	});

	it("focus and kind hints", () => {
		const { topics } = golden.focus;
		assert.equal(focusHint(topics, false), golden.focus.soft);
		assert.equal(focusHint(topics, true), golden.focus.strict);
		assert.equal(focusHint([], true), golden.focus.none);
		assert.equal(kindHint("practical"), golden.kindHint);
		assert.equal(kindHint("lecture"), "");
		assert.deepEqual(cleanTopics(golden.focus.clean.input), golden.focus.clean.output);
		assert.deepEqual(cleanTopics(["  a  b ", "A B", 3]), ["a b", "3"]);
		assert.deepEqual(cleanTopics(undefined), []);
	});

	it("critic prompts", () => {
		assert.equal(CRITIC_SYSTEM, golden.criticSystem);
		assert.equal(criticPrompt(golden.criticPrompt.pageText, golden.criticPrompt.cards), golden.criticPrompt.text);
	});

	it("duplicate-check prompts", () => {
		assert.equal(DEDUPE_SYSTEM, golden.dedupeSystem);
		assert.equal(dedupePrompt(golden.dedupePrompt.cards, golden.dedupePrompt.pairs), golden.dedupePrompt.text);
	});

	it("repair suffix", () => {
		assert.equal(repairSuffix("JSON-Fehler: x"), golden.repairSuffix);
	});

	for (const page of golden.pages) {
		it(`page prompt (${page.name} layout)`, () => {
			const layout: PageLayout = { widthPt: 600, heightPt: 800, chars: 0, title: "", ...page.layout };
			assert.equal(cardPagePrompt({ docName: "Kardio.pdf", page: 3, nPages: 12, imageRel: "pages/p003.png", layout, prevTitle: "Vorher", nextTitle: "Nachher" }), page.text);
		});
	}
});

describe("fixed3", () => {
	it("rounds like Python's format: ties of exact binary values go to even", () => {
		assert.equal(fixed3(0.0625), "0.062");
		assert.equal(fixed3(0.1875), "0.188");
		assert.equal(fixed3(0.0015), "0.002"); // 0.0015 is a hair above the tie in binary
		assert.equal(fixed3(0.0005), "0.001");
		assert.equal(fixed3(0.5), "0.500");
		assert.equal(fixed3(1), "1.000");
		assert.equal(fixed3(0.3125), "0.312");
	});
});

describe("the label-count rule for labelled figures (Learnbox's own, not MedAnki's)", () => {
	const plain = cardSystemPrompt({ density: "brief", language: "en", latin: false, atlas: true });
	const counted = cardSystemPrompt({ density: "brief", language: "en", latin: false, atlas: true, countLabels: true });

	it("leaves MedAnki's text alone unless asked for", () => {
		assert.ok(plain.includes("höchstens 16 pro Gruppe"));
		assert.ok(plain.includes("gilt AUCH für stark beschriftete Abbildungen"));
		assert.ok(!plain.includes("census"));
	});

	it("replaces the cap of 16 and the 'brief' exception with count first, hide all, count again", () => {
		assert.ok(!counted.includes("höchstens 16"));
		assert.ok(!counted.includes("gilt AUCH für stark beschriftete Abbildungen"));
		assert.ok(!counted.includes("je wichtigem Legendeneintrag"));
		assert.ok(counted.includes("Beschriftungen ZUERST ZÄHLEN, dann verdecken, dann NACHZÄHLEN"));
		assert.ok(counted.includes("dort kommen ALLE Beschriftungen in die Bildverdeckung"));
		for (const word of ["ZÄHLEN:", "VERDECKEN:", "NACHZÄHLEN:", '"excluded"']) assert.ok(counted.includes(word), word);
	});

	it("asks for parts of at most 10 labels in the atlas mode only", () => {
		assert.ok(counted.includes("Mehr als 10 Beschriftungen: in Teile aufteilen"));
		assert.ok(counted.includes('"part"') && counted.includes("8 + 8 + 7") && counted.includes("höchstens 10"));
		const notAtlas = cardSystemPrompt({ density: "brief", language: "en", latin: false, atlas: false, countLabels: true });
		assert.ok(!notAtlas.includes("in Teile aufteilen") && !notAtlas.includes('"part"'), "single masks have no parts");
		assert.ok(!plain.includes('"part"'), "MedAnki's text is untouched");
		assert.ok(!/\{(density|language|latin|atlas)\}/.test(counted));
	});

	it("shows the census in the answer's example and leaves no placeholder behind", () => {
		assert.ok(counted.includes('"census": {"count": 3, "labels": [["L7"], ["L9"], ["L11"]], "excluded": ["L1"]}'));
		assert.ok(!/\{(density|language|latin|atlas)\}/.test(counted));
	});

	it("only changes those passages", () => {
		const other = cardSystemPrompt({ density: "normal", language: "en", latin: false, atlas: true });
		const otherCounted = cardSystemPrompt({ density: "normal", language: "en", latin: false, atlas: true, countLabels: true });
		assert.ok(otherCounted.length > other.length - 700 && otherCounted !== other);
		assert.ok(otherCounted.includes("ca. 3–8 Karten pro inhaltlicher Seite"), "the other densities keep their wording");
	});

	const group = {
		rawIndex: 0,
		header: "Name the marked structure",
		figure: "F1",
		occluded: [{ label: "Frontal bone", ids: ["L3"] }],
		check: { rawIndex: 0, counted: true, claimed: 36, listed: 36, covered: 16, missing: [{ ids: ["L6", "L7"], text: "Lambdoid suture" }], unchecked: [{ id: "L40", text: "Fig. 38.1" }] },
	};
	const layout = { widthPt: 600, heightPt: 800, lines: [], figures: [{ id: "F1", kind: "raster", bbox: [0.1, 0.1, 0.9, 0.9] }], legends: [], chars: 0, title: "" } as PageLayout;

	it("asks about the missing labels and the lines nobody accounted for", () => {
		const p = labelCompletionPrompt({ docName: "Skull.pdf", page: 1, nPages: 19, imageRel: "pages/p001.png", layout, groups: [group] });
		for (const part of ["Skull.pdf — Seite 1 von 19", "pages/p001.png", "Gruppe 1 – Abbildung F1, Frage „Name the marked structure“", "gezählt: 36, aufgelistet: 36, davon verdeckt: 16", "- Frontal bone [L3]", "NICHT verdeckt:\n- [L6, L7] Lambdoid suture", "KEINER Liste stehen", "- [L40] Fig. 38.1"]) {
			assert.ok(p.includes(part), part);
		}
	});

	it("asks for a complete count when a group has none", () => {
		const p = labelCompletionPrompt({ docName: "x", page: 2, nPages: 3, imageRel: "p.png", layout, groups: [{ ...group, check: { ...group.check, counted: false, claimed: null, listed: 0, covered: 0, missing: [], unchecked: [] } }] });
		assert.ok(p.includes("KEINE Zählung"));
	});

	it("has its own system prompt in the cards' language, and no placeholder left", () => {
		const sys = labelCompletionSystem("en", true);
		assert.ok(sys.includes('"census"') && sys.includes("NUR die Verdeckungen"));
		assert.ok(!/\{(language|latin)\}/.test(sys));
		assert.notEqual(labelCompletionSystem("de", false), sys);
	});
});

describe("the 'only gap images' hint (Learnbox's own)", () => {
	it("is empty unless switched on and then asks for the gap group only, with the skip reason the code expects", () => {
		assert.equal(gapOnlyHint(false), "");
		assert.equal(gapOnlyHint(true), GAP_ONLY_HINT);
		assert.ok(GAP_ONLY_HINT.includes('"image_occlusion"') && GAP_ONLY_HINT.includes('"skip_reason": "no labelled figure"'));
		for (const type of ["basic_reversed", "process", "image_question"]) assert.ok(GAP_ONLY_HINT.includes(type), type);
	});

	it("is appended, not woven into MedAnki's system prompt", () => {
		const system = cardSystemPrompt({ density: "brief", language: "en", latin: false, atlas: true, countLabels: true });
		assert.ok(!system.includes("Nur Lückenbilder"));
	});
});

describe("clinical boxes", () => {
	it("are left out of every PDF run: no card, no gap, their lines excluded from the label count", () => {
		assert.match(CLINICAL_HINT, /Clinical box/);
		assert.match(CLINICAL_HINT, /KEINE Karten und KEINE Verdeckungen/);
		assert.match(CLINICAL_HINT, /"excluded"/);
		assert.match(CLINICAL_HINT, /normale Abbildung wird wie immer/);
	});
});
