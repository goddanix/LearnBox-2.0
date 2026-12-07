/**
 * The Mac's subdeck screens (Learnbox 2.0, 2026-11): the check boxes on the Study start page and the course page,
 * and the subdeck field of the lesson draft. A live linkedom page with the server's answers faked.
 */
import { dom } from "./helpers/linkedom-page.ts"; // FIRST: React reads the page at import time (see the helper)
import React, { act } from "react";
(globalThis as Record<string, unknown>).React = React;

import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import { createRoot, type Root } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { AppRouterContext } from "next/dist/shared/lib/app-router-context.shared-runtime";
import { DraftSubdeckControl, NEW_SUBDECK } from "../components/draft-subdeck-control.tsx";
import { startDraftSession, studyWithSubdeck } from "../components/new-session.tsx";
import { LectureCourse } from "../components/create/lecture-course.tsx";
import { StudyView } from "../components/study/study-view.tsx";
import { SubdeckList } from "../components/study/subdeck-list.tsx";
import { inactiveAfter, suggestSubdeckName } from "../src/core/subdecks.ts";
import type { CreateCourse, LectureSource, StudyCourseSummary, StudySubdeck } from "../src/core/index.ts";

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
const click = async (testid: string, index = 0) => { await act(async () => { $$(testid)[index]!.click(); }); await settle(); };

async function mount(node: React.ReactNode) {
	const router = { push: () => {}, replace: () => {}, back: () => {}, forward: () => {}, refresh: () => {}, prefetch: () => {} };
	host = document.createElement("div");
	document.body.append(host);
	root = createRoot(host);
	await act(async () => root!.render(<AppRouterContext.Provider value={router as never}>{node}</AppRouterContext.Provider>));
	await settle();
}

const sd = (name: string, total = 4, unseen = 1, active = true): StudySubdeck => ({ name, total, unseen, active });
const LIST = [sd("Bones", 10, 2), sd("1 Upper limb", 20, 20, false), sd("Hip", 0, 0)];

/** A server that keeps the switches in memory: a PATCH changes what the next GET answers. */
function fakeServer(initial: StudySubdeck[]) {
	let subdecks = initial;
	const patches: Array<{ url: string; body: { inactiveTopics?: string[] } }> = [];
	let failWith: string | null = null;
	globalThis.fetch = (async (input: unknown, init?: RequestInit) => {
		const url = String(input);
		if (init?.method === "PATCH") {
			if (failWith) return new Response(JSON.stringify({ error: failWith }), { status: 400 });
			const body = JSON.parse(String(init.body)) as { inactiveTopics?: string[] };
			patches.push({ url, body });
			subdecks = subdecks.map((s) => ({ ...s, active: !(body.inactiveTopics ?? []).includes(s.name) }));
			return Response.json({ subdecks });
		}
		if (url === "/api/study/courses") {
			const course: StudyCourseSummary = { id: "anat", name: "Anatomy", daysLeft: null, total: 5, counts: { new: 1, learning: 0, review: 2 }, newQuota: 20, subdecks };
			return Response.json({ courses: [course] });
		}
		if (url === "/api/chats") return Response.json({ chats: [] });
		if (url.startsWith("/api/study/weak")) return Response.json({ courseId: "anat", cards: [] });
		return new Response(JSON.stringify({ error: `unexpected ${url}` }), { status: 404 });
	}) as typeof fetch;
	return { patches, fail: (m: string | null) => (failWith = m) };
}

describe("inactiveAfter", () => {
	it("flips one subdeck, keeping the others as they are", () => {
		assert.deepEqual(inactiveAfter(LIST, { kind: "toggle", name: "Bones" }), ["Bones", "1 Upper limb"]);
		assert.deepEqual(inactiveAfter(LIST, { kind: "toggle", name: "1 Upper limb" }), []);
	});
	it("keeps only one subdeck on", () => {
		assert.deepEqual(inactiveAfter(LIST, { kind: "only", name: "Bones" }), ["1 Upper limb", "Hip"]);
	});
	it("switches everything on", () => {
		assert.deepEqual(inactiveAfter(LIST, { kind: "all" }), []);
	});
});

describe("suggestSubdeckName", () => {
	it("takes the first line without its closing punctuation", () => {
		assert.equal(suggestSubdeckName("Explain the hip joint.\nAnd the knee"), "Explain the hip joint");
		assert.equal(suggestSubdeckName("\n\n  What is the brachial plexus?  "), "What is the brachial plexus");
	});
	it("cuts a long goal at a word boundary", () => {
		const name = suggestSubdeckName("Explain the muscles of the lower limb together with their innervation and blood supply please");
		assert.ok(name.length <= 60);
		assert.equal(name, "Explain the muscles of the lower limb together with their");
	});
	it("is empty when there is nothing to take", () => {
		assert.equal(suggestSubdeckName(""), "");
		assert.equal(suggestSubdeckName(" \n ... "), "");
	});
});

describe("SubdeckList", () => {
	it("shows nothing for a course without subdecks", () => {
		assert.equal(renderToStaticMarkup(<SubdeckList courseId="a" subdecks={[]} onChanged={() => {}} />), "");
	});

	it("is collapsed by default and says how many subdecks are off", () => {
		const html = renderToStaticMarkup(<SubdeckList courseId="a" subdecks={LIST} onChanged={() => {}} />);
		assert.match(html, /Subdecks · 3/);
		assert.match(html, /· 1 off/);
		assert.doesNotMatch(html, /data-testid="subdeck-row"/);
	});

	it("opens to a row per subdeck with its cards and new cards, the off ones struck through", async () => {
		await mount(<SubdeckList courseId="anat" subdecks={LIST} onChanged={() => {}} />);
		await click("subdeck-toggle-open");
		const rows = $$("subdeck-row");
		assert.deepEqual(rows.map((r) => r.getAttribute("data-active")), ["true", "false", "true"]);
		assert.match(rows[0]!.textContent!, /Bones.*10 cards · 2 new/);
		assert.match(rows[2]!.textContent!, /Hip.*0 cards/);
		assert.doesNotMatch(rows[2]!.textContent!, /new/, "no new cards, no count");
		assert.deepEqual($$("subdeck-check").map((c) => (c as HTMLInputElement).checked), [true, false, true]);
	});

	it("saves the whole off-list when a box is clicked, then asks the parent to reload", async () => {
		const server = fakeServer(LIST);
		let changed = 0;
		await mount(<SubdeckList courseId="anat" subdecks={LIST} onChanged={() => changed++} defaultOpen />);
		await click("subdeck-check", 0);
		assert.deepEqual(server.patches, [{ url: "/api/study/courses/anat", body: { inactiveTopics: ["Bones", "1 Upper limb"] } }]);
		assert.equal(changed, 1);
	});

	it("'Only' keeps one subdeck on and 'Switch all on' brings the rest back", async () => {
		const server = fakeServer(LIST);
		await mount(<SubdeckList courseId="anat" subdecks={LIST} onChanged={() => {}} defaultOpen />);
		await click("subdeck-only", 2);
		await click("subdeck-all");
		assert.deepEqual(server.patches.map((p) => p.body.inactiveTopics), [["Bones", "1 Upper limb"], []]);
	});

	it("shows no 'Switch all on' while everything is on", async () => {
		await mount(<SubdeckList courseId="anat" subdecks={[sd("A"), sd("B")]} onChanged={() => {}} defaultOpen />);
		assert.equal($("subdeck-all"), null);
	});

	it("says why it failed and does not ask for a reload", async () => {
		const server = fakeServer(LIST);
		server.fail("Unknown subdeck: Bones");
		let changed = 0;
		await mount(<SubdeckList courseId="anat" subdecks={LIST} onChanged={() => changed++} defaultOpen />);
		await click("subdeck-check", 0);
		assert.equal($("subdeck-error")!.textContent, "Unknown subdeck: Bones");
		assert.equal(changed, 0);
	});
});

describe("the Study start page", () => {
	it("lists a course's subdecks under it, collapsed with the off count, and reloads the counts after a switch", async () => {
		const server = fakeServer(LIST);
		await mount(<StudyView />);
		assert.equal($("subdeck-toggle-open")!.textContent, "Subdecks · 3 · 1 off");
		await click("subdeck-toggle-open");
		await click("subdeck-check", 0);
		assert.deepEqual(server.patches[0]!.body, { inactiveTopics: ["Bones", "1 Upper limb"] });
		assert.equal($("subdeck-toggle-open")!.textContent, "Subdecks · 3 · 2 off", "the list was read again from the server");
	});
});

describe("SubdeckList on the course page (rename and delete)", () => {
	/** Records every PATCH body; `answer` decides the reply. */
	function stub(answer: (body: Record<string, unknown>) => Response = () => Response.json({ subdecks: [] })) {
		const bodies: Array<Record<string, unknown>> = [];
		globalThis.fetch = (async (_url: unknown, init?: RequestInit) => {
			const body = JSON.parse(String(init!.body)) as Record<string, unknown>;
			bodies.push(body);
			return answer(body);
		}) as typeof fetch;
		return bodies;
	}
	const type = async (testid: string, value: string) => {
		const el = $(testid)!;
		await act(async () => {
			Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el), "value")!.set!.call(el, value);
			el.dispatchEvent(new dom.window.Event("input", { bubbles: true }));
			el.dispatchEvent(new dom.window.Event("change", { bubbles: true }));
		});
	};
	const submit = async (testid: string) => {
		await act(async () => {
			$(testid)!.dispatchEvent(new dom.window.Event("submit", { bubbles: true, cancelable: true }));
		});
		await settle();
	};

	it("offers rename on every subdeck and delete only where there are no cards", async () => {
		await mount(<SubdeckList courseId="anat" subdecks={LIST} onChanged={() => {}} defaultOpen withLessons />);
		assert.equal($$("subdeck-rename-open").length, 3);
		assert.deepEqual($$("subdeck-row").map((r) => r.querySelector('[data-testid="subdeck-delete"]') !== null), [false, false, true]);
	});

	it("is not offered on the plain list (Study start page)", async () => {
		await mount(<SubdeckList courseId="anat" subdecks={LIST} onChanged={() => {}} defaultOpen />);
		assert.equal($("subdeck-rename-open"), null);
		assert.equal($("subdeck-delete"), null);
	});

	it("renames: a field with the name, one PATCH with { from, to }, then the parent reloads and the field closes", async () => {
		const bodies = stub();
		let changed = 0;
		await mount(<SubdeckList courseId="anat" subdecks={LIST} onChanged={() => changed++} defaultOpen withLessons />);
		await click("subdeck-rename-open", 0);
		assert.equal(($("subdeck-rename-input") as unknown as HTMLInputElement).value, "Bones");
		await type("subdeck-rename-input", "  Skeleton ");
		await submit("subdeck-rename");
		assert.deepEqual(bodies, [{ renameSubdeck: { from: "Bones", to: "Skeleton" } }]);
		assert.equal(changed, 1);
		assert.equal($("subdeck-rename"), null, "the field is closed");
	});

	it("sends nothing when the name is unchanged, and cancel closes the field", async () => {
		const bodies = stub();
		await mount(<SubdeckList courseId="anat" subdecks={LIST} onChanged={() => {}} defaultOpen withLessons />);
		await click("subdeck-rename-open", 0);
		await submit("subdeck-rename");
		assert.deepEqual(bodies, []);
		assert.equal($("subdeck-rename"), null);
		await click("subdeck-rename-open", 0);
		await click("subdeck-rename-cancel");
		assert.equal($("subdeck-rename"), null);
	});

	it("shows the server's refusal of a name that exists, keeps the field open and reloads nothing", async () => {
		stub(() => new Response(JSON.stringify({ error: 'A subdeck called "Hip" already exists' }), { status: 400 }));
		let changed = 0;
		await mount(<SubdeckList courseId="anat" subdecks={LIST} onChanged={() => changed++} defaultOpen withLessons />);
		await click("subdeck-rename-open", 0);
		await type("subdeck-rename-input", "hip");
		await submit("subdeck-rename");
		assert.equal($("subdeck-error")!.textContent, 'A subdeck called "Hip" already exists');
		assert.ok($("subdeck-rename"), "still open, so the name can be changed");
		assert.equal(changed, 0);
	});

	it("deletes an empty subdeck with one PATCH and no question", async () => {
		const bodies = stub();
		let changed = 0;
		await mount(<SubdeckList courseId="anat" subdecks={LIST} onChanged={() => changed++} defaultOpen withLessons />);
		await click("subdeck-delete");
		assert.deepEqual(bodies, [{ deleteSubdeck: "Hip" }]);
		assert.equal(changed, 1);
	});
});

describe("LectureCourse (the course and subdeck of a library PDF)", () => {
	const lecture = (over: Partial<LectureSource> = {}): LectureSource => ({ v: 1, id: "lec 1", title: "Slides", fileName: "s.pdf", bytes: 10, sha256: "x", pages: 3, addedAt: "2026-11-01T00:00:00.000Z", status: "stored", ...over });
	const courses: CreateCourse[] = [
		{ id: "anat", name: "Anatomy", topics: ["Bones", "Hip"], strict: false, jobs: 0, drafts: 0, subdecks: [sd("Bones"), sd("Hip")] },
		{ id: "bio", name: "Biology", topics: [], strict: false, jobs: 0, drafts: 0, subdecks: [] },
	];
	const options = (html: string) => [...html.matchAll(/<option[^>]*>([^<]*)<\/option>/g)].map((m) => m[1]);
	const choose = async (testid: string, value: string) => {
		const select = $(testid) as unknown as HTMLSelectElement;
		const option = [...select.options].find((o) => o.getAttribute("value") === value)!;
		await act(async () => {
			option.selected = true;
			select.dispatchEvent(new dom.window.Event("change", { bubbles: true }));
		});
		await settle();
	};
	function stub(fail?: string) {
		const calls: Array<{ url: string; body: unknown }> = [];
		globalThis.fetch = (async (url: unknown, init?: RequestInit) => {
			calls.push({ url: String(url), body: JSON.parse(String(init!.body)) });
			return fail ? new Response(JSON.stringify({ error: fail }), { status: 400 }) : Response.json({ source: {} });
		}) as typeof fetch;
		return calls;
	}

	it("offers 'No course' and the courses, and the subdecks only once a course with subdecks is chosen", () => {
		const none = renderToStaticMarkup(<LectureCourse lecture={lecture()} courses={courses} onChanged={() => {}} />);
		assert.deepEqual(options(none), ["No course", "Anatomy", "Biology"]);
		assert.doesNotMatch(none, /lecture-subdeck/);
		const anat = renderToStaticMarkup(<LectureCourse lecture={lecture({ courseId: "anat", subdeck: "Hip" })} courses={courses} onChanged={() => {}} />);
		assert.deepEqual(options(anat), ["No course", "Anatomy", "Biology", "No subdeck", "Bones", "Hip"]);
		const bio = renderToStaticMarkup(<LectureCourse lecture={lecture({ courseId: "bio" })} courses={courses} onChanged={() => {}} />);
		assert.doesNotMatch(bio, /lecture-subdeck/, "Biology has none to choose from");
	});

	it("shows the NAME of an archived course (not its id) when the list that has it is given", () => {
		const old: CreateCourse = { id: "old-1", name: "Old course", topics: [], strict: false, jobs: 0, drafts: 0 };
		const named = renderToStaticMarkup(<LectureCourse lecture={lecture({ courseId: "old-1" })} courses={courses} allCourses={[...courses, old]} onChanged={() => {}} />);
		assert.deepEqual(options(named), ["No course", "Anatomy", "Biology", "Old course"], "the pickers stay without it, the PDF's own course shows by name");
		const bare = renderToStaticMarkup(<LectureCourse lecture={lecture({ courseId: "old-1" })} courses={courses} onChanged={() => {}} />);
		assert.deepEqual(options(bare), ["No course", "Anatomy", "Biology", "old-1"], "without it the id is the last resort");
	});

	it("saves a course, 'no course' and a subdeck as one PATCH each, then asks the parent to reload", async () => {
		const calls = stub();
		let changed = 0;
		await mount(<LectureCourse lecture={lecture({ courseId: "anat" })} courses={courses} onChanged={() => changed++} />);
		await choose("lecture-course", "bio");
		await choose("lecture-subdeck", "Hip");
		await choose("lecture-course", "");
		assert.deepEqual(calls, [
			{ url: "/api/library/lec%201", body: { courseId: "bio" } },
			{ url: "/api/library/lec%201", body: { subdeck: "Hip" } },
			{ url: "/api/library/lec%201", body: { courseId: null } },
		]);
		assert.equal(changed, 3);
	});

	it("shows the server's refusal and does not ask for a reload", async () => {
		stub("Unknown subdeck: Hip");
		let changed = 0;
		await mount(<LectureCourse lecture={lecture({ courseId: "anat" })} courses={courses} onChanged={() => changed++} />);
		await choose("lecture-subdeck", "Hip");
		assert.equal($("lecture-course-error")!.textContent, "Unknown subdeck: Hip");
		assert.equal(changed, 0);
	});
});

describe("DraftSubdeckControl", () => {
	it("offers none, the course's subdecks and a new one", () => {
		const html = renderToStaticMarkup(<DraftSubdeckControl subdecks={["Bones", "Hip"]} choice="" name="" onChoice={() => {}} onName={() => {}} />);
		const options = [...html.matchAll(/<option[^>]*>([^<]*)<\/option>/g)].map((m) => m[1]);
		assert.deepEqual(options, ["No subdeck", "Bones", "Hip", "New subdeck…"]);
		assert.doesNotMatch(html, /draft-subdeck-name/);
	});

	it("asks for the name of a new subdeck, filled with what it is given", () => {
		const html = renderToStaticMarkup(<DraftSubdeckControl subdecks={[]} choice={NEW_SUBDECK} name="Hip joint" onChoice={() => {}} onName={() => {}} />);
		assert.match(html, /data-testid="draft-subdeck-name"/);
		assert.match(html, /value="Hip joint"/);
	});

	it("tells the parent about a pick and a typed name", async () => {
		const seen: string[] = [];
		await mount(<DraftSubdeckControl subdecks={["Bones"]} choice={NEW_SUBDECK} name="" onChoice={(c) => seen.push(`choice:${c}`)} onName={(n) => seen.push(`name:${n}`)} />);
		const select = $("draft-subdeck-select") as unknown as HTMLSelectElement;
		const option = [...select.options].find((o) => o.getAttribute("value") === "Bones")!;
		await act(async () => {
			option.selected = true;
			select.dispatchEvent(new dom.window.Event("change", { bubbles: true }));
		});
		assert.deepEqual(seen, ["choice:Bones"]);
	});
});

describe("the lesson start with a subdeck", () => {
	const study = { courseId: "anat", cardIds: [] as string[] };

	it("sends nothing extra for 'no subdeck' or without a course", () => {
		assert.deepEqual(studyWithSubdeck(study, { choice: "", name: "" }, "msg"), study);
		assert.deepEqual(studyWithSubdeck({ courseId: "", cardIds: [] }, { choice: "Bones", name: "" }, "msg"), { courseId: "", cardIds: [] });
	});
	it("sends an existing subdeck as chosen", () => {
		assert.deepEqual(studyWithSubdeck(study, { choice: "Bones", name: "ignored" }, "msg"), { ...study, subdeck: "Bones" });
	});
	it("sends a new subdeck under the typed name, cleaned", () => {
		assert.deepEqual(studyWithSubdeck(study, { choice: NEW_SUBDECK, name: "  Hip   joint " }, "msg"), { ...study, subdeck: "Hip joint" });
	});
	it("falls back to a name from the first message when the name was left empty", () => {
		assert.deepEqual(studyWithSubdeck(study, { choice: NEW_SUBDECK, name: "  " }, "Explain the hip joint."), { ...study, subdeck: "Explain the hip joint" });
		assert.deepEqual(studyWithSubdeck(study, { choice: NEW_SUBDECK, name: "" }, "..."), study, "nothing to name it after: no subdeck");
	});

	it("rides in the create call, and a refused create is an error instead of a redirect to nowhere", async () => {
		const calls: unknown[] = [];
		const ok = (async (_u: unknown, init?: RequestInit) => {
			calls.push(JSON.parse(String(init!.body)));
			return Response.json({ id: "c1" });
		}) as typeof fetch;
		const target = await startDraftSession("Explain the hip", ok, undefined, undefined, undefined, { courseId: "anat", subdeck: "Hip" });
		assert.equal(target, "/chat/c1?prompt=Explain%20the%20hip");
		assert.deepEqual(calls, [{ title: "Explain the hip", study: { courseId: "anat", subdeck: "Hip" } }]);

		const refused = (async () => new Response(JSON.stringify({ error: "bad" }), { status: 400 })) as typeof fetch;
		await assert.rejects(startDraftSession("x", refused, undefined, undefined, undefined, { courseId: "anat", subdeck: "x" }));
	});
});
