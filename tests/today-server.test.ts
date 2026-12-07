/** The Today plan and the course page, server side (2026-11): the plan from real ledgers and session records, the course
 * settings PATCH (name, exam, buffer, new per day, colour), the lesson "done" tick, and the routes. A temp data dir is set
 * BEFORE the first import of config.ts (LH_DATA_DIR is read at module load). */
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { after, before, beforeEach, describe, it } from "node:test";
import type { PlanTree, StudyCard } from "../src/core/contracts.ts";
import type { CoursePageData, TodayPlan } from "../src/core/today.ts";

const NOW = new Date(2026, 10, 10, 10, 0, 0);

let dir: string;
let stores: typeof import("../src/server/stores.ts");
let today: typeof import("../src/server/today.ts");

before(async () => {
	dir = fs.mkdtempSync(path.join(os.tmpdir(), "lb-today-"));
	process.env.LH_DATA_DIR = dir;
	stores = await import("../src/server/stores.ts");
	today = await import("../src/server/today.ts");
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
	for (const sub of ["study", "chats", "graph", "create"]) fs.rmSync(path.join(dir, sub), { recursive: true, force: true });
	const s = stores.stores.studyStore;
	const examOn = (id: string, date: string, bufferDays: number) => [{ id, name: `${id} exam`, date, bufferDays, createdAt: NOW.toISOString() }];
	s.upsertCourse({ id: "anat", name: "Anatomy", exams: examOn("ea", "2026-11-12", 0), bufferDays: 0, createdAt: NOW.toISOString() });
	s.upsertCourse({ id: "bio", name: "Biology", bufferDays: 5, createdAt: NOW.toISOString() });
	s.upsertCourse({ id: "phys", name: "Biophysics", exams: examOn("ep", "2027-01-04", 5), bufferDays: 5, color: "red", createdAt: NOW.toISOString() });
	s.upsertCards([card("b1", "Bones"), card("b2", "Bones"), card("u1", "Upper limb"), card("g1", "Genes", "bio")]);
});

const planOf = () => today.todayPlan(NOW);
const ids = (p: TodayPlan) => p.courses.map((c) => c.id);
const tree: PlanTree = { nodes: [{ id: "a", title: "A" }, { id: "b", title: "B" }], edges: [], version: 1 } as PlanTree;
const ask = (nodeId: string) => ({ role: "assistant", content: [{ type: "toolCall", id: nodeId, name: "quiz", arguments: { nodeId } }] });

/** A teaching session of the course; `asked` = the plan steps the teacher already asked about. */
function lesson(title: string, courseId: string, asked: string[] = []) {
	const chat = stores.stores.chatStore.createChat(title, undefined, { courseId });
	stores.stores.chatStore.saveTree(chat.id, tree);
	if (asked.length > 0) stores.stores.chatStore.saveMessages(chat.id, asked.map(ask) as never);
	return chat.id;
}

describe("todayPlan", () => {
	it("orders the courses by exam and gives each its colour and the cards task", () => {
		const plan = planOf();
		assert.deepEqual(ids(plan), ["anat", "phys", "bio"]);
		const anat = plan.courses[0]!;
		assert.equal(anat.daysLeft, 2);
		assert.equal(anat.total, 3);
		assert.equal(anat.learned, 0);
		assert.equal(anat.tasks[0]?.kind, "cards");
		assert.equal(plan.courses.find((c) => c.id === "phys")!.color, "red"); // stored colour wins
		assert.equal(plan.courses.find((c) => c.id === "bio")!.color, "aqua"); // the palette colour of its place (second in the list)
	});

	it("shows a lesson as open until its plan is through, and drops it once ticked off", () => {
		const id = lesson("Bones", "anat", ["a"]);
		const open = () => planOf().courses.find((c) => c.id === "anat")!.tasks.filter((t) => t.kind === "lesson");
		assert.deepEqual(open(), [{ kind: "lesson", chatId: id, title: "Bones", plan: { reached: 1, total: 2 }, waiting: true }]);
		// The quiz call has no answer yet, so a question waits; answering is the teacher's turn — here the plan is simply walked through.
		stores.stores.chatStore.saveMessages(id, [ask("a"), { role: "toolResult", toolCallId: "a", toolName: "quiz", content: [], isError: false }, ask("b"), { role: "toolResult", toolCallId: "b", toolName: "quiz", content: [], isError: false }] as never);
		assert.deepEqual(open(), [], "through the plan and nothing waits");
		stores.stores.chatStore.saveMessages(id, [ask("a")] as never);
		assert.equal(open().length, 1);
		stores.stores.chatStore.setChatDone(id, true);
		assert.deepEqual(open(), []);
		stores.stores.chatStore.setChatDone(id, false);
		assert.equal(open().length, 1, "taking the tick back brings the lesson back");
	});

	it("leaves the cards of a switched-off subdeck out of total and learned", () => {
		const before = planOf().courses.find((c) => c.id === "anat")!;
		assert.equal(before.total, 3);
		stores.stores.studyStore.upsertCourse({ ...stores.stores.studyStore.readCourses().find((c) => c.id === "anat")!, inactiveTopics: ["Bones"] });
		const after = planOf().courses.find((c) => c.id === "anat")!;
		assert.equal(after.total, 1);
	});
});

describe("coursePage", () => {
	it("carries the settings, today's tasks, the subdecks and the lessons of the course", () => {
		const id = lesson("Bones", "anat", ["a"]);
		lesson("Genes", "bio");
		const page = today.coursePage("anat", NOW);
		assert.deepEqual(page.course, { id: "anat", name: "Anatomy", color: "orange" });
		assert.deepEqual(page.exams, [{ id: "ea", name: "ea exam", date: "2026-11-12", daysLeft: 2, bufferDays: 0, cards: 0, pdfs: 0, lessons: 0 }]);
		assert.equal(page.waiting, 3, "the course's cards belong to no exam: they wait until after it");
		assert.equal(page.waitUntil?.id, "ea");
		assert.equal(page.today.id, "anat");
		assert.deepEqual(page.subdecks.map((s) => s.name).sort(), ["Bones", "Upper limb"]);
		assert.deepEqual(page.lessons.map((l) => [l.id, l.open, l.done]), [[id, true, false]]);
		assert.deepEqual(page.weak, []);
		assert.deepEqual(page.jobs, []);
		assert.equal(typeof page.newQuota, "number");
	});

	it("refuses an unknown course with a 404", () => {
		assert.throws(() => today.coursePage("nope", NOW), (e: Error & { status?: number }) => e.status === 404);
	});
});

const patch = async (id: string, body: unknown) => {
	const route = await import("../app/api/study/courses/[id]/route.ts");
	return route.PATCH(new Request(`http://localhost/api/study/courses/${id}`, { method: "PATCH", body: JSON.stringify(body) }), { params: Promise.resolve({ id }) });
};
const course = (id: string) => stores.stores.studyStore.readCourses().find((c) => c.id === id)!;

describe("PATCH /api/study/courses/[id] — settings", () => {
	it("changes name, new per day and colour, and keeps the id; a date is not a course setting any more", async () => {
		const res = await patch("bio", { name: "  Cell   biology ", deadline: "2026-12-19", bufferDays: 3, newPerDay: 15, color: "green" });
		assert.equal(res.status, 200);
		const body = (await res.json()) as { course: { id: string }; subdecks: unknown[] };
		assert.equal(body.course.id, "bio");
		assert.ok(Array.isArray(body.subdecks));
		assert.deepEqual(
			{ id: course("bio").id, name: course("bio").name, deadline: course("bio").deadline, bufferDays: course("bio").bufferDays, newPerDay: course("bio").newPerDay, color: course("bio").color },
			{ id: "bio", name: "Cell biology", deadline: undefined, bufferDays: 5, newPerDay: 15, color: "green" },
		);
	});

	it("clears the daily quota and the colour with null", async () => {
		await patch("phys", { newPerDay: 9 });
		assert.equal(course("phys").newPerDay, 9);
		const res = await patch("phys", { newPerDay: null, color: null });
		assert.equal(res.status, 200);
		const c = course("phys");
		assert.equal(c.exams?.length, 1, "the exams are not settings of the course");
		assert.equal(c.newPerDay, undefined);
		assert.equal(c.color, undefined);
		assert.equal("color" in c, false);
	});

	it("keeps the study order's two numbers per course, shows them on the page and drops them with null", async () => {
		assert.equal((await patch("phys", { mixNew: 3, mixLearning: 99 })).status, 200);
		assert.deepEqual([course("phys").mixNew, course("phys").mixLearning], [3, 20]);
		const route = await import("../app/api/study/courses/[id]/route.ts");
		const page = async () => (await (await route.GET(new Request("http://localhost/x"), { params: Promise.resolve({ id: "phys" }) })).json()) as { course: Record<string, unknown> };
		assert.deepEqual([(await page()).course.mixNew, (await page()).course.mixLearning], [3, 20]);

		assert.equal((await patch("phys", { mixNew: 0 })).status, 200);
		assert.equal(course("phys").mixNew, 0, "0 is a value, not 'unset'");
		const before = JSON.stringify(course("phys"));
		for (const body of [{ mixLearning: 0 }, { mixNew: -1 }, { mixNew: "2" }]) assert.equal((await patch("phys", body)).status, 400, JSON.stringify(body));
		assert.equal(JSON.stringify(course("phys")), before);

		await patch("phys", { mixNew: null, mixLearning: null });
		assert.equal("mixNew" in course("phys") || "mixLearning" in course("phys"), false);
		assert.equal("mixNew" in (await page()).course, false);
	});

	it("leaves untouched what the body does not mention, subdeck switches and exams included", async () => {
		await patch("anat", { inactiveTopics: ["Bones"] });
		await patch("anat", { newPerDay: 4 });
		assert.deepEqual(course("anat").inactiveTopics, ["Bones"]);
		assert.equal(course("anat").exams?.[0]?.date, "2026-11-12");
		assert.equal(course("anat").newPerDay, 4);
	});

	it("refuses bad input with a 400 and changes nothing", async () => {
		const before = JSON.stringify(stores.stores.studyStore.readCourses());
		for (const body of [
			{ name: "" },
			{ name: "x".repeat(81) },
			{ name: "anatomy" }, // taken by another course, any letter case
			{ newPerDay: 0 },
			{ newPerDay: "many" },
			{ color: "pink" },
		]) {
			const res = await patch("bio", body);
			assert.equal(res.status, 400, JSON.stringify(body));
		}
		assert.equal(JSON.stringify(stores.stores.studyStore.readCourses()), before);
	});

	it("lets a course keep its own name when it is sent again", async () => {
		assert.equal((await patch("bio", { name: "biology" })).status, 200);
		assert.equal(course("bio").name, "biology");
	});

	it("answers 404 for an unknown course", async () => {
		assert.equal((await patch("nope", { name: "X" })).status, 404);
	});
});

describe("routes", () => {
	it("GET /api/today returns the plan", async () => {
		const route = await import("../app/api/today/route.ts");
		const res = await route.GET();
		assert.equal(res.status, 200);
		const plan = (await res.json()) as TodayPlan;
		assert.equal(plan.courses.length, 3);
	});

	it("GET /api/study/courses/[id] returns the course page and 404 for an unknown course", async () => {
		const route = await import("../app/api/study/courses/[id]/route.ts");
		const get = (id: string) => route.GET(new Request(`http://localhost/api/study/courses/${id}`), { params: Promise.resolve({ id }) });
		const res = await get("anat");
		assert.equal(res.status, 200);
		assert.equal(((await res.json()) as CoursePageData).course.id, "anat");
		assert.equal((await get("nope")).status, 404);
	});

	it("PUT /api/chats/[id]/done ticks a lesson off and takes the tick back, without touching updatedAt", async () => {
		const route = await import("../app/api/chats/[id]/done/route.ts");
		const id = lesson("Bones", "anat");
		const updatedAt = stores.stores.chatStore.getChat(id)!.updatedAt;
		const put = (body: unknown, chatId = id) => route.PUT(new Request("http://localhost/x", { method: "PUT", body: JSON.stringify(body) }), { params: Promise.resolve({ id: chatId }) });
		let res = await put({ done: true });
		assert.deepEqual(await res.json(), { done: true });
		assert.ok(stores.stores.chatStore.listChats().find((c) => c.id === id)!.doneAt);
		assert.equal(stores.stores.chatStore.getChat(id)!.updatedAt, updatedAt);
		res = await put({ done: false });
		assert.deepEqual(await res.json(), { done: false });
		assert.equal(stores.stores.chatStore.listChats().find((c) => c.id === id)!.doneAt, undefined);
		assert.equal((await put({ done: "yes" })).status, 400);
		assert.equal((await put({ done: true }, "unknown-id")).status, 404);
	});
});

describe("POST /api/study/archive (the review screen's archive tool)", () => {
	const post = async (body: unknown) => {
		const route = await import("../app/api/study/archive/route.ts");
		return route.POST(new Request("http://localhost/api/study/archive", { method: "POST", body: typeof body === "string" ? body : JSON.stringify(body) }));
	};
	const stored = (id: string) => stores.stores.studyStore.readCards().find((c) => c.id === id)!;

	it("archives a card and shows the next one, takes it back and shows the card again", async () => {
		let res = await post({ courseId: "anat", cardId: "b1", archived: true });
		assert.equal(res.status, 200);
		const next = (await res.json()) as { counts: { new: number }; card: { id: string } | null };
		assert.ok(stored("b1").archivedAt);
		assert.notEqual(next.card?.id, "b1");
		assert.equal(next.counts.new, 2, "b2 and u1 are left of the three cards of the course");
		res = await post({ courseId: "anat", cardId: "b1", archived: false });
		assert.equal(((await res.json()) as { card: { id: string } }).card.id, "b1");
		assert.equal(stored("b1").archivedAt, undefined);
	});

	it("wants a course, a card and true or false; an unknown card is a 404", async () => {
		assert.equal((await post({ courseId: "anat", cardId: "b1", archived: "yes" })).status, 400);
		assert.equal((await post({ cardId: "b1", archived: true })).status, 400);
		assert.equal((await post("not json")).status, 400);
		assert.equal((await post({ courseId: "anat", cardId: "nope", archived: true })).status, 404);
		assert.equal((await post({ courseId: "bio", cardId: "b1", archived: true })).status, 404, "a card of another course");
		assert.equal(stored("b1").archivedAt, undefined);
	});
});

describe("the archive for lessons", () => {
	const archive = async (id: string, body: unknown) => {
		const route = await import("../app/api/chats/[id]/archive/route.ts");
		return route.PUT(new Request("http://localhost/x", { method: "PUT", body: JSON.stringify(body) }), { params: Promise.resolve({ id }) });
	};
	const listed = async (query = "") => {
		const route = await import("../app/api/chats/route.ts");
		const res = await route.GET(new Request(`http://localhost/api/chats${query}`));
		return ((await res.json()) as { chats: Array<{ id: string; archivedAt?: string }> }).chats.map((c) => c.id);
	};

	it("PUT /api/chats/[id]/archive puts a lesson away and takes it back, without touching updatedAt", async () => {
		const id = lesson("Bones", "anat");
		const updatedAt = stores.stores.chatStore.getChat(id)!.updatedAt;
		let res = await archive(id, { archived: true });
		assert.deepEqual(await res.json(), { archived: true });
		const stamp = stores.stores.chatStore.getChat(id)!.archivedAt;
		assert.ok(stamp);
		assert.equal(stores.stores.chatStore.getChat(id)!.updatedAt, updatedAt);
		await archive(id, { archived: true });
		assert.equal(stores.stores.chatStore.getChat(id)!.archivedAt, stamp, "archiving twice keeps the first stamp");
		res = await archive(id, { archived: false });
		assert.deepEqual(await res.json(), { archived: false });
		assert.equal(stores.stores.chatStore.getChat(id)!.archivedAt, undefined);
		assert.equal((await archive(id, { archived: "yes" })).status, 400);
		assert.equal((await archive("unknown-id", { archived: true })).status, 404);
	});

	it("the session list leaves archived lessons out; ?archived=only lists just those", async () => {
		const kept = lesson("Bones", "anat");
		const away = lesson("Genes", "bio");
		const free = stores.stores.chatStore.createChat("Free chat").id;
		await archive(away, { archived: true });
		assert.deepEqual((await listed()).sort(), [kept, free].sort());
		assert.deepEqual(await listed("?archived=only"), [away]);
		await archive(away, { archived: false });
		assert.deepEqual((await listed()).sort(), [kept, away, free].sort());
		assert.deepEqual(await listed("?archived=only"), []);
	});

	it("an archived lesson is out of the Today plan and the course page, and comes back with its place", () => {
		const id = lesson("Bones", "anat", ["a"]);
		const open = () => planOf().courses.find((c) => c.id === "anat")!.tasks.filter((t) => t.kind === "lesson").length;
		assert.equal(open(), 1);
		assert.equal(today.coursePage("anat", NOW).lessons.length, 1);
		stores.stores.chatStore.setChatArchived(id, true);
		assert.equal(open(), 0);
		assert.deepEqual(today.coursePage("anat", NOW).lessons, []);
		stores.stores.chatStore.setChatArchived(id, false);
		assert.equal(open(), 1);
		assert.equal(today.coursePage("anat", NOW).lessons.length, 1);
	});

	it("the lesson itself is kept whole: its record, plan and messages stay while it is archived", () => {
		const id = lesson("Bones", "anat", ["a"]);
		stores.stores.chatStore.setChatArchived(id, true);
		const record = stores.stores.chatStore.getChat(id)!;
		assert.equal(record.title, "Bones");
		assert.equal(record.courseId, "anat");
		assert.ok(record.archivedAt);
		assert.equal(stores.stores.chatStore.getChat(id)!.messages.length, 1);
		assert.throws(() => stores.stores.chatStore.setChatArchived("unknown-id", true), /not found/i);
	});
});

describe("session list", () => {
	it("carries the plan progress of a lesson that has a plan, and none for one that has not", () => {
		const withPlan = lesson("Bones", "anat", ["a"]);
		const noPlan = stores.stores.chatStore.createChat("Free chat").id;
		const list = stores.stores.chatStore.listChats();
		assert.deepEqual(list.find((c) => c.id === withPlan)!.plan, { reached: 1, total: 2 });
		assert.equal(list.find((c) => c.id === noPlan)!.plan, undefined);
	});
});
