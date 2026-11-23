/**
 * The question guard (owner, 2026-11-11: "manchmal stellt die Learnbox die Frage als Text — ich möchte sie immer als Fragemodul mit
 * Anklicken haben"). The model sometimes writes the question into its `send_to_user` text and ends the turn without calling the question
 * tool (real chat: a prediction A–D as plain text, then an empty final message) — the learner then has nothing to click and the lesson
 * cannot read an answer back. The prompt says "a question is always a tool call"; this is the net underneath: when a teach turn ends
 * with NO tool call at all while the lesson is mid-plan, the model gets ONE more call with a hidden `question-nudge` marker
 * (core/contracts/chat.ts QUESTION_NUDGE_TEXT), at most MAX_QUESTION_NUDGES times per run.
 *
 * Pure — no storage, no agent: the caller (agent/teacher-agent.ts finishTurn) reads the chat record and enqueues the marker.
 */

import type { PlanTree } from "./contracts/plan.ts";
import { planProgressLh } from "./contracts/plan.ts";
import type { LhMessage } from "./native-messages.ts";

/** Hints per run: the first may be ignored once; a second miss stays text (no endless loop). */
export const MAX_QUESTION_NUDGES = 2;

/** The slice of the loop's completed turn the decision reads (a structural subset of pi's AgentTurnContext). */
export interface GuardTurn {
	message: { content: ReadonlyArray<{ type: string; name?: string }>; stopReason?: string };
	/** The messages this run created so far (assistant messages and tool results). */
	newMessages: readonly unknown[];
	/** The whole context the run sees (the record plus this run's messages). */
	context: { messages: readonly unknown[] };
}

export interface QuestionGuardInput {
	turn: GuardTurn;
	/** The chat's saved plan tree (null before plan_init). */
	tree: PlanTree | null;
	/** The learner ticked the lesson off. */
	done: boolean;
	/** The nudges already sent in this run. */
	nudges: number;
	/** Something else is queued (a job result, a steered learner message): the run continues anyway. */
	queued: boolean;
	/** A lecture's PDF reader is still running: the lesson is rightly waiting for its pages, and the brief will wake it. */
	reading?: boolean;
}

/** Did the run itself call plan_init (the plan was presented in THIS run)? Presenting the plan legitimately ends the turn without a
 *  question: the learner's next message is the go-ahead or a change request. */
function planPresentedInRun(newMessages: readonly unknown[]): boolean {
	for (const m of newMessages) {
		if ((m as { role?: string }).role !== "assistant") continue;
		const content = (m as { content?: unknown }).content;
		if (!Array.isArray(content)) continue;
		if (content.some((b: { type?: string; name?: string }) => b?.type === "toolCall" && b.name === "plan_init")) return true;
	}
	return false;
}

/**
 * Should this just-finished turn get a hidden "pose the question as a module" hint?
 * Yes only when ALL hold: the turn ended with a clean stop and NO tool call (a tool call — send_to_user, a question, a job — continues
 * or ends the run on its own), the lesson has a plan with steps not yet through (reached < total), the learner has not ticked it
 * off, the plan was not just presented in this run, nothing else is queued, and fewer than MAX_QUESTION_NUDGES were sent.
 */
export function needsQuestionNudge(input: QuestionGuardInput): boolean {
	const { turn, tree, done, nudges, queued, reading } = input;
	if (done || queued || reading || nudges >= MAX_QUESTION_NUDGES) return false;
	if (turn.message.stopReason !== "stop") return false;
	if (turn.message.content.some((block) => block.type === "toolCall")) return false;
	if (!tree || tree.nodes.length === 0) return false;
	if (planPresentedInRun(turn.newMessages)) return false;
	const { reached, total } = planProgressLh(tree, turn.context.messages as readonly LhMessage[]);
	return reached < total;
}
