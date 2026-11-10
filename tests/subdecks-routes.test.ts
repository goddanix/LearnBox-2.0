/** Subdecks on the Mac, server side (2026-11): the PATCH route that switches subdecks on and off and creates one, the course
 * list that carries them, and a lesson started for a subdeck (an existing one or a new one). A temp data dir is set BEFORE the
 * first import of config.ts (LH_DATA_DIR is read at module load). */
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { after, before, beforeEach, describe, it } from "node:test";
import type { StudyCard, StudyContextData, StudySubdeck } from "../src/core/contracts.ts";
import type { LhMarkerMessage } from "../src/core/native-messages.ts";

const NOW = new Date(2026, 10, 9, 10, 0, 0);

let dir: string;
let stores: typeof import("../src/server/stores.ts");

before(async () => {
	dir = fs.mkdtempSync(path.join(os.tmpdir(), "lb-subdecks-"));
	process.env.LH_DATA_DIR = dir;
	stores = await import("../src/server/stores.ts");
});

after(() => {
	delete process.env.LH_DATA_DIR;
	fs.rmSync(dir, { recursive: true, force: true });
});

const card = (id: string, topic: string | undefined, courseId = "anat"): StudyCard => ({
	id,
	courseId,
	...(topic === undefined ? {} : { topic }),
	kind: "basic",
	fields: { Front: `Front ${id}`, Back: `Back ${id}` },
	tags: [],
	core: false,
	origin: { kind: "manual" },
	createdAt: NOW.toISOString(),
});

beforeEach(() => {
	for (const sub of ["study", "chats", "graph"]) fs.rmSync(path.join(dir, sub), { recursive: true, force: true });
	const s = stores.stores.studyStore;
	s.upsertCourse({ id: "anat", name: "Anatomy", deadline: "2026-11-12", bufferDays: 3, createdAt: NOW.toISOString() });
	s.upsertCourse({ id: "bio", name: "Biology", bufferDays: 5, createdAt: NOW.toISOString() });
	s.upsertCards([card("b1", "Bones"), card("b2", "Bones"), card("u1", "1 Upper limb"), card("loose", undefined), card("g1", "Genes", "bio")]);
});

const patch = async (id: string, body: unknown) => {
	const route = await import("../app/api/study/courses/[id]/route.ts");
	return route.PATCH(new Request(`http://localhost/api/study/courses/${id}`, { method: "PATCH", body: JSON.stringify(body) }), { params: Promise.resolve({ id }) });
};
const course = (id: string) => stores.stores.studyStore.readCourses().find((c) => c.id === id)!;

describe("PATCH /api/study/courses/[id]", () => {
	it("switches subdecks off, keeps them off, and switches them on again", async () => {
		let res = await patch("anat", { inactiveTopics: ["1 Upper limb"] });
		assert.equal(res.status, 200);
		let { subdecks } = (await res.json()) as { subdecks: StudySubdeck[] };
		assert.deepEqual(subdecks.map((s) => [s.name, s.total, s.active]), [["Bones", 2, true], ["1 Upper limb", 1, false]]);
		assert.deepEqual(course("anat").inactiveTopics, ["1 Upper limb"]);

		res = await patch("anat", { inactiveTopics: [] });
		({ subdecks } = (await res.json()) as { subdecks: StudySubdeck[] });
		assert.ok(subdecks.every((s) => s.active));
		assert.equal("inactiveTopics" in course("anat"), false, "an empty list is not stored");
	});

	it("changes nothing else about the course", async () => {
		await patch("anat", { inactiveTopics: ["Bones"] });
		const c = course("anat");
		assert.equal(c.name, "Anatomy");
		assert.equal(c.deadline, "2026-11-12");
		assert.equal(c.bufferDays, 3);
		assert.equal(c.createdAt, NOW.toISOString());
	});

	it("refuses a name that is no subdeck of the course, a list that is none, and a bad name to add", async () => {
		assert.equal((await patch("anat", { inactiveTopics: ["Genes"] })).status, 400, "a subdeck of another course");
		assert.equal((await patch("anat", { inactiveTopics: "Bones" })).status, 400);
		assert.equal((await patch("anat", { inactiveTopics: [42] })).status, 400);
		assert.equal((await patch("anat", { addSubdeck: "   " })).status, 400);
		assert.equal((await patch("anat", { addSubdeck: "x".repeat(81) })).status, 400);
		assert.equal("inactiveTopics" in course("anat"), false, "a refused request stores nothing");
	});

	it("404s an unknown course and needs a JSON body", async () => {
		assert.equal((await patch("nope", { inactiveTopics: [] })).status, 404);
		const route = await import("../app/api/study/courses/[id]/route.ts");
		const res = await route.PATCH(new Request("http://localhost/x", { method: "PATCH", body: "not json" }), { params: Promise.resolve({ id: "anat" }) });
		assert.equal(res.status, 400);
	});

	it("creates a subdeck ahead of its first card, once, whatever the letter case", async () => {
		let res = await patch("anat", { addSubdeck: "  Hip   and thigh " });
		let { subdecks } = (await res.json()) as { subdecks: StudySubdeck[] };
		assert.deepEqual(subdecks.map((s) => [s.name, s.total]), [["Bones", 2], ["1 Upper limb", 1], ["Hip and thigh", 0]]);
		assert.deepEqual(course("anat").subdecks, ["Hip and thigh"]);

		res = await patch("anat", { addSubdeck: "HIP AND THIGH" });
		({ subdecks } = (await res.json()) as { subdecks: StudySubdeck[] });
		assert.equal(subdecks.filter((s) => s.name.toLowerCase() === "hip and thigh").length, 1);
		assert.deepEqual(course("anat").subdecks, ["Hip and thigh"], "no twin");

		res = await patch("anat", { addSubdeck: "bones" });
		assert.deepEqual(course("anat").subdecks, ["Hip and thigh"], "a subdeck that exists through its cards is not declared again");
	});

	it("can switch a subdeck off that exists only as a created one, and keeps it created", async () => {
		await patch("anat", { addSubdeck: "Hip and thigh" });
		await patch("anat", { inactiveTopics: ["Hip and thigh"] });
		assert.deepEqual(course("anat").inactiveTopics, ["Hip and thigh"]);
		assert.deepEqual(course("anat").subdecks, ["Hip and thigh"]);
	});

	it("leaves the other course alone", async () => {
		await patch("anat", { inactiveTopics: ["Bones"], addSubdeck: "New" });
		assert.equal("inactiveTopics" in course("bio"), false);
		assert.equal("subdecks" in course("bio"), false);
	});
});

describe("renaming and deleting a subdeck", () => {
	const names = async (res: Response) => ((await res.json()) as { subdecks: StudySubdeck[] }).subdecks.map((s) => [s.name, s.total, s.active]);

	it("renames a subdeck: its cards (suspended ones too) and its switch move with it", async () => {
		const s = stores.stores.studyStore;
		s.upsertCard({ ...card("b3", "Bones"), suspended: true });
		await patch("anat", { inactiveTopics: ["Bones"] });
		const res = await patch("anat", { renameSubdeck: { from: "Bones", to: "  Skeleton  " } });
		assert.equal(res.status, 200);
		assert.deepEqual(await names(res), [["Skeleton", 2, false], ["1 Upper limb", 1, true]]);
		assert.deepEqual(course("anat").inactiveTopics, ["Skeleton"]);
		assert.deepEqual(s.readCards().filter((c) => c.courseId === "anat" && c.topic === "Skeleton").map((c) => c.id).sort(), ["b1", "b2", "b3"]);
		assert.equal(s.readCards().some((c) => c.topic === "Bones"), false);
		assert.equal(s.readCards().find((c) => c.id === "g1")?.topic, "Genes", "the other course is left alone");
	});

	it("renames a subdeck made ahead of its first card, and one that has only a legacy topic", async () => {
		await patch("anat", { addSubdeck: "Later" });
		await patch("anat", { renameSubdeck: { from: "Later", to: "Soon" } });
		assert.deepEqual(course("anat").subdecks, ["Soon"]);
		stores.stores.studyStore.upsertCourse({ ...course("anat"), topics: ["Legacy"] });
		const res = await patch("anat", { renameSubdeck: { from: "Legacy", to: "Modern" } });
		assert.ok((await names(res)).some(([n]) => n === "Modern"));
		assert.equal("topics" in course("anat"), false, "the legacy list is folded into the subdecks on write");
		assert.deepEqual(course("anat").subdecks, ["Soon", "Modern"]);
	});

	it("refuses a name another subdeck has (any letter case) and changes nothing; a change of case alone is fine", async () => {
		const before = JSON.stringify(stores.stores.studyStore.readCards());
		const res = await patch("anat", { renameSubdeck: { from: "Bones", to: "1 upper LIMB" } });
		assert.equal(res.status, 400);
		assert.match(((await res.json()) as { error: string }).error, /A subdeck called "1 Upper limb" already exists/);
		assert.equal(JSON.stringify(stores.stores.studyStore.readCards()), before);
		assert.equal((await patch("anat", { renameSubdeck: { from: "Bones", to: "BONES" } })).status, 200);
		assert.equal(stores.stores.studyStore.readCards().find((c) => c.id === "b1")?.topic, "BONES");
	});

	it("refuses an unknown subdeck, a bad new name and a bad shape", async () => {
		assert.equal((await patch("anat", { renameSubdeck: { from: "Nope", to: "X" } })).status, 400);
		assert.equal((await patch("anat", { renameSubdeck: { from: "Genes", to: "X" } })).status, 400, "a subdeck of another course");
		assert.equal((await patch("anat", { renameSubdeck: { from: "Bones", to: "   " } })).status, 400);
		assert.equal((await patch("anat", { renameSubdeck: { from: "Bones", to: "x".repeat(81) } })).status, 400);
		assert.equal((await patch("anat", { renameSubdeck: "Bones" })).status, 400);
		assert.equal((await patch("nope", { renameSubdeck: { from: "Bones", to: "X" } })).status, 404);
	});

	it("deletes an empty subdeck (and its switch), but not one that has cards", async () => {
		await patch("anat", { addSubdeck: "Empty" });
		await patch("anat", { inactiveTopics: ["Empty"] });
		let res = await patch("anat", { deleteSubdeck: "Bones" });
		assert.equal(res.status, 400);
		assert.match(((await res.json()) as { error: string }).error, /2 cards; only an empty subdeck can be deleted/);
		assert.equal(stores.stores.studyStore.readCards().filter((c) => c.topic === "Bones").length, 2);
		res = await patch("anat", { deleteSubdeck: "Empty" });
		assert.equal(res.status, 200);
		assert.deepEqual((await names(res)).map(([n]) => n), ["Bones", "1 Upper limb"]);
		assert.equal("inactiveTopics" in course("anat"), false);
		assert.equal("subdecks" in course("anat"), false);
		assert.equal((await patch("anat", { deleteSubdeck: "Empty" })).status, 400, "gone already");
		assert.equal((await patch("anat", { deleteSubdeck: 7 })).status, 400);
	});
});

describe("the course list", () => {
	it("carries each course's subdecks, and counts only the subdecks that are on", async () => {
		await patch("anat", { inactiveTopics: ["1 Upper limb"] });
		const route = await import("../app/api/study/courses/route.ts");
		const { courses } = (await (await route.GET()).json()) as { courses: Array<{ id: string; total: number; subdecks: StudySubdeck[] }> };
		const anat = courses.find((c) => c.id === "anat")!;
		assert.deepEqual(anat.subdecks.map((s) => [s.name, s.active]), [["Bones", true], ["1 Upper limb", false]]);
		assert.equal(anat.total, 3, "Bones (2) and the card without a subdeck; Upper limb is off");
		assert.equal(courses.find((c) => c.id === "bio")!.total, 1);
	});
});

describe("a lesson started for a subdeck", () => {
	const start = async (body: unknown) => {
		const route = await import("../app/api/chats/route.ts");
		return route.POST(new Request("http://localhost/api/chats", { method: "POST", body: JSON.stringify(body) }));
	};
	const chat = (id: string) => stores.stores.chatStore.getChat(id)!;

	it("for a new subdeck creates it, stores it on the lesson, and tells the teacher", async () => {
		const res = await start({ title: "Hip", study: { courseId: "anat", subdeck: " Hip and thigh " } });
		assert.equal(res.status, 200);
		const { id } = (await res.json()) as { id: string };
		assert.equal(chat(id).courseId, "anat");
		assert.equal(chat(id).subdeck, "Hip and thigh");
		assert.deepEqual(course("anat").subdecks, ["Hip and thigh"], "the subdeck now exists in the course");
		const marker = chat(id).messages[0] as LhMarkerMessage;
		assert.match(marker.content, /^Subdecks in this lesson: Hip and thigh\.$/m);
		assert.deepEqual((marker.details as StudyContextData).subdecks, ["Hip and thigh"]);
	});

	it("for an existing subdeck reuses it in its stored spelling and creates nothing", async () => {
		const { id } = (await (await start({ title: "Arm", study: { courseId: "anat", subdeck: "1 upper LIMB" } })).json()) as { id: string };
		assert.equal(chat(id).subdeck, "1 Upper limb");
		assert.equal("subdecks" in course("anat"), false);
	});

	it("limits the lesson's state to that subdeck", async () => {
		const { id } = (await (await start({ title: "Arm", study: { courseId: "anat", subdeck: "Bones" } })).json()) as { id: string };
		const data = (chat(id).messages[0] as LhMarkerMessage).details as StudyContextData;
		assert.equal(data.newToday, 2, "only the two Bones cards, not the Upper limb card or the loose one");
	});

	it("refuses a bad name or an unknown course before any session or subdeck exists", async () => {
		assert.equal((await start({ title: "x", study: { courseId: "anat", subdeck: "   x".padEnd(90, "y") } })).status, 400);
		assert.equal((await start({ title: "x", study: { courseId: "nope", subdeck: "New" } })).status, 404);
		assert.equal((await start({ title: "x", study: { courseId: "anat", cardIds: ["missing"], subdeck: "New" } })).status, 404);
		assert.equal(stores.stores.chatStore.listChats().length, 0, "no orphan session");
		assert.equal("subdecks" in course("anat"), false, "no orphan subdeck");
	});

	it("without a subdeck behaves as before, and a practice session takes none", async () => {
		const { id } = (await (await start({ title: "Arm", study: { courseId: "anat" } })).json()) as { id: string };
		assert.equal(chat(id).subdeck, undefined);
		const practice = (await (await start({ title: "drill", kind: "practice", study: { courseId: "anat", subdeck: "New" } })).json()) as { id: string };
		assert.equal(chat(practice.id).courseId, undefined);
		assert.equal(chat(practice.id).subdeck, undefined);
		assert.equal("subdecks" in course("anat"), false);
	});
});
