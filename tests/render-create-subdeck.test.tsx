/**
 * The one subdeck of a cards run (Learnbox 2.0, 2026-11-25): the flashcard form's "Subdeck (optional)" field and the same field in a
 * job. A run has ONE subdeck — all its cards go there; Claude invents no topics. So: the field starts empty and a course fills nothing,
 * two topics are refused (no request is made), and in an older job that still holds a list the list is only sent again when it was edited.
 * A live linkedom page, the server's answers faked.
 */
import { dom } from "./helpers/linkedom-page.ts";
import React, { act } from "react";
(globalThis as Record<string, unknown>).React = React;

import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import { createRoot, type Root } from "react-dom/client";
import { CardsJobDetail } from "../components/create/cards-job-detail.tsx";
import { NewCardsForm } from "../components/create/new-cards-form.tsx";
import { DEFAULT_CARD_SETTINGS, ONE_SUBDECK_MESSAGE } from "../src/core/index.ts";
import type { CardsJobDetail as CardsDetail, CardSettings, LectureSource } from "../src/core/index.ts";

const originalFetch = globalThis.fetch;
let root: Root | undefined;
let host: HTMLDivElement | undefined;

afterEach(async () => {
	globalThis.fetch = originalFetch;
	if (root) await act(async () => root!.unmount());
	host?.remove();
	root = host = undefined;
});

const $ = (testid: string) => document.querySelector(`[data-testid="${testid}"]`) as HTMLElement | null;
const settle = () => act(async () => { await new Promise((r) => setTimeout(r, 40)); });
const click = async (el: Element | null | undefined) => {
	assert.ok(el, "the element to click exists");
	await act(async () => { (el as HTMLElement).click(); });
	await settle();
};
/**
 * Type into a React text field (its value setter lives on the prototype, which React watches). linkedom reports no `type` for an input
 * that has none (a browser says "text"), and React only watches the typing in a field whose type it knows — so the attribute is set first.
 */
const type = async (el: Element | null, value: string) => {
	assert.ok(el, "field to type into is there");
	if (!el.getAttribute("type")) el.setAttribute("type", "text");
	await act(async () => {
		Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el), "value")!.set!.call(el, value);
		el.dispatchEvent(new dom.window.Event("input", { bubbles: true }));
	});
};
/** Tick or untick a checkbox: linkedom's click() does not flip it, and React reads `checked` on the click. */
const tick = async (el: Element | null | undefined) => {
	assert.ok(el, "the checkbox exists");
	await act(async () => {
		const box = el as HTMLInputElement;
		box.checked = !box.checked;
		box.dispatchEvent(new dom.window.Event("click", { bubbles: true }));
	});
	await settle();
};
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
const noop = () => {};

async function mount(node: React.ReactNode) {
	host = document.createElement("div");
	document.body.append(host);
	root = createRoot(host);
	await act(async () => root!.render(node));
	await settle();
}

interface Sent {
	url: string;
	method: string;
	body: Record<string, unknown> | null;
}
function fakeServer(routes: [RegExp, (sent: Sent) => unknown][]): Sent[] {
	const sent: Sent[] = [];
	globalThis.fetch = (async (input: unknown, init?: RequestInit) => {
		const entry: Sent = { url: String(input), method: init?.method ?? "GET", body: init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : null };
		sent.push(entry);
		for (const [pattern, answer] of routes) {
			if (!pattern.test(entry.url)) continue;
			const out = answer(entry);
			return out instanceof Response ? out : json(out);
		}
		return json({ error: `unexpected ${entry.url}` }, 404);
	}) as typeof fetch;
	return sent;
}

const lecture: LectureSource = { v: 1, id: "lec1", title: "Skull", fileName: "Skull.pdf", bytes: 1000, sha256: "x", pages: 5, addedAt: "2026-11-04T10:00:00.000Z", status: "stored" };

describe("the flashcard form: the subdeck", () => {
	const courses = [{ id: "cardio", name: "Cardiology", topics: ["Heart failure", "Valves"], strict: true }];
	const open = (withCourses = false) => mount(<NewCardsForm lecture={lecture} courses={withCourses ? courses : []} onCreated={noop} onCancel={noop} />);
	const submit = () => act(async () => void $("new-cards-form")!.dispatchEvent(new dom.window.Event("submit", { bubbles: true, cancelable: true })));
	const made = () => fakeServer([[/\/api\/create\/jobs$/, () => ({ job: { id: "j1", kind: "cards" } })]]);
	const settingsOf = (sent: Sent[]) => sent.find((s) => s.method === "POST")!.body!.settings as Record<string, unknown>;

	it("starts empty, asks for one topic, and shows the 'only this' switch once something is typed", async () => {
		await open();
		const field = $("cards-focus") as HTMLInputElement;
		assert.equal(field.value, "");
		assert.match(document.body.textContent ?? "", /Subdeck \(optional\)/);
		assert.doesNotMatch(document.body.textContent ?? "", /Only this subdeck/);
		await type(field, "Skull");
		assert.match(document.body.textContent ?? "", /Only this subdeck \(skip pages about anything else\)/);
	});

	it("a course fills nothing in", async () => {
		await open(true);
		const select = $("cards-course") as HTMLSelectElement;
		await act(async () => {
			Object.getOwnPropertyDescriptor(Object.getPrototypeOf(select), "value")?.set?.call(select, "cardio");
			select.dispatchEvent(new dom.window.Event("change", { bubbles: true }));
		});
		assert.equal(($("cards-focus") as HTMLInputElement).value, "");
		assert.doesNotMatch(document.body.textContent ?? "", /Only this subdeck/);
	});

	it("sends no subdeck when the field is empty — and 'only this' is off even if it was ticked and the text then deleted", async () => {
		const sent = made();
		await open();
		await type($("cards-focus"), "Skull");
		await tick(document.querySelector('input[type="checkbox"]'));
		await type($("cards-focus"), "  ");
		await submit();
		await settle();
		assert.deepEqual([settingsOf(sent).focusTopics, settingsOf(sent).focusStrict], [[], false]);
	});

	it("sends the one topic, with the 'only this' switch when it is on", async () => {
		const sent = made();
		await open();
		await type($("cards-focus"), "  Skull ");
		await submit();
		await settle();
		assert.deepEqual([settingsOf(sent).focusTopics, settingsOf(sent).focusStrict], [["Skull"], false]);

		const strict = made();
		await type($("cards-focus"), "Skull");
		await tick(document.querySelector('input[type="checkbox"]'));
		await submit();
		await settle();
		assert.deepEqual([settingsOf(strict).focusTopics, settingsOf(strict).focusStrict], [["Skull"], true]);
	});

	it("refuses several topics before anything is sent, and lets the learner correct it", async () => {
		const sent = made();
		await open();
		await type($("cards-focus"), "Skull; Joints");
		await submit();
		await settle();
		assert.equal(sent.length, 0, "no request");
		assert.match(document.querySelector('[role="alert"]')?.textContent ?? "", new RegExp(ONE_SUBDECK_MESSAGE.slice(0, 20)));
		await type($("cards-focus"), "Skull");
		await submit();
		await settle();
		assert.equal(sent.filter((s) => s.method === "POST").length, 1);
		assert.equal(document.querySelector('[role="alert"]'), null);
	});
});

describe("a job's subdeck", () => {
	const detail = (over: Partial<CardSettings>): CardsDetail => ({
		job: { id: "j1", kind: "cards", name: "Skull", state: "queued", running: false, createdAt: "2026-11-20T10:00:00.000Z", nPages: 1, total: 1, counts: { pending: 1, running: 0, done: 0, error: 0 }, drafts: 0, adopted: 0 },
		settings: { ...DEFAULT_CARD_SETTINGS, ...over },
		pages: [{ page: 1, status: "pending", topic: "", skipped: false, skipReason: "", cards: [], dropped: 0 }],
	});
	const server = (d: CardsDetail, focus: (s: Sent) => unknown = () => ({ focusTopics: [], focusStrict: false })) =>
		fakeServer([
			[/\/focus$/, focus],
			[/\/pages\/\d+\/(image|thumb)$/, () => json({ error: "no picture in this test" }, 404)],
			[/^\/api\/create\/jobs\/j1$/, () => d],
		]);
	const open = () => mount(<CardsJobDetail jobId="j1" courses={[]} onBack={noop} onChanged={noop} onCourseAdded={noop} />);
	const field = () => document.querySelector('[data-testid="focus-topics"] input[aria-label="Subdeck"]') as HTMLInputElement;
	const save = () => click([...document.querySelectorAll('[data-testid="focus-topics"] button')].find((b) => /Save/.test(b.textContent ?? "")));
	const patches = (sent: Sent[]) => sent.filter((s) => s.method === "PATCH");

	it("says 'the PDF's own' when there is none, and names the subdeck when there is one", async () => {
		server(detail({}));
		await open();
		assert.match($("focus-topics")!.querySelector("summary")!.textContent ?? "", /Subdeck\s*· the PDF's own/);
		await act(async () => root!.unmount());
		host?.remove();
		server(detail({ focusTopics: ["Skull"], focusStrict: true }));
		await open();
		assert.match($("focus-topics")!.querySelector("summary")!.textContent ?? "", /· Skull \(only this\)/);
		assert.equal(field().value, "Skull");
	});

	it("saves a changed subdeck", async () => {
		const sent = server(detail({}), (s) => ({ focusTopics: [String(s.body!.focusTopics)], focusStrict: s.body!.focusStrict }));
		await open();
		await type(field(), "Joints");
		await save();
		assert.deepEqual(patches(sent).map((s) => s.body), [{ focusTopics: "Joints", focusStrict: false }]);
		assert.match($("focus-topics")!.textContent ?? "", /Saved/);
	});

	it("shows the server's refusal of a list", async () => {
		server(detail({}), () => json({ error: ONE_SUBDECK_MESSAGE }, 400));
		await open();
		await type(field(), "Joints, Skull");
		await save();
		assert.ok(($("focus-topics")!.textContent ?? "").includes(ONE_SUBDECK_MESSAGE));
	});

	it("an older job with a list: saving the switch alone does not send the list again", async () => {
		const sent = server(detail({ focusTopics: ["Skull", "Joints"] }), () => ({ focusTopics: ["Skull", "Joints"], focusStrict: true }));
		await open();
		assert.equal(field().value, "Skull, Joints");
		await tick($("focus-topics")!.querySelector('input[type="checkbox"]'));
		await save();
		assert.deepEqual(patches(sent).map((s) => s.body), [{ focusStrict: true }], "the list is not a typed subdeck, so it is not sent");
	});
});
