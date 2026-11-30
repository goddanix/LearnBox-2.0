/**
 * The question rules (owner, 2026-11-30): what the app itself enforces — the limits of the opening assessment, the memory of wrong
 * answers, the learner's own words surviving a compaction, and the lesson that starts without an assessment. Deterministic, no LLM.
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { assessmentQuestionProblems, MAX_ASSESSMENT_QUESTIONS } from "../src/core/assessment-limits.ts";
import { coverageText, lectureCoverage } from "../src/core/lecture-coverage.ts";
import { isTeaching, KEPT_LEARNER_CHARS, KEPT_LEARNER_HEADING, newAssessmentOffMessage, toLlmMessages, type LhMessage } from "../src/core/native-messages.ts";
import { phaseAt3, phaseAt3Lh } from "../src/core/phases.ts";
import { projectView } from "../src/core/view.ts";
import { listSourceSegments } from "../src/agent/prompt-segments.ts";
import { createProberTools } from "../src/agent/tools.ts";

const marker = {
	role: "custom",
	customType: "lecture-context",
	content: 'Lecture "Muscles" — 9 pages — read it with the pdf tool, path: /data/source.pdf',
	details: {
		lectures: [{ id: "lec_a", title: "Muscles", fileName: "m.pdf", pages: 9, topics: [
			{ id: "t1", title: "Arm", summary: "", pageStart: 1, pageEnd: 4, depth: "mechanism" },
			{ id: "t2", title: "Leg", summary: "", pageStart: 5, pageEnd: 9, depth: "mechanism" },
		] }],
	},
};
const call = (id: string, name: string, args: Record<string, unknown>) => ({ role: "assistant", content: [{ type: "toolCall", id, name, arguments: args }] });
const result = (id: string, details: Record<string, unknown> | null, isError = false) => ({ role: "toolResult", toolCallId: id, isError, details });
const TOPICS = ["t1", "t2"];

describe("the opening assessment's limits", () => {
	it("refuses a second question on a topic and an unknown topic in a lecture session", () => {
		const asked = [call("q1", "probe", { topic: "t1" }), result("q1", { correct: false })];
		assert.match(assessmentQuestionProblems(asked, "q2", TOPICS, "t1")[0]!, /already had its assessment question/);
		assert.match(assessmentQuestionProblems(asked, "q2", TOPICS, "t9")[0]!, /must be one of/);
		assert.deepEqual(assessmentQuestionProblems(asked, "q2", TOPICS, "t2"), []);
	});

	it("counts neither a refused call nor the call being checked", () => {
		const messages = [call("q1", "probe", { topic: "t1" }), result("q1", null, true), call("q2", "probe", { topic: "t1" })];
		assert.deepEqual(assessmentQuestionProblems(messages, "q2", TOPICS, "t1"), []);
	});

	it("refuses the question after the sixth, with and without a lecture", () => {
		const messages = Array.from({ length: MAX_ASSESSMENT_QUESTIONS }, (_, i) => call(`q${i}`, i % 2 ? "recall" : "probe", {}));
		assert.match(assessmentQuestionProblems(messages, "next", null, undefined)[0]!, /conclude with probe_done/);
		assert.deepEqual(assessmentQuestionProblems(messages.slice(1), "next", null, undefined), []);
	});

	it("is enforced by the assessment tools, whose lecture calls carry a topic", async () => {
		const messages: unknown[] = [marker];
		const ctx = { chatId: "c", chatStore: { getChat: () => ({ messages }) }, jobStore: { listJobs: () => [] }, deliver: () => {}, spawn: () => {} };
		const probe = createProberTools(ctx as never).probe!;
		assert.ok("topic" in (probe.parameters as { properties: Record<string, unknown> }).properties);
		const input = { topic: "t1", question: "Origin?", options: [{ label: "A", value: "a" }, { label: "B", value: "b" }], correctAnswer: "a", explanation: "A." };
		const first = await probe.execute("q1", input);
		assert.equal((first as { isError?: boolean }).isError, undefined);
		messages.push(call("q1", "probe", input), result("q1", { correct: true }));
		const second = await createProberTools(ctx as never).probe!.execute("q2", input);
		assert.equal((second as { isError?: boolean }).isError, true);
	});
});

describe("wrongly answered checks", () => {
	const quiz = (id: string, more: Record<string, unknown> = {}) => call(id, "quiz", { type: "check", topic: "t1", pages: "2", question: `Question ${id}`, ...more });

	it("waits for one re-ask, and a right re-ask settles it", () => {
		const missed = [marker, quiz("q1"), result("q1", { correct: false })];
		assert.deepEqual(lectureCoverage(missed, [])!.missed.map((m) => [m.topic, m.state]), [["t1", "waiting"]]);
		assert.match(coverageText(lectureCoverage(missed, [])), /waiting for their one re-ask[^\n]*\n- \[t1\] p\. 2: Question q1/);
		const settled = [...missed, quiz("q2", { retry: true, pages: "2-3" }), result("q2", { correct: true })];
		assert.deepEqual(lectureCoverage(settled, [])!.missed, []);
	});

	it("opens a point that is missed twice", () => {
		const messages = [marker, quiz("q1"), result("q1", { dontKnow: true }), quiz("q2", { retry: true }), result("q2", { correct: false })];
		assert.deepEqual(lectureCoverage(messages, [])!.missed.map((m) => m.state), ["open"]);
		assert.match(coverageText(lectureCoverage(messages, [])), /Missed twice, open/);
	});

	it("leaves a skipped re-ask waiting and ignores predictions, skips, refused and right answers", () => {
		const messages = [
			marker,
			quiz("q1"), result("q1", { correct: false }),
			quiz("q2", { retry: true }), result("q2", { dismissed: true }),
			quiz("q3", { type: "predict" }), result("q3", { correct: false }),
			quiz("q4"), result("q4", { dismissed: true }),
			quiz("q5"), result("q5", null, true),
			quiz("q6"), result("q6", { correct: true }),
		];
		assert.deepEqual(lectureCoverage(messages, [])!.missed.map((m) => [m.question, m.state]), [["Question q1", "waiting"]]);
	});

	it("counts a free-recall answer as missed only when the learner did not know", () => {
		const explain = (id: string) => call(id, "explain", { type: "check", topic: "t1", pages: "1", question: id });
		const messages = [marker, explain("e1"), result("e1", { text: "something" }), explain("e2"), result("e2", { dontKnow: true })];
		assert.deepEqual(lectureCoverage(messages, [])!.missed.map((m) => m.question), ["e2"]);
	});
});

describe("the learner's own words through a compaction", () => {
	const user = (id: string, text: string) => ({ id, role: "user", content: text, timestamp: 1 });
	const compaction = (firstKeptMessageId: string) => ({ id: "cmp", role: "custom", customType: "compaction", content: "SUMMARY", display: true, details: { firstKeptMessageId }, timestamp: 2 });
	const head = (messages: unknown[]) => (toLlmMessages(messages as never)[0] as { content: Array<{ text: string }> }).content[0]!.text;

	it("carries them word for word beside the summary", () => {
		const text = head([user("u1", "Mix the direction."), user("u2", "Ask it again later."), user("u3", "kept as it is"), compaction("u3")]);
		assert.ok(text.startsWith(`SUMMARY\n\n${KEPT_LEARNER_HEADING}`));
		assert.ok(text.indexOf("Mix the direction.") < text.indexOf("Ask it again later."));
		assert.ok(!text.includes("kept as it is"), "a message after the cut is not repeated");
	});

	it("keeps the first and the newest that fit, and cuts an overlong first message", () => {
		const long = "x".repeat(KEPT_LEARNER_CHARS - 100);
		const text = head([user("u1", "first"), user("u2", long), user("u3", "newest"), user("k", "kept"), compaction("k")]);
		assert.ok(text.includes("first") && text.includes("newest"));
		assert.ok(text.includes(long), "the long one still fits beside two short ones");
		const crowded = head([user("u1", "first"), user("u2", "older ".repeat(40)), user("u3", long), user("u4", "newest"), user("k", "kept"), compaction("k")]);
		assert.ok(crowded.includes("newest") && crowded.includes(long) && !crowded.includes("older"));
		assert.match(crowded, /\(1 further message not repeated here\.\)/);
		const huge = head([user("u1", "y".repeat(KEPT_LEARNER_CHARS * 3)), user("k", "kept"), compaction("k")]);
		assert.ok(huge.length < KEPT_LEARNER_CHARS + 500);
		assert.match(huge, /\[cut here\]/);
	});

	it("leaves a summary without earlier learner messages and a practice session as they were", () => {
		const taught = { id: "a", role: "assistant", content: [{ type: "text", text: "taught" }], timestamp: 1 };
		assert.equal(head([taught, user("k", "kept"), compaction("k")]), "SUMMARY");
		const practice = { id: "a", ...call("p1", "problem", {}), timestamp: 1 };
		assert.equal(head([user("u1", "drill me"), practice, user("k", "kept"), compaction("k")]), "SUMMARY");
	});
});

describe("a lesson without the opening assessment", () => {
	it("is taught and shown as planning from its first message", () => {
		const off = newAssessmentOffMessage();
		const messages = [off, { id: "u", role: "user", content: "teach me", timestamp: 1 }] as unknown as LhMessage[];
		assert.equal(isTeaching(messages), true);
		assert.equal(isTeaching(messages.slice(1)), false);
		assert.equal(phaseAt3Lh(messages), "plan");
		assert.equal(phaseAt3(projectView(messages)), "plan");
		assert.match(off.content, /switched the opening assessment off/);
	});
});

describe("the rules in the prompts", () => {
	it("compose into both lesson agents and not into practice", () => {
		const has = (agent: "prober" | "teacher" | "practice") => listSourceSegments(agent).some((s) => s.path === "shared/22-question-rules.md");
		assert.equal(has("prober"), true);
		assert.equal(has("teacher"), true);
		assert.equal(has("practice"), false);
	});
});
