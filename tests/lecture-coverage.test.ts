import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { JobRecord, PdfResult } from "../src/core/contracts/jobs.ts";
import { coverageText, lectureCoverage, lectureQuestionProblems, lectureReadProblem, pageRanges, parsePageSpec } from "../src/core/lecture-coverage.ts";
import { needsQuestionNudge } from "../src/core/question-guard.ts";
import { readPagesWithRetry } from "../src/agent/subagents/runner.ts";
import { teachQuizToolFor } from "../src/agent/tools.ts";

const PATH = "/data/library/lec_a/source.pdf";
const marker = {
	role: "custom",
	customType: "lecture-context",
	content: `Lecture "Bio" — 20 pages — read it with the pdf tool, path: ${PATH}\n- [t1] Cell (pp. 1-4)`,
	details: {
		lectures: [
			{
				id: "lec_a",
				title: "Bio",
				fileName: "bio.pdf",
				pages: 20,
				topics: [
					{ id: "t1", title: "Cell", summary: "", pageStart: 1, pageEnd: 4, depth: "mechanism" },
					{ id: "t2", title: "ER", summary: "", pageStart: 5, pageEnd: 6, depth: "mechanism" },
				],
			},
		],
	},
};
const job = (pagesRead: number[], over: Partial<JobRecord> = {}, brief = "ok"): JobRecord =>
	({ id: "j", kind: "pdf", chatId: "c", toolCallId: "x", status: "done", activity: "", createdAt: "", updatedAt: "", result: { path: PATH, question: "", brief, pagesRead, pagesConsulted: pagesRead }, ...over }) as JobRecord;
const quiz = (id: string, type: string, topic: string) => ({ role: "assistant", content: [{ type: "toolCall", id, name: "quiz", arguments: { type, topic } }] });

describe("lecture coverage", () => {
	it("reads page specs and writes ranges", () => {
		assert.deepEqual(parsePageSpec("2-4, 7"), [2, 3, 4, 7]);
		assert.equal(parsePageSpec("soon"), null);
		assert.equal(pageRanges([7, 2, 3, 4]), "2-4, 7");
	});

	it("is null for a session without lectures", () => {
		assert.equal(lectureCoverage([{ role: "user", content: "hi" }], []), null);
	});

	it("needs every page read AND a check; a prediction does not count", () => {
		const c = lectureCoverage([marker, quiz("q1", "predict", "t1")], [job([1, 2, 3, 4])])!;
		assert.equal(c.lectures[0]!.topics[0]!.covered, false);
		const d = lectureCoverage([marker, quiz("q2", "check", "t1")], [job([1, 2, 3, 4])])!;
		assert.equal(d.lectures[0]!.topics[0]!.covered, true);
		assert.equal(d.complete, false);
		assert.match(coverageText(d), /\[t2\] ER \(pp\. 5-6\): unread pp\. 5-6, no check yet/);
	});

	it("does not count a refused question or the pages of a failed read", () => {
		const refused = { role: "toolResult", toolCallId: "q1", isError: true };
		const c = lectureCoverage([marker, quiz("q1", "check", "t1"), refused], [job([1, 2, 3, 4], { status: "error" }, "PDF failed: the reader crashed")])!;
		assert.equal(c.readPages, 0);
		assert.equal(c.lectures[0]!.topics[0]!.checks, 0);
	});

	it("refuses a lecture read without pages or with too many; other PDFs are free", () => {
		const c = lectureCoverage([marker], [])!;
		assert.match(lectureReadProblem(c, { path: PATH })!, /needs `pages`/);
		assert.match(lectureReadProblem(c, { path: PATH, pages: "1-16" })!, /at most 15/);
		assert.equal(lectureReadProblem(c, { path: PATH, pages: "1-15" }), null);
		assert.equal(lectureReadProblem(c, { path: "/other.pdf" }), null);
	});

	it("refuses a question on unread or foreign pages and waits for a running reader", () => {
		const c = lectureCoverage([marker], [job([1, 2])])!;
		assert.deepEqual(lectureQuestionProblems(c, { topic: "t1", pages: "1-2" }), []);
		assert.match(lectureQuestionProblems(c, { topic: "t1", pages: "3" })[0]!, /have not been read/);
		assert.match(lectureQuestionProblems(c, { topic: "t1", pages: "5" })[0]!, /outside topic/);
		assert.match(lectureQuestionProblems(c, { topic: "nope", pages: "1" })[0]!, /must be one of/);
		const running = lectureCoverage([marker], [job([1, 2]), job([], { id: "k", status: "running", result: undefined })])!;
		assert.match(lectureQuestionProblems(running, { topic: "t1", pages: "3" })[0]!, /end your turn without a question/);
		assert.deepEqual(lectureQuestionProblems(null, {}), []);
	});

	it("does not nudge for a question while a lecture is being read", () => {
		const turn = { message: { content: [{ type: "text" }], stopReason: "stop" }, newMessages: [], context: { messages: [] } };
		const tree = { nodes: [{ id: "a" }], edges: [] } as never;
		assert.equal(needsQuestionNudge({ turn, tree, done: false, nudges: 0, queued: false, reading: true }), false);
	});

	it("the real quiz tool refuses a lecture question on unread pages and asks for the source fields", async () => {
		const record = { id: "c", tree: { nodes: [{ id: "a" }], edges: [] }, messages: [marker] };
		const ctx = { chatId: "c", chatStore: { getChat: () => record } as never, jobStore: { listJobs: () => [job([1, 2])] } as never };
		const tool = teachQuizToolFor(ctx);
		assert.ok("topic" in (tool.parameters as { properties: object }).properties, "a lecture session's quiz declares the source fields");
		const base = { type: "check", nodeId: "a", question: "q", options: [{ label: "A" }, { label: "B" }], correctAnswer: "A", explanation: "e" };
		const refused = await tool.execute("q1", { ...base, topic: "t1", pages: "3" } as never);
		assert.equal((refused as { isError?: boolean }).isError, true);
		const accepted = await tool.execute("q2", { ...base, topic: "t1", pages: "2" } as never);
		assert.notEqual((accepted as { isError?: boolean }).isError, true);
	});

	it("splits a crashed read and names what is still missing", async () => {
		const seen: string[] = [];
		const read = async (spec: string): Promise<PdfResult> => {
			seen.push(spec);
			const pages = parsePageSpec(spec)!;
			if (pages.length > 2 || pages.includes(4)) return { path: PATH, question: "", brief: "PDF failed: the reader crashed", pagesRead: [], pagesConsulted: [] };
			return { path: PATH, question: "", brief: `brief ${spec}`, pagesRead: pages, pagesConsulted: pages };
		};
		const out = await readPagesWithRetry([1, 2, 3, 4], read);
		assert.deepEqual(out.pagesRead, [1, 2, 3]);
		assert.match(out.brief, /brief 1-2/);
		assert.match(out.brief, /NOT READ.*pp\. 4/);
		assert.equal(seen[0], "1-4");
	});

	it("does not retry a failure that is not a crash", async () => {
		let calls = 0;
		await readPagesWithRetry([1, 2], async () => {
			calls++;
			return { path: PATH, question: "", brief: "PDF failed: not a PDF", pagesRead: [], pagesConsulted: [] };
		});
		assert.equal(calls, 1);
	});
});
