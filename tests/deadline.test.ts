import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
	boostedRetention,
	compressedDueOffset,
	daysToFinish,
	daysUntil,
	distributeBufferDueDates,
	effectiveNewCardWindow,
	effectiveQuota,
	examIntervalCaps,
	newCardsPerDay,
	percentLearned,
	pickBufferDay,
	retentionRate,
} from "../src/core/deadline.ts";

describe("deadline math (ported from the Deadline Scheduler add-on)", () => {
	it("counts days between calendar dates, negative when past", () => {
		assert.equal(daysUntil("2026-11-14", "2026-11-04"), 10);
		assert.equal(daysUntil("2026-11-04", "2026-11-04"), 0);
		assert.equal(daysUntil("2026-11-01", "2026-11-04"), -3);
	});

	it("keeps at least one day for new cards, even past the deadline", () => {
		assert.equal(effectiveNewCardWindow(10, 5), 5);
		assert.equal(effectiveNewCardWindow(3, 5), 1);
		assert.equal(effectiveNewCardWindow(-2, 5), 1);
	});

	it("spreads the remaining new cards over the new-card window, rounding up", () => {
		assert.equal(newCardsPerDay(100, 25, 5), 5);
		assert.equal(newCardsPerDay(101, 25, 5), 6);
		assert.equal(newCardsPerDay(0, 25, 5), 0);
		assert.equal(newCardsPerDay(40, 2, 5), 40);
	});

	it("takes the manual quota when set, never below 1; zero auto stays zero", () => {
		assert.equal(effectiveQuota(12, undefined), 12);
		assert.equal(effectiveQuota(12, 0), 1);
		assert.equal(effectiveQuota(12, 30), 30);
		assert.equal(effectiveQuota(0, null), 0);
	});

	it("computes days to finish", () => {
		assert.equal(daysToFinish(0, 5), 0);
		assert.equal(daysToFinish(11, 5), 3);
	});

	it("exam caps: Good is a quarter of the days left, Hard and Easy keep their relation, nothing past the exam", () => {
		assert.deepEqual(examIntervalCaps(40), { hard: 7, good: 10, easy: 17 });
		assert.deepEqual(examIntervalCaps(20), { hard: 4, good: 5, easy: 9 });
		assert.deepEqual(examIntervalCaps(9), { hard: 1, good: 2, easy: 3 });
		// the last days: every button is one day (the day before the exam at the latest)
		for (const left of [4, 3, 2, 1, 0]) assert.deepEqual(examIntervalCaps(left), { hard: 1, good: 1, easy: left >= 3 ? 2 : 1 }, `left ${left}`);
	});

	it("exam caps never reach past the day before the exam, never fall below a day, and keep Hard <= Good <= Easy", () => {
		for (let left = -3; left <= 400; left++) {
			const c = examIntervalCaps(left);
			assert.ok(c.hard >= 1 && c.hard <= c.good && c.good <= c.easy, `order at ${left}: ${JSON.stringify(c)}`);
			assert.ok(c.easy <= Math.max(1, left - 1), `reach at ${left}: ${JSON.stringify(c)}`);
		}
	});

	it("exam caps shrink as the exam comes closer", () => {
		let before = examIntervalCaps(200);
		for (let left = 199; left >= 1; left--) {
			const c = examIntervalCaps(left);
			assert.ok(c.good <= before.good && c.easy <= before.easy && c.hard <= before.hard, `at ${left}`);
			before = c;
		}
	});

	it("computes percentages with one decimal", () => {
		assert.equal(retentionRate(0, 0), 0);
		assert.equal(retentionRate(2, 3), 66.7);
		assert.equal(percentLearned(0, 0), 0);
		assert.equal(percentLearned(8, 2), 75);
	});

	it("picks the least-loaded buffer day, ties to the earlier", () => {
		assert.equal(pickBufferDay([3, 1, 1, 2]), 1);
		assert.equal(pickBufferDay([0, 0]), 0);
		assert.throws(() => pickBufferDay([]));
		assert.deepEqual(distributeBufferDueDates(5, 3), [0, 1, 2, 0, 1]);
	});

	it("moves due dates past the deadline into the buffer, leaves earlier ones alone", () => {
		// deadline in 10 days, buffer 5 → buffer starts at day 5
		assert.equal(compressedDueOffset(3, 10, 5, [0, 0, 0, 0, 0]), 3);
		assert.equal(compressedDueOffset(5, 10, 5, [0, 0, 0, 0, 0]), 5);
		assert.equal(compressedDueOffset(8, 10, 5, [0, 0, 0, 0, 0]), 8);
		assert.equal(compressedDueOffset(12, 10, 5, [2, 2, 0, 3, 3]), 7);
		assert.equal(compressedDueOffset(12, 10, 5, []), 5);
	});

	it("boosts retention only in the last week and caps it", () => {
		assert.equal(boostedRetention(0.9, 20), 0.9);
		assert.equal(boostedRetention(0.9, 7), 0.93);
		assert.equal(boostedRetention(0.96, 3), 0.97);
		assert.equal(boostedRetention(0.5, 30), 0.7);
	});
});
