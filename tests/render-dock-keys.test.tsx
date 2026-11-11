/**
 * The question dock's digit keys and Space (owner, 2026-11-11): 1–9 pick an answer row directly, Space submits once an answer
 * exists (Enter keeps submitting), typing surfaces and modifier combos stay untouched. A live linkedom page; keys are dispatched
 * on the document like the browser delivers them.
 */
import { dom } from "./helpers/linkedom-page.ts";
import React, { act } from "react";
(globalThis as Record<string, unknown>).React = React;

import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import { createRoot, type Root } from "react-dom/client";
import { QuestionDock } from "../components/question-dock.tsx";
import type { QuestionAnswerData } from "../src/core/index.ts";

// linkedom has no layout: the dock scrolls the walked row into view, so give it the (no-op) method.
(dom.window.Element.prototype as unknown as { scrollIntoView: () => void }).scrollIntoView = () => {};

let root: Root | undefined;
let host: HTMLDivElement | undefined;

afterEach(async () => {
	if (root) await act(async () => root!.unmount());
	host?.remove();
	root = host = undefined;
});

const quiz = {
	type: "check",
	nodeId: "a",
	question: "Which planet is closest to the sun?",
	options: [{ label: "Venus", value: "venus" }, { label: "Mercury", value: "mercury" }, { label: "Mars", value: "mars" }, { label: "Earth", value: "earth" }],
	correctAnswer: "mercury",
	explanation: "Mercury is the innermost planet.",
};
const multi = { question: "Which are rocky?", multiSelect: true, options: [{ label: "Mercury" }, { label: "Jupiter" }, { label: "Mars" }] };

async function mount(props: { toolName: "quiz" | "ask_user_question"; input: unknown; active?: boolean }) {
	const submitted: QuestionAnswerData[] = [];
	host = document.createElement("div");
	document.body.append(host);
	root = createRoot(host);
	await act(async () =>
		root!.render(
			<QuestionDock
				toolName={props.toolName}
				toolCallId="call-1"
				input={props.input as never}
				expanded={props.active ?? true}
				onExpand={() => {}}
				onSubmit={(a) => submitted.push(a)}
			/>,
		),
	);
	return submitted;
}

const rows = () => [...document.querySelectorAll("[data-kbdrow]")] as HTMLElement[];
const checked = () => rows().map((r) => r.getAttribute("aria-checked") === "true" || r.getAttribute("aria-pressed") === "true");
/** Dispatch a key; returns whether the dock claimed it (preventDefault). */
async function press(key: string, over: Record<string, unknown> = {}, target: EventTarget = document) {
	const ev = Object.assign(new dom.window.Event("keydown", { bubbles: true, cancelable: true }), { key, ...over });
	await act(async () => { target.dispatchEvent(ev); });
	return ev.defaultPrevented;
}

describe("digit keys pick the answer rows", () => {
	it("1–N select the option rows (single select displaces), in display order", async () => {
		await mount({ toolName: "quiz", input: quiz });
		assert.equal(rows().length, 5, "four options + I don't know");
		assert.deepEqual(checked(), [false, false, false, false, false]);
		assert.equal(await press("2"), true);
		assert.deepEqual(checked(), [false, true, false, false, false]);
		await press("3");
		assert.deepEqual(checked(), [false, false, true, false, false], "single select displaces");
		await press("1");
		assert.deepEqual(checked(), [true, false, false, false, false]);
	});

	it("the digit after the last option is the trailing row (quiz: I don't know), and a digit past it is inert", async () => {
		await mount({ toolName: "quiz", input: quiz });
		assert.equal(await press("2"), true);
		assert.equal(await press("5"), true);
		assert.deepEqual(checked(), [false, false, false, false, true], "I don't know displaces the option");
		assert.equal(await press("6"), false, "no sixth row: the key is not ours");
		assert.equal(await press("9"), false);
		assert.deepEqual(checked(), [false, false, false, false, true]);
		await press("5");
		assert.deepEqual(checked(), [false, false, false, false, false], "the same digit takes I don't know back");
	});

	it("multi select: a digit toggles its row, rows coexist", async () => {
		await mount({ toolName: "ask_user_question", input: multi });
		await press("1");
		await press("3");
		assert.deepEqual(checked().slice(0, 3), [true, false, true]);
		await press("1");
		assert.deepEqual(checked().slice(0, 3), [false, false, true]);
	});

	it("an ask's trailing row is Other…: its digit selects it and focuses the field", async () => {
		await mount({ toolName: "ask_user_question", input: { question: "Pick?", options: [{ label: "A" }, { label: "B" }] } });
		assert.equal(await press("3"), true);
		const other = document.querySelector('[data-testid="other-option"]') as HTMLElement;
		assert.equal(other.getAttribute("aria-checked"), "true");
	});

	it("typing surfaces keep their digits, modifier combos are never ours", async () => {
		await mount({ toolName: "quiz", input: quiz });
		const thinking = document.querySelector('[data-testid="thinking-field"] textarea') as HTMLElement;
		assert.equal(await press("2", {}, thinking), false, "a digit typed into the thinking field is text");
		assert.deepEqual(checked(), [false, false, false, false, false]);
		assert.equal(await press("2", { ctrlKey: true }), false);
		assert.equal(await press("2", { metaKey: true }), false);
		assert.equal(await press("2", { altKey: true }), false);
		assert.deepEqual(checked(), [false, false, false, false, false]);
	});

	it("a collapsed dock is not armed", async () => {
		await mount({ toolName: "quiz", input: quiz, active: false });
		assert.equal(await press("2"), false);
		assert.deepEqual(checked(), [false, false, false, false, false]);
	});

	it("text-mode questions have no rows: digits are not ours", async () => {
		await mount({ toolName: "ask_user_question", input: { question: "Explain it." } });
		assert.equal(await press("1"), false);
	});
});

describe("Space submits", () => {
	it("Space sends once an answer is chosen — no walking needed — and carries the picked option", async () => {
		const submitted = await mount({ toolName: "quiz", input: quiz });
		await press("2");
		assert.equal(submitted.length, 0, "choosing alone does not send");
		assert.equal(await press(" "), true);
		assert.equal(submitted.length, 1);
		const picked = (submitted[0] as { answers?: unknown[] }).answers;
		assert.equal(picked?.length, 1);
	});

	it("Space does nothing without an answer and without a walked row (the page keeps scrolling)", async () => {
		const submitted = await mount({ toolName: "quiz", input: quiz });
		assert.equal(await press(" "), false);
		assert.equal(submitted.length, 0);
		assert.deepEqual(checked(), [false, false, false, false, false]);
	});

	it("before any answer Space still clicks the walked row; the next Space sends", async () => {
		const submitted = await mount({ toolName: "quiz", input: quiz });
		await press("ArrowDown");
		assert.equal(await press(" "), true);
		assert.deepEqual(checked(), [true, false, false, false, false], "the walked row was chosen");
		assert.equal(submitted.length, 0);
		assert.equal(await press(" "), true);
		assert.equal(submitted.length, 1, "now an answer exists: Space sends");
	});

	it("with an answer, Space sends even while a row is walked (it no longer toggles the walked row)", async () => {
		const submitted = await mount({ toolName: "quiz", input: quiz });
		await press("3");
		await press("ArrowDown");
		await press(" ");
		assert.equal(submitted.length, 1);
	});

	it("multi select: digits choose several, Space sends them all", async () => {
		const submitted = await mount({ toolName: "ask_user_question", input: multi });
		await press("1");
		await press("3");
		await press(" ");
		assert.equal(submitted.length, 1);
		assert.equal((submitted[0] as { answers?: unknown[] }).answers?.length, 2);
	});

	it("Space inside a typing surface is a space, never a submit", async () => {
		const submitted = await mount({ toolName: "quiz", input: quiz });
		await press("2");
		const thinking = document.querySelector('[data-testid="thinking-field"] textarea') as HTMLElement;
		assert.equal(await press(" ", {}, thinking), false);
		assert.equal(submitted.length, 0);
	});

	it("Enter keeps submitting", async () => {
		const submitted = await mount({ toolName: "quiz", input: quiz });
		await press("2");
		await act(async () => { window.dispatchEvent(Object.assign(new dom.window.Event("keydown", { bubbles: true, cancelable: true }), { key: "Enter" })); });
		assert.equal(submitted.length, 1);
	});
});

describe("the key hints", () => {
	it("every row shows its digit and the footer names the keys", async () => {
		await mount({ toolName: "quiz", input: quiz });
		const hints = [...document.querySelectorAll('[data-testid="key-hint"]')].map((n) => n.textContent);
		assert.deepEqual(hints, ["1", "2", "3", "4", "5"], "four options and the trailing row");
		assert.match(document.body.textContent ?? "", /1–4 choose · space\/↵ submits · ⇧↵ newline/);
	});

	it("a text-mode question keeps the plain Enter hint", async () => {
		await mount({ toolName: "ask_user_question", input: { question: "Explain it." } });
		assert.match(document.body.textContent ?? "", /↵ submits · ⇧↵ newline/);
		assert.ok(!(document.body.textContent ?? "").includes("choose"));
		assert.equal(document.querySelectorAll('[data-testid="key-hint"]').length, 0);
	});
});
