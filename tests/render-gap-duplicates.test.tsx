/**
 * Removing duplicate gaps of whole-figure cards that are already in the collection (components/create/duplicates-panel.tsx), in a live
 * linkedom page: the server's answers are built by hand (the server side has its own tests). A removal that would delete study cards is
 * asked first, with how many; the answer says what was removed and that "Bring back" brings it all back.
 */
import { dom } from "./helpers/linkedom-page.ts";
import React, { act } from "react";
(globalThis as Record<string, unknown>).React = React;

import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, it } from "node:test";
import { createRoot, type Root } from "react-dom/client";
import { DuplicatesPanel } from "../components/create/duplicates-panel.tsx";
import type { GapGroup, LegendClozeCard } from "../src/core/contracts/create-cards.ts";

const originalFetch = globalThis.fetch;
let root: Root | undefined;
let host: HTMLDivElement | undefined;
let posts: Array<{ path: string; body: unknown }> = [];

const card = (id: string, adopted: boolean): LegendClozeCard =>
	({
		page: Number(id.slice(1, 4)),
		tier: 2,
		whyType: "",
		extra: "",
		evidence: "",
		tags: [],
		warnings: [],
		deleted: false,
		include: true,
		manual: false,
		sourceIds: [],
		sourceBbox: null,
		image: { bbox: [0, 0, 1, 1], where: "front", file: null },
		id,
		type: "cloze",
		text: "{{c1::Vomer}}\n{{c2::Maxilla}}",
		legendCloze: true,
		markerBoxes: {},
		markerNums: {},
		...(adopted ? { adopted: { courseId: "anatomy", cardId: `crt_j_${id}`, at: "2026-11-20T10:00:00.000Z" } } : {}),
	}) as LegendClozeCard;

function group(id: string, adopted: boolean): GapGroup {
	return {
		id,
		reason: "identical",
		score: 1,
		keep: "p002-c01#1",
		gaps: [
			{ ref: "p002-c01#1", n: 1, answer: "Vomer", number: "", card: card("p002-c01", adopted) },
			{ ref: "p003-c02#8", n: 8, answer: "Vomer", number: "", card: card("p003-c02", adopted) },
			{ ref: "p005-c02#8", n: 8, answer: "Vomer", number: "", card: card("p005-c02", adopted) },
		],
	};
}

let groups: GapGroup[] = [];

beforeEach(() => {
	posts = [];
	globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
		const url = new URL(String(input), "http://test");
		const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
		if (url.pathname === "/api/create/jobs/crt_x/duplicates/gaps" && init?.method === "POST") {
			posts.push({ path: url.pathname, body: JSON.parse(String(init.body)) });
			groups = [];
			return json({ removed: 2, cardsGone: 0, studyRemoved: 2 });
		}
		if (url.pathname === "/api/create/jobs/crt_x/duplicates") return json({ groups: [], gapGroups: groups, autoRemoved: 0, semantic: [], semanticGaps: [] });
		return json({ error: "not faked" }, 404);
	}) as typeof fetch;
});

afterEach(async () => {
	globalThis.fetch = originalFetch;
	if (root) await act(async () => root!.unmount());
	host?.remove();
	root = host = undefined;
});

const $ = (testid: string) => document.querySelector(`[data-testid="${testid}"]`) as HTMLElement | null;
const settle = (ms = 40) => act(async () => { await new Promise((r) => setTimeout(r, ms)); });
const click = async (el: Element | null) => {
	await act(async () => {
		(el as HTMLElement).dispatchEvent(new dom.window.Event("click", { bubbles: true, cancelable: true }));
	});
	await settle();
};

async function mount() {
	host = document.createElement("div");
	document.body.append(host);
	root = createRoot(host);
	await act(async () => root!.render(<DuplicatesPanel scope={{ jobId: "crt_x" }} onChanged={() => undefined} />));
	await settle(80);
}

describe("removing duplicate gaps of cards in the collection", () => {
	it("asks first, says how many study cards go, and removes only on yes", async () => {
		groups = [group("g1", true)];
		await mount();
		await click($("gap-remove-others"));
		assert.equal(posts.length, 0, "nothing removed yet");
		assert.ok($("gap-remove-confirm-dialog"));
		assert.match($("gap-remove-confirm-dialog")!.textContent!, /2 of the gaps to remove are on cards already in your collection/);
		assert.match($("gap-remove-confirm-confirm")!.textContent!, /Remove and delete 2 cards/);

		await click($("gap-remove-confirm-cancel"));
		assert.equal($("gap-remove-confirm-dialog"), null);
		assert.equal(posts.length, 0);

		await click($("gap-remove-others"));
		await click($("gap-remove-confirm-confirm"));
		assert.deepEqual(posts[0]!.body, { groups: [{ keep: "p002-c01#1", remove: ["p003-c02#8", "p005-c02#8"] }] });
		assert.match($("gap-remove-notice")!.textContent!, /Removed 2 gaps; 2 cards of your collection deleted with them\. Bring any of them back .* with its progress/);
	});

	it("removes drafts' gaps without asking", async () => {
		groups = [group("g1", false)];
		await mount();
		await click($("gap-remove-others"));
		assert.equal($("gap-remove-confirm-dialog"), null);
		assert.equal(posts.length, 1);
	});
});
