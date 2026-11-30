import { refusedCallIds } from "./lecture-coverage.ts";

/**
 * The limits of the opening assessment (question rules, 2026-11-30): at most six graded questions, in a lecture session at most one per
 * topic, never a follow-up. The app counts them in the record, because a limit written into the prompt alone did not hold.
 */
export const MAX_ASSESSMENT_QUESTIONS = 6;

/** The names a graded assessment question has been recorded under (old records used the teaching names). */
const GRADED = ["probe", "recall", "quiz", "explain"];

/** The topics of the assessment questions asked so far (accepted calls only), without the call being checked. */
function askedTopics(messages: readonly unknown[], toolCallId: string): unknown[] {
	const refused = refusedCallIds(messages);
	const out: unknown[] = [];
	for (const m of messages as ReadonlyArray<{ role?: string; content?: unknown }>) {
		if (m.role !== "assistant" || !Array.isArray(m.content)) continue;
		for (const block of m.content as Array<{ type?: string; id?: string; name?: string; arguments?: { topic?: unknown } }>) {
			if (block.type !== "toolCall" || !GRADED.includes(block.name ?? "") || block.id === toolCallId || refused.has(block.id ?? "")) continue;
			out.push(block.arguments?.topic);
		}
	}
	return out;
}

/**
 * Why another assessment question may not be posed; [] = it may. `lectureTopics` are the topic ids of a lecture session and null for
 * any other lesson, where only the number of questions can be checked.
 */
export function assessmentQuestionProblems(messages: readonly unknown[], toolCallId: string, lectureTopics: readonly string[] | null, topic: unknown): string[] {
	const asked = askedTopics(messages, toolCallId);
	if (asked.length >= MAX_ASSESSMENT_QUESTIONS) {
		return [`The assessment has had its ${MAX_ASSESSMENT_QUESTIONS} questions, the most it may have. Do not ask another: conclude with probe_done now and record the other strands as not measured.`];
	}
	if (!lectureTopics) return [];
	if (typeof topic !== "string" || !lectureTopics.includes(topic)) {
		return [`\`topic\` must be one of this session's lecture topics (${lectureTopics.slice(0, 8).join(", ")}${lectureTopics.length > 8 ? ", …" : ""}).`];
	}
	if (asked.includes(topic)) {
		return [`Topic ${topic} already had its assessment question. No follow-ups: ask about a topic that has none, or conclude with probe_done.`];
	}
	return [];
}
