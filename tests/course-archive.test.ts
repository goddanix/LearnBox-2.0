/** Archiving a whole course (Learnbox 2.0, 2026-12): the preview, archive and restore with their 400/404/409 answers, the colours of the
 * other courses staying put, and every list that must leave an archived course out (study courses, Today, the course page, the Cards
 * screen, the pickers, lessons, PDFs, the phone's deck and catalog, the widget) while the internal lookups keep working. Real stores on a
 * temp data dir set BEFORE the first import of config.ts. */
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { after, before, beforeEach, describe, it } from "node:test";
import type { LectureSource, StudyCard, StudyCourse } from "../src/core/contracts.ts";
import { createMemoryStudyStore } from "../src/core/memory-study-store.ts";
import { buildPhoneCatalog, buildPhoneDeck, readPhoneDeck } from "../src/core/phone-deck.ts";
import { acceptPhoneChanges } from "../src/core/phone-sync.ts";
import { studyCourses as coreStudyCourses } from "../src/core/study-engine.ts";
import { widgetSnapshot } from "../src/core/widget-snapshot.ts";

const NOW = new Date(2026, 11, 7, 10, 0, 0);

let dir: string;
let stores: typeof import("../src/server/stores.ts");
let ca: typeof import("../src/server/course-archive.ts");
let study: typeof import("../src/server/study.ts");
let today: typeof import("../src/server/today.ts");
let cards: typeof import("../src/server/cards.ts");
let createCourses: typeof import("../src/server/create-courses.ts");

before(async () => {
	dir = fs.mkdtempSync(path.join(os.tmpdir(), "lb-course-archive-"));
	process.env.LH_DATA_DIR = dir;
	stores = await import("../src/server/stores.ts");
	ca = await import("../src/server/course-archive.ts");
	study = await import("../src/server/study.ts");
	today = await import("../src/server/today.ts");
	cards = await import("../src/server/cards.ts");
	createCourses = await import("../src/server/create-courses.ts");
});

after(() => {
	delete process.env.LH_DATA_DIR;
	fs.rmSync(dir, { recursive: true, force: true });
});

const card = (id: string, courseId: string, over: Partial<StudyCard> = {}): StudyCard => ({
	id,
	courseId,
	kind: "basic",
	fields: { Front: `Q ${id}`, Back: `A ${id}` },
	tags: [],
	core: false,
	origin: { kind: "manual" },
	createdAt: "2026-10-01T00:00:00.000Z",
	...over,
});
const addPdf = (tag: string) => stores.stores.libraryStore.add({ fileName: `${tag}.pdf`, data: new TextEncoder().encode(`%PDF-1.4\n%${tag}\n`) }).source;
const courseOf = (id: string): StudyCourse => stores.stores.studyStore.readCourses().find((c) => c.id === id)!;
const mk = (id: string, name: string, over: Partial<StudyCourse> = {}): StudyCourse => ({ id, name, bufferDays: 5, createdAt: "2026-10-01T00:00:00.000Z", ...over });

beforeEach(() => {
	const s = stores.stores;
	for (const c of s.studyStore.readCourses()) s.studyStore.removeCourse(c.id);
	for (const c of s.studyStore.readCards()) s.studyStore.removeCard(c.id);
	for (const l of s.libraryStore.list()) s.libraryStore.remove(l.id);
	for (const c of s.chatStore.listChats()) s.chatStore.deleteChat(c.id);
	// three courses without a stored colour: the palette order decides
	s.studyStore.upsertCourse(mk("a", "Alpha"));
	s.studyStore.upsertCourse(mk("b", "Beta"));
	s.studyStore.upsertCourse(mk("c", "Gamma"));
	s.studyStore.upsertCards([card("a1", "a"), card("a2", "a"), card("a3", "a", { archivedAt: "2026-11-01T00:00:00.000Z" }), card("b1", "b", { topic: "Bones" }), card("c1", "c")]);
});

const colours = () => Object.fromEntries(study.studyCourses(NOW).map((c) => [c.id, c.color]));

describe("preview, archive and restore", () => {
	it("counts what the course holds that is not archived yet, and changes nothing", () => {
		stores.stores.chatStore.createChat("Lesson 1", undefined, { courseId: "a" });
		const gone = stores.stores.chatStore.createChat("Lesson 2", undefined, { courseId: "a" });
		stores.stores.chatStore.setChatArchived(gone.id, true);
		stores.stores.chatStore.createChat("Practice", "practice", { courseId: "a" });
		stores.stores.chatStore.createChat("Other", undefined, { courseId: "b" });
		const p1 = addPdf("one");
		const p2 = addPdf("two");
		stores.stores.libraryStore.update(p1.id, { courseId: "a" });
		stores.stores.libraryStore.update(p2.id, { courseId: "a", archivedAt: "2026-11-01T00:00:00.000Z" });
		assert.deepEqual(ca.courseArchivePreview("a"), { cards: 2, lessons: 1, pdfs: 1, running: false });
		assert.equal(courseOf("a").archivedAt, undefined);
	});

	it("says running while a card run or a practice quiz of the course is going", () => {
		const base = ca.defaultCourseArchiveDeps();
		const job = (courseId: string, running: boolean) => ({ courseId, running }) as never;
		assert.equal(ca.courseArchivePreview("a", { ...base, jobs: () => [job("a", true)] }).running, true);
		assert.equal(ca.courseArchivePreview("a", { ...base, jobs: () => [job("b", true), job("a", false)] }).running, false, "another course's run and a finished run do not count");
		assert.equal(ca.courseArchivePreview("a", { ...base, quizzes: () => [{ state: "writing" } as never] }).running, true);
		assert.equal(ca.courseArchivePreview("a", { ...base, quizzes: () => [{ state: "ready" } as never] }).running, false);
	});

	it("stamps archivedAt, refuses twice (400), an unknown course (404) and a running one (409), and restores", () => {
		const res = ca.archiveCourse("a", NOW);
		assert.deepEqual(res, { cards: 2, lessons: 0, pdfs: 0, running: false });
		assert.equal(courseOf("a").archivedAt, NOW.toISOString());
		assert.throws(() => ca.archiveCourse("a", NOW), (e: unknown) => e instanceof study.StudyInputError && e.status === 400 && e.message === "Alpha is in the archive already");
		assert.throws(() => ca.archiveCourse("nope", NOW), (e: unknown) => e instanceof study.StudyInputError && e.status === 404 && e.message === "Unknown course");
		assert.throws(
			() => ca.archiveCourse("b", NOW, { ...ca.defaultCourseArchiveDeps(), jobs: () => [{ courseId: "b", running: true } as never] }),
			(e: unknown) => e instanceof study.StudyInputError && e.status === 409 && e.message === "A card run or a practice quiz of Beta is still running. Archive the course when it is done.",
		);
		assert.equal(courseOf("b").archivedAt, undefined, "a refused request changes nothing");
		assert.throws(() => ca.restoreCourse("b"), (e: unknown) => e instanceof study.StudyInputError && e.status === 400 && e.message === "Beta is not in the archive");
		assert.throws(() => ca.restoreCourse("nope"), (e: unknown) => e instanceof study.StudyInputError && e.status === 404);
		ca.restoreCourse("a");
		assert.equal("archivedAt" in courseOf("a"), false, "the field is gone, not undefined");
		// nothing of the course was touched: the card archived by hand is still archived
		assert.equal(stores.stores.studyStore.readCards().find((c) => c.id === "a3")!.archivedAt, "2026-11-01T00:00:00.000Z");
	});

	it("keeps the field through every update of the course record", () => {
		ca.archiveCourse("a", NOW);
		study.updateCourseSettings("a", { name: "Alpha 2", newPerDay: 7 });
		study.ensureSubdeck("a", "Heart");
		assert.equal(courseOf("a").archivedAt, NOW.toISOString());
	});

	it("lists the archived courses newest first with their counts and colours", () => {
		ca.archiveCourse("a", new Date(2026, 11, 1));
		ca.archiveCourse("c", new Date(2026, 11, 5));
		const { courses } = ca.archivedCourses();
		assert.deepEqual(courses.map((c) => [c.id, c.name, c.color, c.cards]), [["c", "Gamma", "violet", 1], ["a", "Alpha", "orange", 2]]);
	});
});

describe("colours stay put", () => {
	it("archiving the first of three colourless courses does not recolour the others (list, course page, Cards facets)", () => {
		assert.deepEqual(colours(), { a: "orange", b: "aqua", c: "violet" });
		ca.archiveCourse("a", NOW);
		assert.deepEqual(colours(), { b: "aqua", c: "violet" });
		assert.equal(today.coursePage("b", NOW).course.color, "aqua");
		assert.equal(today.coursePage("c", NOW).course.color, "violet");
		const facets = cards.cardCounters(NOW);
		assert.deepEqual(facets.courses.map((c) => [c.id, c.color]), [["b", "aqua"], ["c", "violet"]]);
		assert.equal(today.coursePage("a", NOW).course.color, "orange", "the archived one keeps its own, too");
	});
});

describe("what an archived course leaves", () => {
	beforeEach(() => void ca.archiveCourse("a", NOW));

	it("studyCourses leaves it out by default and brings it back with includeArchived, marked", () => {
		assert.deepEqual(study.studyCourses(NOW).map((c) => c.id), ["b", "c"]);
		const all = study.studyCourses(NOW, undefined, { includeArchived: true });
		assert.deepEqual(all.map((c) => c.id), ["a", "b", "c"]);
		assert.equal(all[0]!.archivedAt, NOW.toISOString());
		assert.equal("archivedAt" in all[1]!, false);
		const deps = { store: createMemoryStudyStore({ courses: [courseOf("a")], cards: [] }), resolve: () => null };
		assert.equal(coreStudyCourses(NOW, deps).length, 0);
		assert.equal(coreStudyCourses(NOW, deps, { includeArchived: true }).length, 1);
	});

	it("the Today plan has no card for it, and its lessons and PDFs are out of the plan", () => {
		assert.deepEqual(today.todayPlan(NOW).courses.map((c) => c.id), ["b", "c"]);
	});

	it("the course page still works for it and carries archivedAt", () => {
		const page = today.coursePage("a", NOW);
		assert.equal(page.course.archivedAt, NOW.toISOString());
		assert.equal(today.coursePage("b", NOW).course.archivedAt, undefined);
	});

	it("the Create pickers leave it out unless asked", () => {
		assert.deepEqual(createCourses.listCourseViews().map((c) => c.id), ["b", "c"]);
		assert.deepEqual(createCourses.listCourseViews(undefined, { includeArchived: true }).map((c) => c.id), ["a", "b", "c"]);
	});

	it("the Cards list and counters leave its cards out, but a card can still be read by id", () => {
		assert.deepEqual(cards.searchCards({ q: "" }, NOW).rows.map((r) => r.id).sort(), ["b1", "c1"]);
		assert.deepEqual(cards.cardCounters(NOW).courses.map((c) => c.id), ["b", "c"]);
		assert.equal(cards.cardCounters(NOW).total, 2);
		assert.equal(cards.readCard("a1", NOW).courseId, "a");
	});

	it("restoring puts everything back", () => {
		ca.restoreCourse("a");
		assert.deepEqual(study.studyCourses(NOW).map((c) => c.id), ["a", "b", "c"]);
		assert.equal(cards.searchCards({ q: "" }, NOW).rows.length, 4);
	});

	it("the card ids still answer: the phone's answers for its cards are accepted on the Mac", () => {
		const out = acceptPhoneChanges(stores.stores.studyStore, { reviews: [{ cardId: "a1", at: "2026-12-07T08:00:00.000Z", grade: 3 }] });
		assert.equal(out?.added, 1);
		assert.equal(stores.stores.studyStore.readReviews().some((r) => r.cardId === "a1"), true);
	});
});

describe("the phone and the widget", () => {
	const store = () =>
		createMemoryStudyStore({
			courses: [mk("a", "Alpha", { archivedAt: NOW.toISOString() }), mk("b", "Beta")],
			cards: [card("a1", "a"), card("b1", "b")],
			reviews: [{ cardId: "a1", at: "2026-12-06T08:00:00.000Z", grade: 3 }],
		});

	it("the catalog and the deck leave the course and its cards out", () => {
		assert.deepEqual(buildPhoneCatalog(store(), () => null).map((c) => c.id), ["b"]);
		const deck = buildPhoneDeck(store(), () => null, 0, NOW);
		assert.deepEqual(deck.courses.map((c) => c.id), ["b"]);
		assert.deepEqual(deck.cards.map((c) => c.id), ["b1"]);
		assert.deepEqual(deck.catalog!.map((c) => c.id), ["b"]);
		assert.equal(deck.archived, undefined, "nothing was asked for");
	});

	it("names the asked-for courses that are archived, so the phone can keep them", () => {
		const deck = buildPhoneDeck(store(), () => null, 0, NOW, ["a", "b"]);
		assert.deepEqual(deck.archived, ["a"]);
		assert.deepEqual(deck.cards.map((c) => c.id), ["b1"]);
		assert.deepEqual(readPhoneDeck(JSON.parse(JSON.stringify(deck)))?.archived, ["a"]);
		assert.equal(readPhoneDeck({ ...deck, archived: [1] }), null);
	});

	it("the widget has no tile for it", () => {
		const snap = widgetSnapshot(store(), NOW);
		assert.deepEqual(snap.courses.map((c) => c.id), ["b"]);
	});
});

describe("the lists of lessons and PDFs", () => {
	it("GET /api/chats and GET /api/library leave out what belongs to an archived course, and ?archived=only is unchanged", async () => {
		const lesson = stores.stores.chatStore.createChat("Heart", undefined, { courseId: "a" });
		const other = stores.stores.chatStore.createChat("Kidney", undefined, { courseId: "b" });
		const pdfA = addPdf("alpha");
		const pdfB = addPdf("beta");
		stores.stores.libraryStore.update(pdfA.id, { courseId: "a" });
		stores.stores.libraryStore.update(pdfB.id, { courseId: "b" });
		ca.archiveCourse("a", NOW);
		const chatsRoute = await import("../app/api/chats/route.ts");
		const list = async (q = "") => ((await (await chatsRoute.GET(new Request(`http://localhost/api/chats${q}`))).json()) as { chats: Array<{ id: string }> }).chats.map((c) => c.id);
		assert.deepEqual(await list(), [other.id]);
		assert.deepEqual(await list("?archived=only"), [], "the lesson itself is not stamped");
		const libRoute = await import("../app/api/library/route.ts");
		const sources = ((await (await libRoute.GET()).json()) as { sources: LectureSource[] }).sources;
		assert.deepEqual(sources.map((s) => s.id), [pdfB.id]);
		ca.restoreCourse("a");
		assert.deepEqual((await list()).sort(), [lesson.id, other.id].sort());
	});
});
