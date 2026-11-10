/** Course colours (2026-11): a stored colour wins, otherwise the palette colour of the course's place in the list. */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { COURSE_COLORS, courseColor, isCourseColor } from "../src/core/course-color.ts";

describe("course colours", () => {
	it("knows exactly the palette", () => {
		assert.equal(COURSE_COLORS.length, 8);
		for (const c of COURSE_COLORS) assert.equal(isCourseColor(c), true);
		for (const bad of ["pink", "", "Orange", 3, null, undefined]) assert.equal(isCourseColor(bad), false);
	});

	it("takes the palette colour of the place in the list, and wraps around", () => {
		assert.equal(courseColor({}, 0), COURSE_COLORS[0]);
		assert.equal(courseColor({}, 3), COURSE_COLORS[3]);
		assert.equal(courseColor({}, 8), COURSE_COLORS[0]);
		assert.equal(courseColor({}, 9), COURSE_COLORS[1]);
		assert.equal(courseColor({}, -1), COURSE_COLORS[7]);
	});

	it("lets a stored colour win and ignores a stored colour outside the palette", () => {
		assert.equal(courseColor({ color: "red" }, 0), "red");
		assert.equal(courseColor({ color: "pink" }, 1), COURSE_COLORS[1]);
	});

	it("gives the first courses different colours", () => {
		assert.equal(new Set([0, 1, 2].map((i) => courseColor({}, i))).size, 3);
	});
});
