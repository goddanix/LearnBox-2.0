/** The whole application writes in English (Learnbox 2.0, 2026-11), whatever language the learner writes in:
 * the shared rule, the teaching/practice/prober prompt, and the prompts that carry it into the sub-agents. */
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as path from "node:path";
import { describe, it } from "node:test";
import { ENGLISH_RULE, withEnglishRule } from "../src/agent/english-rule.ts";
import { EXTRACTOR_INSTRUCTIONS, NOTES_EXTRACTOR_INSTRUCTIONS } from "../src/agent/subagents/extraction.ts";

describe("the English rule", () => {
	it("says to write English whatever the language of the learner, the lecture or the sources", () => {
		assert.match(ENGLISH_RULE, /write everything you produce in English/);
		assert.match(ENGLISH_RULE, /whatever language the learner, the lecture or the sources use/);
		assert.match(ENGLISH_RULE, /Latin and anatomical ones included/);
	});

	it("is appended to a prompt, after a blank line, leaving the prompt itself as it was", () => {
		assert.equal(withEnglishRule("You are X."), `You are X.\n\n${ENGLISH_RULE}`);
	});

	it("rides on the instructions of both extractors", () => {
		assert.ok(EXTRACTOR_INSTRUCTIONS.endsWith(ENGLISH_RULE));
		assert.ok(NOTES_EXTRACTOR_INSTRUCTIONS.endsWith(ENGLISH_RULE));
	});
});

describe("the shared domain prompt (teacher, practice and prober)", () => {
	const text = fs.readFileSync(path.join(import.meta.dirname, "..", "src", "agent", "prompts", "shared", "12-domain.md"), "utf-8");
	const bullet = text.split("\n").find((l) => l.startsWith("- **Language.**")) ?? "";

	it("tells the agent to always write English, even when the learner writes German", () => {
		assert.match(bullet, /Always write in English, even when the learner writes in German or another language/);
		assert.match(bullet, /understand them in whatever language they use, and answer in English/);
	});

	it("no longer follows the learner's language", () => {
		assert.doesNotMatch(text, /Answer in the language the learner writes in/);
	});
});
