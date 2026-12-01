/**
 * Pictures from the lecture script inside a lesson (src/core/lesson-figures.ts and its place in the view): the teacher
 * places a figure by reference, the app adds the figure of a cited page the teacher showed none for, and an answered
 * question brings the figure of its pages — never before the answer.
 */

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { buildSubagentSteer, type PdfResult } from "../src/core/contracts/jobs.ts";
import type { LectureFigure, SessionLecture } from "../src/core/contracts.ts";
import {
	citedPages,
	cutClinicalBox,
	figureLabels,
	figureListText,
	figureName,
	figureRefsAsText,
	parseFigureName,
	splitFigureRefs,
} from "../src/core/lesson-figures.ts";
import { mobileRoute } from "../src/core/mobile.ts";
import * as natives from "../src/core/native-messages.ts";
import { messageMarkdown } from "../src/core/session-markdown.ts";
import { projectView } from "../src/core/view.ts";

const lecture = (id: string, title: string, pageStart: number, pageEnd: number): SessionLecture => ({
	id,
	title,
	fileName: `${title}.pdf`,
	pages: 40,
	path: `/data/library/${id}/source.pdf`,
	topics: [{ id: "t1", title: "All", summary: "", pageStart, pageEnd, depth: "overview" } as SessionLecture["topics"][number]],
});

const fig = (lec: string, page: number, n = 1, labels: string[] = []): LectureFigure => ({ lecture: lec, page, n, labels });

const read = (id: string, figures: LectureFigure[]): never =>
	buildSubagentSteer(
		{ id, kind: "pdf", toolCallId: `call-${id}` },
		{ path: "/data/library/lec_a/source.pdf", question: "q", brief: "Brief.", pagesRead: figures.map((f) => f.page), pagesConsulted: [], figures } as PdfResult,
	) as never;

const assistant = (id: string, content: unknown[]): never =>
	({
		id,
		role: "assistant",
		content,
		api: "openai-completions",
		provider: "openrouter",
		model: "test",
		usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
		stopReason: "stop",
		timestamp: 1,
	}) as never;

const says = (id: string, text: string): never => assistant(id, [{ type: "text", text }]);
const plans = (id: string): never => assistant(id, [{ type: "toolCall", id: `${id}-plan`, name: "plan_init", arguments: {} }]);

/** The parts of the whole view (turns of one teacher message in a row share a view message). */
const parts = (messages: never[]) => projectView(messages).flatMap((m) => m.parts);

/** The figures one teacher message shows, in order (its part ids carry its message id). */
const shown = (messages: never[], id: string): string[] =>
	parts(messages)
		.filter((p) => p.type === "lesson-figures" && String(p.id).startsWith(`${id}-`))
		.flatMap((p) => (p.data as Array<{ lecture: string; page: number; n: number }>).map(figureName));

const pick = (...lectures: SessionLecture[]): never => natives.newLectureContextMessage(lectures) as never;

describe("figure references", () => {
	it("cuts a message at its references and keeps the caption", () => {
		assert.deepEqual(splitFigureRefs("Look here.\n![The base](figure:lec_a/12/2)\nSee the foramen."), [
			{ kind: "text", text: "Look here.\n" },
			{ kind: "figure", caption: "The base", lecture: "lec_a", page: 12, n: 2 },
			{ kind: "text", text: "\nSee the foramen." },
		]);
	});

	it("hides a reference that is still being written, but only while streaming", () => {
		for (const tail of ["![", "![The ba", "![The base]", "![The base](fig", "![The base](figure:lec_a/1"]) {
			assert.deepEqual(splitFigureRefs(`Text. ${tail}`, true), [{ kind: "text", text: "Text. " }], tail);
			assert.deepEqual(splitFigureRefs(`Text. ${tail}`), [{ kind: "text", text: `Text. ${tail}` }], tail);
		}
	});

	it("becomes a short note where pictures cannot be shown", () => {
		assert.equal(figureRefsAsText("![The base](figure:lec_a/12/2)"), "*[Figure, p. 12: The base]*");
		assert.equal(figureRefsAsText("![](figure:lec_a/3/1)"), "*[Figure, p. 3]*");
		assert.match(messageMarkdown(says("a1", "Here.\n![The base](figure:lec_a/12/2)"), "a1", false)!, /\*\[Figure, p\. 12: The base\]\*/);
	});

	it("reads the pages a text cites", () => {
		assert.deepEqual(citedPages("See p. 12, 3 of them, then pages 14 and 15, page 2-3 (p.7)."), [12, 14, 15, 2, 3, 7]);
		assert.deepEqual(citedPages("No page here, step 4."), []);
	});

	it("names a figure in one address segment", () => {
		assert.deepEqual(parseFigureName("lec_a.12.2"), { lecture: "lec_a", page: 12, n: 2 });
		for (const bad of ["lec_a.0.1", "lec_a.1", "../x.1.1", "lec_a.1.1.1", "a/b.1.1"]) assert.equal(parseFigureName(bad), null, bad);
		const id = "chat_mhx4k2_1a2b3c4d";
		assert.equal(mobileRoute("GET", `/api/phone/lesson/${id}/figure/lec_a.12.2`), "device");
		assert.equal(mobileRoute("POST", `/api/phone/lesson/${id}/figure/lec_a.12.2`), "deny");
		assert.equal(mobileRoute("GET", `/api/phone/lesson/${id}/figure/source.pdf`), "deny");
		assert.equal(mobileRoute("GET", `/api/phone/lesson/${id}/figure`), "deny");
	});
});

describe("what the teacher is told", () => {
	it("lists each figure with its reference and the names printed in it", () => {
		const text = figureListText([fig("lec_a", 12, 1, ["Clivus", "Sella"]), fig("lec_a", 13)]);
		assert.ok(text.startsWith("Figures found on these pages."));
		assert.ok(text.includes("- p. 12: ![caption](figure:lec_a/12/1)\n  names in it: Clivus, Sella\n- p. 13: ![caption](figure:lec_a/13/1)"));
		assert.equal(figureListText([]), "");
		assert.ok((read("j1", [fig("lec_a", 12)]) as { content: string }).content.includes("figure:lec_a/12/1"));
	});

	it("cuts the clinical box at the foot of a figure", () => {
		const box: [number, number, number, number] = [0.1, 0.1, 0.9, 0.9];
		const lines = [{ text: "Clinical box 38.1", bbox: [0.2, 0.6, 0.5, 0.63] as [number, number, number, number] }];
		assert.deepEqual(cutClinicalBox(box, lines), [0.1, 0.1, 0.9, 0.59]);
		assert.deepEqual(cutClinicalBox(box, []), box);
		assert.equal(cutClinicalBox(box, [{ ...lines[0]!, bbox: [0.2, 0.15, 0.5, 0.18] }]), null, "nothing worth showing is left");
		const inside = (text: string) => ({ text, bbox: [0.2, 0.2, 0.4, 0.23] as [number, number, number, number], inFigure: true });
		assert.deepEqual(figureLabels(box, [inside("Clivus"), inside("Clivus"), inside("12"), inside("Fig. 3.1 Base"), { ...inside("Outside"), inFigure: false }]), ["Clivus"]);
	});
});

describe("figures in the lesson", () => {
	const one = lecture("lec_a", "Skull", 1, 30);

	it("shows the figure the teacher placed, where it was placed", () => {
		const mine = parts([pick(one), read("j1", [fig("lec_a", 12)]), says("a1", "Before.\n![Base](figure:lec_a/12/1)\nAfter.")]).filter((p) => String(p.id).startsWith("a1-"));
		assert.deepEqual(mine.map((p) => p.type), ["text", "lesson-figures", "text"]);
		assert.deepEqual(mine[1]!.data, [{ lecture: "lec_a", page: 12, n: 1, caption: "Base", title: "Skull" }]);
	});

	it("shows nothing for a reference to a figure that does not exist", () => {
		const mine = parts([pick(one), says("a1", "![Made up](figure:lec_a/99/1)")]).filter((p) => String(p.id).startsWith("a1-"));
		assert.deepEqual(mine, []);
	});

	it("adds the figure of a cited page once, from the lesson plan on only", () => {
		const messages = [
			pick(one),
			read("j1", [fig("lec_a", 12), fig("lec_a", 13), fig("lec_a", 13, 2), fig("lec_a", 14)]),
			says("early", "Think of p. 12 first."),
			plans("p"),
			says("a1", "The clivus (p. 12) and more on pages 13 and 14."),
			says("a2", "Again p. 12 and p. 14."),
		] as never[];
		assert.deepEqual(shown(messages, "early"), [], "never during the opening assessment");
		assert.deepEqual(shown(messages, "a1"), ["lec_a.12.1", "lec_a.13.1"], "at most two");
		assert.deepEqual(shown(messages, "a2"), ["lec_a.14.1"], "a shown figure is not added again");
	});

	it("adds nothing beside a figure the teacher placed", () => {
		const messages = [pick(one), read("j1", [fig("lec_a", 12), fig("lec_a", 13)]), plans("p"), says("a1", "p. 13:\n![x](figure:lec_a/12/1)")] as never[];
		assert.deepEqual(shown(messages, "a1"), ["lec_a.12.1"]);
	});

	it("with several scripts adds only pages that belong to one of them", () => {
		const two = lecture("lec_b", "Joints", 20, 40);
		const messages = [pick(one, two), read("j1", [fig("lec_a", 12), fig("lec_a", 25), fig("lec_b", 25), fig("lec_b", 35)]), plans("p"), says("a1", "pages 25, 12 and 35")] as never[];
		assert.deepEqual(shown(messages, "a1"), ["lec_a.12.1", "lec_b.35.1"]);
	});

	it("shows the figure of a question's pages only after it was answered", () => {
		const call = assistant("a1", [{ type: "toolCall", id: "q1", name: "quiz", arguments: { question: "Which?", pages: "25", topic: "L2:t1" } }]);
		const base = [pick(one, lecture("lec_b", "Joints", 20, 40)), read("j1", [fig("lec_a", 25), fig("lec_b", 25)]), plans("p"), call] as never[];
		const part = (messages: never[]) => parts(messages).find((p) => p.type === "tool-quiz")!;
		assert.equal(part(base).figures, undefined);
		const answer = (details: unknown): never => ({ role: "toolResult", toolCallId: "q1", toolName: "quiz", content: [], details, isError: false, timestamp: 2 }) as never;
		const answered = part([...base, answer({ kind: "quiz", questionText: "Which?", answers: [] })]);
		assert.deepEqual((answered.figures as Array<{ lecture: string }>).map((f) => f.lecture), ["lec_b"], "the question's own lecture");
		assert.equal(part([...base, answer({ kind: "quiz", dismissed: true, questionText: "Which?", answers: [] })]).figures, undefined);
	});
});
