/**
 * "Delete selected" in the Create page's draft list (Learnbox 2.0, 2026-11-21), in a live linkedom page with the server's answers faked:
 * tick jobs, confirm, and the jobs go together with the cards made from them.
 */
import { dom } from "./helpers/linkedom-page.ts";
import React, { act } from "react";
(globalThis as Record<string, unknown>).React = React;

import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import { createRoot, type Root } from "react-dom/client";
import { CreateView } from "../components/create/create-view.tsx";
import type { CreateJobSummary } from "../src/core/index.ts";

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
const $$ = (testid: string) => [...document.querySelectorAll(`[data-testid="${testid}"]`)] as HTMLElement[];
const settle = () => act(async () => { await new Promise((r) => setTimeout(r, 40)); });
const click = async (el: Element | null) => {
	await act(async () => { (el as HTMLElement).click(); });
	await settle();
};
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

async function mount(node: React.ReactNode) {
	host = document.createElement("div");
	document.body.append(host);
	root = createRoot(host);
	await act(async () => root!.render(node));
	await settle();
}

/** Ticks or unticks a checkbox the way a click does: linkedom does not flip `checked` itself, and React reads the flip. */
async function toggle(box: Element | null) {
	await act(async () => {
		const input = box as HTMLInputElement;
		input.checked = !input.checked;
		input.dispatchEvent(new dom.window.Event("click", { bubbles: true }));
	});
	await settle();
}

interface Sent {
	url: string;
	method: string;
	body: Record<string, unknown> | null;
}
/** Answers per URL pattern (first match wins); records every request. */
function fakeServer(routes: [RegExp, (sent: Sent) => unknown][]): Sent[] {
	const sent: Sent[] = [];
	globalThis.fetch = (async (input: unknown, init?: RequestInit) => {
		const url = String(input);
		const entry: Sent = { url, method: init?.method ?? "GET", body: init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : null };
		sent.push(entry);
		for (const [pattern, answer] of routes) {
			if (!pattern.test(url)) continue;
			const out = answer(entry);
			return out instanceof Response ? out : json(out);
		}
		return json({ error: `unexpected ${url}` }, 404);
	}) as typeof fetch;
	return sent;
}

const job = (id: string, over: Partial<CreateJobSummary> = {}): CreateJobSummary => ({
	id,
	kind: "cards",
	name: "Skull",
	state: "done",
	running: false,
	createdAt: "2026-11-20T10:00:00.000Z",
	nPages: 4,
	total: 4,
	counts: { pending: 0, running: 0, done: 4, error: 0 },
	drafts: 6,
	adopted: 2,
	cards: 2,
	...over,
});

describe("Delete selected — the Create page's draft list", () => {
	const COURSES = [{ id: "anat", name: "Anatomy", topics: [], strict: false, jobs: 0, drafts: 0 }];
	/** Three jobs: two finished attempts and one still running. The delete route removes what it is given from the list. */
	function world(state: { jobs: CreateJobSummary[] }, onDelete: (s: Sent) => unknown = (s) => ({ jobs: (s.body!.ids as string[]).length, cards: 5 })) {
		return fakeServer([
			[/^\/api\/library$/, () => ({ sources: [] })],
			[/^\/api\/create\/courses(\?archived=include)?$/, () => ({ courses: COURSES })],
			[
				/^\/api\/create\/jobs\/delete$/,
				(s) => {
					const out = onDelete(s);
					if (!(out instanceof Response)) state.jobs = state.jobs.filter((j) => !(s.body!.ids as string[]).includes(j.id));
					return out;
				},
			],
			[/^\/api\/create\/jobs(\?archived=exclude)?$/, () => ({ jobs: state.jobs })],
		]);
	}
	const jobs = () => [job("j1", { name: "Skull try 1", cards: 3, drafts: 8 }), job("j2", { name: "Skull try 2", cards: 2 }), job("j3", { name: "Skull try 3", state: "running", running: true, cards: 0 })];
	const boxes = () => $$("create-job-select") as HTMLInputElement[];

	it("lists every job with a checkbox, and a running one cannot be ticked", async () => {
		world({ jobs: jobs() });
		await mount(<CreateView />);
		assert.equal($$("create-job-row").length, 3);
		assert.equal(boxes().length, 3);
		assert.deepEqual(boxes().map((b) => b.hasAttribute("disabled")), [false, false, true]);
		assert.match(boxes()[2]!.closest("label")!.getAttribute("title") ?? "", /Stop the run first/);
		assert.equal($("create-jobs-selection"), null, "no bar while nothing is ticked");
		assert.equal($$("create-job").length, 3, "the jobs still open on a click");
	});

	it("shows what is ticked in a bar, and Clear unticks everything", async () => {
		world({ jobs: jobs() });
		await mount(<CreateView />);
		await toggle(boxes()[0]!);
		assert.match($("create-jobs-selection")!.textContent ?? "", /1 job selected · 3 cards in your collection/);
		await toggle(boxes()[1]!);
		assert.match($("create-jobs-selection")!.textContent ?? "", /2 jobs selected · 5 cards in your collection/);
		assert.match($("create-jobs-delete")!.textContent ?? "", /Delete selected \(2\)/);
		await click($("create-jobs-clear"));
		assert.equal($("create-jobs-selection"), null);
		assert.deepEqual(boxes().map((b) => b.checked), [false, false, false]);
	});

	it("asks first — naming the jobs and their cards — and Cancel deletes nothing", async () => {
		const sent = world({ jobs: jobs() });
		await mount(<CreateView />);
		await toggle(boxes()[0]!);
		await toggle(boxes()[1]!);
		await click($("create-jobs-delete"));
		assert.ok($("jobs-delete-dialog"));
		assert.match($("jobs-delete-title")!.textContent ?? "", /Delete 2 jobs\?/);
		const list = $("jobs-delete-list")!.textContent ?? "";
		assert.match(list, /Skull try 1 .* 8 drafts, 3 cards in your collection/);
		assert.match(list, /Skull try 2 .* 6 drafts, 2 cards in your collection/);
		assert.match($("jobs-delete-dialog")!.textContent ?? "", /5 cards made from them leave your collection too and wait in Deleted in the Archive — their review history stays/);
		await click($("jobs-delete-cancel"));
		assert.equal($("jobs-delete-dialog"), null);
		assert.equal(sent.some((s) => s.method === "POST"), false, "nothing was sent");
		assert.equal($$("create-job-row").length, 3);
		assert.match($("create-jobs-selection")!.textContent ?? "", /2 jobs selected/, "the ticks stay");
	});

	it("deletes the ticked jobs on Confirm, says how many jobs and cards went, and reloads the list", async () => {
		const state = { jobs: jobs() };
		const sent = world(state);
		await mount(<CreateView />);
		await toggle(boxes()[0]!);
		await toggle(boxes()[1]!);
		await click($("create-jobs-delete"));
		await click($("jobs-delete-confirm"));
		const post = sent.find((s) => s.method === "POST")!;
		assert.equal(post.url, "/api/create/jobs/delete");
		assert.deepEqual(post.body, { ids: ["j1", "j2"] });
		assert.equal($("jobs-delete-dialog"), null);
		assert.equal($("create-jobs-deleted")!.textContent, "Deleted 2 jobs and 5 cards.");
		assert.equal($$("create-job-row").length, 1, "only the running job is left");
		assert.match($("create-job")!.textContent ?? "", /Skull try 3/);
		assert.equal($("create-jobs-selection"), null);
	});

	it("a single job reads in the singular, with no word about cards when it has none", async () => {
		world({ jobs: [job("j1", { name: "Empty try", cards: 0, drafts: 0, adopted: 0 })] }, () => ({ jobs: 1, cards: 0 }));
		await mount(<CreateView />);
		await toggle(boxes()[0]!);
		await click($("create-jobs-delete"));
		assert.match($("jobs-delete-title")!.textContent ?? "", /Delete 1 job\?/);
		assert.match($("jobs-delete-dialog")!.textContent ?? "", /No card in your collection comes from them\./);
		assert.doesNotMatch($("jobs-delete-dialog")!.textContent ?? "", /phone/);
		await click($("jobs-delete-confirm"));
		assert.equal($("create-jobs-deleted")!.textContent, "Deleted 1 job and 0 cards.");
	});

	it("shows the server's refusal and keeps the jobs and the ticks", async () => {
		const state = { jobs: jobs() };
		world(state, () => json({ error: "Skull try 1 is still running — stop it first" }, 409));
		await mount(<CreateView />);
		await toggle(boxes()[0]!);
		await click($("create-jobs-delete"));
		await click($("jobs-delete-confirm"));
		assert.equal($("jobs-delete-dialog"), null);
		assert.match(document.body.textContent ?? "", /still running — stop it first/);
		assert.equal($("create-jobs-deleted"), null);
		assert.equal($$("create-job-row").length, 3);
		assert.match($("create-jobs-selection")!.textContent ?? "", /1 job selected/);
	});

	it("drops a ticked job from the selection when it starts running in the meantime", async () => {
		const state = { jobs: jobs() };
		world(state);
		await mount(<CreateView />);
		await toggle(boxes()[0]!);
		assert.match($("create-jobs-selection")!.textContent ?? "", /1 job selected/);
		state.jobs = [job("j1", { name: "Skull try 1", state: "running", running: true, cards: 3 }), ...state.jobs.slice(1)];
		// a running job is polled every two seconds, and the next answer says that job 1 now runs too
		await act(async () => { await new Promise((r) => setTimeout(r, 2200)); });
		assert.equal($("create-jobs-selection"), null, "a running job cannot stay selected");
		assert.equal(boxes()[0]!.checked, false);
	});
});

describe("Archive — a PDF in the Create page's library", () => {
	const COURSES = [{ id: "anat", name: "Anatomy", topics: [], strict: false, jobs: 0, drafts: 0 }];
	const pdf = (id: string, title: string) => ({ id, title, pages: 3, courseId: null, needsCards: true });
	function world(state: { sources: ReturnType<typeof pdf>[] }, put: (s: Sent) => unknown = () => ({ source: {} })) {
		return fakeServer([
			[
				/^\/api\/library\/[^/]+\/archive$/,
				(s) => {
					const out = put(s);
					if (!(out instanceof Response)) {
						const id = decodeURIComponent(s.url.split("/")[3]!);
						state.sources = state.sources.filter((p) => p.id !== id);
					}
					return out;
				},
			],
			[/^\/api\/library$/, () => ({ sources: state.sources })],
			[/^\/api\/create\/courses(\?archived=include)?$/, () => ({ courses: COURSES })],
			[/^\/api\/create\/jobs(\?archived=exclude)?$/, () => ({ jobs: [] })],
		]);
	}

	it("Archive sends PUT archived:true for that PDF, and the list is read again without it", async () => {
		const state = { sources: [pdf("lec1", "Slides 4"), pdf("lec 2", "Slides 5")] };
		const sent = world(state);
		await mount(<CreateView />);
		assert.equal($$("create-lecture").length, 2);
		await click($$("create-lecture-archive")[1]!);
		const put = sent.find((s) => s.method === "PUT")!;
		assert.equal(put.url, "/api/library/lec%202/archive");
		assert.deepEqual(put.body, { archived: true });
		assert.equal(sent.filter((s) => s.method === "GET" && s.url === "/api/library").length >= 2, true, "the library is read again");
		assert.equal($$("create-lecture").length, 1);
		assert.match($("create-lecture")!.textContent ?? "", /Slides 4/);
	});

	it("shows the server's message and keeps the PDF in the list when archiving fails", async () => {
		const state = { sources: [pdf("lec1", "Slides 4")] };
		world(state, () => json({ error: "Unknown PDF" }, 404));
		await mount(<CreateView />);
		await click($("create-lecture-archive"));
		assert.equal($$("create-lecture").length, 1);
		assert.match(document.body.textContent ?? "", /Unknown PDF/);
	});
});
