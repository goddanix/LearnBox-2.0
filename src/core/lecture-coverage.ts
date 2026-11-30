import type { JobRecord, PdfResult, PdfToolInput } from "./contracts/jobs.ts";
import type { LectureContextData } from "./contracts/library.ts";

/**
 * What a lecture session has really covered (Learnbox 2.0, 2026-11, the learner's exam-prep rule after the Bio midterm: a crashed
 * reader left 50 of 200 pages unread and nobody noticed). Pure and derived on every call from the two records that already exist: the
 * session's PDF jobs say which pages were READ (`pagesRead`, never search snippets), and its quiz/explain calls say which topics were
 * CHECKED and from which pages. A topic is covered when all its pages are read and it has at least one check.
 */

/** The most pages one lecture read may ask for: a reader on 71 pages hit the 10-minute limit and delivered nothing. */
export const MAX_LECTURE_READ_PAGES = 15;

export interface CoverageTopic {
	/** What the tools call it: `t3`, or `L2:t3` when the session has several lectures. */
	key: string;
	id: string;
	title: string;
	pageStart: number;
	pageEnd: number;
	unreadPages: number[];
	checks: number;
	covered: boolean;
}

/**
 * A check the learner got wrong (question rules, 2026-11-30): `waiting` for its one re-ask, `open` once the re-ask was wrong too. The
 * app can tell only for multiple choice (and for "I don't know"): free recall is graded in the teacher's reply.
 */
export interface MissedPoint {
	topic: string;
	pages: number[];
	question: string;
	state: "waiting" | "open";
}

export interface CoverageLecture {
	id: string;
	title: string;
	path: string;
	/** The pages of the chosen topics. */
	pages: number[];
	readPages: number[];
	unreadPages: number[];
	topics: CoverageTopic[];
}

export interface LectureCoverage {
	lectures: CoverageLecture[];
	/** A PDF reader of this session is still running. */
	reading: boolean;
	totalPages: number;
	readPages: number;
	totalTopics: number;
	coveredTopics: number;
	/** Wrongly answered checks that are not settled yet. They do not stop a lesson from being complete. */
	missed: MissedPoint[];
	complete: boolean;
}

/** The answer of `GET /api/chats/[id]/lecture-coverage`: the coverage without file paths. */
export type LectureCoverageView = Omit<LectureCoverage, "lectures"> & { lectures: Array<Omit<CoverageLecture, "path">> };

interface MessageLike {
	role?: string;
	customType?: string;
	content?: unknown;
	details?: unknown;
	toolCallId?: string;
	isError?: boolean;
}

/** "12-15, 18" → [12, 13, 14, 15, 18]; anything else → null. */
export function parsePageSpec(spec: unknown): number[] | null {
	if (typeof spec !== "string" || spec.trim() === "") return null;
	const pages = new Set<number>();
	for (const part of spec.split(",")) {
		const m = /^\s*(?:pp?\.?\s*)?(\d+)(?:\s*[-–]\s*(\d+))?\s*$/i.exec(part);
		if (!m) return null;
		const from = Number(m[1]);
		const to = m[2] === undefined ? from : Number(m[2]);
		if (from < 1 || to < from || to - from > 5000) return null;
		for (let p = from; p <= to; p++) pages.add(p);
	}
	return [...pages].sort((a, b) => a - b);
}

/** [12, 13, 14, 18] → "12-14, 18". */
export function pageRanges(pages: readonly number[]): string {
	const sorted = [...new Set(pages)].sort((a, b) => a - b);
	const out: string[] = [];
	for (let i = 0; i < sorted.length; i++) {
		const from = sorted[i]!;
		while (sorted[i + 1] === sorted[i]! + 1) i++;
		out.push(from === sorted[i] ? String(from) : `${from}-${sorted[i]}`);
	}
	return out.join(", ");
}

/** The lectures of a session with their paths. The UI payload has no paths; the marker's model-facing text has them in the same order. */
function sessionLectures(messages: readonly unknown[]): Array<LectureContextData["lectures"][number] & { path: string }> {
	const marker = (messages as readonly MessageLike[]).find((m) => m.role === "custom" && m.customType === "lecture-context");
	if (!marker) return [];
	const lectures = (marker.details as LectureContextData | null)?.lectures ?? [];
	const text = typeof marker.content === "string" ? marker.content : "";
	const paths = [...text.matchAll(/read it with the pdf tool, path: (.+)$/gm)].map((m) => m[1]!.trim());
	return lectures.map((l, i) => ({ ...l, path: paths[i] ?? "" }));
}

/** The ids of the tool calls that were refused (an error result): such a question was never asked. */
export function refusedCallIds(messages: readonly unknown[]): Set<string> {
	return new Set((messages as readonly MessageLike[]).filter((m) => m.role === "toolResult" && m.isError && m.toolCallId).map((m) => m.toolCallId!));
}

interface AskedQuestion {
	id: string;
	name: string;
	type: unknown;
	topic: unknown;
	pages: unknown;
	question: unknown;
	retry: boolean;
}

/** The question calls the tools accepted (a refused call has an error result; a pending one has no result yet). */
function acceptedQuestions(messages: readonly unknown[]): AskedQuestion[] {
	const refused = refusedCallIds(messages);
	const out: AskedQuestion[] = [];
	for (const m of messages as readonly MessageLike[]) {
		if (m.role !== "assistant" || !Array.isArray(m.content)) continue;
		for (const block of m.content as Array<{ type?: string; id?: string; name?: string; arguments?: { type?: unknown; topic?: unknown; pages?: unknown; question?: unknown; retry?: unknown } }>) {
			if (block.type !== "toolCall" || (block.name !== "quiz" && block.name !== "explain") || (block.id && refused.has(block.id))) continue;
			const args = block.arguments;
			out.push({ id: block.id ?? "", name: block.name, type: args?.type, topic: args?.topic, pages: args?.pages, question: args?.question, retry: args?.retry === true || args?.retry === "true" });
		}
	}
	return out;
}

/** How the learner's answer to a call came out; null = not answered (or skipped). A free-recall answer counts as wrong only as "I don't know". */
function outcomeOf(messages: readonly unknown[], question: AskedQuestion): "right" | "wrong" | null {
	const result = (messages as readonly MessageLike[]).find((m) => m.role === "toolResult" && !m.isError && m.toolCallId === question.id);
	const answer = result?.details as { dismissed?: unknown; dontKnow?: unknown; correct?: unknown } | null | undefined;
	if (!answer || answer.dismissed === true) return null;
	if (answer.dontKnow === true) return "wrong";
	return question.name === "quiz" && answer.correct === false ? "wrong" : "right";
}

/** The checks that were answered wrongly and are not settled: a re-ask (`retry`) on the same topic and pages settles or opens a miss. */
function missedPoints(messages: readonly unknown[], questions: readonly AskedQuestion[]): MissedPoint[] {
	const points: MissedPoint[] = [];
	for (const q of questions) {
		if (q.type === "predict" || typeof q.topic !== "string") continue;
		const pages = parsePageSpec(q.pages) ?? [];
		const outcome = outcomeOf(messages, q);
		const earlier = q.retry ? points.findIndex((p) => p.state === "waiting" && p.topic === q.topic && p.pages.some((n) => pages.includes(n))) : -1;
		if (earlier >= 0) {
			if (outcome === "wrong") points[earlier]!.state = "open";
			else if (outcome === "right") points.splice(earlier, 1);
		} else if (outcome === "wrong") {
			points.push({ topic: q.topic, pages, question: typeof q.question === "string" ? q.question : "", state: "waiting" });
		}
	}
	return points;
}

/** The session's coverage, or null when it is not a lecture session. */
export function lectureCoverage(messages: readonly unknown[], jobs: readonly JobRecord[]): LectureCoverage | null {
	const lectures = sessionLectures(messages);
	if (lectures.length === 0) return null;
	const pdfJobs = jobs.filter((j) => j.kind === "pdf");
	const questions = acceptedQuestions(messages);
	const several = lectures.length > 1;

	const out: CoverageLecture[] = lectures.map((lecture, index) => {
		const read = new Set<number>();
		for (const job of pdfJobs) {
			const result = job.result as PdfResult | undefined;
			if (result?.path === lecture.path && !/^PDF failed/i.test(result.brief ?? "")) for (const p of result.pagesRead ?? []) read.add(p);
		}
		const topics = lecture.topics.map((t): CoverageTopic => {
			const key = several ? `L${index + 1}:${t.id}` : t.id;
			const unreadPages: number[] = [];
			for (let p = t.pageStart; p <= t.pageEnd; p++) if (!read.has(p)) unreadPages.push(p);
			const checks = questions.filter((q) => q.topic === key && q.type !== "predict").length;
			return { key, id: t.id, title: t.title, pageStart: t.pageStart, pageEnd: t.pageEnd, unreadPages, checks, covered: unreadPages.length === 0 && checks > 0 };
		});
		const pages = [...new Set(topics.flatMap((t) => Array.from({ length: t.pageEnd - t.pageStart + 1 }, (_, i) => t.pageStart + i)))].sort((a, b) => a - b);
		return { id: lecture.id, title: lecture.title, path: lecture.path, pages, readPages: pages.filter((p) => read.has(p)), unreadPages: pages.filter((p) => !read.has(p)), topics };
	});

	const totalPages = out.reduce((n, l) => n + l.pages.length, 0);
	const readPages = out.reduce((n, l) => n + l.readPages.length, 0);
	const all = out.flatMap((l) => l.topics);
	const coveredTopics = all.filter((t) => t.covered).length;
	return {
		lectures: out,
		reading: pdfJobs.some((j) => j.status === "running"),
		totalPages,
		readPages,
		totalTopics: all.length,
		coveredTopics,
		missed: missedPoints(messages, questions),
		complete: readPages === totalPages && coveredTopics === all.length,
	};
}

/** The coverage for the screen: no file paths leave the server. */
export function coverageView(coverage: LectureCoverage): LectureCoverageView {
	return { ...coverage, lectures: coverage.lectures.map(({ path: _path, ...rest }) => rest) };
}

/** Why a read of a lecture PDF must be asked differently; null = fine (also for any PDF that is not one of the session's lectures). */
export function lectureReadProblem(coverage: LectureCoverage | null, input: Pick<PdfToolInput, "path" | "pages">): string | null {
	const lecture = coverage?.lectures.find((l) => l.path === input.path.trim());
	if (!lecture) return null;
	const pages = parsePageSpec(input.pages);
	if (!pages) return `Reading a lecture needs \`pages\` (for example "12-18"). Still unread: ${pageRanges(lecture.unreadPages) || "none"}.`;
	if (pages.length > MAX_LECTURE_READ_PAGES) return `Read at most ${MAX_LECTURE_READ_PAGES} pages per call (asked for ${pages.length}); dispatch the next part when this one has arrived.`;
	return null;
}

/** Why a graded question may not be posed yet; [] = it may. Only for lecture sessions. */
export function lectureQuestionProblems(coverage: LectureCoverage | null, input: { topic?: unknown; pages?: unknown }): string[] {
	if (!coverage) return [];
	const topics = coverage.lectures.flatMap((l) => l.topics);
	const topic = topics.find((t) => t.key === input.topic);
	if (!topic) return [`\`topic\` must be one of this session's lecture topics (${topics.slice(0, 8).map((t) => t.key).join(", ")}${topics.length > 8 ? ", …" : ""}).`];
	const pages = parsePageSpec(input.pages);
	if (!pages) return [`\`pages\` must name the slides this question comes from, inside pp. ${topic.pageStart}-${topic.pageEnd} (for example "${topic.pageStart}").`];
	const outside = pages.filter((p) => p < topic.pageStart || p > topic.pageEnd);
	if (outside.length > 0) return [`Pages ${pageRanges(outside)} are outside topic ${topic.key} (pp. ${topic.pageStart}-${topic.pageEnd}).`];
	const unread = pages.filter((p) => topic.unreadPages.includes(p));
	if (unread.length === 0) return [];
	return [
		coverage.reading
			? `Pages ${pageRanges(unread)} have not arrived yet and a PDF reader is still running. Do not ask now: end your turn without a question; the brief wakes the lesson.`
			: `Pages ${pageRanges(unread)} have not been read. Dispatch \`pdf\` with those pages, end your turn, and teach them from the brief before asking.`,
	];
}

/** The coverage as the teacher reads it (the `lecture_coverage` tool). */
export function coverageText(coverage: LectureCoverage | null): string {
	if (!coverage) return "This session has no lecture context.";
	const lines = [`Pages read: ${coverage.readPages}/${coverage.totalPages}. Topics covered (all pages read and at least one check): ${coverage.coveredTopics}/${coverage.totalTopics}.`];
	if (coverage.reading) lines.push("A PDF reader is still running.");
	for (const lecture of coverage.lectures) {
		const open = lecture.topics.filter((t) => !t.covered);
		lines.push("", `${lecture.title}: ${open.length === 0 ? "everything covered." : "still open:"}`);
		for (const t of open) {
			const gaps = [t.unreadPages.length > 0 ? `unread pp. ${pageRanges(t.unreadPages)}` : "", t.checks === 0 ? "no check yet" : ""].filter(Boolean).join(", ");
			lines.push(`- [${t.key}] ${t.title} (pp. ${t.pageStart}-${t.pageEnd}): ${gaps}`);
		}
	}
	const listed = (state: MissedPoint["state"], heading: string) => {
		const points = coverage.missed.filter((p) => p.state === state);
		if (points.length === 0) return;
		lines.push("", heading);
		for (const p of points) lines.push(`- [${p.topic}] p. ${pageRanges(p.pages)}: ${p.question.replace(/\s+/g, " ").slice(0, 200)}`);
	};
	listed("waiting", "Missed, waiting for their one re-ask (same topic and pages, retry: true):");
	listed("open", "Missed twice, open (tell the learner; do not ask again):");
	return lines.join("\n");
}
