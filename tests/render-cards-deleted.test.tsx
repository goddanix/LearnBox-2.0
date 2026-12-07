/**
 * Deleted cards on the Cards screen (Learnbox 2.0, 2026-12), in a live linkedom page over the real server functions (cards.ts, deleted.ts)
 * on an in-memory study store: `is:deleted` rows carry a "Deleted" marker, the detail pane is read-only with a note, the bulk bar offers only
 * Restore and Delete for good (the latter asks first), and both go through /api/deleted/{restore,purge}.
 */
import { dom } from "./helpers/linkedom-page.ts";
import React, { act } from "react";
(globalThis as Record<string, unknown>).React = React;

import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, beforeEach, describe, it } from "node:test";
import { createRoot, type Root } from "react-dom/client";
import { CardsView } from "../components/cards/cards-view.tsx";
import { createMemoryStudyStore } from "../src/core/memory-study-store.ts";
import { StudyInputError } from "../src/core/study-engine.ts";
import { bulkCards, cardCounters, readCard, searchCards, type BrowseDeps } from "../src/server/cards.ts";
import { purgeDeleted, restoreDeleted, type DeletedDeps } from "../src/server/deleted.ts";
import { createDeletionLog } from "../src/store/deletions.ts";
import { CARDS, COURSES, JOB_NAMES, NOW, REVIEWS } from "./helpers/card-fixtures.ts";

const originalFetch = globalThis.fetch;
let root: Root | undefined;
let host: HTMLDivElement | undefined;
let deps: BrowseDeps;
let calls: Array<{ url: string; body: Record<string, unknown> | null }> = [];
let studyEvents = 0;
let tmp: string;
const onStudyChanged = () => void studyEvents++;

beforeEach(() => {
	calls = [];
	studyEvents = 0;
	tmp = fs.mkdtempSync(path.join(os.tmpdir(), "render-cards-deleted-"));
	const store = createMemoryStudyStore({ courses: COURSES, cards: CARDS, reviews: REVIEWS });
	const deletions = createDeletionLog(path.join(tmp, "deletions.jsonl"));
	deps = { store, mediaDir: "/nonexistent-media", jobNames: () => JOB_NAMES, deletions };
	// c2 + c3 in one deletion action, c5 (an archived one) in another
	bulkCards({ action: "archive", ids: ["c5"] }, NOW, deps);
	bulkCards({ action: "delete", ids: ["c2", "c3"], cause: "cards-screen" }, NOW, deps);
	bulkCards({ action: "delete", ids: ["c5"], cause: "duplicates" }, NOW, deps);
	const deletedDeps = { study: store, deletions } as unknown as DeletedDeps;
	window.addEventListener("lh:study-changed", onStudyChanged);
	(globalThis as Record<string, unknown>).localStorage = { getItem: () => null, setItem: () => {}, removeItem: () => {} };
	globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
		const url = new URL(String(input), "http://test");
		const body = init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : null;
		calls.push({ url: url.pathname + url.search, body });
		const json = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status, headers: { "Content-Type": "application/json" } });
		try {
			if (url.pathname === "/api/cards/facets") return json(cardCounters(NOW, deps));
			if (url.pathname === "/api/cards/bulk") return json(bulkCards(body!, NOW, deps));
			if (url.pathname === "/api/deleted/restore") return json(restoreDeleted(body!, NOW, deletedDeps));
			if (url.pathname === "/api/deleted/purge") return json(purgeDeleted(body!, NOW, deletedDeps));
			if (url.pathname === "/api/cards") return json(searchCards({ q: url.searchParams.get("q"), sort: url.searchParams.get("sort"), dir: url.searchParams.get("dir") }, NOW, deps));
			const one = /^\/api\/cards\/([^/]+)$/.exec(url.pathname);
			if (one) return json(readCard(decodeURIComponent(one[1]!), NOW, deps));
			return json({ error: "not faked" }, 404);
		} catch (e) {
			if (e instanceof StudyInputError) return json({ error: e.message }, e.status);
			throw e;
		}
	}) as typeof fetch;
});

afterEach(async () => {
	globalThis.fetch = originalFetch;
	window.removeEventListener("lh:study-changed", onStudyChanged);
	if (root) await act(async () => root!.unmount());
	host?.remove();
	root = host = undefined;
	fs.rmSync(tmp, { recursive: true, force: true });
});

const $ = (testid: string) => document.querySelector(`[data-testid="${testid}"]`) as HTMLElement | null;
const $$ = (testid: string) => [...document.querySelectorAll(`[data-testid="${testid}"]`)] as HTMLElement[];
const settle = (ms = 40) => act(async () => { await new Promise((r) => setTimeout(r, ms)); });
const click = async (el: Element | null, init: Record<string, unknown> = {}) => {
	assert.ok(el, "the element to click exists");
	await act(async () => {
		(el as HTMLElement).dispatchEvent(Object.assign(new dom.window.Event("click", { bubbles: true, cancelable: true }), init));
	});
	await settle(60);
};
async function mount(initialQuery: string) {
	host = document.createElement("div");
	document.body.append(host);
	root = createRoot(host);
	await act(async () => root!.render(<CardsView initialQuery={initialQuery} />));
	await settle(80);
}
const rowIds = () => $$("cards-row").map((r) => r.dataset.id).sort();
const row = (id: string) => $$("cards-row").find((r) => r.dataset.id === id)!;
const selectRows = async (...ids: string[]) => {
	await click(row(ids[0]!));
	for (const id of ids.slice(1)) await click(row(id), { metaKey: true });
};
const posted = (url: string) => calls.filter((c) => c.url === url).map((c) => c.body);

describe("deleted cards on the Cards screen", () => {
	it("only is:deleted lists them, each row marked Deleted; the plain list has no marker and no c2", async () => {
		await mount("is:deleted");
		assert.deepEqual(rowIds(), ["c2", "c3", "c5"]);
		assert.equal($$("cards-row-deleted").length, 3);
		assert.ok($$("cards-row-deleted").every((m) => m.textContent === "Deleted"));
		assert.ok(rowIds().every((id) => row(id!).getAttribute("data-deleted") !== null));
		await act(async () => root!.unmount());
		host!.remove();
		await mount("");
		assert.ok(!rowIds().includes("c2"));
		assert.equal($$("cards-row-deleted").length, 0);
	});

	it("a selected deleted card is shown read-only with the note: preview yes, editor and save no", async () => {
		await mount("is:deleted");
		await selectRows("c2");
		assert.equal($("card-deleted-note")!.textContent, "This card is in Deleted. Restore it to change it.");
		assert.ok($("card-preview") && $("card-face-front") && $("card-face-back"), "the preview still works");
		assert.equal($("card-editor"), null);
		assert.equal($$("button").filter((b) => /save/i.test(b.textContent ?? "")).length, 0);
		assert.equal($("card-edit-gaps"), null);
		assert.equal(document.querySelectorAll("textarea").length, 0, "no editor fields");
	});

	it("the bar of a selection with deleted cards has only Restore and Delete for good, for the deleted cards", async () => {
		await mount("is:deleted OR renin");
		assert.deepEqual(rowIds(), ["c2", "c3", "c5", "c6"]);
		await selectRows("c2", "c6");
		assert.equal($("cards-bulk-move"), null);
		assert.equal($("cards-bulk-delete"), null);
		assert.ok($("cards-bulk-restore-deleted") && $("cards-bulk-purge"));
		assert.match($("cards-bulk")!.textContent!, /1 card in Deleted/);
		await selectRows("c6");
		assert.ok($("cards-bulk-move") && $("cards-bulk-delete"), "a live selection has the usual bar");
		assert.equal($("cards-bulk-restore-deleted"), null);
	});

	it("Restore brings the deleted cards of the selection back, says so, reloads and tells the other screens", async () => {
		await mount("is:deleted");
		await selectRows("c2", "c3");
		await click($("cards-bulk-restore-deleted"));
		assert.deepEqual(posted("/api/deleted/restore"), [{ cards: ["c2", "c3"] }]);
		assert.equal($("cards-notice")!.textContent!.replace(/\s+/g, " ").trim().startsWith("Brought back 2 cards from Deleted."), true);
		assert.ok(studyEvents >= 1);
		assert.deepEqual(rowIds(), ["c5"], "the list was read again");
		assert.ok(deps.store.readCards().some((c) => c.id === "c2"));
	});

	it("Delete for good asks first (Cancel changes nothing), then removes them from Deleted for good", async () => {
		await mount("is:deleted");
		await selectRows("c2", "c3", "c5");
		await click($("cards-bulk-purge"));
		assert.equal($("cards-purge-text")!.textContent, "Delete 3 cards for good? They cannot be brought back in the app.");
		await click($("cards-purge-confirm-cancel"));
		assert.equal($("cards-purge-confirm-dialog"), null);
		assert.deepEqual(posted("/api/deleted/purge"), []);
		await click($("cards-bulk-purge"));
		await click($("cards-purge-confirm-confirm"));
		assert.deepEqual(posted("/api/deleted/purge"), [{ cards: ["c2", "c3", "c5"] }]);
		assert.match($("cards-notice")!.textContent!, /Deleted 3 cards for good\./);
		assert.deepEqual(rowIds(), []);
		assert.ok(studyEvents >= 1);
		assert.equal(deps.deletions!.readEntries().length, 0);
	});

	it("one card: the single-card confirm text", async () => {
		await mount("is:deleted");
		await selectRows("c5");
		await click($("cards-bulk-purge"));
		assert.equal($("cards-purge-text")!.textContent, "Delete this card for good? It cannot be brought back in the app.");
	});

	it("the Delete key does not delete a deleted card again", async () => {
		await mount("is:deleted");
		await selectRows("c2");
		await act(async () => {
			$("cards-table")!.dispatchEvent(Object.assign(new dom.window.Event("keydown", { bubbles: true, cancelable: true }), { key: "Delete" }));
		});
		await settle();
		assert.equal($("cards-delete-dialog"), null);
		assert.deepEqual(posted("/api/cards/bulk"), []);
	});
});
