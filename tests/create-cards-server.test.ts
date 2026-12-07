/**
 * The cards runner (src/server/create-cards.ts) end to end with a SCRIPTED model, a fake PDF session and fake
 * page layouts: a throw-away create store, study store and library — never data/*, never the real Claude
 * CLI or a real PDF engine.
 */

import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { after, describe, it } from "node:test";
import { ClaudeAskError, type AskClaude, type AskClaudeRequest } from "../src/agent/claude-ask.ts";
import { PAGE_IMAGE_LONG_SIDE, type PdfSession } from "../src/agent/create/card-media.ts";
import { CRITIC_SYSTEM, DEDUPE_SYSTEM, GAP_DEDUPE_SYSTEM } from "../src/agent/create/card-prompts.ts";
import { studyCardId } from "../src/core/card-adopt.ts";
import { MASK_VERSION } from "../src/core/card-media.ts";
import { CreateInputError, type LectureSource } from "../src/core/contracts.ts";
import type { FrontBackCard, GapEditInput, GapEditorView, LegendClozeCard, OcclusionCard } from "../src/core/contracts/create-cards.ts";
import { GAPS_GONE_NOTE } from "../src/core/gap-dedupe.ts";
import { ONE_SUBDECK_MESSAGE } from "../src/core/run-subdeck.ts";
import type { Box, PageLayout, PageLine } from "../src/core/contracts/page-layout.ts";
import type { LibraryStore } from "../src/core/ports.ts";
import { StudyInputError } from "../src/core/study-engine.ts";
import { createDeletionLog } from "../src/store/deletions.ts";
import { getCardPage } from "../src/server/card-pages.ts";
import { addPageCard } from "../src/server/card-page-add.ts";
import { redrawMasks, undoRedraw } from "../src/server/card-redraw.ts";
import { editCardGaps, gapEditorView, undoGapEdit } from "../src/server/card-gaps.ts";
import {
	adoptCards,
	cardMediaFile,
	createCardsJob,
	finalizeDuplicates,
	getCardsJob,
	startCardsJob,
	type CardsDeps,
} from "../src/server/create-cards.ts";
import {
	addManualCard,
	editImage,
	editMask,
	pageImage,
	pageImageFile,
	patchCard,
	patchCardLive,
	removeDuplicates,
	removeGapDuplicates,
	restoreCardGaps,
	reviewDuplicates,
	semanticDedupeStep,
	semanticGapGroups,
	semanticGroups,
	balanceGapsOf,
	setAsideGapDuplicates,
	setFocus,
	setInclude,
	setPageExcluded,
	THUMB_LONG_SIDE,
} from "../src/server/create-cards-edit.ts";
import { courseSemanticStep, removeCourseGapDuplicates, reviewCourseDuplicates } from "../src/server/create-courses.ts";
import { createMcqJob, getCreateJob, startCreateJob, stopCreateJob } from "../src/server/create.ts";
import { createCreateStore } from "../src/store/create.ts";
import { createStudyStore } from "../src/store/study.ts";

const root = fs.mkdtempSync(path.join(os.tmpdir(), "create-cards-"));
after(() => fs.rmSync(root, { recursive: true, force: true }));

const NOW = new Date(2026, 10, 4, 10, 0, 0);

function line(id: string, text: string, bbox: Box, extra: Partial<PageLine> = {}): PageLine {
	return { id, text, bbox, tight: null, size: 10, src: "pdf", bold: false, italic: false, underline: false, inFigure: false, ...extra };
}

/** Page n: a title, sentences the cards can quote, and a picture the image cards can point at. */
function layoutFor(n: number): PageLayout {
	const lines = [
		line("L1", `Topic ${n}`, [0.1, 0.05, 0.9, 0.1], { bold: true, size: 20 }),
		line("L2", `Blood backs up into the lungs in case ${n}.`, [0.1, 0.2, 0.9, 0.24]),
		// long enough for the evidence check (it skips pages with hardly any text)
		line("L3", "The heart pumps blood through the body while the valves keep the flow in one direction during every beat of the cycle.", [0.1, 0.26, 0.9, 0.3]),
	];
	return {
		widthPt: 600,
		heightPt: 800,
		lines,
		figures: [{ id: "F1", kind: "raster", bbox: [0.1, 0.4, 0.9, 0.9] }],
		pictures: [[0.1, 0.4, 0.9, 0.9]],
		legends: [],
		chars: lines.reduce((sum, l) => sum + l.text.length, 0),
		title: `Topic ${n}`,
	};
}

function fakeSession(log: { regions: number[] } = { regions: [] }): PdfSession {
	return {
		numPages: 99,
		renderPage: async () => new Uint8Array([0x89, 0x50, 0x4e, 0x47]),
		renderRegion: async (page) => {
			log.regions.push(page);
			const width = 40;
			const height = 30;
			const data = new Uint8ClampedArray(width * height * 4);
			for (let i = 0; i < data.length; i += 4) {
				data[i] = 200;
				data[i + 1] = 120;
				data[i + 2] = 60;
				data[i + 3] = 255;
			}
			return { width, height, data };
		},
		close: async () => undefined,
	};
}

function fakeLibrary(dir: string, entries: Record<string, { title: string; pages: number }>): LibraryStore {
	const sources = (): LectureSource[] =>
		Object.entries(entries).map(([id, e]) => ({
			v: 1,
			id,
			title: e.title,
			fileName: `${e.title}.pdf`,
			bytes: 10,
			sha256: id,
			pages: e.pages,
			addedAt: NOW.toISOString(),
			status: "stored",
		}));
	return {
		add: () => {
			throw new Error("not used");
		},
		get: (id) => sources().find((s) => s.id === id) ?? null,
		list: sources,
		update: () => null,
		pdfPath: (id) => (entries[id] ? path.join(dir, `${id}.pdf`) : null),
		remove: () => false,
	};
}

const pageOf = (req: AskClaudeRequest): number => Number(/Seite (\d+) von/.exec(req.prompt)?.[1]);
const isGlossary = (req: AskClaudeRequest) => req.model === "haiku";
const isCritic = (req: AskClaudeRequest) => req.system === CRITIC_SYSTEM;

const STRUCTURES = ["", "the aorta", "the vena cava", "the pulmonary vein", "the coronary sinus"];

/** A well-formed answer for page n: one card of its own, one more that is the same on every page. */
function pageAnswer(n: number): string {
	return JSON.stringify({
		page_type: "text",
		topic: `Topic ${n}`,
		cards: [
			{
				type: "basic",
				priority: 1,
				front: `Which vessel does ${STRUCTURES[n]} drain into on page ${n}?`,
				back: `The right atrium (case ${n}).`,
				evidence: "Blood backs up into the lungs",
				source: ["L2"],
			},
			{
				type: "basic",
				priority: 2,
				front: "Where does the blood back up in left heart failure?",
				back: "Into the lungs.",
				evidence: "Blood backs up into the lungs",
				source: ["L2"],
			},
		],
	});
}

const scripted: AskClaude = async (req) => {
	if (isGlossary(req)) return { text: JSON.stringify({ terms: [{ canonical: "Pulmonary congestion", variants: ["lung congestion"] }] }), costUsd: 0, durationMs: 1 };
	if (isCritic(req)) return { text: JSON.stringify({ cards: [] }), costUsd: 0, durationMs: 1 };
	return { text: pageAnswer(pageOf(req)), costUsd: 0, durationMs: 1 };
};

function setup(over: Partial<CardsDeps> = {}, pages = 3, title = "Cardiology") {
	const { ask = scripted, ...rest } = over;
	const dir = fs.mkdtempSync(path.join(root, "case-"));
	const create = createCreateStore(path.join(dir, "create"));
	const study = createStudyStore({
		courses: path.join(dir, "courses.jsonl"),
		cards: path.join(dir, "cards.jsonl"),
		reviews: path.join(dir, "reviews.jsonl"),
	});
	study.upsertCourse({ id: "cardio", name: "Cardiology", bufferDays: 5, createdAt: NOW.toISOString() });
	const asked: AskClaudeRequest[] = [];
	const layoutCalls: number[][] = [];
	const regions: number[] = [];
	const studyMediaDir = path.join(dir, "study-media");
	const deps: CardsDeps = {
		create,
		library: fakeLibrary(dir, { lec1: { title, pages } }),
		study,
		ask: async (req) => {
			asked.push(req);
			return ask(req);
		},
		renderPage: async () => new Uint8Array(),
		pageLines: async () => [],
		documentText: async () => "",
		addPdf: async () => {
			throw new Error("not used");
		},
		now: () => NOW,
		retryDelayMs: 0,
		ocrRetryDelayMs: 0,
		openPdf: async () => fakeSession({ regions }),
		layouts: async (_file, pageList) => {
			layoutCalls.push([...pageList]);
			return new Map(pageList.map((n) => [n, layoutFor(n)]));
		},
		recognize: async () => [],
		studyMediaDir,
		...rest,
	};
	return { deps, create, study, asked, layoutCalls, regions, studyMediaDir };
}

async function runJob(deps: CardsDeps, settings: object = {}) {
	const summary = await createCardsJob({ lectureId: "lec1", settings, autostart: false }, deps);
	await startCardsJob(summary.id, {}, deps).settled;
	return summary.id;
}

const frontsOf = (deps: CardsDeps, id: string, page: number) =>
	(getCardsJob(id, deps).pages.find((p) => p.page === page)?.cards ?? []).filter((c) => !c.deleted).map((c) => (c as FrontBackCard).front);

describe("creating a cards job", () => {
	it("names the job after the PDF and plans one pending page per page of the range", async () => {
		const { deps } = setup();
		const job = await createCardsJob({ lectureId: "lec1", settings: { pageFrom: 2, pageTo: 99 }, autostart: false }, deps);
		assert.equal(job.name, "Cardiology");
		assert.equal(job.kind, "cards");
		assert.equal(job.state, "queued");
		assert.equal(job.total, 2);
		const detail = getCardsJob(job.id, deps);
		assert.deepEqual(detail.pages.map((p) => [p.page, p.status]), [[2, "pending"], [3, "pending"]]);
		assert.equal(detail.settings.pageTo, 3);
		assert.equal(detail.settings.language, "en");
	});

	it("puts a PDF that was never put anywhere into the course the job is made for, and leaves one that already has a course", async () => {
		const { deps } = setup();
		const calls: unknown[] = [];
		const spy = { ...deps, library: { ...deps.library, update: ((id: string, patch: unknown) => (calls.push([id, patch]), null)) as typeof deps.library.update } };
		await createCardsJob({ lectureId: "lec1", courseId: "cardio", autostart: false }, spy);
		assert.deepEqual(calls, [["lec1", { courseId: "cardio" }]]);
		calls.length = 0;
		await createCardsJob({ lectureId: "lec1", autostart: false }, spy);
		assert.deepEqual(calls, [], "no course asked for: nothing to settle");
		const decided = { ...spy, library: { ...spy.library, get: (id: string) => ({ ...deps.library.get(id)!, courseId: null }) } };
		await createCardsJob({ lectureId: "lec1", courseId: "cardio", autostart: false }, decided);
		assert.deepEqual(calls, [], "'no course' was chosen: it stays");
	});

	it("refuses an unknown PDF and a backwards range, and keeps the two job kinds apart", async () => {
		const { deps } = setup();
		await assert.rejects(createCardsJob({ lectureId: "nope" }, deps), (e) => e instanceof CreateInputError && e.status === 404);
		await assert.rejects(createCardsJob({ lectureId: "lec1", settings: { pageFrom: 3, pageTo: 2 } }, deps), (e) => e instanceof CreateInputError && e.status === 400);
		const cards = await createCardsJob({ lectureId: "lec1", autostart: false }, deps);
		const mcq = await createMcqJob({ lectureId: "lec1", autostart: false }, deps);
		assert.throws(() => getCreateJob(cards.id, deps), (e) => e instanceof CreateInputError && e.status === 409);
		assert.throws(() => getCardsJob(mcq.id, deps), (e) => e instanceof CreateInputError && e.status === 409);
		assert.throws(() => adoptCards(mcq.id, { courseId: "cardio" }, deps), (e) => e instanceof CreateInputError && e.status === 409);
	});
});

describe("running a cards job", () => {
	it("tells the model on every page to leave clinical boxes out", async () => {
		const { deps, asked } = setup();
		await runJob(deps);
		const pagesAsked = asked.filter((r) => pageOf(r) > 0);
		assert.ok(pagesAsked.length > 0);
		assert.ok(pagesAsked.every((r) => (r.system ?? "").includes("# Klinik-Kästen auslassen")));
	});

	it("does not adopt the drafts of a page that is being made right now", async () => {
		const { deps, create, study } = setup();
		const id = await runJob(deps);
		create.update(id, (j) => {
			if (j.kind === "cards") j.pages["2"]!.status = "running";
		});
		const out = adoptCards(id, { courseId: "cardio" }, deps);
		assert.ok(out.skipped > 0, "the running page's drafts are skipped");
		assert.ok(create.readCardPage(id, 2)!.cards.every((c) => !c.adopted));
		assert.ok(study.readCards().every((c) => c.origin.kind !== "pdf" || c.origin.page !== 2));
		assert.ok(create.readCardPage(id, 1)!.cards.some((c) => c.adopted), "the other pages are adopted");
	});

	it("makes draft cards for every page, with the run-level preparation done once", async () => {
		const { deps, asked, layoutCalls } = setup();
		const id = await runJob(deps);
		const detail = getCardsJob(id, deps);
		assert.equal(detail.job.state, "done");
		assert.deepEqual(detail.job.counts, { pending: 0, running: 0, done: 3, error: 0 });
		assert.deepEqual(detail.pages.map((p) => p.topic), ["Topic 1", "Topic 2", "Topic 3"]);
		assert.equal(frontsOf(deps, id, 2)[0], "Which vessel does the vena cava drain into on page 2?");
		assert.ok(detail.pages.every((p) => p.cards.length >= 1 && p.cards.every((c) => c.id.startsWith(`p00${p.page}-c`))));

		// the glossary is asked once (on the fast model), the pages are read once each
		assert.equal(asked.filter(isGlossary).length, 1);
		assert.equal(asked.filter((r) => !isGlossary(r) && !isCritic(r)).length, 3);
		const job = deps.create.get(id)!;
		assert.equal(job.kind === "cards" && job.glossary?.[0]?.canonical, "Pulmonary congestion");
		assert.equal(job.kind === "cards" && job.headings?.["2"], "Topic 2");
		assert.equal(job.kind === "cards" && job.latin, false);
		assert.deepEqual(layoutCalls.flat().filter((n) => n === 2).length >= 1, true);

		// the page prompt names the document, the page and the neighbours; the glossary rides in the system prompt
		const page2 = asked.find((r) => pageOf(r) === 2)!;
		assert.match(page2.prompt, /Dokument: Cardiology — Seite 2 von 3/);
		assert.match(page2.prompt, /Vorherige Seite: "Topic 1"/);
		assert.match(page2.system, /Pulmonary congestion/);
		assert.ok(fs.existsSync(path.join(deps.create.workDir(id), "pages", "p002.png")));
	});

	it("switches the Latin terms on for an anatomy PDF", async () => {
		const { deps } = setup({}, 1, "Anatomie des Herzens");
		const id = await runJob(deps);
		const job = deps.create.get(id)!;
		assert.equal(job.kind === "cards" && job.latin, true);
	});

	it("throws practically identical cards of different pages away at the end (soft, restorable)", async () => {
		const { deps } = setup();
		const id = await runJob(deps);
		const all = getCardsJob(id, deps).pages.flatMap((p) => p.cards);
		const duplicates = all.filter((c) => c.deleted);
		assert.ok(duplicates.length >= 1, "the same question on three pages leaves only one");
		assert.ok(duplicates.every((c) => /duplicate/i.test(c.note ?? "")));
		assert.equal(finalizeDuplicates(id, deps), 0, "a second pass finds nothing more");
		const back = patchCard(id, duplicates[0]!.id, { deleted: false }, deps);
		assert.equal(back.deleted, false);
		assert.equal(back.restored, true);
		finalizeDuplicates(id, deps);
		const restored = getCardsJob(id, deps).pages.flatMap((p) => p.cards).find((c) => c.id === back.id)!;
		assert.equal(restored.deleted, false, "a restored card is never thrown away again");
	});

	it("gives a flagged card to the critic and applies its verdict", async () => {
		const flagged = JSON.stringify({
			topic: "Topic 1",
			cards: [
				{ type: "basic", priority: 2, front: "What is the answer?", back: "Something.", evidence: "this is not on the page", source: ["L2"] },
				{ type: "basic", priority: 2, front: "Where does blood back up?", back: "Into the lungs.", evidence: "Blood backs up into the lungs", source: ["L2"] },
			],
		});
		const { deps, asked } = setup({
			ask: async (req) => {
				if (isGlossary(req)) return { text: JSON.stringify({ terms: [] }), costUsd: 0, durationMs: 1 };
				if (isCritic(req)) return { text: JSON.stringify({ cards: [{ id: "p001-c01", verdict: "delete", reason: "Not on the page" }] }), costUsd: 0, durationMs: 1 };
				return { text: flagged, costUsd: 0, durationMs: 1 };
			},
		}, 1);
		const id = await runJob(deps);
		assert.equal(asked.filter(isCritic).length, 1);
		const [bad, good] = getCardsJob(id, deps).pages[0]!.cards;
		assert.equal(bad!.deleted, true);
		assert.equal(bad!.note, "Critic: Not on the page");
		assert.equal(good!.deleted, false);
	});

	it("survives a failed critic or glossary call", async () => {
		const { deps } = setup({
			ask: async (req) => {
				if (isGlossary(req) || isCritic(req)) throw new ClaudeAskError("boom", "other");
				return { text: pageAnswer(pageOf(req)), costUsd: 0, durationMs: 1 };
			},
		}, 2);
		const id = await runJob(deps);
		assert.equal(getCardsJob(id, deps).job.state, "done");
		const job = deps.create.get(id)!;
		assert.deepEqual(job.kind === "cards" && job.glossary, []);
	});

	it("marks a page whose answer cannot be read as an error and finishes the others", async () => {
		const { deps } = setup({
			ask: async (req) => {
				if (isGlossary(req)) return { text: JSON.stringify({ terms: [] }), costUsd: 0, durationMs: 1 };
				if (pageOf(req) === 2) return { text: "no json at all", costUsd: 0, durationMs: 1 };
				return { text: pageAnswer(pageOf(req)), costUsd: 0, durationMs: 1 };
			},
		});
		const id = await runJob(deps);
		const detail = getCardsJob(id, deps);
		assert.deepEqual(detail.pages.map((p) => p.status), ["done", "error", "done"]);
		assert.match(detail.pages[1]!.error ?? "", /JSON/i);
		assert.equal(detail.job.state, "done");
	});

	it("stops the whole run when the sign-in is gone and says why", async () => {
		const { deps } = setup({
			ask: async () => {
				throw new ClaudeAskError("Not signed in — run /login", "auth");
			},
		});
		const id = await runJob(deps);
		const detail = getCardsJob(id, deps);
		assert.equal(detail.job.state, "stopped");
		assert.match(detail.job.blocked ?? "", /signed in/);
		assert.ok(detail.pages.every((p) => p.status === "pending"));
	});

	it("resumes only the unfinished pages", async () => {
		let fail = true;
		const { deps, asked } = setup({
			ask: async (req) => {
				if (isGlossary(req)) return { text: JSON.stringify({ terms: [] }), costUsd: 0, durationMs: 1 };
				if (pageOf(req) === 2 && fail) return { text: "no json", costUsd: 0, durationMs: 1 };
				return { text: pageAnswer(pageOf(req)), costUsd: 0, durationMs: 1 };
			},
		});
		const id = await runJob(deps);
		fail = false;
		asked.length = 0;
		await startCardsJob(id, {}, deps).settled;
		assert.deepEqual(asked.filter((r) => !isGlossary(r) && !isCritic(r)).map(pageOf), [2]);
		assert.equal(getCardsJob(id, deps).job.counts.done, 3);
		assert.equal(startCardsJob(id, {}, deps).started, false, "nothing left to do");
	});

	it("goes through the start route's dispatch and can be stopped", async () => {
		let release!: () => void;
		const gate = new Promise<void>((resolve) => (release = resolve));
		const { deps } = setup({
			ask: async (req) => {
				if (isGlossary(req)) return { text: JSON.stringify({ terms: [] }), costUsd: 0, durationMs: 1 };
				await gate;
				return { text: pageAnswer(pageOf(req)), costUsd: 0, durationMs: 1 };
			},
		}, 3);
		const summary = await createCardsJob({ lectureId: "lec1", autostart: false, settings: { concurrency: 1 } }, deps);
		const run = startCreateJob(summary.id, {}, deps);
		assert.equal(run.started, true);
		assert.equal(startCreateJob(summary.id, {}, deps).started, false, "a run is already going");
		assert.equal(stopCreateJob(summary.id), true);
		release();
		await run.settled;
		const detail = getCardsJob(summary.id, deps);
		assert.equal(detail.job.state, "stopped");
		assert.ok(detail.pages.every((p) => p.status !== "running"));
	});
});

describe("running a page again", () => {
	it("keeps the learner's own and the adopted cards with their ids and numbers the fresh ones after them", async () => {
		const { deps, create } = setup({}, 1);
		const id = await runJob(deps);
		const first = create.readCardPage(id, 1)!;
		const [a, b] = first.cards as FrontBackCard[];
		a!.manual = true; // the learner's own
		create.writeCardPage(id, first);
		assert.equal(adoptCards(id, { courseId: "cardio", cardIds: [b!.id] }, deps).adopted, 1);

		await startCardsJob(id, { pages: [1] }, deps).settled;
		const again = create.readCardPage(id, 1)!;
		const ids = again.cards.map((c) => c.id);
		assert.ok(ids.includes(a!.id) && ids.includes(b!.id), "both kept");
		assert.equal(new Set(ids).size, ids.length, "no id twice");
		assert.ok(again.cards.find((c) => c.id === b!.id)!.adopted, "still marked as adopted");
		const fresh = again.cards.filter((c) => c.id !== a!.id && c.id !== b!.id);
		assert.ok(fresh.length >= 1);
		assert.ok(fresh.every((c) => Number(/-c(\d+)$/.exec(c.id)![1]) > 2), "fresh cards come after the kept ones");
	});

	it("keeps the stored page layout, unless it is from before the embedded pictures were noted", async () => {
		const { deps, create, layoutCalls } = setup({}, 1);
		const id = await runJob(deps);
		let before = layoutCalls.length;
		await startCardsJob(id, { pages: [1] }, deps).settled;
		assert.equal(layoutCalls.length, before, "the stored layout is used");

		const { pictures: _, ...old } = create.readLayout(id, 1)!;
		create.writeLayout(id, 1, old);
		before = layoutCalls.length;
		await startCardsJob(id, { pages: [1] }, deps).settled;
		assert.deepEqual(layoutCalls.slice(before), [[1]], "read from the PDF again");
		assert.ok(create.readLayout(id, 1)!.pictures, "and stored in the new form");
	});
});

describe("a page whose text recognition failed", () => {
	const failing = () => {
		const state = { broken: true };
		const { deps, create, asked } = setup({ layouts: async (_file, pageList) => new Map(pageList.map((n) => [n, { ...layoutFor(n), ...(state.broken ? { ocrError: "no vision today" } : {}) }])) }, 1);
		return { deps, create, asked, state };
	};

	it("makes no cards and keeps nothing of the reading; trying again reads the page anew", async () => {
		const { deps, create, asked, state } = failing();
		const id = await runJob(deps);
		const [page] = getCardsJob(id, deps).pages;
		assert.equal(page!.status, "error");
		assert.match(page!.error ?? "", /Reading the text in this page's pictures failed, so no cards were made\. \(no vision today\)/);
		assert.deepEqual(page!.cards, []);
		assert.equal(asked.length, 0, "Claude was not asked");
		assert.equal(create.readLayout(id, 1), null, "the reading is not kept");

		state.broken = false;
		await startCardsJob(id, { pages: [1] }, deps).settled;
		assert.equal(getCardsJob(id, deps).pages[0]!.status, "done");
		assert.ok(getCardsJob(id, deps).pages[0]!.cards.length > 0);
		assert.ok(create.readLayout(id, 1), "and now it is kept");
	});

	/** Page 2's text recognition fails on its first `failures` readings (the first is the glossary's sample). */
	const failingPage2 = (failures: number, over: Partial<CardsDeps> = {}) => {
		const state = { reads: 0 };
		const { deps, asked } = setup({
			layouts: async (_file, pageList, opts) =>
				new Map(
					pageList.map((n) => {
						const broken = n === 2 && opts?.ocr !== false && ++state.reads <= failures;
						return [n, { ...layoutFor(n), ...(broken ? { ocrError: "no vision today" } : {}) }];
					}),
				),
			...over,
		});
		const pagesAsked = () => asked.filter((r) => !isGlossary(r) && !isCritic(r)).map(pageOf);
		return { deps, state, pagesAsked };
	};

	it("is tried once more after all the others, and made then", async () => {
		const { deps, state, pagesAsked } = failingPage2(2);
		const id = await runJob(deps, { concurrency: 1 });
		assert.deepEqual(pagesAsked(), [1, 3, 2]);
		assert.equal(state.reads, 3);
		const detail = getCardsJob(id, deps);
		assert.deepEqual(detail.pages.map((p) => p.status), ["done", "done", "done"]);
		assert.equal(detail.pages[1]!.error, undefined);
		assert.equal(detail.job.state, "done");
	});

	it("is given up after that one further try", async () => {
		const { deps, state, pagesAsked } = failingPage2(99);
		const id = await runJob(deps, { concurrency: 1 });
		assert.equal(state.reads, 3, "the sample, the run, the further try");
		assert.deepEqual(pagesAsked(), [1, 3]);
		assert.deepEqual(getCardsJob(id, deps).pages.map((p) => p.status), ["done", "error", "done"]);
		assert.equal(getCardsJob(id, deps).job.state, "done");
	});

	it("waits as waiting, and a stop of the run ends the wait", async () => {
		const { deps, state } = failingPage2(99, { ocrRetryDelayMs: 60_000 });
		const summary = await createCardsJob({ lectureId: "lec1", settings: { concurrency: 1 }, autostart: false }, deps);
		const { settled } = startCardsJob(summary.id, {}, deps);
		const statuses = () => getCardsJob(summary.id, deps).pages.map((p) => p.status);
		while (!(statuses()[2] === "done" && statuses()[1] === "pending")) await new Promise((resolve) => setImmediate(resolve));
		assert.equal(stopCreateJob(summary.id), true);
		await settled;
		assert.equal(state.reads, 2, "no further try");
		assert.deepEqual(statuses(), ["done", "pending", "done"]);
		assert.equal(getCardsJob(summary.id, deps).job.state, "stopped");
	});

	it("is the only failure tried again", async () => {
		const state = { reads: 0 };
		const { deps } = setup({
			layouts: async (_file, pageList, opts) => {
				if (pageList.includes(2) && opts?.ocr !== false) {
					state.reads++;
					throw new Error("broken page");
				}
				return new Map(pageList.map((n) => [n, layoutFor(n)]));
			},
		});
		const id = await runJob(deps, { concurrency: 1 });
		assert.equal(state.reads, 2, "the sample and the run");
		assert.deepEqual(getCardsJob(id, deps).pages.map((p) => p.status), ["done", "error", "done"]);
	});

	it("still lets a card be made by hand, without keeping the reading", async () => {
		const { deps, create, state } = failing();
		state.broken = false;
		const id = await runJob(deps);
		fs.rmSync(path.join(path.dirname(create.workDir(id)), "layouts"), { recursive: true }); // as for a page whose layout is not at hand
		assert.equal(create.readLayout(id, 1), null);
		state.broken = true;
		const before = getCardsJob(id, deps).pages[0]!.cards.length;
		const cards = await addManualCard(id, 1, { type: "basic", front: "What is preload?", back: "The stretch of the ventricle before it contracts.", tier: 1 }, deps);
		assert.equal(cards.length, before + 1);
		assert.equal(create.readLayout(id, 1), null);
	});
});

describe("adopting cards", () => {
	it("makes study cards of the course, once, with the pictures copied", async () => {
		const withImage = JSON.stringify({
			topic: "Topic 1",
			cards: [
				{ type: "basic", priority: 1, front: "Where does blood back up?", back: "Into the lungs.", evidence: "Blood backs up into the lungs", source: ["L2"] },
				{
					type: "image_question",
					priority: 1,
					front: "What does this figure show?",
					back: "The lungs.",
					image: { ref: "F1" },
					evidence: "Blood backs up into the lungs",
					source: ["L2"],
				},
			],
		});
		const { deps, study, studyMediaDir } = setup({
			ask: async (req) => {
				if (isGlossary(req)) return { text: JSON.stringify({ terms: [] }), costUsd: 0, durationMs: 1 };
				return { text: withImage, costUsd: 0, durationMs: 1 };
			},
		}, 1);
		const id = await runJob(deps);
		const cards = getCardsJob(id, deps).pages[0]!.cards;
		assert.equal(cards.length, 2);

		const result = adoptCards(id, { courseId: "cardio" }, deps);
		assert.deepEqual(result, { adopted: 2, skipped: 0 });
		const made = study.readCards().filter((c) => c.courseId === "cardio");
		assert.equal(made.length, 2);
		assert.ok(made.every((c) => c.id.startsWith(`crt_${id}_`) && c.origin.kind === "pdf"));
		const media = fs.readdirSync(studyMediaDir);
		assert.ok(media.some((f) => f.startsWith("img_")), "the context picture reached the study media folder");

		// the list can fetch the picture of a draft, and nothing else
		const picture = cards.map((c) => (c as FrontBackCard).image?.file).find(Boolean)!;
		assert.ok(picture, "the picture question has its context picture");
		const served = cardMediaFile(id, picture, deps);
		assert.equal(served.file, path.join(deps.create.mediaDir(id), picture));
		assert.match(served.type, /^image\/(png|jpeg)$/);
		for (const bad of ["../job.json", "job.json", ".hidden.png", "nope.png", "a/b.png"]) {
			assert.throws(() => cardMediaFile(id, bad, deps), (e) => e instanceof CreateInputError && e.status === 404, bad);
		}

		// adopting again changes nothing
		assert.deepEqual(adoptCards(id, { courseId: "cardio" }, deps), { adopted: 0, skipped: 2 });
		assert.equal(study.readCards().filter((c) => c.courseId === "cardio").length, 2);
		assert.equal(getCardsJob(id, deps).job.adopted, 2);

		// an adopted card is a study card now
		assert.throws(() => patchCard(id, cards[0]!.id, { deleted: true }, deps), (e) => e instanceof CreateInputError && e.status === 409);
		assert.throws(() => adoptCards(id, { courseId: "nope" }, deps), (e) => e instanceof CreateInputError && e.status === 404);
	});

	it("leaves deleted drafts out and adopts just the named ones", async () => {
		const { deps, study } = setup({}, 2);
		const id = await runJob(deps);
		const cards = getCardsJob(id, deps).pages.flatMap((p) => p.cards).filter((c) => !c.deleted);
		assert.ok(cards.length >= 2);
		const [one, two] = cards;
		patchCard(id, two!.id, { deleted: true }, deps);
		assert.equal(patchCard(id, two!.id, { deleted: true }, deps).deleted, true);
		assert.deepEqual(adoptCards(id, { courseId: "cardio", cardIds: [one!.id, two!.id] }, deps), { adopted: 1, skipped: 1 });
		assert.equal(study.readCards().length, 1);
		assert.throws(() => patchCard(id, "p009-c01", { deleted: true }, deps), (e) => e instanceof CreateInputError && e.status === 404);
		assert.throws(() => patchCard(id, "../x", { deleted: true }, deps), (e) => e instanceof CreateInputError && e.status === 404);
	});
});


// ─── the focus screen ────────────────────────────────────────────────────────

/** Page 1: a question card, a picture question, and an occlusion card with two masks. */
const FOCUS_ANSWER = JSON.stringify({
	topic: "Topic 1",
	cards: [
		{ type: "basic", priority: 1, front: "Where does blood back up?", back: "Into the lungs.", evidence: "Blood backs up into the lungs", source: ["L2"] },
		{ type: "image_question", priority: 2, front: "What does this figure show?", back: "The lungs.", image: { ref: "F1" }, evidence: "Blood backs up into the lungs", source: ["L2"] },
		{
			type: "image_occlusion",
			header: "Name the structure",
			figure: { ref: "F1" },
			occlusions: [
				{ label: "Aorta", bbox: [0.2, 0.5, 0.26, 0.54], priority: 1 },
				{ label: "Vena cava", bbox: [0.6, 0.6, 0.66, 0.64], priority: 1 },
			],
		},
	],
});

async function focusJob(over: Partial<CardsDeps> = {}) {
	const made = setup(
		{
			ask: async (req) => {
				if (isGlossary(req)) return { text: JSON.stringify({ terms: [] }), costUsd: 0, durationMs: 1 };
				if (isCritic(req)) return { text: JSON.stringify({ cards: [] }), costUsd: 0, durationMs: 1 };
				return { text: FOCUS_ANSWER, costUsd: 0, durationMs: 1 };
			},
			...over,
		},
		2,
	);
	const id = await runJob(made.deps);
	const cardsOf = (page: number) => made.create.readCardPage(id, page)!.cards;
	return { ...made, id, cardsOf };
}

const fileOnDisk = (deps: CardsDeps, id: string, name: string | null | undefined) => Boolean(name) && fs.existsSync(path.join(deps.create.mediaDir(id), name!));

describe("changing a draft card", () => {
	it("changes the texts, importance and tags, marks the card edited and keeps it on disk", async () => {
		const { deps, id, cardsOf } = await focusJob();
		const [basic] = cardsOf(1) as FrontBackCard[];
		const out = patchCard(id, basic!.id, { front: "Where does blood back up in left heart failure?", tier: 1, tags: "heart, lungs" }, deps) as FrontBackCard;
		assert.equal(out.front, "Where does blood back up in left heart failure?");
		assert.equal(out.edited, true);
		const saved = cardsOf(1).find((c) => c.id === basic!.id) as FrontBackCard;
		assert.deepEqual([saved.front, saved.tier, saved.tags], [out.front, 1, ["heart", "lungs"]]);
	});

	it("refuses an invalid change whole, a study card, an unknown card and a page that is being worked on", async () => {
		const { deps, id, cardsOf, create } = await focusJob();
		const [basic, picture] = cardsOf(1) as FrontBackCard[];
		const before = JSON.stringify(cardsOf(1));
		assert.throws(() => patchCard(id, basic!.id, { front: "New?", back: "  " }, deps), (e) => e instanceof CreateInputError && e.status === 400);
		assert.equal(JSON.stringify(cardsOf(1)), before, "nothing was changed");

		adoptCards(id, { courseId: "cardio", cardIds: [picture!.id] }, deps);
		assert.throws(() => patchCard(id, picture!.id, { tier: 3 }, deps), (e) => e instanceof CreateInputError && e.status === 409);
		assert.throws(() => patchCard(id, "p001-c99", { tier: 3 }, deps), (e) => e instanceof CreateInputError && e.status === 404);

		create.update(id, (j) => {
			j.pages["1"]!.status = "running";
		});
		assert.throws(() => patchCard(id, basic!.id, { tier: 3 }, deps), (e) => e instanceof CreateInputError && e.status === 409);
	});
});

describe("choosing the cards to adopt", () => {
	it("adopts only the selected cards unless some are named", async () => {
		const { deps, id, cardsOf, study } = await focusJob();
		const ids = cardsOf(1).map((c) => c.id);
		assert.equal(ids.length, 4);
		assert.equal(setInclude(id, { cardIds: [ids[0]!, ids[1]!, "p002-c01"], include: false }, deps), 3);
		assert.equal(setInclude(id, { cardIds: [ids[0]!], include: false }, deps), 0, "already unselected");
		assert.equal(cardsOf(1).filter((c) => !c.include).length, 2);

		const result = adoptCards(id, { courseId: "cardio" }, deps);
		const adopted = study.readCards().map((c) => c.id.replace(`crt_${id}_`, ""));
		assert.equal(result.adopted, adopted.length);
		assert.ok(adopted.includes(ids[2]!) && adopted.includes(ids[3]!), "the selected cards became study cards");
		assert.ok(![ids[0]!, ids[1]!, "p002-c01"].some((x) => adopted.includes(x)), "an unselected draft stays a draft");
		assert.equal(cardsOf(1).find((c) => c.id === ids[0])!.adopted, undefined);

		// naming a card adopts it whatever its selection
		assert.equal(adoptCards(id, { courseId: "cardio", cardIds: [ids[0]!] }, deps).adopted, 1);
	});
});

describe("cards by hand", () => {
	it("adds a question card that survives, numbered after the highest card", async () => {
		const { deps, id, cardsOf } = await focusJob();
		const before = cardsOf(1).length;
		const cards = await addManualCard(id, 1, { type: "basic", front: "What is preload?", back: "The stretch of the ventricle before it contracts.", tier: 1 }, deps);
		assert.equal(cards.length, before + 1);
		const made = cardsOf(1).at(-1) as FrontBackCard;
		assert.equal(made.id, `p001-c0${before + 1}`);
		assert.equal(made.manual, true);
		assert.equal(made.tier, 1);
		assert.equal(deps.create.get(id)!.pages["1"]!.count, before + 1, "the page counter follows");
	});

	it("adds an occlusion over a drawn area with its two pictures", async () => {
		const { deps, id, cardsOf } = await focusJob();
		const cards = await addManualCard(id, 1, { type: "image_occlusion", label: "Mitral valve", bbox: [0.3, 0.7, 0.4, 0.75] }, deps);
		const made = cards.at(-1) as OcclusionCard;
		assert.equal(made.manual, true);
		assert.equal(made.maskExact, true);
		assert.ok(fileOnDisk(deps, id, made.questionFile) && fileOnDisk(deps, id, made.answerFile));
		assert.ok((cardsOf(1).at(-1) as OcclusionCard).questionFile, "saved");
	});

	it("refuses an occlusion without an area, an unprocessed page, an unknown page and a page that is being worked on", async () => {
		const { deps, id } = await focusJob();
		await assert.rejects(addManualCard(id, 1, { type: "image_occlusion", label: "x" }, deps), (e) => e instanceof CreateInputError && e.status === 400);
		await assert.rejects(addManualCard(id, 1, { type: "basic", front: "Q?", back: "" }, deps), (e) => e instanceof CreateInputError && e.status === 400);
		await assert.rejects(addManualCard(id, 9, { type: "basic", front: "Q?", back: "A" }, deps), (e) => e instanceof CreateInputError && e.status === 404);
		const fresh = await createCardsJob({ lectureId: "lec1", autostart: false }, deps);
		await assert.rejects(addManualCard(fresh.id, 1, { type: "basic", front: "Q?", back: "A" }, deps), (e) => e instanceof CreateInputError && e.status === 409);

		// two changes at once: the second is refused, not lost
		const slow = addManualCard(id, 1, { type: "image_occlusion", label: "Mitral valve", bbox: [0.3, 0.7, 0.4, 0.75] }, deps);
		await assert.rejects(addManualCard(id, 1, { type: "basic", front: "Q?", back: "A" }, deps), (e) => e instanceof CreateInputError && e.status === 409);
		await slow;
	});
});

describe("moving a mask and a picture", () => {
	it("moves the mask exactly, draws the pictures again and removes the old ones", async () => {
		const { deps, id, cardsOf } = await focusJob();
		const mask = cardsOf(1).find((c) => c.type === "image_occlusion") as OcclusionCard;
		const oldQuestion = mask.questionFile;
		assert.ok(fileOnDisk(deps, id, oldQuestion));
		const cards = await editMask(id, mask.id, { bbox: [0.4, 0.55, 0.5, 0.6] }, deps);
		const moved = cards.find((c) => c.id === mask.id) as OcclusionCard;
		assert.deepEqual(moved.boxes, [[0.4, 0.55, 0.5, 0.6]]);
		assert.equal(moved.maskExact, true);
		assert.equal(moved.edited, true);
		assert.ok(fileOnDisk(deps, id, moved.questionFile));
		assert.notEqual(moved.questionFile, oldQuestion);
		assert.equal(fileOnDisk(deps, id, oldQuestion), false, "the old picture is gone");
		assert.deepEqual((cardsOf(1).find((c) => c.id === mask.id) as OcclusionCard).boxes, moved.boxes);
	});

	it("changes the shown part of the figure for the whole group", async () => {
		const { deps, id, cardsOf } = await focusJob();
		const [a, b] = cardsOf(1).filter((c): c is OcclusionCard => c.type === "image_occlusion");
		await editMask(id, a!.id, { figure: [0.1, 0.45, 0.8, 0.7] }, deps);
		const [na, nb] = cardsOf(1).filter((c): c is OcclusionCard => c.type === "image_occlusion");
		assert.deepEqual(na!.figureBbox, nb!.figureBbox);
		assert.equal(na!.figureExact, true);
		assert.ok(b);
	});

	it("refuses a card without a mask, an invalid box and a study card", async () => {
		const { deps, id, cardsOf } = await focusJob();
		const basic = cardsOf(1)[0]!;
		const mask = cardsOf(1).find((c) => c.type === "image_occlusion")!;
		await assert.rejects(editMask(id, basic.id, { bbox: [0.1, 0.1, 0.2, 0.2] }, deps), (e) => e instanceof CreateInputError && e.status === 400);
		await assert.rejects(editMask(id, mask.id, { bbox: [0.5, 0.5, 0.4, 0.4] }, deps), (e) => e instanceof CreateInputError && e.status === 400);
		await assert.rejects(editMask(id, mask.id, {}, deps), (e) => e instanceof CreateInputError && e.status === 400);
		adoptCards(id, { courseId: "cardio", cardIds: [mask.id] }, deps);
		await assert.rejects(editMask(id, mask.id, { bbox: [0.4, 0.55, 0.5, 0.6] }, deps), (e) => e instanceof CreateInputError && e.status === 409);
	});

	it("changes the shown part of a context picture", async () => {
		const { deps, id, cardsOf } = await focusJob();
		const picture = cardsOf(1).find((c) => c.type === "basic" && c.image) as FrontBackCard;
		const card = (await editImage(id, picture.id, [0.2, 0.5, 0.6, 0.8], deps)) as FrontBackCard;
		assert.deepEqual(card.image!.bbox, [0.2, 0.5, 0.6, 0.8]);
		assert.ok(fileOnDisk(deps, id, card.image!.file));
		assert.equal(card.edited, true);
		await assert.rejects(editImage(id, picture.id, [0.6, 0.5, 0.2, 0.8], deps), (e) => e instanceof CreateInputError && e.status === 400);
		const plain = cardsOf(1).find((c) => c.type === "basic" && !c.image)!;
		await assert.rejects(editImage(id, plain.id, [0.2, 0.5, 0.6, 0.8], deps), (e) => e instanceof CreateInputError && e.status === 400);
	});
});

describe("the page and the focus topics", () => {
	it("serves the rendered page of a processed page only", async () => {
		const { deps, id } = await focusJob();
		assert.equal(pageImageFile(id, 1, deps), path.join(deps.create.workDir(id), "pages", "p001.png"));
		assert.throws(() => pageImageFile(id, 9, deps), (e) => e instanceof CreateInputError && e.status === 404);
		const fresh = await createCardsJob({ lectureId: "lec1", autostart: false }, deps);
		assert.throws(() => pageImageFile(fresh.id, 1, deps), (e) => e instanceof CreateInputError && e.status === 404);
	});

	it("changes the subdeck of the job: one topic, the strict switch on its own, several refused without a change", async () => {
		const { deps, id } = await focusJob();
		assert.deepEqual(setFocus(id, { focusTopics: "Valves", focusStrict: true }, deps), { focusTopics: ["Valves"], focusStrict: true });
		assert.deepEqual(setFocus(id, { focusStrict: false }, deps), { focusTopics: ["Valves"], focusStrict: false });
		assert.throws(
			() => setFocus(id, { focusTopics: "heart failure; troponin, heart failure" }, deps),
			(e) => e instanceof CreateInputError && e.status === 400 && e.message === ONE_SUBDECK_MESSAGE,
		);
		assert.deepEqual(getCardsJob(id, deps).settings.focusTopics, ["Valves"], "a refused change leaves the job as it was");
		assert.deepEqual(setFocus(id, { focusTopics: "" }, deps).focusTopics, [], "empty means the PDF's own subdeck again");
		assert.throws(() => setFocus("nope", {}, deps), (e) => e instanceof CreateInputError && e.status === 404);
	});
});

describe("duplicates", () => {
	const similar = [
		{ type: "basic", front: "Which artery supplies the right ventricle wall?", back: "The right coronary artery" },
		{ type: "basic", front: "Which artery supplies the right ventricle wall?", back: "Right coronary artery (RCA)" },
		{ type: "basic", front: "Which vessel feeds the wall of the right ventricle?", back: "Right coronary artery" },
	];

	async function withSimilarCards(over: Partial<CardsDeps> = {}) {
		const made = await focusJob(over);
		for (const card of similar) await addManualCard(made.id, 2, card, made.deps);
		return made;
	}

	it("lists the groups of similar cards and throws the others away, restorable", async () => {
		const { deps, id, cardsOf } = await withSimilarCards();
		const review = reviewDuplicates(id, 0.6, deps);
		const group = review.groups.find((g) => g.cards.some((c) => c.page === 2 && (c as FrontBackCard).back === "The right coronary artery"))!;
		assert.ok(group, "the two identically worded questions form a group");
		const others = group.cards.filter((c) => c.id !== group.keep).map((c) => c.id);
		assert.equal(removeDuplicates(id, [{ keep: group.keep, remove: [...others, group.keep] }], deps), others.length, "the card kept is never removed");
		const gone = cardsOf(2).find((c) => c.id === others[0])!;
		assert.equal(gone.deleted, true);
		assert.equal(gone.note, `Duplicate of ${group.keep}`);
		assert.equal(removeDuplicates(id, [{ keep: group.keep, remove: others }], deps), 0, "nothing twice");
		assert.equal(reviewDuplicates(id, 0.6, deps).autoRemoved >= others.length, true);
		assert.equal(patchCard(id, others[0]!, { deleted: false }, deps).deleted, false);
	});

	it("never removes a card that another group keeps, so overlapping groups cannot lose both copies", async () => {
		const { deps, id, cardsOf } = await withSimilarCards();
		const [a, b] = cardsOf(2).filter((c) => c.manual);
		assert.equal(removeDuplicates(id, [{ keep: a!.id, remove: [b!.id] }, { keep: b!.id, remove: [a!.id] }], deps), 0);
		assert.deepEqual(cardsOf(2).filter((c) => c.id === a!.id || c.id === b!.id).map((c) => c.deleted), [false, false]);
	});

	it("leaves study cards alone", async () => {
		const { deps, id, cardsOf } = await withSimilarCards();
		const mine = cardsOf(2).find((c) => c.manual)!;
		adoptCards(id, { courseId: "cardio", cardIds: [mine.id] }, deps);
		assert.equal(removeDuplicates(id, [{ keep: "p001-c01", remove: [mine.id] }], deps), 0);
		assert.equal(cardsOf(2).find((c) => c.id === mine.id)!.deleted, false);
	});

	const dedupeAnswer = (req: AskClaudeRequest) => {
		const pairs = [...req.prompt.matchAll(/^- (\S+) <-> (\S+)$/gm)].map((m) => [m[1]!, m[2]!]);
		return { text: JSON.stringify({ groups: pairs.slice(0, 1) }), costUsd: 0, durationMs: 1 };
	};

	it("asks Claude about the weak candidates once, keeps the progress and offers its groups", async () => {
		const asks: AskClaudeRequest[] = [];
		const { deps, id } = await withSimilarCards({
			ask: async (req) => {
				if (req.system === DEDUPE_SYSTEM) {
					asks.push(req);
					return dedupeAnswer(req);
				}
				if (isGlossary(req)) return { text: JSON.stringify({ terms: [] }), costUsd: 0, durationMs: 1 };
				if (isCritic(req)) return { text: JSON.stringify({ cards: [] }), costUsd: 0, durationMs: 1 };
				return { text: FOCUS_ANSWER, costUsd: 0, durationMs: 1 };
			},
		});
		const step = await semanticDedupeStep(id, { threshold: 0.95 }, deps);
		assert.equal(step.error, null);
		assert.equal(asks.length, 1);
		assert.equal(asks[0]!.model, "haiku");
		assert.ok(step.checkedNow >= 2);
		assert.equal(step.done, true);
		assert.equal(step.groups.length, 1);
		assert.equal(step.groups[0]!.semantic, true);
		assert.ok(step.groups[0]!.cards.length >= 2);
		assert.deepEqual(semanticGroups(id, deps).map((g) => g.cards.map((c) => c.id)), step.groups.map((g) => g.cards.map((c) => c.id)));
		assert.ok(deps.create.readDedupeCache(id).checked.length >= 2, "kept for the next time");

		// every card is asked about once, never again
		const again = await semanticDedupeStep(id, { threshold: 0.95 }, deps);
		assert.deepEqual([again.checkedNow, again.done, asks.length], [0, true, 1]);

		// a card thrown away drops out of Claude's group
		const members = step.groups[0]!.cards.map((c) => c.id);
		patchCard(id, members[1]!, { deleted: true }, deps);
		assert.equal(semanticGroups(id, deps).length, 0);
	});

	it("reports a failed call and keeps the progress", async () => {
		const { deps, id } = await withSimilarCards({
			ask: async (req) => {
				if (req.system === DEDUPE_SYSTEM) throw new ClaudeAskError("network down", "other");
				if (isGlossary(req)) return { text: JSON.stringify({ terms: [] }), costUsd: 0, durationMs: 1 };
				if (isCritic(req)) return { text: JSON.stringify({ cards: [] }), costUsd: 0, durationMs: 1 };
				return { text: FOCUS_ANSWER, costUsd: 0, durationMs: 1 };
			},
		});
		const step = await semanticDedupeStep(id, { threshold: 0.95 }, deps);
		assert.match(step.error ?? "", /network down/);
		assert.equal(step.done, false);
		assert.ok(step.remaining >= 1);
		assert.deepEqual(deps.create.readDedupeCache(id), { checked: [], groups: [] });
	});
});

describe("a cards job for a subject", () => {
	const topicsOf = (deps: CardsDeps, id: string) => {
		const { focusTopics, focusStrict } = getCardsJob(id, deps).settings;
		return [focusTopics, focusStrict];
	};

	it("takes no topics from the subject: the subdeck is what the form names — one topic, or none", async () => {
		const { deps, study } = setup();
		study.upsertCourse({ id: "cardio", name: "Cardiology", bufferDays: 5, createdAt: NOW.toISOString(), topics: ["Heart failure", "Valves"], strictTopics: true });
		const job = await createCardsJob({ lectureId: "lec1", courseId: "cardio", autostart: false }, deps);
		assert.equal(job.courseId, "cardio");
		assert.deepEqual(topicsOf(deps, job.id), [[], false], "the subject's list of subdecks is not a focus for the run");

		const own = await createCardsJob({ lectureId: "lec1", courseId: "cardio", settings: { focusTopics: "Rhythm", focusStrict: true }, autostart: false }, deps);
		assert.deepEqual(topicsOf(deps, own.id), [["Rhythm"], true]);
		const strictWithout = await createCardsJob({ lectureId: "lec1", courseId: "cardio", settings: { focusStrict: true }, autostart: false }, deps);
		assert.deepEqual(topicsOf(deps, strictWithout.id), [[], false], "'only this subdeck' means nothing without one");
		await assert.rejects(
			createCardsJob({ lectureId: "lec1", courseId: "cardio", settings: { focusTopics: "Rhythm, Valves" }, autostart: false }, deps),
			(e) => e instanceof CreateInputError && e.status === 400 && e.message === ONE_SUBDECK_MESSAGE,
		);
		assert.equal(deps.create.list().length, 3, "the refused one made no job");

		const loose = await createCardsJob({ lectureId: "lec1", autostart: false }, deps);
		assert.equal(loose.courseId, undefined);
		await assert.rejects(createCardsJob({ lectureId: "lec1", courseId: "nope", autostart: false }, deps), (e) => e instanceof CreateInputError && e.status === 404);
	});

	/** Study cards of the course with `answers` reviews, `again` of them "Again". */
	const remembered = (study: ReturnType<typeof setup>["study"], answers: number, again: number) => {
		study.upsertCard({ id: "old1", courseId: "cardio", kind: "basic", fields: { Front: "q", Back: "a" }, tags: [], core: false, origin: { kind: "manual" }, createdAt: NOW.toISOString() });
		const at = (i: number) => new Date(NOW.getTime() - 86_400_000 * 3 + i * 1000).toISOString();
		study.appendReviews(Array.from({ length: answers }, (_, i) => ({ cardId: "old1", at: at(i), grade: i < again ? (1 as const) : (3 as const) })));
	};
	const pageSystem = (asked: AskClaudeRequest[]) => asked.find((r) => !isGlossary(r) && !isCritic(r))!.system;

	it("tells the page prompts when the subject was remembered badly lately — once per job", async () => {
		const { deps, study, asked } = setup({}, 1);
		remembered(study, 60, 30);
		const summary = await createCardsJob({ lectureId: "lec1", courseId: "cardio", autostart: false }, deps);
		await startCardsJob(summary.id, {}, deps).settled;
		assert.match(pageSystem(asked), /# Rückmeldung aus früherem Lernen\nIm Fach „Cardiology“ lag die Retention .* nur bei 50%/);
		const job = deps.create.get(summary.id);
		assert.match(job?.kind === "cards" ? (job.retentionHint ?? "") : "", /Cardiology/);

		// fixed for the job: better reviews later do not change a rerun
		remembered(study, 400, 0);
		asked.length = 0;
		await startCardsJob(summary.id, { pages: [1] }, deps).settled;
		assert.match(pageSystem(asked), /nur bei 50%/);
	});

	it("says nothing when the subject was fine, unknown, or the PDF has no subject", async () => {
		for (const [answers, again, courseId] of [[60, 6, "cardio"], [10, 9, "cardio"], [0, 0, "cardio"], [60, 30, undefined]] as const) {
			const { deps, study, asked } = setup({}, 1);
			if (answers > 0) remembered(study, answers, again);
			const summary = await createCardsJob({ lectureId: "lec1", ...(courseId ? { courseId } : {}), autostart: false }, deps);
			await startCardsJob(summary.id, {}, deps).settled;
			assert.doesNotMatch(pageSystem(asked), /Rückmeldung aus früherem Lernen/, `${answers} answers, ${again} again, ${courseId}`);
			const job = deps.create.get(summary.id);
			assert.equal(job?.kind === "cards" ? job.retentionHint : "x", "");
		}
	});

	it("files every adopted card under ONE subdeck: the one given, else the run's, else the PDF's name — whatever tags a draft carries", async () => {
		const { deps, study, create } = setup({}, 1);
		const adopt = async (settings: object, input: { subdeck?: string } = {}) => {
			const id = await runJob(deps, settings);
			const page = create.readCardPage(id, 1)!;
			page.cards[0]!.tags = ["Valves"]; // a draft of an older run: Claude's tag is still on it
			page.cards[1]!.tags = ["Something else"];
			create.writeCardPage(id, page);
			adoptCards(id, { courseId: "cardio", ...input }, deps);
			return study.readCards().filter((c) => c.origin.kind === "pdf" && c.origin.jobId === id);
		};

		const plain = await adopt({});
		assert.deepEqual(plain.map((c) => c.topic), ["Cardiology", "Cardiology"], "no subdeck typed: the PDF's name, for all cards");
		assert.ok(plain[0]!.tags.includes("Valves"), "an old draft keeps its tag, but the tag files nothing");

		const typed = await adopt({ focusTopics: "Rhythm" });
		assert.deepEqual(typed.map((c) => c.topic), ["Rhythm", "Rhythm"]);

		const given = await adopt({ focusTopics: "Rhythm" }, { subdeck: "Joints" });
		assert.deepEqual(given.map((c) => c.topic), ["Joints", "Joints"], "the page view's own choice wins over the run's");
	});
});

describe("the page view of the Cards screen", () => {
	it("lists the cards of a page with their boxes and fate, and the pages the arrows can walk", async () => {
		const { deps, id } = await focusJob();
		const view = getCardPage({ job: id, page: "1" }, deps);
		assert.deepEqual([view.jobId, view.jobName, view.page, view.pages, view.skipped], [id, view.jobName, 1, [1, 2], false]);
		assert.equal(view.imageUrl, `/api/create/jobs/${id}/pages/1/image`);
		assert.deepEqual(
			view.cards.map((c) => [c.number, c.type, c.fate]),
			[[1, "basic", "draft"], [2, "basic", "draft"], [3, "image_occlusion", "draft"], [4, "image_occlusion", "draft"]],
		);
		const [basic, picture, mask] = view.cards;
		assert.equal(basic!.question, "Where does blood back up?");
		assert.equal(basic!.answer, "Into the lungs.");
		const [x0, y0, x1, y1] = basic!.sourceBox!;
		assert.ok(x0 <= 0.1 && y0 <= 0.2 && x1 >= 0.9 && y1 >= 0.24, "the box holds the cited line");
		assert.equal(basic!.maskBox, null);
		assert.ok(picture!.figureBox, "a picture question shows the part of the page it uses");
		assert.ok(mask!.maskBox && mask!.figureBox, "an occlusion has its mask and its figure");
		assert.equal(mask!.sourceBox, null);
		assert.equal(mask!.studyCardId, null);
		assert.deepEqual([view.outdated, view.cards.some((c) => c.outdated)], [0, false], "pictures drawn now are current");
	});

	it("tells a card of the collection from a draft and from one that was removed", async () => {
		const { deps, id, cardsOf, study } = await focusJob();
		const [basic, picture, mask] = cardsOf(1);
		adoptCards(id, { courseId: "cardio", cardIds: [basic!.id, picture!.id, mask!.id] }, deps);
		let view = getCardPage({ job: id, page: 1 }, deps);
		assert.deepEqual(view.cards.map((c) => c.fate), ["mine", "mine", "mine", "draft"]);
		assert.ok(view.cards.slice(0, 3).every((c) => c.studyCardId && study.readCards().some((s) => s.id === c.studyCardId)));
		assert.ok(view.cards[2]!.question.length > 0 && view.cards[2]!.answer.length > 0, "an occlusion reads from its study card");

		study.removeCard(view.cards[0]!.studyCardId!);
		view = getCardPage({ job: id, page: 1 }, deps);
		assert.deepEqual(view.cards.map((c) => c.fate), ["removed", "mine", "mine", "draft"]);
		assert.equal(view.cards[0]!.studyCardId, null);
	});

	it("leaves deleted drafts out and numbers the rest from 1", async () => {
		const { deps, id, create } = await focusJob();
		const page = create.readCardPage(id, 1)!;
		page.cards[0]!.deleted = true;
		create.writeCardPage(id, page);
		const view = getCardPage({ job: id, page: 1 }, deps);
		assert.deepEqual(view.cards.map((c) => c.number), [1, 2, 3]);
		assert.ok(!view.cards.some((c) => c.id === page.cards[0]!.id));
	});

	it("flags an occlusion picture drawn with an older mask version", async () => {
		const { deps, id, create } = await focusJob();
		const page = create.readCardPage(id, 1)!;
		const [first, second] = page.cards.filter((c): c is OcclusionCard => c.type === "image_occlusion");
		first!.maskV = MASK_VERSION - 1;
		delete second!.maskV;
		create.writeCardPage(id, page);
		const view = getCardPage({ job: id, page: 1 }, deps);
		assert.equal(view.outdated, 2);
		assert.deepEqual(view.cards.map((c) => c.outdated), [false, false, true, true]);
	});

	it("shows a page the model skipped, and a page without cards", async () => {
		const { deps, id, create } = await focusJob();
		const page = create.readCardPage(id, 2)!;
		page.cards = [];
		page.skip = true;
		create.writeCardPage(id, page);
		const view = getCardPage({ job: id, page: 2 }, deps);
		assert.deepEqual([view.skipped, view.cards.length, view.page], [true, 0, 2]);
	});

	it("refuses a missing job or page, an unknown job or page, an unprocessed page and a job that makes no cards", async () => {
		const { deps, id } = await focusJob();
		const refused = (input: { job?: unknown; page?: unknown }, status: number) =>
			assert.throws(() => getCardPage(input, deps), (e) => e instanceof StudyInputError && e.status === status, JSON.stringify(input));
		refused({ page: 1 }, 400);
		refused({ job: "", page: 1 }, 400);
		refused({ job: id }, 400);
		refused({ job: id, page: "x" }, 400);
		refused({ job: id, page: 0 }, 400);
		refused({ job: id, page: 1.5 }, 400);
		refused({ job: "nope", page: 1 }, 404);
		refused({ job: id, page: 9 }, 404);

		const fresh = await createCardsJob({ lectureId: "lec1", autostart: false }, deps);
		refused({ job: fresh.id, page: 1 }, 404);
		const mcq = await createMcqJob({ lectureId: "lec1", autostart: false }, deps);
		refused({ job: mcq.id, page: 1 }, 400);
	});
});

describe("drawing the masks again", () => {
	const occlusions = (cards: readonly { type: string }[]) => cards.filter((c): c is OcclusionCard => c.type === "image_occlusion");
	/** The collection's card of a draft. */
	const studyOf = (study: ReturnType<typeof setup>["study"], jobId: string, draftId: string) => study.readCards().find((c) => c.id === studyCardId(jobId, draftId));

	it("draws the page again: current mask version on every picture, a card whose picture came out the same is left alone", async () => {
		const { deps, id, create, study } = await focusJob();
		const page = create.readCardPage(id, 1)!;
		const [first] = occlusions(page.cards);
		first!.maskV = MASK_VERSION - 1;
		create.writeCardPage(id, page);
		adoptCards(id, { courseId: "cardio", cardIds: [first!.id] }, deps);
		assert.equal(getCardPage({ job: id, page: 1 }, deps).outdated, 1);

		const out = await redrawMasks({ job: id, page: 1 }, deps);
		assert.deepEqual([out.pages, out.pictures, out.cards, out.busy, out.failed, out.undo], [[1], 2, 0, [], [], []], "the same drawing: nothing to point anywhere else");
		assert.ok(occlusions(create.readCardPage(id, 1)!.cards).every((c) => c.maskV === MASK_VERSION && fileOnDisk(deps, id, c.questionFile) && fileOnDisk(deps, id, c.answerFile)));
		const view = getCardPage({ job: id, page: 1 }, deps);
		assert.deepEqual([view.outdated, view.jobOutdated, view.masks, view.jobMasks], [0, 0, 2, 4]);
		assert.equal(studyOf(study, id, first!.id)!.editedAt, undefined, "an unchanged card is not touched");
	});

	it("points the cards of the collection at the new pictures, keeps the rest of them, and the old pictures stay", async () => {
		const { deps, id, create, study, studyMediaDir } = await focusJob();
		const [a, b] = occlusions(create.readCardPage(id, 1)!.cards);
		adoptCards(id, { courseId: "cardio", cardIds: [a!.id, b!.id] }, deps);
		const before = studyOf(study, id, a!.id)!;
		study.upsertCard({ ...before, fields: { ...before.fields, Answer: "My own answer" }, tags: [...before.tags, "mine"] });
		const oldFiles = [a!.questionFile!, a!.answerFile!];
		const beforeB = JSON.stringify(studyOf(study, id, b!.id));

		// the drawing rules changed: the mask of the first card sits elsewhere now
		const page = create.readCardPage(id, 1)!;
		occlusions(page.cards)[0]!.boxes[0] = [0.5, 0.55, 0.62, 0.6];
		create.writeCardPage(id, page);
		assert.equal(getCardPage({ job: id, page: 1 }, deps).outdated, 0, "nothing is old yet");

		const out = await redrawMasks({ job: id, page: 1 }, deps);
		assert.deepEqual([out.pages, out.pictures, out.cards, out.undo.length], [[1], 2, 1, 1]);
		const after = studyOf(study, id, a!.id)!;
		const fresh = occlusions(create.readCardPage(id, 1)!.cards)[0]!;
		assert.notEqual(fresh.questionFile, oldFiles[0], "drawn differently");
		assert.equal(after.fields.QuestionImage, `<img src="${fresh.questionFile}">`);
		assert.equal(after.fields.AnswerImage, `<img src="${fresh.answerFile}">`);
		assert.equal(after.fields.Answer, "My own answer", "only the two pictures change");
		assert.ok(after.tags.includes("mine"));
		assert.equal(after.editedAt, NOW.toISOString());
		for (const name of [fresh.questionFile!, fresh.answerFile!, ...oldFiles]) assert.ok(fs.existsSync(path.join(studyMediaDir, name)), `${name} is in the collection's media`);
		assert.deepEqual(out.undo[0], { id: after.id, QuestionImage: before.fields.QuestionImage, AnswerImage: before.fields.AnswerImage });
		assert.equal(JSON.stringify(studyOf(study, id, b!.id)), beforeB, "the second card drew the same and is untouched");
	});

	it("puts the old pictures back, and the page then says the card is behind", async () => {
		const { deps, id, create, study } = await focusJob();
		const [a] = occlusions(create.readCardPage(id, 1)!.cards);
		adoptCards(id, { courseId: "cardio", cardIds: [a!.id] }, deps);
		const before = studyOf(study, id, a!.id)!;
		const page = create.readCardPage(id, 1)!;
		occlusions(page.cards)[0]!.boxes[0] = [0.5, 0.55, 0.62, 0.6];
		create.writeCardPage(id, page);
		const out = await redrawMasks({ job: id, page: 1 }, deps);
		assert.equal(getCardPage({ job: id, page: 1 }, deps).cards[2]!.outdated, false, "the card shows the page's pictures");

		const undone = undoRedraw({ cards: [...out.undo, { id: "gone", QuestionImage: "", AnswerImage: "" }] }, deps);
		assert.deepEqual(undone, { restored: 1, missing: 1 });
		const back = studyOf(study, id, a!.id)!;
		assert.deepEqual([back.fields.QuestionImage, back.fields.AnswerImage], [before.fields.QuestionImage, before.fields.AnswerImage]);
		assert.equal(back.editedAt, NOW.toISOString(), "a put-back is a change too (the phone takes the newer one)");
		const view = getCardPage({ job: id, page: 1 }, deps);
		assert.deepEqual([view.cards[2]!.outdated, view.outdated, view.jobOutdated], [true, 1, 1], "the page can draw it again");
		// and drawing it again makes it right
		assert.equal((await redrawMasks({ job: id, page: 1 }, deps)).cards, 1);
		assert.equal(getCardPage({ job: id, page: 1 }, deps).outdated, 0);
	});

	it("draws every page that has masks when no page is named, leaves a busy page alone and goes on after one that fails", async () => {
		const { deps, id, create } = await focusJob();
		const all = await redrawMasks({ job: id }, deps);
		assert.deepEqual([all.pages, all.pictures, all.busy, all.failed], [[1, 2], 4, [], []]);

		create.update(id, (j) => {
			j.pages["2"]!.status = "running";
		});
		const busy = await redrawMasks({ job: id }, deps);
		assert.deepEqual([busy.pages, busy.busy, busy.pictures], [[1], [2], 2]);

		create.update(id, (j) => {
			j.pages["2"]!.status = "done";
		});
		let opened = 0;
		const failing: CardsDeps = {
			...deps,
			openPdf: async (file) => {
				if (++opened === 1) throw new Error("the PDF is damaged");
				return deps.openPdf(file);
			},
		};
		const part = await redrawMasks({ job: id }, failing);
		assert.deepEqual([part.pages, part.pictures], [[2], 2]);
		assert.equal(part.failed.length, 1);
		assert.equal(part.failed[0]!.page, 1);
		assert.match(part.failed[0]!.error, /damaged/);

		const gone = await redrawMasks({ job: id }, { ...deps, library: { ...deps.library, pdfPath: () => null } });
		assert.deepEqual([gone.pages, gone.failed.map((f) => f.page)], [[], [1, 2]]);
		assert.match(gone.failed[0]!.error, /no longer in the library/);
	});

	it("does not bring back a card that was deleted from the collection, nor touch a card that is no occlusion", async () => {
		const { deps, id, create, study } = await focusJob();
		const cards = create.readCardPage(id, 1)!.cards;
		adoptCards(id, { courseId: "cardio", cardIds: cards.map((c) => c.id) }, deps);
		const [a] = occlusions(cards);
		study.removeCard(studyCardId(id, a!.id));
		const page = create.readCardPage(id, 1)!;
		occlusions(page.cards)[0]!.boxes[0] = [0.5, 0.55, 0.62, 0.6];
		create.writeCardPage(id, page);
		const kept = study.readCards().filter((c) => c.kind !== "occlusion").map((c) => JSON.stringify(c));
		const out = await redrawMasks({ job: id, page: 1 }, deps);
		assert.equal(out.cards, 0);
		assert.equal(studyOf(study, id, a!.id), undefined, "still deleted");
		assert.deepEqual(study.readCards().filter((c) => c.kind !== "occlusion").map((c) => JSON.stringify(c)), kept);
	});

	it("refuses a missing job or page, unknown ones, a page without masks and a job that makes no cards", async () => {
		const { deps, id, create } = await focusJob();
		const refused = async (input: { job?: unknown; page?: unknown }, status: number) =>
			assert.rejects(redrawMasks(input, deps), (e) => e instanceof StudyInputError && e.status === status, JSON.stringify(input));
		await refused({}, 400);
		await refused({ job: "" }, 400);
		await refused({ job: "nope" }, 404);
		await refused({ job: id, page: "x" }, 400);
		await refused({ job: id, page: 0 }, 400);
		await refused({ job: id, page: 9 }, 404);
		const mcq = await createMcqJob({ lectureId: "lec1", autostart: false }, deps);
		await refused({ job: mcq.id }, 400);

		const page = create.readCardPage(id, 2)!;
		for (const c of occlusions(page.cards)) c.deleted = true;
		create.writeCardPage(id, page);
		await refused({ job: id, page: 2 }, 400);
		assert.deepEqual((await redrawMasks({ job: id }, deps)).pages, [1], "the whole job skips it");
	});

	it("refuses an undo that is not a list of cards", () => {
		const { deps } = setup();
		for (const cards of [undefined, [], "x", [{ id: "a" }], [{ id: "", QuestionImage: "", AnswerImage: "" }], [{ id: "a", QuestionImage: "", AnswerImage: "", Text: 5 }], [null]]) {
			assert.throws(() => undoRedraw({ cards }, deps), (e) => e instanceof StudyInputError && e.status === 400, JSON.stringify(cards));
		}
	});
});

describe("a card made by hand on a page of the Cards screen", () => {
	const OCC = { type: "image_occlusion", label: "Mitral valve", bbox: [0.3, 0.7, 0.4, 0.75] };
	const studyOf = (study: ReturnType<typeof setup>["study"], ids: readonly string[]) => study.readCards().filter((c) => ids.includes(c.id));

	it("adds a question card to the page and takes it into the course at once, filed in the subdeck that was picked", async () => {
		const { deps, id, cardsOf, study } = await focusJob();
		study.upsertCourse({ id: "cardio", name: "Cardiology", bufferDays: 5, createdAt: NOW.toISOString(), topics: ["Valves"] });
		const out = await addPageCard({ job: id, page: 1, course: "cardio", subdeck: "valves", type: "basic", front: "What is preload?", back: "The stretch before contraction.", tier: 1 }, deps);
		assert.deepEqual([out.id, out.cardIds, out.courseId, out.subdeck, out.redrawn], ["p001-c05", [studyCardId(id, "p001-c05")], "cardio", "Valves", []]);
		const [card] = studyOf(study, out.cardIds);
		assert.deepEqual([card!.kind, card!.courseId, card!.topic, card!.tier, card!.core, card!.fields.Front, card!.fields.Source], ["basic", "cardio", "Valves", 1, true, "What is preload?", "Cardiology · p. 1"]);
		assert.deepEqual(card!.origin, { kind: "pdf", jobId: id, page: 1, draftId: "p001-c05" });
		const draft = cardsOf(1).at(-1)!;
		assert.deepEqual([draft.id, draft.manual, draft.adopted?.cardId], ["p001-c05", true, card!.id]);

		const view = getCardPage({ job: id, page: 1 }, deps);
		assert.deepEqual([view.cards.at(-1)!.number, view.cards.at(-1)!.fate, view.cards.at(-1)!.question], [5, "mine", "What is preload?"]);
		assert.deepEqual(view.defaults, { courseId: "cardio", subdeck: "Valves" }, "the next card goes where this one is");
	});

	it("without a subdeck the card goes where the PDF's cards go; a new subdeck name is made by the card", async () => {
		const { deps, id, study } = await focusJob();
		const plain = await addPageCard({ job: id, page: 1, course: "cardio", type: "basic", front: "Q1?", back: "A1" }, deps);
		assert.equal(plain.subdeck, "Cardiology", "the PDF's name");
		const fresh = await addPageCard({ job: id, page: 2, course: "cardio", subdeck: "  New topic ", type: "basic", front: "Q2?", back: "A2" }, deps);
		assert.equal(fresh.subdeck, "New topic");
		assert.equal(studyOf(study, fresh.cardIds)[0]!.topic, "New topic");
	});

	it("both directions make two cards of one draft", async () => {
		const { deps, id, study } = await focusJob();
		const out = await addPageCard({ job: id, page: 1, course: "cardio", type: "basic_reversed", front: "Preload?", back: "Stretch before contraction" }, deps);
		assert.deepEqual(out.cardIds, [studyCardId(id, out.id), studyCardId(id, out.id, 1)]);
		assert.deepEqual(studyOf(study, out.cardIds).map((c) => c.variant), [0, 1]);
	});

	it("a picture mask is drawn on the page and its two pictures are in the collection; the cards that share the figure follow", async () => {
		const { deps, id, cardsOf, study, studyMediaDir, create } = await focusJob();
		// in the "all masks" mode a card's picture shows the other masks of its figure in grey: a new mask changes it
		const prepared = create.readCardPage(id, 1)!;
		for (const c of prepared.cards) if (c.type === "image_occlusion") c.mode = "all";
		create.writeCardPage(id, prepared);
		const [, , a, b] = cardsOf(1);
		adoptCards(id, { courseId: "cardio", cardIds: [a!.id, b!.id] }, deps);
		const before = studyOf(study, [studyCardId(id, a!.id), studyCardId(id, b!.id)]).map((c) => c.fields.QuestionImage);
		const out = await addPageCard({ job: id, page: 1, course: "cardio", ...OCC }, deps);
		const [card] = studyOf(study, out.cardIds);
		assert.equal(card!.kind, "occlusion");
		const draft = cardsOf(1).at(-1) as OcclusionCard;
		assert.deepEqual([draft.manual, draft.maskExact], [true, true]);
		assert.ok(fs.existsSync(path.join(studyMediaDir, draft.questionFile!)) && fs.existsSync(path.join(studyMediaDir, draft.answerFile!)));
		assert.equal(card!.fields.QuestionImage, `<img src="${draft.questionFile}">`);
		assert.equal(card!.fields.Answer, "Mitral valve");
		// the two cards that share the figure show the new mask now, and the page does not call them behind
		const siblings = [studyCardId(id, a!.id), studyCardId(id, b!.id)];
		const after = studyOf(study, siblings).map((c) => c.fields.QuestionImage);
		assert.deepEqual(out.redrawn.map((u) => u.id).sort(), [...siblings].sort());
		assert.ok(after.every((q, i) => q !== before[i]));
		assert.equal(getCardPage({ job: id, page: 1 }, deps).outdated, 0);
		// and the learner can take that back without losing the new card
		assert.equal(undoRedraw({ cards: out.redrawn }, deps).restored, 2);
		assert.deepEqual(studyOf(study, siblings).map((c) => c.fields.QuestionImage), before);
		assert.ok(study.readCards().some((c) => c.id === card!.id));
	});

	it("refuses before anything is written: a missing job, page or course, an unknown course, job, page or subdeck name, an empty answer, a mask without an area", async () => {
		const { deps, id, cardsOf, study } = await focusJob();
		const base = { job: id, page: 1, course: "cardio", type: "basic", front: "Q?", back: "A" };
		const refused = async (over: Record<string, unknown>, status: number, text?: RegExp) =>
			assert.rejects(addPageCard({ ...base, ...over }, deps), (e) => e instanceof StudyInputError && e.status === status && (!text || text.test(e.message)), JSON.stringify(over));
		await refused({ job: undefined }, 400, /job id/);
		await refused({ page: "x" }, 400, /page number/);
		await refused({ course: undefined }, 400, /course is required/);
		await refused({ course: "nope" }, 404, /Unknown course/);
		await refused({ job: "nope" }, 404);
		await refused({ page: 9 }, 404);
		await refused({ subdeck: "x".repeat(200) }, 400);
		await refused({ back: "  " }, 400);
		await refused({ type: "image_occlusion", label: "x", front: undefined, back: undefined }, 400, /area/);
		await refused({ type: "cloze" }, 400);
		assert.equal(cardsOf(1).length, 4, "nothing was added to the page");
		assert.equal(study.readCards().length, 0, "nor to the collection");
	});

	it("a page that is being worked on is refused without a trace", async () => {
		const { deps, id, create, cardsOf } = await focusJob();
		create.update(id, (j) => {
			j.pages["1"]!.status = "running";
		});
		await assert.rejects(addPageCard({ job: id, page: 1, course: "cardio", type: "basic", front: "Q?", back: "A" }, deps), (e) => e instanceof StudyInputError && /being worked on/.test(e.message));
		create.update(id, (j) => {
			j.pages["1"]!.status = "done";
		});
		assert.equal(cardsOf(1).length, 4);
	});
});

describe("counting the labels of a figure", () => {
	// Page 1 has a figure with four labelled structures; the model counts them first, then hides them.
	const labelLayout = (n: number): PageLayout => {
		const base = layoutFor(n);
		const labels = [
			line("L10", "Aorta", [0.2, 0.5, 0.28, 0.52], { inFigure: true }),
			line("L11", "Vena cava", [0.6, 0.55, 0.7, 0.57], { inFigure: true }),
			line("L12", "Pulmonary vein", [0.3, 0.7, 0.45, 0.72], { inFigure: true }),
			line("L13", "Coronary sinus", [0.5, 0.8, 0.65, 0.82], { inFigure: true }),
		];
		return { ...base, lines: [...base.lines, ...labels] };
	};
	const census = { count: 4, labels: [["L10"], ["L11"], ["L12"], ["L13"]], excluded: [] as string[] };
	const mask = (label: string, id: string) => ({ label, ids: [id], priority: 1 });
	const answer = (occlusions: unknown[], counted: object | null = census) =>
		JSON.stringify({ page_type: "abbildung", topic: "Heart", cards: [{ type: "image_occlusion", header: "Name the structure", figure: { ref: "F1" }, ...(counted ? { census: counted } : {}), occlusions }] });
	const half = [mask("Aorta", "L10"), mask("Vena cava", "L11")];
	const all = [...half, mask("Pulmonary vein", "L12"), mask("Coronary sinus", "L13")];
	const isCompletion = (req: AskClaudeRequest) => req.prompt.includes("Gruppen, deren Zählung nicht stimmt");

	async function run(first: string, completion: (req: AskClaudeRequest) => string) {
		const made = setup(
			{
				layouts: async (_file, pageList) => new Map(pageList.map((n) => [n, labelLayout(n)])),
				ask: async (req) => {
					if (isGlossary(req)) return { text: JSON.stringify({ terms: [] }), costUsd: 0, durationMs: 1 };
					if (isCritic(req)) return { text: JSON.stringify({ cards: [] }), costUsd: 0, durationMs: 1 };
					return { text: isCompletion(req) ? completion(req) : first, costUsd: 0, durationMs: 1 };
				},
			},
			1,
		);
		const id = await runJob(made.deps, { wholeImageCards: false, pageFrom: 1, pageTo: 1 });
		const page = made.create.readCardPage(id, 1)!;
		const masks = page.cards.filter((c): c is OcclusionCard => c.type === "image_occlusion");
		return { ...made, page, masks, completions: made.asked.filter(isCompletion) };
	}

	it("asks nothing more when every counted label has a mask", async () => {
		const { masks, completions, page } = await run(answer(all), () => assert.fail("no second question expected"));
		assert.equal(completions.length, 0);
		assert.equal(masks.length, 4);
		assert.deepEqual(masks.flatMap((m) => m.warnings), []);
		assert.deepEqual(page.labelChecks?.map((c) => [c.listed, c.covered]), [[4, 4]]);
	});

	it("asks once for the labels without a mask and adds what comes back", async () => {
		const { masks, completions, page } = await run(answer(half), () =>
			JSON.stringify({ groups: [{ group: 1, census, occlusions: [mask("Pulmonary vein", "L12"), mask("Coronary sinus", "L13")] }] }),
		);
		assert.equal(completions.length, 1);
		assert.ok(completions[0]!.prompt.includes("[L12] Pulmonary vein") && completions[0]!.prompt.includes("[L13] Coronary sinus"));
		assert.ok(completions[0]!.prompt.includes("gezählt: 4, aufgelistet: 4, davon verdeckt: 2"));
		assert.deepEqual(masks.map((m) => m.label), ["Aorta", "Vena cava", "Pulmonary vein", "Coronary sinus"]);
		assert.deepEqual(masks.flatMap((m) => m.warnings), []);
		assert.deepEqual(page.labelChecks?.map((c) => [c.listed, c.covered]), [[4, 4]]);
	});

	it("keeps the first answer and shows the gap when the second does not close it — and asks only once", async () => {
		const { masks, completions } = await run(answer(half), () => JSON.stringify({ groups: [] }));
		assert.equal(completions.length, 1);
		assert.equal(masks.length, 2);
		assert.deepEqual(masks[0]!.warnings, ["2 of 4 labels hidden — missing: “Pulmonary vein”, “Coronary sinus”"]);
		assert.deepEqual(masks[1]!.warnings, []);
	});

	it("keeps the first answer and shows the gap when the second question cannot be read", async () => {
		const { masks, completions, page } = await run(answer(half), () => "this is not JSON");
		assert.equal(completions.length, 2, "the question is repeated once, like every other one");
		assert.equal(page.status, "done");
		assert.ok(masks[0]!.warnings[0]!.startsWith("2 of 4 labels hidden"));
	});

	it("asks for the count when the model gave none, and takes it", async () => {
		const { masks, completions } = await run(answer(all, null), () => JSON.stringify({ groups: [{ group: 1, census, occlusions: [] }] }));
		assert.equal(completions.length, 1);
		assert.ok(completions[0]!.prompt.includes("KEINE Zählung"));
		assert.equal(masks.length, 4);
		assert.deepEqual(masks.flatMap((m) => m.warnings), []);
	});

	it("says so on the card when the count is still missing after the second question", async () => {
		const { masks } = await run(answer(all, null), () => JSON.stringify({ groups: [] }));
		assert.equal(masks.length, 4);
		assert.deepEqual(masks[0]!.warnings, ["The labels of this figure were not counted — please check that every label is hidden"]);
	});

	it("uses the label-count rule in the system prompt of the page call", async () => {
		const { asked } = await run(answer(all), () => assert.fail("no second question expected"));
		const pageCall = asked.find((r) => !isGlossary(r) && !isCritic(r) && !isCompletion(r))!;
		assert.ok(pageCall.system.includes("Beschriftungen ZUERST ZÄHLEN") && !pageCall.system.includes("höchstens 16"));
	});
});

describe("only gap images", () => {
	// Page 1 has a labelled figure, the other pages have none; the model, left to itself, adds question cards.
	const labelLayout = (n: number): PageLayout => {
		const base = layoutFor(n);
		if (n !== 1) return base;
		const labels = [line("L10", "Aorta", [0.2, 0.5, 0.28, 0.52], { inFigure: true }), line("L11", "Vena cava", [0.6, 0.55, 0.7, 0.57], { inFigure: true })];
		return { ...base, lines: [...base.lines, ...labels], figures: [{ id: "F1", kind: "raster", bbox: [0.1, 0.4, 0.9, 0.9] }] };
	};
	const figurePage = JSON.stringify({
		page_type: "abbildung",
		topic: "Heart",
		cards: [
			{ type: "basic", front: "What carries blood from the heart?", back: "The aorta", evidence: "Aorta" },
			{
				type: "image_occlusion",
				header: "Name the structure",
				figure: { ref: "F1" },
				census: { count: 2, labels: [["L10"], ["L11"]], excluded: [] },
				occlusions: [{ label: "Aorta", ids: ["L10"], priority: 1 }, { label: "Vena cava", ids: ["L11"], priority: 1 }],
			},
		],
	});
	const textPage = JSON.stringify({ page_type: "text", topic: "Heart", cards: [{ type: "basic", front: "What is heart failure?", back: "The pump does not keep up.", evidence: "Heart failure" }] });

	async function run(settings: object) {
		const made = setup(
			{
				layouts: async (_file, pageList) => new Map(pageList.map((n) => [n, labelLayout(n)])),
				ask: async (req) => {
					if (isGlossary(req)) return { text: JSON.stringify({ terms: [] }), costUsd: 0, durationMs: 1 };
					if (isCritic(req)) return { text: JSON.stringify({ cards: [] }), costUsd: 0, durationMs: 1 };
					return { text: pageOf(req) === 1 ? figurePage : textPage, costUsd: 0, durationMs: 1 };
				},
			},
			3,
		);
		const id = await runJob(made.deps, settings);
		return { ...made, id, pageResult: (n: number) => made.create.readCardPage(id, n)! };
	}

	it("makes only the gap card of the figure and skips the pages without one", async () => {
		const { pageResult, asked, deps, id } = await run({ gapImagesOnly: true });
		assert.equal(getCardsJob(id, deps).settings.wholeImageCards, true, "switching it on switches the atlas mode on");
		assert.ok(asked.some((r) => r.system.includes("# Nur Lückenbilder")), "the model is told");
		const first = pageResult(1);
		assert.deepEqual(first.cards.map((c) => c.type), ["cloze"]);
		assert.equal((first.cards[0] as { text: string }).text, "{{c1::Aorta}}\n{{c2::Vena cava}}");
		assert.ok(first.dropped.some((d) => /Only gap images is switched on/.test(d.reason)));
		for (const n of [2, 3]) {
			const p = pageResult(n);
			assert.deepEqual([p.status, p.skip, p.skipReason, p.cards.length], ["skipped", true, "no labelled figure", 0]);
		}
	});

	it("leaves a normal job as it was: question cards stay, no hint is sent", async () => {
		const { pageResult, asked } = await run({});
		assert.ok(asked.every((r) => !r.system.includes("# Nur Lückenbilder")));
		assert.ok(pageResult(2).cards.length > 0);
		assert.equal(pageResult(2).skip, false);
	});
});

describe("duplicate gaps of whole-figure cards", () => {
	const labelBox = (i: number): Box => [0.2, 0.5 + i * 0.06, 0.3, 0.52 + i * 0.06];

	/** A job whose pages each have one figure with these printed labels (`unused` ones are in the picture but get no gap). */
	type Reply = { text: string; costUsd: number; durationMs: number };
	async function gapJob(spec: Record<number, string[]>, unused: Record<number, string[]> = {}, dedupe?: (req: AskClaudeRequest) => Reply, courseId?: string, keepSetAside = false) {
		const idsOf = (n: number) => [...(spec[n] ?? []), ...(unused[n] ?? [])].map((_, i) => `L${10 + i}`);
		const layout = (n: number): PageLayout => {
			const base = layoutFor(n);
			const texts = [...(spec[n] ?? []), ...(unused[n] ?? [])];
			return { ...base, lines: [...base.lines, ...texts.map((t, i) => line(idsOf(n)[i]!, t, labelBox(i), { inFigure: true }))] };
		};
		const answer = (n: number) =>
			JSON.stringify({
				page_type: "abbildung",
				topic: "Skull",
				cards: [
					{
						type: "image_occlusion",
						header: "Name the structure",
						figure: { ref: "F1" },
						census: { count: spec[n]!.length, labels: spec[n]!.map((_, i) => [idsOf(n)[i]]), excluded: idsOf(n).slice(spec[n]!.length) },
						occlusions: spec[n]!.map((t, i) => ({ label: t, ids: [idsOf(n)[i]], priority: 1 })),
					},
				],
			});
		const made = setup(
			{
				layouts: async (_file, pageList) => new Map(pageList.map((n) => [n, layout(n)])),
				ask: async (req) => {
					if (req.system === GAP_DEDUPE_SYSTEM || req.system === DEDUPE_SYSTEM) return dedupe ? dedupe(req) : { text: JSON.stringify({ groups: [] }), costUsd: 0, durationMs: 1 };
					if (isGlossary(req)) return { text: JSON.stringify({ terms: [] }), costUsd: 0, durationMs: 1 };
					if (isCritic(req)) return { text: JSON.stringify({ cards: [] }), costUsd: 0, durationMs: 1 };
					return { text: answer(pageOf(req)), costUsd: 0, durationMs: 1 };
				},
			},
			Object.keys(spec).length,
		);
		const make = async () => {
			const summary = await createCardsJob({ lectureId: "lec1", ...(courseId ? { courseId } : {}), settings: { gapImagesOnly: true }, autostart: false }, made.deps);
			await startCardsJob(summary.id, {}, made.deps).settled;
			if (!keepSetAside) {
				// most tests here are about the duplicates themselves: put back what the check at the end of the run set aside
				for (const n of Object.keys(spec).map(Number)) {
					for (const c of made.create.readCardPage(summary.id, n)?.cards ?? []) {
						if (c.type === "cloze" && c.removedGaps?.length) await restoreCardGaps(summary.id, c.id, undefined, made.deps);
					}
					const page = made.create.readCardPage(summary.id, n);
					if (!page) continue;
					for (const c of page.cards) if (c.type === "cloze") delete c.keptGaps;
					made.create.writeCardPage(summary.id, page);
				}
			}
			return summary.id;
		};
		const id = await make();
		const card = (n: number, of = id) => made.create.readCardPage(of, n)!.cards[0] as LegendClozeCard;
		return { ...made, id, card, another: make };
	}

	const SKULL = { 1: ["Aorta", "Vena cava"], 2: ["Aorta", "Pulmonary vein"], 3: ["Valve", "valve"] };

	describe("the gap editor (the gaps of a whole-figure card on its big picture)", () => {
		const listOf = (v: GapEditorView) => v.gaps.map((g) => ({ n: g.n, term: g.term, number: g.number, kind: g.kind, box: g.box! }));

		it("shows every gap with its place in the picture, the page as the picture and the most gaps a card may have", async () => {
			const { deps, id } = await gapJob(SKULL);
			const view = gapEditorView(id, "p001-c01", deps);
			assert.deepEqual(view.gaps.map((g) => [g.n, g.term, g.kind, g.box !== null]), [[1, "Aorta", "cover", true], [2, "Vena cava", "cover", true]]);
			assert.equal(view.imageUrl, `/api/create/jobs/${id}/pages/1/image`);
			assert.deepEqual([view.max, view.adopted, view.fixedGaps], [10, false, 0]);
			assert.throws(() => gapEditorView(id, "p001-c99", deps), (e) => e instanceof CreateInputError && e.status === 404);
		});

		it("moves, takes out and adds gaps in one save, draws the picture again, and Undo puts it all back", async () => {
			const { deps, id, card } = await gapJob(SKULL);
			const before = card(1);
			const gaps = listOf(gapEditorView(id, "p001-c01", deps)).filter((g) => g.n !== 2);
			gaps[0]!.box = [0.05, 0.05, 0.3, 0.15];
			const out = await editCardGaps(id, "p001-c01", [...gaps, { term: "Septum", kind: "point", box: [0.6, 0.6, 0.7, 0.7] }], deps);
			assert.deepEqual(out.changes, { removed: [2], added: [3], moved: [1], renamed: [] });
			assert.equal(out.undo, true);
			const after = card(1);
			assert.equal(after.text, "{{c1::Aorta}}\n{{c3::Septum}}");
			assert.notEqual(after.image!.file, before.image!.file, "the picture follows the gaps");
			assert.ok(fileOnDisk(deps, id, after.image!.file));
			assert.deepEqual(Object.keys(after.cover?.boxes ?? {}), ["1"], "only the name still asked is covered");
			assert.deepEqual(out.view.gaps.map((g) => g.n), [1, 3]);

			const back = await undoGapEdit(id, "p001-c01", deps);
			assert.equal(back.undo, false);
			const again = card(1);
			assert.equal(again.text, before.text);
			assert.deepEqual(again.labelBoxes, before.labelBoxes);
			assert.equal(again.image!.file, before.image!.file, "the same gaps make the same picture");
			assert.ok(fileOnDisk(deps, id, again.image!.file));
			await assert.rejects(undoGapEdit(id, "p001-c01", deps), (e) => e instanceof CreateInputError && e.status === 409, "one step only");
		});

		it("renames a term without drawing the picture again", async () => {
			const { deps, id, card } = await gapJob(SKULL);
			const file = card(2).image!.file;
			const gaps = listOf(gapEditorView(id, "p002-c01", deps));
			gaps[1]!.term = "Left pulmonary vein";
			const out = await editCardGaps(id, "p002-c01", gaps, deps);
			assert.deepEqual(out.changes.renamed, [2]);
			assert.equal(card(2).text, "{{c1::Aorta}}\n{{c2::Left pulmonary vein}}");
			assert.equal(card(2).image!.file, file);
		});

		describe("a card already in the collection", () => {
			async function adopted() {
				const made = await gapJob(SKULL);
				adoptCards(made.id, { courseId: "cardio", cardIds: ["p001-c01"] }, made.deps);
				const mine = () =>
					made.study
						.readCards()
						.filter((c) => c.origin.kind === "pdf" && c.origin.draftId === "p001-c01")
						.sort((a, b) => (a.variant ?? 0) - (b.variant ?? 0));
				// the learner's own words on the line of gap 2, and a review of gap 2's card
				const [one, two] = mine();
				made.study.upsertCard({ ...two!, fields: { ...two!.fields, Text: two!.fields.Text!.replace("Vena cava</span>}}", "Vena cava</span>}} (my note)") } });
				made.study.appendReview({ cardId: two!.id, at: NOW.toISOString(), grade: 3 });
				return { ...made, mine, one: one!, two: two! };
			}

			it("deletes the card of a gap taken out, keeps the other cards (ids, progress, the learner's words) and gives them the new picture", async () => {
				const { deps, id, mine, one, two, card, studyMediaDir } = await adopted();
				const view = gapEditorView(id, "p001-c01", deps);
				assert.equal(view.adopted, true);
				const out = await editCardGaps(id, "p001-c01", view.gaps.filter((g) => g.n !== 1).map((g) => ({ n: g.n, term: g.term, kind: g.kind, box: g.box! })), deps);
				assert.deepEqual(out.study, { updated: 1, removed: 1, created: 0 });
				const now = mine();
				assert.deepEqual(now.map((c) => c.id), [two.id], "gap 1's card is gone, gap 2's card keeps its id");
				const text = now[0]!.fields.Text!;
				assert.ok(!text.includes("{{c1::"), "the line of the gap taken out is gone");
				assert.ok(text.includes("(my note)"), "the learner's words stay");
				assert.ok(text.includes(card(1).image!.file!), "the new picture");
				assert.ok(fs.existsSync(path.join(studyMediaDir, card(1).image!.file!)), "copied into the collection's pictures");
				assert.equal(card(1).adopted!.cardId, two.id, "the draft names a card that is still there");
				assert.equal(getCardPage({ job: id, page: 1 }, deps).cards[0]!.fate, "mine");

				await undoGapEdit(id, "p001-c01", deps);
				assert.deepEqual(mine().map((c) => [c.id, c.fields.Text]), [[one.id, one.fields.Text], [two.id, two.fields.Text!.replace("Vena cava</span>}}", "Vena cava</span>}} (my note)")]], "all back as it was");
				assert.equal(card(1).adopted!.cardId, one.id);
			});

			it("adds a new card for a new gap in the same course and subdeck, and a redraw afterwards still finds every card by its gap", async () => {
				const { deps, id, mine, two } = await adopted();
				const view = gapEditorView(id, "p001-c01", deps);
				const gaps: GapEditInput[] = [...view.gaps.filter((g) => g.n !== 1).map((g) => ({ n: g.n, term: g.term, kind: g.kind, box: g.box! })), { term: "Septum", number: "5", kind: "point", box: [0.6, 0.6, 0.7, 0.7] }];
				const out = await editCardGaps(id, "p001-c01", gaps, deps);
				assert.deepEqual(out.study, { updated: 1, removed: 1, created: 1 });
				const now = mine();
				assert.deepEqual(now.map((c) => c.variant), [1, 2]);
				const added = now[1]!;
				assert.equal(added.id, `${studyCardId(id, "p001-c01")}_g3`);
				assert.deepEqual([added.courseId, added.topic, added.kind], [two.courseId, two.topic, "cloze"]);
				assert.ok(added.fields.Text!.includes("5 {{c3::"), "the new line");
				assert.ok(added.fields.Text!.includes("(my note)"), "the same Text as its sibling");
				assert.ok(now[0]!.fields.Text!.includes("{{c3::"), "the sibling shows the new gap too");

				const before = now.map((c) => c.fields.Text);
				await redrawMasks({ job: id, page: 1 }, deps);
				assert.deepEqual(mine().map((c) => c.id), now.map((c) => c.id), "the redraw keeps the cards");
				assert.ok(mine().every((c, i) => c.fields.Text!.slice(c.fields.Text!.indexOf("<br>")) === before[i]!.slice(before[i]!.indexOf("<br>"))), "and their lines");
			});
		});

		it("refuses a bad list with the reason and leaves the card as it was", async () => {
			const { deps, id, card } = await gapJob(SKULL);
			const before = JSON.stringify(card(1));
			await assert.rejects(editCardGaps(id, "p001-c01", [], deps), (e) => e instanceof CreateInputError && e.status === 400 && /at least one gap/.test(e.message));
			assert.equal(JSON.stringify(card(1)), before);
			const same = await editCardGaps(id, "p001-c01", listOf(gapEditorView(id, "p001-c01", deps)), deps);
			assert.equal(same.undo, false, "nothing changed: nothing to put back");
			assert.equal(JSON.stringify(card(1)), before, "not even marked edited");
		});
	});

	describe("drawing the pictures of existing gap cards again (the covers lift when the card is turned)", () => {
		const PICTURE = /^<img [^>]*>(?:<span class="legend-(?:mark|cover)"[^>]*><\/span>)*/;
		/** The card as it was before the covers were kept apart: its draft has no clean picture, its collection cards show the burned-in picture only. */
		async function oldCard() {
			const made = await gapJob(SKULL);
			const { deps, id, create, study, studyMediaDir } = made;
			assert.ok((create.readCardPage(id, 1)!.cards[0] as LegendClozeCard).cover, "a new card has its covers apart");
			adoptCards(id, { courseId: "cardio", cardIds: ["p001-c01"] }, deps);
			const page = create.readCardPage(id, 1)!; // read after adopting: the draft knows its collection card now
			const draft = page.cards[0] as LegendClozeCard;
			const burned = draft.image!.file!;
			delete draft.cover;
			create.writeCardPage(id, page);
			const mine = () => study.readCards().filter((c) => c.origin?.kind === "pdf" && c.origin.draftId === draft.id);
			for (const c of mine()) {
				const old = c.fields.Text!.replace(PICTURE, (m) => `<img src="${burned}">${(m.match(/<span class="legend-mark"[^>]*><\/span>/g) ?? []).join("")}`);
				study.upsertCard({ ...c, fields: { ...c.fields, Text: old.replace("Aorta", "Aorta (my edit)") } });
			}
			return { ...made, draft, mine, burned, studyMediaDir };
		}

		it("is behind while the picture has its covers burned in, and the redraw gives it the clean picture and the covers as pieces", async () => {
			const { deps, id, create, mine, studyMediaDir } = await oldCard();
			const before = mine().map((c) => c.fields.Text);
			assert.equal(before.length, 2);
			const view = getCardPage({ job: id, page: 1 }, deps);
			assert.deepEqual([view.cards[0]!.outdated, view.outdated, view.jobOutdated, view.masks, view.jobMasks], [true, 1, 1, 1, 3]);

			const out = await redrawMasks({ job: id, page: 1 }, deps);
			assert.deepEqual([out.pages, out.pictures, out.cards, out.undo.length, out.failed], [[1], 1, 2, 2, []]);
			const draft = create.readCardPage(id, 1)!.cards[0] as LegendClozeCard;
			assert.ok(draft.cover && Object.keys(draft.cover.boxes).length === 2, "the draft keeps its covers apart again");
			for (const c of mine()) {
				const text = c.fields.Text!;
				assert.match(text, /^<img src="[^"]+" data-clean="[^"]+">/);
				assert.equal((text.match(/class="legend-cover"/g) ?? []).length, 2);
				assert.ok(text.includes("Aorta (my edit)"), "the gap lines are the learner's, they stay");
				assert.equal(c.editedAt, NOW.toISOString());
			}
			for (const name of [draft.image!.file!, draft.cover!.cleanFile]) assert.ok(fs.existsSync(path.join(studyMediaDir, name)), `${name} is in the collection's media`);
			assert.deepEqual([getCardPage({ job: id, page: 1 }, deps).outdated, getCardPage({ job: id, page: 1 }, deps).jobOutdated], [0, 0]);
			assert.deepEqual(out.undo.map((u) => u.Text).sort(), [...before].sort());
		});

		it("puts the Text back with an undo, and the page then says the card is behind again", async () => {
			const { deps, id, mine } = await oldCard();
			const before = mine().map((c) => c.fields.Text);
			const out = await redrawMasks({ job: id, page: 1 }, deps);
			assert.notDeepEqual(mine().map((c) => c.fields.Text), before);
			const undone = undoRedraw({ cards: [...out.undo, { id: "gone", QuestionImage: "", AnswerImage: "", Text: "x" }] }, deps);
			assert.deepEqual(undone, { restored: 2, missing: 1 });
			assert.deepEqual(mine().map((c) => c.fields.Text), before);
			assert.equal(getCardPage({ job: id, page: 1 }, deps).cards[0]!.outdated, true, "the draft has the new picture, the cards are behind");
			assert.equal((await redrawMasks({ job: id, page: 1 }, deps)).cards, 2, "and drawing it again makes it right");
		});

		it("leaves a card alone that is already right", async () => {
			const { deps, id } = await gapJob(SKULL);
			adoptCards(id, { courseId: "cardio", cardIds: ["p001-c01"] }, deps);
			const out = await redrawMasks({ job: id, page: 1 }, deps);
			assert.deepEqual([out.pictures, out.cards, out.undo], [1, 0, []], "a card made today needs nothing");
		});

		it("points only the cards that are gap cards at the new picture", async () => {
			const { deps, id, study, mine } = await oldCard();
			const [first] = mine();
			study.upsertCard({ ...first!, fields: { ...first!.fields, LegendCloze: "" } });
			assert.equal((await redrawMasks({ job: id, page: 1 }, deps)).cards, 1, "only the other gap's card shows the new picture");
		});

		it("does not offer a redraw for a gap card with nothing covered", async () => {
			const { deps, id, create } = await gapJob(SKULL);
			const page = create.readCardPage(id, 1)!;
			const draft = page.cards[0] as LegendClozeCard;
			delete draft.cover;
			delete draft.labelBoxes;
			create.writeCardPage(id, page);
			const view = getCardPage({ job: id, page: 1 }, deps);
			assert.deepEqual([view.cards[0]!.outdated, view.masks, view.jobMasks], [false, 0, 2]);
			await assert.rejects(redrawMasks({ job: id, page: 1 }, deps), (e) => e instanceof StudyInputError && e.status === 400);
		});
	});

	it("lists the same term across cards and within one card, apart from the card groups", async () => {
		const { deps, id, card } = await gapJob(SKULL);
		assert.equal(card(1).text, "{{c1::Aorta}}\n{{c2::Vena cava}}");
		assert.ok(Object.keys(card(1).labelBoxes ?? {}).length === 2, "the labels stand in the picture");
		const review = reviewDuplicates(id, 0.8, deps);
		assert.deepEqual(review.groups, []);
		assert.deepEqual(review.gapGroups.map((g) => g.gaps.map((m) => m.ref)), [["p001-c01#1", "p002-c01#1"], ["p003-c01#1", "p003-c01#2"]]);
		assert.equal(review.gapGroups[0]!.keep, "p001-c01#1");
	});

	describe("evening out a split figure in the collection (the learner's clean-up)", () => {
		const SIX = { 1: ["Aorta", "Vena cava", "Pulmonary vein", "Septum", "Apex", "Valve"] };

		it("moves each gap's study card along: same id and reviews, its new card and number, the new picture", async () => {
			const { deps, id, create, study } = await gapJob(SIX);
			// split the figure by hand: card 1 asks five names, card 2 the sixth (1 + 5 instead of one card of 6)
			const page = create.readCardPage(id, 1)!;
			const one = page.cards[0] as LegendClozeCard;
			assert.equal((one.text.match(/\{\{c/g) ?? []).length, 6);
			const two: LegendClozeCard = { ...structuredClone(one), id: "p001-c02", text: "{{c1::Valve}}", labelBoxes: { "1": one.labelBoxes!["6"]! }, markerBoxes: {}, markerNums: {} };
			one.text = one.text.split("\n").slice(0, 5).join("\n");
			delete one.labelBoxes!["6"];
			page.cards.push(two);
			create.writeCardPage(id, page);
			adoptCards(id, { courseId: "cardio", cardIds: ["p001-c01", "p001-c02"] }, deps);
			const mine = () => study.readCards().filter((c) => c.origin.kind === "pdf" && c.origin.jobId === id);
			const ids = mine().map((c) => c.id).sort();
			const valve = mine().find((c) => c.origin.kind === "pdf" && c.origin.draftId === "p001-c02")!;
			study.appendReview({ cardId: valve.id, at: NOW.toISOString(), grade: 3 });

			assert.deepEqual(await balanceGapsOf(id, deps), { cards: 0, studyMoved: 0 }, "the run's own step leaves the collection alone");
			assert.deepEqual(await balanceGapsOf(id, deps, { withCollection: true }), { cards: 2, studyMoved: 6 });
			const after = create.readCardPage(id, 1)!.cards as LegendClozeCard[];
			assert.equal((after[0]!.text.match(/\{\{c/g) ?? []).length, 6, "one card of six");
			assert.equal(after[1]!.deleted, true);
			assert.deepEqual(mine().map((c) => c.id).sort(), ids, "no study card made, none deleted");
			const moved = mine().find((c) => c.id === valve.id)!;
			assert.deepEqual([moved.origin.kind === "pdf" && moved.origin.draftId, moved.variant], ["p001-c01", 5], "Valve is gap 6 of card 1 now");
			assert.match(moved.fields.Text!, /\{\{c6::<span[^>]*>Valve</);
			assert.ok(moved.fields.Text!.includes(after[0]!.image!.file!), "with that card's picture");
			assert.ok(study.readReviews().some((r) => r.cardId === valve.id), "its reviews stay");
			assert.equal(getCardPage({ job: id, page: 1 }, deps).cards[0]!.fate, "mine");
		});
	});

	describe("the duplicate check at the end of a run", () => {
		it("sets the duplicate gaps of the PDF aside: one question per structure, the others stay covered without a question", async () => {
			const { deps, id, card } = await gapJob(SKULL, {}, undefined, undefined, true);
			assert.equal(card(1).text, "{{c1::Aorta}}\n{{c2::Vena cava}}", "the first one is kept");
			assert.equal(card(2).text, "{{c2::Pulmonary vein}}");
			assert.deepEqual(card(2).removedGaps!.map((r) => [r.n, r.note]), [[1, "Duplicate of p001-c01 gap 1"]]);
			assert.ok(card(2).cover!.boxes.s1, "Aorta is still covered on page 2");
			assert.equal(card(3).text, "{{c1::Valve}}", "the same term twice on one card");
			const review = reviewDuplicates(id, 0.8, deps);
			assert.deepEqual([review.gapGroups.length, review.setAsideGaps], [0, 2]);
		});

		it("leaves a gap the learner brought back alone the next time", async () => {
			const { deps, id, card } = await gapJob(SKULL, {}, undefined, undefined, true);
			await restoreCardGaps(id, "p002-c01", [1], deps);
			assert.deepEqual(card(2).keptGaps, [1]);
			assert.equal(await setAsideGapDuplicates(id, deps), 0);
			assert.equal(card(2).text, "{{c1::Aorta}}\n{{c2::Pulmonary vein}}");
		});

		it("never touches a card in the collection, and keeps its gap in a group", async () => {
			const { deps, id, card } = await gapJob(SKULL);
			adoptCards(id, { courseId: "cardio", cardIds: ["p002-c01"] }, deps);
			assert.equal(await setAsideGapDuplicates(id, deps), 2);
			assert.equal(card(2).text, "{{c1::Aorta}}\n{{c2::Pulmonary vein}}", "the collection's card is not changed");
			assert.equal(card(1).text, "{{c2::Vena cava}}", "the draft's Aorta goes, the collection's one is kept");
		});
	});

	it("takes only the gap out, keeps the other gaps and their numbers, and keeps its name covered", async () => {
		const { deps, id, card } = await gapJob(SKULL);
		const oldFile = card(2).image!.file;
		const before2 = card(2).cover;
		const untouched = card(1).image!.file;
		assert.ok(fileOnDisk(deps, id, oldFile));
		const out = await removeGapDuplicates(id, [{ keep: "p001-c01#1", remove: ["p002-c01#1", "p001-c01#1"] }], deps);
		assert.deepEqual(out, { removed: 1, cardsGone: 0, studyRemoved: 0 });
		const after = card(2);
		assert.equal(after.text, "{{c2::Pulmonary vein}}", "c2 stays c2");
		assert.deepEqual(after.removedGaps, [{ n: 1, line: "{{c1::Aorta}}", note: "Duplicate of p001-c01 gap 1" }]);
		assert.equal(after.deleted, false);
		assert.deepEqual(after.cover!.boxes.s1, before2!.boxes["1"], "the name of the gap set aside stays covered, under a key that never lifts");
		assert.equal(after.cover!.boxes["1"], undefined);
		assert.ok(fileOnDisk(deps, id, after.image!.file));
		assert.equal(card(1).text, "{{c1::Aorta}}\n{{c2::Vena cava}}");
		assert.equal(card(1).image!.file, untouched, "the keeper's card is not touched");
		assert.equal(reviewDuplicates(id, 0.8, deps).gapGroups.length, 1, "the group is gone");
	});

	it("takes the second of two equal gaps of ONE card out", async () => {
		const { deps, id, card } = await gapJob(SKULL);
		await removeGapDuplicates(id, [{ keep: "p003-c01#1", remove: ["p003-c01#2"] }], deps);
		assert.equal(card(3).text, "{{c1::Valve}}");
		assert.equal(card(3).removedGaps![0]!.note, "Duplicate of gap 1");
	});

	it("throws a card away when all its gaps go, and brings the card and its gaps back from the page", async () => {
		const { deps, id, card } = await gapJob(SKULL);
		const oldFile = card(3).image!.file;
		const out = await removeGapDuplicates(id, [{ keep: "p001-c01#1", remove: ["p003-c01#1", "p003-c01#2"] }], deps);
		assert.deepEqual(out, { removed: 2, cardsGone: 1, studyRemoved: 0 });
		assert.deepEqual([card(3).deleted, card(3).note, card(3).image!.file], [true, GAPS_GONE_NOTE, oldFile], "a card thrown away keeps its picture");
		const back = (await patchCardLive(id, "p003-c01", { deleted: false }, deps)) as LegendClozeCard;
		assert.deepEqual([back.deleted, back.text, back.removedGaps], [false, "{{c1::Valve}}\n{{c2::valve}}", undefined]);
		assert.equal(back.image!.file, oldFile, "the same labels are covered again, so the same picture comes out");
	});

	it("brings single gaps back with 'Bring back', and the picture covers them again", async () => {
		const { deps, id, card } = await gapJob(SKULL);
		const oldFile = card(2).image!.file;
		await removeGapDuplicates(id, [{ keep: "p001-c01#1", remove: ["p002-c01#1"] }], deps);
		await assert.rejects(restoreCardGaps(id, "p001-c01", undefined, deps), (e) => e instanceof CreateInputError && e.status === 409);
		const back = (await restoreCardGaps(id, "p002-c01", [1], deps)) as LegendClozeCard;
		assert.equal(back.text, "{{c1::Aorta}}\n{{c2::Pulmonary vein}}");
		assert.equal(back.removedGaps, undefined);
		assert.equal(back.image!.file, oldFile);
		assert.equal(card(2).text, back.text, "saved");
		const plain = (await patchCardLive(id, "p001-c01", { tier: 1 }, deps)) as LegendClozeCard;
		assert.equal(plain.tier, 1);
		assert.equal(plain.image!.file, card(1).image!.file);
	});

	it("draws the picture again when the learner saves the gap text", async () => {
		const { deps, id, card } = await gapJob(SKULL, { 2: ["Left atrium"] });
		const first = card(2).image!.file;
		// a changed wording alone moves nothing in the picture
		const reworded = (await patchCardLive(id, "p002-c01", { text: "{{c1::Aorta}}\n{{c2::Pulmonary vein (vena pulmonalis)}}" }, deps)) as LegendClozeCard;
		assert.equal(reworded.image!.file, first);
		assert.equal(reworded.edited, true);
		// a gap line deleted by hand: its label is not covered any more
		const fewer = (await patchCardLive(id, "p002-c01", { text: "{{c1::Aorta}}" }, deps)) as LegendClozeCard;
		assert.notEqual(fewer.image!.file, first);
		assert.equal(fileOnDisk(deps, id, first), false);
		// a gap typed in for a label the page prints inside the picture: covered
		const more = (await patchCardLive(id, "p002-c01", { text: "{{c1::Aorta}}\n{{c3::Left atrium}}" }, deps)) as LegendClozeCard;
		assert.ok(more.labelBoxes!["3"], "found on the page");
		assert.deepEqual(more.warnings.filter((w) => w.startsWith("No place")), []);
		assert.notEqual(more.image!.file, fewer.image!.file);
		// a term the page does not print: the gap stays, the card says so
		const none = (await patchCardLive(id, "p002-c01", { text: "{{c1::Aorta}}\n{{c3::Left atrium}}\n{{c4::Something else}}" }, deps)) as LegendClozeCard;
		assert.ok(none.warnings.some((w) => /No place in the picture for gap 4/.test(w)));
		assert.equal(none.labelBoxes!["4"], undefined);
		assert.equal(card(2).text.includes("{{c4::Something else}}"), true);
		await assert.rejects(patchCardLive(id, "p002-c01", { text: "no gap" }, deps), (e) => e instanceof CreateInputError && e.status === 400);
	});

	it("takes a gap of a card in the collection out with its study card, and 'Bring back' brings both back with the progress", async () => {
		const { deps, id, card, study } = await gapJob(SKULL);
		adoptCards(id, { courseId: "cardio", cardIds: ["p001-c01"] }, deps);
		const mine = () => study.readCards().filter((c) => c.origin.kind === "pdf" && c.origin.draftId === "p001-c01").sort((a, b) => (a.variant ?? 0) - (b.variant ?? 0));
		const [aorta, cava] = mine();
		study.appendReview({ cardId: cava!.id, at: NOW.toISOString(), grade: 3 });
		const oldFile = card(1).image!.file;

		assert.deepEqual(await removeGapDuplicates(id, [{ keep: "p002-c01#2", remove: ["p001-c01#2"] }], deps), { removed: 1, cardsGone: 0, studyRemoved: 1 });
		assert.equal(card(1).text, "{{c1::Aorta}}");
		assert.equal(card(1).removedGaps![0]!.studyCardId, cava!.id, "the deleted card is remembered");
		assert.equal(card(1).image!.file, oldFile, "the name stays covered: the same picture");
		assert.deepEqual(Object.keys(card(1).cover!.boxes).sort(), ["1", "s2"], "but its cover never lifts any more");
		assert.deepEqual(mine().map((c) => c.id), [aorta!.id]);
		assert.ok(!mine()[0]!.fields.Text!.includes("{{c2::"), "the remaining card lost the line");

		const back = (await restoreCardGaps(id, "p001-c01", [2], deps)) as LegendClozeCard;
		assert.equal(back.text, "{{c1::Aorta}}\n{{c2::Vena cava}}");
		assert.deepEqual(mine().map((c) => c.id), [aorta!.id, cava!.id], "the same card came back, not a new one");
		assert.ok(mine().every((c) => c.fields.Text!.includes("{{c2::") && c.fields.Text!.includes(card(1).image!.file!)), "both show the line and today's picture");
		assert.ok(study.readReviews().some((r) => r.cardId === cava!.id), "its reviews were never gone");
	});

	it("deletes every study card when a card in the collection loses all its gaps, and brings them back with the card", async () => {
		const { deps, id, card, study } = await gapJob(SKULL);
		adoptCards(id, { courseId: "cardio", cardIds: ["p003-c01"] }, deps);
		const mine = () => study.readCards().filter((c) => c.origin.kind === "pdf" && c.origin.draftId === "p003-c01");
		const ids = mine().map((c) => c.id).sort();
		assert.deepEqual(await removeGapDuplicates(id, [{ keep: "p001-c01#1", remove: ["p003-c01#1", "p003-c01#2"] }], deps), { removed: 2, cardsGone: 1, studyRemoved: 2 });
		assert.deepEqual([card(3).deleted, mine().length], [true, 0]);
		await restoreCardGaps(id, "p003-c01", undefined, deps);
		assert.deepEqual([card(3).deleted, mine().map((c) => c.id).sort()], [false, ids]);
	});

	it("the course page's removal logs the collection's cards it deleted in Deleted — one entry, cause duplicate-gaps — and nothing else does", async () => {
		const { deps, id, another, study } = await gapJob(SKULL, {}, undefined, "cardio");
		const second = await another();
		adoptCards(second, { courseId: "cardio", cardIds: ["p003-c01"] }, deps);
		const mine = () => study.readCards().filter((c) => c.origin.kind === "pdf" && c.origin.jobId === second && c.origin.draftId === "p003-c01");
		const ids = mine().map((c) => c.id).sort();
		assert.ok(ids.length >= 1);
		const log = createDeletionLog(path.join(root, `deleted-${Math.random().toString(36).slice(2)}.jsonl`));
		// the job-level removal and the gap editor's own removals are machine paths: nothing is logged (this job's card is another one)
		await removeGapDuplicates(id, [{ keep: "p001-c01#1", remove: ["p002-c01#1"] }], { ...deps, deletions: log });
		assert.deepEqual(log.readEntries(), []);
		await removeCourseGapDuplicates("cardio", [{ keep: `${id}|p001-c01#1`, remove: [`${second}|p003-c01#1`, `${second}|p003-c01#2`] }], { ...deps, deletions: log });
		assert.deepEqual(mine(), [], "the collection's cards of that figure are deleted");
		const entries = log.readEntries();
		assert.equal(entries.length, 1);
		assert.equal(entries[0]!.cause, "duplicate-gaps");
		assert.deepEqual(entries[0]!.cards.map((c) => c.id).sort(), ids);
		assert.ok(entries[0]!.cards.every((c) => c.courseId === "cardio"));
		// a removal that deletes no collection card logs nothing
		await removeCourseGapDuplicates("cardio", [{ keep: `${id}|p001-c01#1`, remove: [`${second}|p001-c01#1`] }], { ...deps, deletions: log });
		assert.equal(log.readEntries().length, 1);
	});

	it("changes nothing while one of the pages is busy", async () => {
		const { deps, id, card, create } = await gapJob(SKULL);
		create.update(id, (j) => {
			if (j.kind === "cards") j.pages["3"]!.status = "running";
		});
		await assert.rejects(removeGapDuplicates(id, [{ keep: "p001-c01#1", remove: ["p002-c01#1", "p003-c01#2"] }], deps), (e) => e instanceof CreateInputError && e.status === 409);
		assert.equal(card(2).text, "{{c1::Aorta}}\n{{c2::Pulmonary vein}}", "the free page was not changed either");
	});

	it("compares the gaps across the PDFs of a subject and takes a gap out of the right PDF", async () => {
		const { deps, id, another, card } = await gapJob(SKULL, {}, undefined, "cardio");
		const second = await another();
		const review = reviewCourseDuplicates("cardio", 0.8, deps);
		assert.deepEqual(review.groups, []);
		const aorta = review.gapGroups.find((g) => g.gaps.some((m) => m.answer === "Aorta"))!;
		assert.equal(aorta.gaps.length, 4, "two on each PDF");
		assert.deepEqual([...new Set(aorta.gaps.map((m) => m.jobId))].sort(), [id, second].sort());
		assert.ok(aorta.gaps.every((m) => m.jobName && m.ref.startsWith(`${m.jobId}|`) && /^p00[12]-c01$/.test(m.card.id)), "the real cards, not the copies the comparison ran on");

		const out = await removeCourseGapDuplicates("cardio", [{ keep: `${id}|p001-c01#1`, remove: [`${second}|p001-c01#1`, `${id}|p001-c01#1`, "nonsense", `${second}|p003-c09#1`, "stranger|p001-c01#2"] }], deps);
		assert.deepEqual(out, { removed: 1, cardsGone: 0, studyRemoved: 0 });
		assert.equal(card(1, second).text, "{{c2::Vena cava}}");
		assert.match(card(1, second).removedGaps![0]!.note, /^Duplicate of .* · p001-c01 gap 1$/);
		assert.equal(card(1, id).text, "{{c1::Aorta}}\n{{c2::Vena cava}}");
		assert.equal(reviewCourseDuplicates("cardio", 0.8, deps).gapGroups.find((g) => g.gaps.some((m) => m.answer === "Aorta"))!.gaps.length, 3);
	});

	it("Claude's check of the gaps works across the PDFs of a subject", async () => {
		const names = { 1: ["Orbital plate", "Maxilla"], 2: ["Orbital plate (lamina papyracea)"] };
		const { deps, id, another } = await gapJob(names, {}, (req) => ({ text: JSON.stringify({ groups: [...req.prompt.matchAll(/^- (\S+) <-> (\S+)$/gm)].map((m) => [m[1]!, m[2]!]).slice(0, 1) }), costUsd: 0, durationMs: 1 }), "cardio");
		const second = await another();
		const step = await courseSemanticStep("cardio", {}, deps);
		assert.equal(step.error, null);
		assert.ok(step.gapGroups.length >= 1);
		const group = step.gapGroups[0]!;
		assert.equal(group.semantic, true);
		assert.ok(group.gaps.every((m) => [id, second].includes(m.jobId!) && m.ref.startsWith(`${m.jobId}|`)));
		assert.equal(reviewCourseDuplicates("cardio", 0.8, deps).semanticGaps.length, step.gapGroups.length);
		assert.ok(deps.create.readDedupeCache("course_cardio").gapChecked!.length >= 2);
	});

	describe("Claude's check of the gaps", () => {
		const NAMES = { 1: ["Orbital plate", "Maxilla"], 2: ["Orbital plate (lamina papyracea)", "Upper jaw (maxilla)"], 3: ["Femur"] };
		const groupsOfPairs = (req: AskClaudeRequest): Reply => ({ text: JSON.stringify({ groups: [...req.prompt.matchAll(/^- (\S+) <-> (\S+)$/gm)].map((m) => [m[1]!, m[2]!]) }), costUsd: 0, durationMs: 1 });

		it("asks about the gaps once, with the other gaps of the card as context, and offers its groups", async () => {
			const asks: AskClaudeRequest[] = [];
			const { deps, id } = await gapJob(NAMES, {}, (req) => {
				asks.push(req);
				return groupsOfPairs(req);
			});
			const step = await semanticDedupeStep(id, {}, deps);
			assert.equal(step.error, null);
			assert.equal(asks.length, 1);
			assert.equal(asks[0]!.system, GAP_DEDUPE_SYSTEM);
			assert.equal(asks[0]!.model, "haiku");
			assert.match(asks[0]!.prompt, /"same_card"/);
			assert.match(asks[0]!.prompt, /Upper jaw \(maxilla\)/);
			assert.equal(step.checkedNow, 4);
			assert.equal(step.done, true);
			assert.deepEqual(step.groups, [], "no ordinary cards to compare");
			assert.deepEqual(step.gapGroups.map((g) => [g.semantic, g.gaps.map((m) => m.ref)]), [[true, ["p001-c01#1", "p002-c01#1"]], [true, ["p001-c01#2", "p002-c01#2"]]]);
			assert.deepEqual(semanticGapGroups(id, deps).map((g) => g.keep), step.gapGroups.map((g) => g.keep));
			assert.equal(deps.create.readDedupeCache(id).gapChecked!.length, 4, "kept for the next time");

			// every gap is asked about once, never again
			const again = await semanticDedupeStep(id, {}, deps);
			assert.deepEqual([again.checkedNow, again.done, asks.length], [0, true, 1]);

			// removing the other gap of a group: it drops out of Claude's groups
			await removeGapDuplicates(id, [{ keep: "p001-c01#1", remove: ["p002-c01#1"] }], deps);
			assert.deepEqual(semanticGapGroups(id, deps).map((g) => g.gaps.map((m) => m.ref)), [["p001-c01#2", "p002-c01#2"]]);
		});

		it("reports a failed call and keeps the progress", async () => {
			const { deps, id } = await gapJob(NAMES, {}, () => {
				throw new ClaudeAskError("network down", "other");
			});
			const step = await semanticDedupeStep(id, {}, deps);
			assert.match(step.error ?? "", /network down/);
			assert.equal(step.done, false);
			assert.equal(step.remaining, 2);
			assert.deepEqual(deps.create.readDedupeCache(id), { checked: [], groups: [] });
		});

		it("has nothing to ask when no two terms look alike", async () => {
			const asks: AskClaudeRequest[] = [];
			const { deps, id } = await gapJob(SKULL, {}, (req) => {
				asks.push(req);
				return groupsOfPairs(req);
			});
			const step = await semanticDedupeStep(id, {}, deps);
			assert.deepEqual([step.checkedNow, step.remaining, step.done, asks.length], [0, 0, true, 0]);
		});
	});
});

describe("leaving pages out and making single pages (prepare first)", () => {
	const prepared = async (over: Partial<CardsDeps> = {}, pages = 3, settings: object = {}) => {
		const made = setup(over, pages);
		const job = await createCardsJob({ lectureId: "lec1", settings, autostart: false }, made.deps);
		return { ...made, id: job.id };
	};
	const pagesAsked = (asked: AskClaudeRequest[]) => asked.filter((r) => pageOf(r) > 0).map(pageOf).sort();

	it("a job made without a start waits, with nothing asked of Claude", async () => {
		const { deps, id, asked } = await prepared();
		assert.equal(getCardsJob(id, deps).job.state, "queued");
		assert.equal(asked.length, 0);
	});

	it("a page left out is not counted, and a run passes it by and still finishes", async () => {
		const { deps, id, asked } = await prepared();
		assert.deepEqual(setPageExcluded(id, 2, true, deps), { page: 2, excluded: true });
		const waiting = getCardsJob(id, deps);
		assert.equal(waiting.job.total, 2);
		assert.equal(waiting.job.skippedByYou, 1);
		assert.deepEqual(waiting.job.counts, { pending: 2, running: 0, done: 0, error: 0 });
		assert.deepEqual(waiting.pages.map((p) => [p.page, p.excluded ?? false]), [[1, false], [2, true], [3, false]]);

		await startCardsJob(id, {}, deps).settled;
		assert.deepEqual(pagesAsked(asked), [1, 3], "page 2 was never asked");
		const done = getCardsJob(id, deps);
		assert.equal(done.job.state, "done", "what is left out is not unfinished work");
		assert.deepEqual(done.job.counts, { pending: 0, running: 0, done: 2, error: 0 });
		assert.equal(done.job.skippedByYou, 1);
		assert.equal(done.pages[1]!.status, "pending");
		assert.equal(done.pages[1]!.cards.length, 0);
	});

	it("taking a page back in puts it into the counts and the next run", async () => {
		const { deps, id, asked } = await prepared();
		setPageExcluded(id, 2, true, deps);
		await startCardsJob(id, {}, deps).settled;
		assert.deepEqual(setPageExcluded(id, 2, false, deps), { page: 2, excluded: false });
		const back = getCardsJob(id, deps);
		assert.equal(back.job.skippedByYou, undefined);
		assert.equal(back.job.total, 3);
		assert.equal(back.job.counts.pending, 1);
		assert.equal(back.pages[1]!.excluded, undefined);
		asked.length = 0;
		await startCardsJob(id, {}, deps).settled;
		assert.deepEqual(pagesAsked(asked), [2]);
		assert.equal(getCardsJob(id, deps).job.state, "done");
	});

	it("one page on its own: the others keep waiting and the job stays paused", async () => {
		const { deps, id, asked } = await prepared();
		const started = startCardsJob(id, { pages: [2] }, deps);
		assert.equal(started.started, true);
		await started.settled;
		assert.deepEqual(pagesAsked(asked), [2]);
		const detail = getCardsJob(id, deps);
		assert.deepEqual(detail.pages.map((p) => p.status), ["pending", "done", "pending"]);
		assert.equal(detail.job.state, "stopped");
		assert.equal(detail.pages[1]!.topic, "Topic 2");
	});

	it("naming a page that was left out makes it and takes the mark off", async () => {
		const { deps, id, asked } = await prepared();
		setPageExcluded(id, 2, true, deps);
		await startCardsJob(id, { pages: [2] }, deps).settled;
		assert.deepEqual(pagesAsked(asked), [2]);
		const detail = getCardsJob(id, deps);
		assert.equal(detail.pages[1]!.status, "done");
		assert.equal(detail.pages[1]!.excluded, undefined);
		assert.equal(detail.job.skippedByYou, undefined);
	});

	it("a Start with only pages left out has nothing to do", async () => {
		const { deps, id, asked } = await prepared({}, 2);
		setPageExcluded(id, 1, true, deps);
		setPageExcluded(id, 2, true, deps);
		const started = startCardsJob(id, {}, deps);
		assert.equal(started.started, false);
		assert.equal(asked.length, 0);
		assert.deepEqual(getCardsJob(id, deps).job.counts, { pending: 0, running: 0, done: 0, error: 0 });
	});

	it("a page can be left out while a run is going: the run passes it by", async () => {
		let leave: (() => void) | undefined;
		const { deps, id, asked } = await prepared(
			{
				ask: async (req) => {
					// while page 1 is being asked, the learner skips page 3, which is still waiting
					if (pageOf(req) === 1) leave?.();
					return scripted(req);
				},
			},
			3,
			{ concurrency: 1 },
		);
		leave = () => setPageExcluded(id, 3, true, deps);
		await startCardsJob(id, {}, deps).settled;
		assert.deepEqual(pagesAsked(asked), [1, 2]);
		const detail = getCardsJob(id, deps);
		assert.equal(detail.job.state, "done");
		assert.equal(detail.pages[2]!.status, "pending");
		assert.equal(detail.job.skippedByYou, 1);
	});

	it("refuses to leave out a page that is made or being made, and an unknown page; taking a page back in is always fine", async () => {
		const { deps, id, create } = await prepared({}, 2);
		await startCardsJob(id, { pages: [1] }, deps).settled;
		assert.throws(() => setPageExcluded(id, 1, true, deps), (e) => e instanceof CreateInputError && e.status === 409 && /already made/.test(e.message));
		create.update(id, (j) => {
			j.pages["2"]!.status = "running";
		});
		assert.throws(() => setPageExcluded(id, 2, true, deps), (e) => e instanceof CreateInputError && e.status === 409 && /working on this page/.test(e.message));
		assert.throws(() => setPageExcluded(id, 9, true, deps), (e) => e instanceof CreateInputError && e.status === 404);
		assert.throws(() => setPageExcluded("nope", 1, true, deps), (e) => e instanceof CreateInputError && e.status === 404);
		assert.deepEqual(setPageExcluded(id, 1, false, deps), { page: 1, excluded: false });
	});

	it("a failed page can be left out too, and then no longer counts as failed", async () => {
		const { deps, id } = await prepared({ ask: async (req) => (pageOf(req) === 2 ? { text: "not json at all", costUsd: 0, durationMs: 1 } : scripted(req)) }, 2);
		await startCardsJob(id, {}, deps).settled;
		assert.equal(getCardsJob(id, deps).job.counts.error, 1);
		setPageExcluded(id, 2, true, deps);
		const detail = getCardsJob(id, deps);
		assert.equal(detail.job.counts.error, 0);
		assert.equal(detail.job.skippedByYou, 1);
	});

	it("another job kind has no pages to leave out", async () => {
		const { deps } = setup();
		const mcq = await createMcqJob({ lectureId: "lec1", autostart: false }, deps);
		assert.throws(() => setPageExcluded(mcq.id, 1, true, deps), (e) => e instanceof CreateInputError && e.status === 409);
	});

	describe("the page pictures, also before anything is made", () => {
		/** A PDF session that counts what it draws and at which size. */
		const counting = () => {
			const drawn: Array<[number, number]> = [];
			const open: Partial<CardsDeps> = {
				openPdf: async () => ({ ...fakeSession(), renderPage: async (page: number, longSide: number) => (drawn.push([page, longSide]), new Uint8Array([0x89, 0x50, 0x4e, 0x47, page])) }),
			};
			return { drawn, open };
		};

		it("draws a page that was not made yet (kept apart from the run's own picture) and reuses it", async () => {
			const { drawn, open } = counting();
			const { deps, id } = await prepared(open);
			const file = await pageImage(id, 2, "full", deps);
			assert.equal(file, path.join(deps.create.workDir(id), "pages", "preview", "p002.png"));
			assert.deepEqual([...fs.readFileSync(file)], [0x89, 0x50, 0x4e, 0x47, 2]);
			assert.deepEqual(drawn, [[2, PAGE_IMAGE_LONG_SIDE]]);
			assert.equal(await pageImage(id, 2, "full", deps), file);
			assert.equal(drawn.length, 1, "kept in the job's folder");
			assert.throws(() => pageImageFile(id, 2, deps), (e) => e instanceof CreateInputError && e.status === 404, "a preview is not 'processed'");
		});

		it("serves the run's own picture once the page is made", async () => {
			const { drawn, open } = counting();
			const { deps, id } = await prepared(open);
			await pageImage(id, 1, "full", deps); // a preview first
			await startCardsJob(id, { pages: [1] }, deps).settled;
			const made = path.join(deps.create.workDir(id), "pages", "p001.png");
			assert.equal(await pageImage(id, 1, "full", deps), made);
			assert.equal(pageImageFile(id, 1, deps), made);
			assert.ok(drawn.some(([page, side]) => page === 1 && side === PAGE_IMAGE_LONG_SIDE));
		});

		it("draws a small thumbnail of its own, once even when many ask at the same time", async () => {
			const { drawn, open } = counting();
			const { deps, id } = await prepared(open);
			const files = await Promise.all([pageImage(id, 3, "thumb", deps), pageImage(id, 3, "thumb", deps), pageImage(id, 3, "thumb", deps)]);
			assert.deepEqual(new Set(files).size, 1);
			assert.equal(files[0], path.join(deps.create.workDir(id), "pages", "thumbs", "p003.png"));
			assert.deepEqual(drawn, [[3, THUMB_LONG_SIDE]]);
			assert.ok(!fs.existsSync(`${files[0]}.part`), "no half-written file is left");
			assert.ok(THUMB_LONG_SIDE < PAGE_IMAGE_LONG_SIDE);
		});

		it("refuses an unknown page and a PDF that is gone, and does not leave a picture of a failed draw", async () => {
			const { deps, id } = await prepared();
			await assert.rejects(pageImage(id, 9, "thumb", deps), (e) => e instanceof CreateInputError && e.status === 404);
			const gone = { ...deps, library: { ...deps.library, pdfPath: () => null } };
			await assert.rejects(pageImage(id, 1, "full", gone), (e) => e instanceof CreateInputError && e.status === 409);
			const broken: CardsDeps = { ...deps, openPdf: async () => ({ ...fakeSession(), renderPage: async () => { throw new Error("no such page"); } }) };
			await assert.rejects(pageImage(id, 1, "thumb", broken), /no such page/);
			assert.ok(!fs.existsSync(path.join(deps.create.workDir(id), "pages", "thumbs", "p001.png")));
			assert.ok((await pageImage(id, 1, "thumb", deps)).endsWith("p001.png"), "a later try draws it");
		});
	});
});
