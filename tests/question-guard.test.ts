/** The question guard (owner, 2026-11-11): a teach turn that ends without any tool call mid-lesson gets a hidden nudge so the question
 * arrives as a module, never as text. Closed-network synthetic fixtures only (scripted faux engine, scratch data dir). */
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { after, describe, it } from "node:test";
import { createFauxCore, fauxAssistantMessage, fauxText, fauxToolCall, type FauxResponseStep } from "@earendil-works/pi-ai";
import type { PiEngine } from "../src/agent/models.ts";
import type { LhMessage } from "../src/core/native-messages.ts";

const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "lh-question-guard-"));
const originalEnv = process.env;
const originalFetch = globalThis.fetch;
process.env = {
	...(originalEnv.NODE_TEST_CONTEXT ? { NODE_TEST_CONTEXT: originalEnv.NODE_TEST_CONTEXT } : {}),
	...(originalEnv.NODE_OPTIONS ? { NODE_OPTIONS: originalEnv.NODE_OPTIONS } : {}),
	NODE_ENV: "test",
	LH_DATA_DIR: path.join(scratch, "data"),
	LH_AUTH_FILE: path.join(scratch, "auth.json"),
	HOME: path.join(scratch, "home"),
};
globalThis.fetch = async () => { throw new Error("CLOSED: unexpected network request"); };
after(() => {
	process.env = originalEnv;
	globalThis.fetch = originalFetch;
	fs.rmSync(scratch, { recursive: true, force: true });
});

const { createTeacherAgent } = await import("../src/agent/teacher-agent.ts");
const { MAX_QUESTION_NUDGES, needsQuestionNudge } = await import("../src/core/question-guard.ts");
const { QUESTION_NUDGE_TEXT } = await import("../src/core/contracts/chat.ts");
const { SEND_TO_USER_TOOL, asAgentMessages, newQuestionNudgeMessage, newUserMessage, nativeInputCause, toLlmMessages } = await import("../src/core/native-messages.ts");
const { createTree } = await import("../src/core/plan-tree.ts");
const { projectView } = await import("../src/core/view.ts");
const { chatStore } = await import("../src/store/chats.ts");
const { jobStore } = await import("../src/store/jobs.ts");
const { runPiTurn } = await import("../src/server/pi/ui-stream.ts");
const { persistTurn } = await import("../src/server/turn-service.ts");
const { SessionModel } = await import("../components/session-core.ts");

function scripted(steps: FauxResponseStep[]) {
	const faux = createFauxCore({ provider: "anthropic", models: [{ id: "claude-opus-5-5" }] });
	faux.setResponses(steps);
	const engine: PiEngine = { model: faux.getModel(), streamFn: faux.streamSimple };
	return { engine, faux };
}

const outputCall = (message: string, id = "send-1") => ({ type: "toolCall" as const, id, name: SEND_TO_USER_TOOL, arguments: { message } });
const textTurn = (text: string) => fauxAssistantMessage([fauxText(text)]);
const sendTurn = (message: string) => fauxAssistantMessage([outputCall(message)], { stopReason: "toolUse" });
const quizCall = (nodeId: string) =>
	fauxToolCall("quiz", {
		type: "check", nodeId, question: "Which of these is right?",
		options: [{ label: "One", value: "1" }, { label: "Two", value: "2" }],
		correctAnswer: "1", explanation: "Because.",
	}, { id: `quiz-${nodeId}` });

/** A lesson in the record: the plan tree saved, the learner's opening message there. */
function lesson(nodeIds: string[] = ["a", "b"]) {
	const chat = chatStore.createChat("Synthetic question guard");
	chatStore.saveTree(chat.id, createTree(nodeIds.map((id) => ({ id, title: id.toUpperCase() })), []));
	const user = newUserMessage("Teach me.");
	chatStore.saveMessages(chat.id, [user]);
	return { chat, user };
}

function teacher(chatId: string, engine: PiEngine, messages: LhMessage[]) {
	return createTeacherAgent({ chatId, chatStore, jobStore, spawn: () => {} }, { engine, messages: asAgentMessages(messages) });
}

const nudgesIn = (agent: { state: { messages: readonly unknown[] } }) =>
	agent.state.messages.filter((m) => (m as { customType?: string }).customType === "question-nudge");

describe("needsQuestionNudge (pure decision)", () => {
	const tree = createTree([{ id: "a", title: "A" }, { id: "b", title: "B" }], []);
	const stopTurn = (extra: Record<string, unknown> = {}) => ({
		message: { content: [{ type: "text" }], stopReason: "stop", ...extra },
		newMessages: [] as unknown[],
		context: { messages: [] as unknown[] },
	});
	const base = { tree, done: false, nudges: 0, queued: false };

	it("nudges a no-tool stop mid-plan", () => {
		assert.equal(needsQuestionNudge({ ...base, turn: stopTurn() }), true);
	});

	it("stays quiet when any condition fails", () => {
		assert.equal(needsQuestionNudge({ ...base, turn: stopTurn({ content: [{ type: "toolCall", name: "send_to_user" }] }) }), false, "a tool call continues the run itself");
		assert.equal(needsQuestionNudge({ ...base, turn: stopTurn({ stopReason: "error" }) }), false);
		assert.equal(needsQuestionNudge({ ...base, turn: stopTurn({ stopReason: "aborted" }) }), false);
		assert.equal(needsQuestionNudge({ ...base, turn: stopTurn({ stopReason: "length" }) }), false);
		assert.equal(needsQuestionNudge({ ...base, turn: stopTurn(), done: true }), false, "ticked off");
		assert.equal(needsQuestionNudge({ ...base, turn: stopTurn(), queued: true }), false, "something else is queued");
		assert.equal(needsQuestionNudge({ ...base, turn: stopTurn(), tree: null }), false, "no plan yet");
		assert.equal(needsQuestionNudge({ ...base, turn: stopTurn(), tree: createTree([], []) }), false, "empty plan");
		assert.equal(needsQuestionNudge({ ...base, turn: stopTurn(), nudges: MAX_QUESTION_NUDGES }), false, "budget spent");
	});

	it("stays quiet once every step has been reached, and when the plan was presented in this run", () => {
		const asked = (nodeId: string) => ({ role: "assistant", content: [{ type: "toolCall", name: "quiz", arguments: { nodeId } }] });
		const done = { ...stopTurn(), context: { messages: [asked("a"), asked("b")] } };
		assert.equal(needsQuestionNudge({ ...base, turn: done }), false, "plan through");
		const midway = { ...stopTurn(), context: { messages: [asked("a")] } };
		assert.equal(needsQuestionNudge({ ...base, turn: midway }), true, "one of two reached");
		const presented = { ...stopTurn(), newMessages: [{ role: "assistant", content: [{ type: "toolCall", name: "plan_init" }] }] };
		assert.equal(needsQuestionNudge({ ...base, turn: presented }), false, "presenting the plan ends the turn legitimately");
	});
});

describe("the hidden marker", () => {
	it("is model-facing user text, neutral for the request cause, and invisible in the view", () => {
		const marker = newQuestionNudgeMessage();
		assert.equal(marker.customType, "question-nudge");
		assert.equal(marker.display, false);
		assert.equal(nativeInputCause(marker as never, []), "neutral");
		const llm = toLlmMessages([marker as never]);
		assert.equal(llm.length, 1);
		assert.equal(llm[0]!.role, "user");
		assert.deepEqual(llm[0]!.content, [{ type: "text", text: QUESTION_NUDGE_TEXT }]);
		assert.deepEqual(projectView([marker as unknown as LhMessage]), []);
	});
});

describe("the guard in a scripted teacher run", () => {
	it("a question written as text gets ONE hidden nudge, and the model's question tool call ends the run", async () => {
		const { chat, user } = lesson();
		let nudgeSeen = false;
		const { engine, faux } = scripted([
			sendTurn("Here is the idea. Which is right: A, B, C or D?"),
			textTurn("Over to you."),
			(context) => {
				const last = context.messages.at(-1);
				nudgeSeen = last?.role === "user" && JSON.stringify(last.content).includes(QUESTION_NUDGE_TEXT);
				return fauxAssistantMessage([quizCall("a")], { stopReason: "toolUse" });
			},
			textTurn("Premature continuation must not run."),
		]);
		const agent = teacher(chat.id, engine, [user]);
		await agent.prompt("Go on.");
		assert.equal(faux.state.callCount, 3, "send_to_user, the text-only stop, then ONE nudged call");
		assert.ok(nudgeSeen, "the model read the nudge as the last user message");
		assert.equal(nudgesIn(agent).length, 1);
		const last = agent.state.messages.at(-1) as { role?: string; toolName?: string };
		assert.equal(last.role, "toolResult");
		assert.equal(last.toolName, "quiz", "the pose resolved and ended the run");
	});

	it("a model that ignores the nudge is nudged at most twice, then the run ends as text", async () => {
		const { chat, user } = lesson();
		const { engine, faux } = scripted([sendTurn("A question in prose?"), textTurn("one"), textTurn("two"), textTurn("three"), textTurn("never")]);
		const agent = teacher(chat.id, engine, [user]);
		await agent.prompt("Go on.");
		assert.equal(faux.state.callCount, 4, "send_to_user + the text turn + two nudged calls");
		assert.equal(nudgesIn(agent).length, MAX_QUESTION_NUDGES);
	});

	it("the nudge is invisible in the transcript projection", async () => {
		const { chat, user } = lesson();
		const { engine } = scripted([sendTurn("Prose."), textTurn("Hmm."), fauxAssistantMessage([quizCall("a")], { stopReason: "toolUse" })]);
		const agent = teacher(chat.id, engine, [user]);
		await agent.prompt("Go on.");
		const stamped = agent.state.messages
			.filter((m) => (m as { role?: string }).role !== "system")
			.map((m, i) => ({ ...(m as object), id: (m as { id?: string }).id ?? `m${i}` })) as unknown as LhMessage[];
		assert.ok(!JSON.stringify(projectView(stamped)).includes(QUESTION_NUDGE_TEXT));
	});

	it("no nudge once the plan is through", async () => {
		const { chat, user } = lesson(["a"]);
		const asked = { ...fauxAssistantMessage([quizCall("a")], { stopReason: "toolUse" }), id: "asked-a" } as LhMessage;
		const { engine, faux } = scripted([textTurn("That closes the lesson."), textTurn("never")]);
		const agent = teacher(chat.id, engine, [user, asked]);
		await agent.prompt("Done.");
		assert.equal(faux.state.callCount, 1);
		assert.equal(nudgesIn(agent).length, 0);
	});

	it("no nudge when the learner ticked the lesson off", async () => {
		const { chat, user } = lesson();
		chatStore.setChatDone(chat.id, true);
		const { engine, faux } = scripted([textTurn("Plain answer."), textTurn("never")]);
		const agent = teacher(chat.id, engine, [user]);
		await agent.prompt("Hi.");
		assert.equal(faux.state.callCount, 1);
	});

	it("no nudge without a plan (still planning)", async () => {
		const chat = chatStore.createChat("Synthetic no plan");
		const user = newUserMessage("Teach me.");
		chatStore.saveMessages(chat.id, [user]);
		const { engine, faux } = scripted([textTurn("Thinking about the plan."), textTurn("never")]);
		const agent = teacher(chat.id, engine, [user]);
		await agent.prompt("Go.");
		assert.equal(faux.state.callCount, 1);
	});

	it("no nudge in the run that presents the plan (the learner's go-ahead is the next message)", async () => {
		const chat = chatStore.createChat("Synthetic plan presentation");
		const user = newUserMessage("Teach me.");
		chatStore.saveMessages(chat.id, [user]);
		const { engine, faux } = scripted([
			fauxAssistantMessage([fauxToolCall("plan_init", { mermaid: "graph TD\n  a[A] --> b[B]" }, { id: "plan-1" })], { stopReason: "toolUse" }),
			textTurn("Here is the plan — shall we start?"),
			textTurn("never"),
		]);
		const agent = teacher(chat.id, engine, [user]);
		await agent.prompt("Plan it.");
		assert.equal(faux.state.callCount, 2);
		assert.equal(nudgesIn(agent).length, 0);
	});

	it("streams, persists and reloads: the nudge is saved in the record, the live view never shows it", async () => {
		const { chat, user } = lesson();
		const { engine, faux } = scripted([sendTurn("Prose before the question."), textTurn("Hmm."), fauxAssistantMessage([quizCall("a")], { stopReason: "toolUse" })]);
		const agent = teacher(chat.id, engine, [user]);
		const handle = runPiTurn({
			agent,
			updateFlushMs: 0,
			onFinish: (messages, aborted) => { persistTurn(chatStore, chat.id, 1, messages, aborted); },
		});
		const wire = await new Response(handle.subscribe()).text();
		assert.ok(wire.endsWith("data: [DONE]\n\n"));
		assert.equal(faux.state.callCount, 3);
		const saved = chatStore.getChat(chat.id)!.messages;
		assert.equal(saved.filter((m) => (m as { customType?: string }).customType === "question-nudge").length, 1, "the hint is part of the record");
		const client = new SessionModel({ chatId: chat.id, initialMessages: [user], fetch: globalThis.fetch });
		await client.consumeStream(new Response(wire));
		assert.equal(client.getState().error, null);
		const shown = JSON.stringify(client.getState().messages);
		assert.ok(!shown.includes(QUESTION_NUDGE_TEXT), "live view: no card, no line");
		assert.ok(shown.includes("Prose before the question."), "the teaching text stays");
		assert.ok(!JSON.stringify(projectView(JSON.parse(JSON.stringify(saved)))).includes(QUESTION_NUDGE_TEXT), "reload: same");
		// The next request replays the nudge as plain user text between the two assistant turns.
		const llm = toLlmMessages(asAgentMessages(saved));
		assert.ok(llm.some((m) => m.role === "user" && JSON.stringify(m.content).includes(QUESTION_NUDGE_TEXT)));
	});
});
