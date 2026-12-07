/**
 * Deleted in the Archive screen (2026-12), in a live linkedom page with the server's answers faked: a "Deleted" section in each course's
 * block (day · what, then the cause; "No course" last), Restore all, Show cards with a single Restore, the confirm before Delete for good,
 * lessons (their own delete dialog), PDFs, and the search over deleted things. Also the Library's "Delete" on a PDF, the sidebar's short
 * lesson confirm and the changed dialog texts.
 */
import { dom } from "./helpers/linkedom-page.ts";
import React, { act } from "react";
(globalThis as Record<string, unknown>).React = React;

import assert from "node:assert/strict";
import * as fs from "node:fs";
import { afterEach, beforeEach, describe, it } from "node:test";
import { createRoot, type Root } from "react-dom/client";
import { ArchiveView } from "../components/archive/archive-view.tsx";
import { DeleteCardsDialog } from "../components/cards/delete-cards-dialog.tsx";
import { CreateView } from "../components/create/create-view.tsx";
import { DeleteLessonConfirm } from "../components/delete-lesson-confirm.tsx";
import type { DeletedGroup } from "../src/core/contracts/deleted.ts";

const originalFetch = globalThis.fetch;
let root: Root | undefined;
let host: HTMLDivElement | undefined;
let groups: DeletedGroup[];
let calls: Array<{ method: string; url: string; body: Record<string, unknown> | null }>;
let studyEvents = 0;
let failNext: { match: RegExp; status: number; error: string } | null = null;

const group = (over: Partial<DeletedGroup> & { deletionId: string }): DeletedGroup => ({
	at: "2026-12-03T10:00:00.000Z",
	cause: "cards-screen",
	causeLabel: "Deleted on the Cards screen",
	courseId: "anat",
	course: "Anatomy",
	cards: [],
	lessons: [],
	pdfs: [],
	quizzes: [],
	...over,
});
const cardsOf = (n: number) => Array.from({ length: n }, (_, i) => ({ id: `c${i + 1}`, question: `Question ${i + 1}` }));
const day = (iso: string) => new Date(iso).toLocaleDateString(undefined, { dateStyle: "medium" });

const onStudyChanged = () => void studyEvents++;
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

beforeEach(() => {
	calls = [];
	studyEvents = 0;
	failNext = null;
	groups = [
		group({ deletionId: "d1", cards: cardsOf(3) }),
		group({ deletionId: "d2", cause: "lesson", causeLabel: "Lesson deleted", lessons: [{ id: "chat_1", title: "The heart in one hour" }], at: "2026-12-02T10:00:00.000Z" }),
		group({ deletionId: "d3", cause: "pdf", causeLabel: "PDF deleted", courseId: null, course: "No course", pdfs: [{ id: "lec_1", title: "Heart notes" }], at: "2026-12-01T10:00:00.000Z" }),
		group({ deletionId: "d4", cause: "duplicates", causeLabel: "Duplicates removed", courseId: "phys", course: "Physiology", cards: [{ id: "x1", question: "What is the GFR?" }], at: "2026-11-30T10:00:00.000Z" }),
	];
	window.addEventListener("lh:study-changed", onStudyChanged);
	globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
		const url = new URL(String(input), "http://test");
		const method = init?.method ?? "GET";
		const body = init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : null;
		calls.push({ method, url: `${url.pathname}${url.search}`, body });
		if (failNext && failNext.match.test(url.pathname)) {
			const f = failNext;
			failNext = null;
			return json({ error: f.error }, f.status);
		}
		if (url.pathname === "/api/deleted") return json({ groups });
		if (url.pathname === "/api/deleted/restore" || url.pathname === "/api/deleted/purge") {
			const gone = new Set([...((body?.cards as string[] | undefined) ?? []), ...((body?.lessons as string[] | undefined) ?? []), ...((body?.pdfs as string[] | undefined) ?? []), ...((body?.quizzes as string[] | undefined) ?? [])]);
			groups = groups
				.map((g) => ({ ...g, cards: g.cards.filter((c) => !gone.has(c.id)), lessons: g.lessons.filter((l) => !gone.has(l.id)), pdfs: g.pdfs.filter((p) => !gone.has(p.id)), quizzes: g.quizzes.filter((q) => !gone.has(q.id)) }))
				.filter((g) => g.cards.length + g.lessons.length + g.pdfs.length + g.quizzes.length > 0);
			return json({ ok: true });
		}
		const del = /^\/api\/chats\/([^/]+)$/.exec(url.pathname);
		if (del && method === "DELETE") {
			groups = groups.filter((g) => !g.lessons.some((l) => l.id === del[1]));
			return json({ ok: true, mode: url.searchParams.get("mode"), graphRevision: 7 });
		}
		if (url.pathname === "/api/chats") return json({ chats: [] });
		if (url.pathname === "/api/archive/cards") return json({ cards: [] });
		if (url.pathname === "/api/archive/exams") return json({ exams: [] });
		if (url.pathname === "/api/archive/quizzes") return json({ quizzes: [] });
		if (url.pathname === "/api/archive/pdfs") return json({ sources: [] });
		if (url.pathname === "/api/study/courses") return json({ courses: [] });
		if (url.pathname === "/api/archive/courses") return json({ courses: [] });
		return json({ error: "not faked" }, 404);
	}) as typeof fetch;
});

afterEach(async () => {
	globalThis.fetch = originalFetch;
	window.removeEventListener("lh:study-changed", onStudyChanged);
	if (root) await act(async () => root!.unmount());
	host?.remove();
	root = host = undefined;
});

const $ = (testid: string) => document.querySelector(`[data-testid="${testid}"]`) as HTMLElement | null;
const $$ = (testid: string) => [...document.querySelectorAll(`[data-testid="${testid}"]`)] as HTMLElement[];
const settle = (ms = 40) => act(async () => { await new Promise((r) => setTimeout(r, ms)); });
const click = async (el: Element | null | undefined) => {
	assert.ok(el, "the element to click exists");
	await act(async () => {
		(el as HTMLElement).dispatchEvent(new dom.window.Event("click", { bubbles: true, cancelable: true }));
	});
	await settle(60);
};
async function mount(node: React.ReactNode) {
	host = document.createElement("div");
	document.body.append(host);
	root = createRoot(host);
	await act(async () => root!.render(node));
	await settle(80);
}
const openDeleted = async () => {
	await mount(<ArchiveView />);
};
const typeSearch = async (text: string) => {
	const input = $("archive-search") as HTMLInputElement;
	await act(async () => {
		const setter = Object.getOwnPropertyDescriptor(dom.window.HTMLInputElement.prototype, "value")!.set!;
		setter.call(input, text);
		input.dispatchEvent(new dom.window.Event("input", { bubbles: true }));
	});
	await settle(350);
};
/** The block names in screen order, and the titles of the deleted rows in each. */
const blocks = () =>
	$$("archive-block").map((b) => [b.querySelector('[data-testid="archive-block-name"]')!.textContent, [...b.querySelectorAll('[data-testid="deleted-group-title"]')].map((t) => t.textContent)]);
/** Leaves the screen and opens it again (the list is read afresh). */
const reopen = async () => {
	await act(async () => root!.unmount());
	host!.remove();
	await openDeleted();
};
const posted = (url: string) => calls.filter((c) => c.url === url && c.method === "POST").map((c) => c.body);

describe("Deleted in the Archive's course blocks", () => {
	it("puts each group into its course's block under Deleted, newest first, and the things of no course last", async () => {
		await openDeleted();
		assert.equal($("archive-tab-deleted"), null, "no tabs any more");
		assert.deepEqual(blocks(), [
			["Anatomy", [`${day("2026-12-03T10:00:00.000Z")} · 3 cards`, `${day("2026-12-02T10:00:00.000Z")} · The heart in one hour`]],
			["Physiology", [`${day("2026-11-30T10:00:00.000Z")} · 1 card`]],
			["No course", [`${day("2026-12-01T10:00:00.000Z")} · Heart notes`]],
		]);
		assert.deepEqual(
			$$("archive-section").map((s) => s.getAttribute("data-kind")),
			["deleted", "deleted", "deleted"],
		);
	});

	it("lists the groups: day · what on the first line, the cause on the second", async () => {
		await openDeleted();
		assert.equal($$("deleted-group").length, 4);
		assert.deepEqual($$("deleted-group-cause").map((t) => t.textContent), ["Deleted on the Cards screen", "Lesson deleted", "Duplicates removed", "PDF deleted"]);
		assert.equal($$("deleted-restore-all").length, 2, "card groups only");
		assert.equal($$("deleted-lesson-restore").length, 1);
		assert.equal($$("deleted-pdf-restore").length, 1);
		assert.equal($("deleted-cards"), null, "the cards are folded until Show cards");
	});

	it("with nothing deleted (and nothing archived) the screen says the archive is empty", async () => {
		groups = [];
		await openDeleted();
		assert.equal($("deleted-group"), null);
		assert.ok($("archive-empty"));
	});

	it("Restore all brings the group's cards back, the list is read again and the other screens hear of it", async () => {
		await openDeleted();
		await click($$("deleted-restore-all")[0]);
		assert.deepEqual(posted("/api/deleted/restore"), [{ cards: ["c1", "c2", "c3"] }]);
		assert.equal($$("deleted-group").length, 3);
		assert.equal(studyEvents, 1);
	});

	it("Show cards lists the questions and a single Restore brings back just that card", async () => {
		await openDeleted();
		await click($$("deleted-show-cards")[0]);
		assert.deepEqual($$("deleted-card-question").map((q) => q.textContent), ["Question 1", "Question 2", "Question 3"]);
		await click($$("deleted-card-restore")[1]);
		assert.deepEqual(posted("/api/deleted/restore"), [{ cards: ["c2"] }]);
		assert.deepEqual($$("deleted-card-question").map((q) => q.textContent), ["Question 1", "Question 3"], "the group stays open, one card fewer");
		await click($$("deleted-show-cards")[0]);
		assert.equal($("deleted-cards"), null, "toggled shut");
	});

	it("Show cards has an Open in Cards link: this deletion plus the course; none for a group with no course", async () => {
		groups.push(group({ deletionId: "d5", courseId: null, course: "No course", cards: [{ id: "n1", question: "Orphan question" }], at: "2026-11-29T10:00:00.000Z" }));
		await openDeleted();
		assert.equal($("deleted-open-cards"), null, "folded: only inside Show cards");
		const query = (el: HTMLElement | null) => new URLSearchParams(el!.getAttribute("href")!.split("?")[1]).get("q");
		await click($$("deleted-show-cards")[0]);
		assert.equal($("deleted-open-cards")!.textContent!.trim(), "Open in Cards");
		assert.equal(query($("deleted-open-cards")), "deletion:d1 deck:Anatomy");
		await click($$("deleted-show-cards")[0]);
		await click($$("deleted-show-cards")[1]); // Physiology's group
		assert.equal(query($("deleted-open-cards")), "deletion:d4 deck:Physiology");
		await click($$("deleted-show-cards")[1]);
		await click($$("deleted-show-cards")[2]);
		assert.equal(query($("deleted-open-cards")), "deletion:d5", "no course, no deck term");
	});

	it("while the search shows a group partially, Open in Cards adds the phrase; a whole group does not", async () => {
		await openDeleted();
		await typeSearch("question 2");
		await click($("deleted-show-cards"));
		assert.equal(new URLSearchParams($("deleted-open-cards")!.getAttribute("href")!.split("?")[1]).get("q"), 'deletion:d1 deck:Anatomy "question 2"');
		await typeSearch("physio");
		await click($("deleted-show-cards"));
		assert.equal(new URLSearchParams($("deleted-open-cards")!.getAttribute("href")!.split("?")[1]).get("q"), "deletion:d4 deck:Physiology", "the course name keeps the group whole");
	});

	it("Delete for good asks first, names the count, and Cancel changes nothing", async () => {
		await openDeleted();
		await click($$("deleted-purge")[0]);
		assert.equal($("deleted-purge-text")!.textContent, "Delete 3 cards for good? They cannot be brought back in the app.");
		await click($("deleted-purge-confirm-cancel"));
		assert.equal($("deleted-purge-confirm-dialog"), null);
		assert.deepEqual(posted("/api/deleted/purge"), []);
		assert.equal($$("deleted-group").length, 4);
	});

	it("after the confirmation the cards are deleted for good, the group is gone and the other screens hear of it", async () => {
		await openDeleted();
		await click($$("deleted-purge")[0]);
		await click($("deleted-purge-confirm-confirm"));
		assert.deepEqual(posted("/api/deleted/purge"), [{ cards: ["c1", "c2", "c3"] }]);
		assert.equal($("deleted-purge-confirm-dialog"), null);
		assert.equal($$("deleted-group").length, 3);
		assert.equal(studyEvents, 1);
	});

	it("words the confirm for one card in the singular", async () => {
		await openDeleted();
		await click($$("deleted-purge")[1]);
		assert.equal($("deleted-purge-text")!.textContent, "Delete this card for good? It cannot be brought back in the app.");
	});

	it("a lesson: Restore, and Delete for good opens the usual delete dialog (with the graph question) and, once deleted, the list is read again", async () => {
		await openDeleted();
		await click($("deleted-lesson-restore"));
		assert.deepEqual(posted("/api/deleted/restore"), [{ lessons: ["chat_1"] }]);
		assert.equal($("deleted-lesson"), null);

		groups = [group({ deletionId: "d2", cause: "lesson", causeLabel: "Lesson deleted", lessons: [{ id: "chat_1", title: "The heart in one hour" }] })];
		await reopen();
		let revision = 0;
		const onRevision = (e: Event) => void (revision = (e as CustomEvent<{ revision: number }>).detail.revision);
		window.addEventListener("lh:graph-revision", onRevision);
		await click($("deleted-lesson-purge"));
		assert.ok($("delete-session-dialog"), "the existing DeleteSessionDialog");
		assert.match($("session-name-code")!.textContent!, /The heart in one hour/);
		assert.ok($(("delete-traces")), "it asks about the graph traces");
		await click($("delete-confirm"));
		window.removeEventListener("lh:graph-revision", onRevision);
		assert.ok(calls.some((c) => c.method === "DELETE" && c.url === "/api/chats/chat_1?mode=preserve-graph"));
		assert.equal($("delete-session-dialog"), null);
		assert.equal($$("deleted-group").length, 0);
		assert.ok($("archive-empty"));
		assert.equal(revision, 7);
		assert.equal(studyEvents >= 1, true);
	});

	it("a PDF: Restore, and Delete for good confirms with the PDF's name and says its cards stay", async () => {
		await openDeleted();
		await click($("deleted-pdf-purge"));
		assert.equal($("deleted-purge-text")!.textContent, "Delete Heart notes for good? The PDF and its pages are removed; its cards stay.");
		await click($("deleted-purge-confirm-confirm"));
		assert.deepEqual(posted("/api/deleted/purge"), [{ pdfs: ["lec_1"] }]);
		assert.equal($("deleted-pdf"), null);
		groups = [group({ deletionId: "d3", cause: "pdf", causeLabel: "PDF deleted", courseId: null, course: "No course", pdfs: [{ id: "lec_2", title: "Lungs" }] })];
		await reopen();
		await click($("deleted-pdf-restore"));
		assert.deepEqual(posted("/api/deleted/restore").at(-1), { pdfs: ["lec_2"] });
	});

	it("a practice quiz: its title, the cause, Restore, and Delete for good confirms with the quiz text (its adopted cards stay)", async () => {
		groups = [group({ deletionId: "d5", cause: "quiz", causeLabel: "Practice quiz deleted", quizzes: [{ id: "qz_1", title: "Weak spots · Dec 3, 2026" }] })];
		await openDeleted();
		assert.equal($("deleted-group-title")!.textContent, `${day("2026-12-03T10:00:00.000Z")} · Weak spots · Dec 3, 2026`);
		assert.equal($("deleted-group-cause")!.textContent, "Practice quiz deleted");
		assert.equal($$("deleted-restore-all").length, 0, "no card buttons");
		await click($("deleted-quiz-purge"));
		assert.equal($("deleted-purge-text")!.textContent, "Delete this practice quiz for good? Its questions and answers are removed; cards you adopted from it stay.");
		await click($("deleted-purge-confirm-cancel"));
		assert.deepEqual(posted("/api/deleted/purge"), []);
		await click($("deleted-quiz-restore"));
		assert.deepEqual(posted("/api/deleted/restore"), [{ quizzes: ["qz_1"] }]);
		assert.equal($("deleted-quiz"), null);
		groups = [group({ deletionId: "d5", cause: "quiz", causeLabel: "Practice quiz deleted", quizzes: [{ id: "qz_2", title: "Whole course · Dec 3, 2026" }] })];
		await reopen();
		await click($("deleted-quiz-purge"));
		await click($("deleted-purge-confirm-confirm"));
		assert.deepEqual(posted("/api/deleted/purge"), [{ quizzes: ["qz_2"] }]);
		assert.equal($("deleted-quiz"), null);
	});

	it("the Archive search finds a deleted quiz by its title", async () => {
		groups = [group({ deletionId: "d5", cause: "quiz", causeLabel: "Practice quiz deleted", quizzes: [{ id: "qz_1", title: "Subdeck: Bones · Dec 3, 2026" }] }), ...groups];
		await openDeleted();
		await typeSearch("bones");
		assert.deepEqual(blocks(), [["Anatomy", [`${day("2026-12-03T10:00:00.000Z")} · Subdeck: Bones · Dec 3, 2026`]]]);
		assert.match($("archive-summary")!.textContent!, /deleted item/);
	});

	it("shows the server's message when a restore fails and keeps the list", async () => {
		await openDeleted();
		failNext = { match: /restore/, status: 500, error: "Something broke" };
		await click($$("deleted-restore-all")[0]);
		assert.match($("deleted-error")!.textContent!, /Something broke/);
		assert.equal($$("deleted-group").length, 4);
	});

	it("the search keeps the deleted things whose title matches", async () => {
		await openDeleted();
		await typeSearch("heart");
		assert.deepEqual(blocks(), [
			["Anatomy", [`${day("2026-12-02T10:00:00.000Z")} · The heart in one hour`]],
			["No course", [`${day("2026-12-01T10:00:00.000Z")} · Heart notes`]],
		]);
		assert.match($("archive-summary")!.textContent!, /2 deleted items/);
	});

	it("the search finds deleted cards by their question: 1 of 3 cards matches, and Restore 1 / Delete 1 for good act on that card only", async () => {
		await openDeleted();
		await typeSearch("question 2");
		assert.deepEqual(blocks(), [["Anatomy", [`${day("2026-12-03T10:00:00.000Z")} · 1 of 3 cards matches`]]]);
		assert.equal($("deleted-restore-all")!.textContent!.trim(), "Restore 1");
		assert.equal($("deleted-purge")!.textContent!.trim(), "Delete 1 for good");
		await click($("deleted-show-cards"));
		assert.deepEqual($$("deleted-card-question").map((q) => q.textContent), ["Question 2"]);
		await click($("deleted-purge"));
		assert.equal($("deleted-purge-text")!.textContent, "Delete this card for good? It cannot be brought back in the app.");
		await click($("deleted-purge-confirm-cancel"));
		await click($("deleted-restore-all"));
		assert.deepEqual(posted("/api/deleted/restore"), [{ cards: ["c2"] }]);
	});

	it("a course name in the search keeps its whole block, Deleted included", async () => {
		await openDeleted();
		await typeSearch("physio");
		assert.deepEqual(blocks(), [["Physiology", [`${day("2026-11-30T10:00:00.000Z")} · 1 card`]]]);
		assert.equal($("deleted-restore-all")!.textContent!.trim(), "Restore all");
	});
});

describe("the sidebar's short lesson delete confirm", () => {
	const chat = { id: "chat 1", title: "The heart in one hour" };

	it("says where the lesson goes, and Cancel deletes nothing", async () => {
		let closed = 0;
		await mount(<DeleteLessonConfirm chat={chat} onClose={() => void closed++} onDeleted={() => {}} />);
		assert.equal($("lesson-delete-confirm-text")!.textContent, "Delete The heart in one hour? It moves to Deleted in the Archive; you can restore it or delete it for good there.");
		assert.equal($("lesson-delete-confirm-cancel")!.textContent, "Cancel");
		assert.equal($("lesson-delete-confirm-confirm")!.textContent, "Delete");
		await click($("lesson-delete-confirm-cancel"));
		assert.equal(closed, 1);
		assert.deepEqual(calls, []);
	});

	it("Delete sends PUT deleted:true and tells the sidebar", async () => {
		const done: string[] = [];
		await mount(<DeleteLessonConfirm chat={chat} onClose={() => {}} onDeleted={(id) => void done.push(id)} />);
		globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
			calls.push({ method: init?.method ?? "GET", url: String(input), body: JSON.parse(String(init?.body)) as Record<string, unknown> });
			return json({ deleted: true });
		}) as typeof fetch;
		await click($("lesson-delete-confirm-confirm"));
		assert.deepEqual(calls, [{ method: "PUT", url: "/api/chats/chat%201/deleted", body: { deleted: true } }]);
		assert.deepEqual(done, ["chat 1"]);
	});

	it("shows the server's line on a 409 and stays open", async () => {
		const done: string[] = [];
		await mount(<DeleteLessonConfirm chat={chat} onClose={() => {}} onDeleted={(id) => void done.push(id)} />);
		globalThis.fetch = (async () => json({ error: "A turn is running in this session — try again when it finishes", code: "turn_in_flight" }, 409)) as typeof fetch;
		await click($("lesson-delete-confirm-confirm"));
		assert.match($("lesson-delete-confirm-error")!.textContent!, /A turn is running/);
		assert.deepEqual(done, []);
		assert.ok($("lesson-delete-confirm-dialog"));
	});

	it("is what the sidebar's Delete… opens — not the graph dialog any more", () => {
		const source = fs.readFileSync(new URL("../components/sidebar.tsx", import.meta.url), "utf-8");
		assert.match(source, /<DeleteLessonConfirm/);
		assert.doesNotMatch(source, /DeleteSessionDialog/);
	});
});

describe("the Library's Delete on a PDF", () => {
	const pdf = (id: string, title: string) => ({ id, title, pages: 3, courseId: null, needsCards: true });
	let sources: ReturnType<typeof pdf>[];
	const server = () => {
		globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
			const url = String(input);
			const method = init?.method ?? "GET";
			calls.push({ method, url, body: init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : null });
			if (failNext && failNext.match.test(url)) {
				const f = failNext;
				failNext = null;
				return json({ error: f.error }, f.status);
			}
			const put = /^\/api\/library\/([^/]+)\/deleted$/.exec(url);
			if (put && method === "PUT") {
				sources = sources.filter((s) => s.id !== decodeURIComponent(put[1]!));
				return json({ source: {} });
			}
			if (url === "/api/library") return json({ sources });
			if (url.startsWith("/api/create/courses")) return json({ courses: [] });
			if (url.startsWith("/api/create/jobs?")) return json({ jobs: [] });
			return json({ error: `unexpected ${url}` }, 404);
		}) as typeof fetch;
	};
	beforeEach(() => {
		sources = [pdf("lec1", "Slides 4"), pdf("lec 2", "Slides 5")];
		server();
	});

	it("has a Delete button next to Archive; it asks first and names where the PDF goes", async () => {
		await mount(<CreateView />);
		assert.equal($$("create-lecture-delete").length, 2);
		await click($$("create-lecture-delete")[1]);
		assert.equal($("lecture-delete-text")!.textContent, "Delete Slides 5? It moves to Deleted in the Archive; its cards stay. You can restore it or delete it for good there.");
		await click($("lecture-delete-cancel"));
		assert.equal($("lecture-delete-dialog"), null);
		assert.equal(calls.some((c) => c.method === "PUT"), false);
		assert.equal($$("create-lecture").length, 2);
	});

	it("Delete sends PUT deleted:true for that PDF and the list is read again without it", async () => {
		await mount(<CreateView />);
		await click($$("create-lecture-delete")[1]);
		await click($("lecture-delete-confirm"));
		const put = calls.find((c) => c.method === "PUT")!;
		assert.equal(put.url, "/api/library/lec%202/deleted");
		assert.deepEqual(put.body, { deleted: true });
		assert.equal($("lecture-delete-dialog"), null);
		assert.equal($$("create-lecture").length, 1);
		assert.match($("create-lecture")!.textContent ?? "", /Slides 4/);
	});

	it("keeps the dialog open with the server's message when it fails", async () => {
		await mount(<CreateView />);
		await click($("create-lecture-delete"));
		failNext = { match: /deleted$/, status: 404, error: "Unknown PDF" };
		await click($("lecture-delete-confirm"));
		assert.match($("lecture-delete-error")!.textContent!, /Unknown PDF/);
		assert.equal($$("create-lecture").length, 2);
	});
});

describe("the changed dialog texts", () => {
	it("the Cards screen's delete dialog points to Deleted in the Archive (one card: restore it)", async () => {
		await mount(<DeleteCardsDialog count={3} busy={false} onClose={() => {}} onConfirm={() => {}} />);
		assert.match($("cards-delete-dialog")!.textContent!, /Their review history stays; you can undo this right after or restore them from Deleted in the Archive\./);
		await act(async () => root!.unmount());
		host!.remove();
		await mount(<DeleteCardsDialog count={1} busy={false} onClose={() => {}} onConfirm={() => {}} />);
		assert.match($("cards-delete-dialog")!.textContent!, /Their review history stays; you can undo this right after or restore it from Deleted in the Archive\./);
	});
});
