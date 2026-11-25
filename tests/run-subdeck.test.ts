/** The one subdeck of a cards run (src/core/run-subdeck.ts): what the learner typed is one topic or nothing. */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { ONE_SUBDECK_MESSAGE, readRunSubdeck, runSubdeck } from "../src/core/run-subdeck.ts";

describe("readRunSubdeck", () => {
	it("nothing or blanks is no subdeck, and no error", () => {
		for (const empty of [undefined, null, "", "   ", " , ; \n", []]) assert.deepEqual(readRunSubdeck(empty), { topics: [], error: null });
	});

	it("one topic is the subdeck, tidied", () => {
		assert.deepEqual(readRunSubdeck("  Skull  base "), { topics: ["Skull base"], error: null });
		assert.deepEqual(readRunSubdeck(["Skull"]), { topics: ["Skull"], error: null });
		assert.deepEqual(readRunSubdeck("Skull, skull"), { topics: ["Skull"], error: null }, "the same topic twice is one");
	});

	it("two or more topics are an error, however they are separated", () => {
		for (const several of ["Skull, Joints", "Skull; Joints", "Skull\nJoints", ["Skull", "Joints"]]) {
			const read = readRunSubdeck(several);
			assert.equal(read.error, ONE_SUBDECK_MESSAGE, JSON.stringify(several));
			assert.equal(read.topics.length, 2);
		}
	});
});

describe("runSubdeck", () => {
	it("is the one topic a run holds; an older run's list is no subdeck", () => {
		assert.equal(runSubdeck(["Skull"]), "Skull");
		assert.equal(runSubdeck([]), "");
		assert.equal(runSubdeck(["Skull", "Joints"]), "");
	});
});
