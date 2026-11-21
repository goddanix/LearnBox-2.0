/**
 * "Run all pages again" in a PDF-flashcards job (Learnbox 2.0, 2026-11-21), in a live linkedom page with the server's answers faked:
 * confirm, and every page goes to the start route in one run.
 */
import "./helpers/linkedom-page.ts";
import React, { act } from "react";
(globalThis as Record<string, unknown>).React = React;

import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import { createRoot, type Root } from "react-dom/client";
import { CardsJobDetail } from "../components/create/cards-job-detail.tsx";
import { DEFAULT_CARD_SETTINGS } from "../src/core/index.ts";
import type { CardsJobDetail as CardsDetail, CreateJobSummary } from "../src/core/index.ts";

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
const click = async (el: Element | null) => {
	await act(async () => { (el as HTMLElement).click(); });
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

describe("Run all pages again — a PDF-flashcards job", () => {
	const page = (n: number, status: "done" | "error" | "pending" = "done") => ({ page: n, status, topic: `Topic ${n}`, skipped: false, skipReason: "", cards: [], dropped: 0 });
	const detail = (over: Partial<CardsDetail["job"]> = {}, pages = [page(1), page(2), page(5)]): CardsDetail => ({
		job: job("j1", { nPages: 3, total: 3, counts: { pending: 0, running: 0, done: 3, error: 0 }, ...over }),
		settings: DEFAULT_CARD_SETTINGS,
		pages,
	});
	const courses = [{ id: "anat", name: "Anatomy" }];
	const open = () => mount(<CardsJobDetail jobId="j1" courses={courses} onBack={noop} onChanged={noop} onCourseAdded={noop} />);
	const server = (d: CardsDetail) => fakeServer([[/\/start$/, () => ({ started: true })], [/^\/api\/create\/jobs\/j1$/, () => d]]);

	it("is offered next to Continue when a run was interrupted, and alone when the job is finished", async () => {
		server(detail());
		await open();
		assert.ok($("job-rerun-all"));
		assert.equal($("job-resume"), null, "finished: nothing to continue");
		assert.match($("job-rerun-all")!.textContent ?? "", /Run all pages again/);
		await act(async () => root!.unmount());
		root = undefined;
		host?.remove();

		server(detail({ state: "stopped", counts: { pending: 1, running: 0, done: 2, error: 0 } }));
		await open();
		assert.ok($("job-resume"));
		assert.ok($("job-rerun-all"));
	});

	it("is not offered while the job runs, nor when the job has no pages", async () => {
		server(detail({ state: "running", running: true, counts: { pending: 1, running: 1, done: 1, error: 0 } }));
		await open();
		assert.ok($("job-stop"));
		assert.equal($("job-rerun-all"), null);
		await act(async () => root!.unmount());
		root = undefined;
		host?.remove();

		server(detail({ nPages: 0, total: 0, counts: { pending: 0, running: 0, done: 0, error: 0 } }, []));
		await open();
		assert.equal($("job-rerun-all"), null);
	});

	it("asks first, says what stays, and Cancel starts nothing", async () => {
		const sent = server(detail());
		await open();
		await click($("job-rerun-all"));
		assert.ok($("job-rerun-all-dialog"));
		assert.match($("job-rerun-all-title")!.textContent ?? "", /Make all 3 pages again\?/);
		assert.match($("job-rerun-all-dialog")!.textContent ?? "", /Cards you made yourself and drafts you already added to your cards stay/);
		await click($("job-rerun-all-cancel"));
		assert.equal($("job-rerun-all-dialog"), null);
		assert.equal(sent.some((s) => s.method === "POST"), false);
	});

	it("starts every page of the job in one run on Confirm — including failed and not yet made ones", async () => {
		const sent = server(detail({}, [page(1), page(2, "error"), page(5, "pending"), page(9)]));
		await open();
		await click($("job-rerun-all"));
		await click($("job-rerun-all-confirm"));
		const post = sent.find((s) => s.method === "POST")!;
		assert.equal(post.url, "/api/create/jobs/j1/start");
		assert.deepEqual(post.body, { pages: [1, 2, 5, 9] });
		assert.equal($("job-rerun-all-dialog"), null);
	});

	it("shows the server's refusal and closes the dialog", async () => {
		fakeServer([[/\/start$/, () => json({ error: "The Claude CLI is not available" }, 500)], [/^\/api\/create\/jobs\/j1$/, () => detail()]]);
		await open();
		await click($("job-rerun-all"));
		await click($("job-rerun-all-confirm"));
		assert.equal($("job-rerun-all-dialog"), null);
		assert.match(document.body.textContent ?? "", /The Claude CLI is not available/);
	});
});
