/**
 * The review screen's server side: the study engine (core/study-engine.ts, shared with the phone) plugged into
 * the ledgers on disk and the media folder. The media files are inlined as data: URIs: the desktop shell authorises
 * /api requests of the main frame only, and the card lives in a sandboxed iframe, so it could not fetch them over
 * HTTP anyway.
 */

import * as fs from "node:fs";
import * as path from "node:path";
import { PATHS } from "../../config.ts";
import type { StudyCourse, StudyCourseSummary, StudyNextResult, StudySubdeck } from "../core/contracts/study.ts";
import type { StudyStore } from "../core/ports.ts";
import { courseSlug } from "../core/anki-import.ts";
import {
	StudyInputError,
	studyAnswer as engineAnswer,
	studyCardAction as engineCardAction,
	studyCardArchive as engineCardArchive,
	studyCourses as engineCourses,
	studyNext as engineNext,
	studyUndo as engineUndo,
	type StudyCardAction,
	type StudyEngineDeps,
} from "../core/study-engine.ts";
import type { MediaResolver } from "../core/study-render.ts";
import { isCourseColor } from "../core/course-color.ts";
import { MIX_MAX, groupReviews } from "../core/study-queue.ts";
import { SUBDECKS_MAX, cleanSubdeckName, courseSubdecks, declaredSubdecks, findSubdeck } from "../core/subdecks.ts";
import { studyStore } from "../store/study.ts";

export { StudyInputError };
export type { StudyCardAction };

export interface StudyDeps {
	store: StudyStore;
	mediaDir: string;
}

const defaultDeps = (): StudyDeps => ({ store: studyStore, mediaDir: PATHS.studyMedia });
export const defaultStudyDeps = defaultDeps;

const MIME: Record<string, string> = {
	".png": "image/png",
	".jpg": "image/jpeg",
	".jpeg": "image/jpeg",
	".gif": "image/gif",
	".webp": "image/webp",
	".svg": "image/svg+xml",
	".mp3": "audio/mpeg",
	".wav": "audio/wav",
	".ogg": "audio/ogg",
	".m4a": "audio/mp4",
};
/** Larger files are not inlined (they would bloat every card response). */
const MAX_INLINE_BYTES = 12 * 1024 * 1024;

/** Where a card's media file is, its type and size; null when the name is unsafe, the type unknown, the file missing or too big. */
export function mediaFile(mediaDir: string, name: string): { file: string; mime: string; size: number } | null {
	// a bare file name only — no folders, no dot files
	if (name.length === 0 || name !== path.basename(name) || name.startsWith(".")) return null;
	const mime = MIME[path.extname(name).toLowerCase()];
	if (!mime) return null;
	try {
		const file = path.join(mediaDir, name);
		const size = fs.statSync(file).size;
		return size > MAX_INLINE_BYTES ? null : { file, mime, size };
	} catch {
		return null;
	}
}

/** Reads `name` from the media folder as a data: URI; null when missing, unsafe or too big. */
export function mediaResolver(mediaDir: string): MediaResolver {
	return (name) => {
		const found = mediaFile(mediaDir, name);
		if (!found) return null;
		try {
			return `data:${found.mime};base64,${fs.readFileSync(found.file).toString("base64")}`;
		} catch {
			return null;
		}
	};
}

/** A deadline from a request: empty / null / absent = none; anything else must be a real calendar day. */
function parseDeadline(raw: unknown): string | undefined {
	if (raw === undefined || raw === null || raw === "") return undefined;
	const day = typeof raw === "string" ? raw : "";
	const real = /^\d{4}-\d{2}-\d{2}$/.test(day) && new Date(`${day}T00:00:00Z`).toISOString().startsWith(day);
	if (!real) throw new StudyInputError("The deadline must be a calendar date (YYYY-MM-DD)", 400);
	return day;
}

/** Add a course (Fach) by name; its id is the name's slug. A name that is taken, or a
 *  date that is not a real calendar day, is refused. */
export function createStudyCourse(
	input: { name?: unknown; deadline?: unknown; bufferDays?: unknown },
	now: Date = new Date(),
	deps: StudyDeps = defaultDeps(),
): StudyCourse {
	const name = typeof input.name === "string" ? input.name.trim().replace(/\s+/g, " ") : "";
	if (name.length === 0 || name.length > 80) throw new StudyInputError("A course needs a name of 1-80 characters", 400);
	const deadline = parseDeadline(input.deadline);
	const buffer = typeof input.bufferDays === "number" && Number.isFinite(input.bufferDays) ? Math.trunc(input.bufferDays) : 5;
	const id = courseSlug(name);
	if (deps.store.readCourses().some((c) => c.id === id || c.name.toLowerCase() === name.toLowerCase())) {
		throw new StudyInputError(`A course called "${name}" already exists`, 400);
	}
	const course: StudyCourse = {
		id,
		name,
		...(deadline ? { deadline } : {}),
		bufferDays: Math.min(60, Math.max(0, buffer)),
		createdAt: now.toISOString(),
	};
	deps.store.upsertCourse(course);
	return course;
}

/** What the course page may change about a course. A field that is absent stays; `deadline`, `newPerDay`, `mixNew`, `mixLearning` and `color` may be null (= none / automatic / the default). */
export interface CourseSettingsInput {
	name?: unknown;
	deadline?: unknown;
	bufferDays?: unknown;
	newPerDay?: unknown;
	mixNew?: unknown;
	mixLearning?: unknown;
	color?: unknown;
}

/** The fields of the body that are course settings (the rest of a PATCH body is about subdecks). */
export function hasCourseSettings(input: Record<string, unknown>): boolean {
	return ["name", "deadline", "bufferDays", "newPerDay", "mixNew", "mixLearning", "color"].some((k) => k in input);
}

/**
 * Change a course's own settings: name, exam date, buffer days, new cards a day (null = automatic), the study order's two
 * numbers (null = the default) and colour (null = the automatic one). The id stays, so everything that points at the course keeps working. A name that another course has, a
 * date that is not a real day, a number out of range or a colour outside the palette is a 400; an unknown course a 404.
 */
export function updateCourseSettings(courseId: string, input: CourseSettingsInput, deps: StudyDeps = defaultDeps()): StudyCourse {
	const course = requireCourse(courseId, deps);
	const { deadline: _deadline, newPerDay: _newPerDay, mixNew: _mixNew, mixLearning: _mixLearning, color: _color, ...rest } = course;
	let name = course.name;
	if (input.name !== undefined) {
		name = typeof input.name === "string" ? input.name.trim().replace(/\s+/g, " ") : "";
		if (name.length === 0 || name.length > 80) throw new StudyInputError("A course needs a name of 1-80 characters", 400);
		if (deps.store.readCourses().some((c) => c.id !== courseId && c.name.toLowerCase() === name.toLowerCase())) {
			throw new StudyInputError(`A course called "${name}" already exists`, 400);
		}
	}
	const deadline = input.deadline === undefined ? course.deadline : parseDeadline(input.deadline);
	let bufferDays = course.bufferDays;
	if (input.bufferDays !== undefined) {
		if (typeof input.bufferDays !== "number" || !Number.isFinite(input.bufferDays)) throw new StudyInputError("bufferDays must be a number", 400);
		bufferDays = Math.min(60, Math.max(0, Math.trunc(input.bufferDays)));
	}
	let newPerDay = course.newPerDay;
	if (input.newPerDay !== undefined) {
		if (input.newPerDay === null) newPerDay = undefined;
		else if (typeof input.newPerDay === "number" && Number.isFinite(input.newPerDay) && input.newPerDay >= 1) newPerDay = Math.min(500, Math.trunc(input.newPerDay));
		else throw new StudyInputError("newPerDay must be a number of at least 1, or null for automatic", 400);
	}
	const mixNumber = (raw: unknown, now: number | undefined, key: string): number | undefined => {
		if (raw === undefined) return now;
		if (raw === null) return undefined;
		if (typeof raw !== "number" || !Number.isFinite(raw) || raw < 0) throw new StudyInputError(`${key} must be a number of at least 0, or null for the default`, 400);
		return Math.min(MIX_MAX, Math.trunc(raw));
	};
	const mixNew = mixNumber(input.mixNew, course.mixNew, "mixNew");
	const mixLearning = mixNumber(input.mixLearning, course.mixLearning, "mixLearning");
	if (mixNew === 0 && mixLearning === 0) throw new StudyInputError("At least one of the two study-order numbers must be above 0", 400);
	let color = course.color;
	if (input.color !== undefined) {
		if (input.color === null) color = undefined;
		else if (isCourseColor(input.color)) color = input.color;
		else throw new StudyInputError("Unknown colour", 400);
	}
	const next: StudyCourse = {
		...rest,
		name,
		bufferDays,
		...(deadline ? { deadline } : {}),
		...(newPerDay !== undefined ? { newPerDay } : {}),
		...(mixNew !== undefined ? { mixNew } : {}),
		...(mixLearning !== undefined ? { mixLearning } : {}),
		...(color ? { color } : {}),
	};
	deps.store.upsertCourse(next);
	return next;
}

/** A course by id, or a 404. */
function requireCourse(courseId: string, deps: StudyDeps): StudyCourse {
	const course = deps.store.readCourses().find((c) => c.id === courseId);
	if (!course) throw new StudyInputError("Unknown course", 404);
	return course;
}

/** Save the course with `inactiveTopics` / `subdecks` as given; an empty list is left out of the record. The legacy `topics` list is folded into `subdecks` by the callers and dropped here. */
export function saveSubdeckFields(course: StudyCourse, inactive: readonly string[], declared: readonly string[], deps: StudyDeps): StudyCourse {
	const { inactiveTopics: _off, subdecks: _declared, topics: _topics, ...rest } = course;
	const next: StudyCourse = { ...rest, ...(inactive.length > 0 ? { inactiveTopics: [...inactive] } : {}), ...(declared.length > 0 ? { subdecks: [...declared] } : {}) };
	deps.store.upsertCourse(next);
	return next;
}

/**
 * The name a subdeck has in the course: an existing one (any letter case) as it is stored, else the cleaned name. Creates
 * nothing: a lesson checks its other inputs first and only then calls `ensureSubdeck`. A bad name is a 400, an unknown course a 404.
 */
export function resolveSubdeck(courseId: string, rawName: unknown, deps: StudyDeps = defaultDeps()): string {
	const name = cleanSubdeckName(rawName);
	if (!name) throw new StudyInputError("A subdeck needs a name of 1-80 characters", 400);
	const course = requireCourse(courseId, deps);
	return findSubdeck(courseSubdecks(course, deps.store.readCards(), new Map()), name) ?? name;
}

/**
 * Create a subdeck ahead of its first card — a lesson started for something new. Returns the subdeck's name as it is
 * stored: an existing one (any letter case) is reused, so asking twice never makes a twin. A name that cannot be one is a 400.
 */
export function ensureSubdeck(courseId: string, rawName: unknown, deps: StudyDeps = defaultDeps()): string {
	const name = resolveSubdeck(courseId, rawName, deps);
	const course = requireCourse(courseId, deps);
	const cards = deps.store.readCards();
	if (findSubdeck(courseSubdecks(course, cards, new Map()), name)) return name;
	if (courseSubdecks(course, cards, new Map()).length >= SUBDECKS_MAX) throw new StudyInputError("This course has too many subdecks", 400);
	saveSubdeckFields(course, course.inactiveTopics ?? [], [...declaredSubdecks(course), name], deps);
	return name;
}

/**
 * Switch the course's subdecks on or off (`inactiveTopics`: the names that are OFF, every other subdeck is on) and/or
 * create one (`addSubdeck`). The cards and their history stay; only what the Mac queue, the plan, the weak spots and the
 * widget include changes. Names that are no subdeck of the course are a 400, so a stale screen never silently
 * switches nothing. Returns the course's subdecks as they stand now.
 */
export function updateCourseSubdecks(
	courseId: string,
	input: { inactiveTopics?: unknown; addSubdeck?: unknown; renameSubdeck?: unknown; deleteSubdeck?: unknown },
	deps: StudyDeps = defaultDeps(),
): StudySubdeck[] {
	if (input.addSubdeck !== undefined && input.addSubdeck !== null) ensureSubdeck(courseId, input.addSubdeck, deps);
	if (input.renameSubdeck !== undefined && input.renameSubdeck !== null) {
		const r = input.renameSubdeck as { from?: unknown; to?: unknown };
		if (typeof r !== "object" || typeof r.from !== "string") throw new StudyInputError("renameSubdeck must be { from, to }", 400);
		renameSubdeck(courseId, r.from, r.to, deps);
	}
	if (input.deleteSubdeck !== undefined && input.deleteSubdeck !== null) {
		if (typeof input.deleteSubdeck !== "string") throw new StudyInputError("deleteSubdeck must be a subdeck name", 400);
		deleteSubdeck(courseId, input.deleteSubdeck, deps);
	}
	const course = requireCourse(courseId, deps);
	if (input.inactiveTopics !== undefined && input.inactiveTopics !== null) {
		if (!Array.isArray(input.inactiveTopics) || input.inactiveTopics.length > SUBDECKS_MAX) {
			throw new StudyInputError("inactiveTopics must be a list of subdeck names", 400);
		}
		const known = new Set(courseSubdecks(course, deps.store.readCards(), new Map()).map((s) => s.name));
		const off: string[] = [];
		for (const raw of input.inactiveTopics) {
			if (typeof raw !== "string" || !known.has(raw)) throw new StudyInputError(`Unknown subdeck: ${typeof raw === "string" ? raw : String(raw)}`, 400);
			if (!off.includes(raw)) off.push(raw);
		}
		saveSubdeckFields(course, off, declaredSubdecks(course), deps);
	}
	const now = requireCourse(courseId, deps);
	return courseSubdecks(now, deps.store.readCards(), groupReviews(deps.store.readReviews()));
}

/** The course's subdeck called exactly `name`, or a 400 (a stale screen never silently changes nothing). */
function requireSubdeck(course: StudyCourse, name: string, deps: StudyDeps) {
	const found = courseSubdecks(course, deps.store.readCards(), new Map()).find((s) => s.name === name);
	if (!found) throw new StudyInputError(`Unknown subdeck: ${name}`, 400);
	return found;
}

/**
 * Rename a subdeck: its cards (suspended ones too) and its on/off switch move with it. A name that another subdeck of the
 * course has (any letter case) is refused and nothing changes — no merging. Only a change of letter case of the same
 * subdeck is fine. A bad name is a 400, an unknown course a 404.
 */
export function renameSubdeck(courseId: string, from: string, rawTo: unknown, deps: StudyDeps = defaultDeps()): StudySubdeck[] {
	const course = requireCourse(courseId, deps);
	requireSubdeck(course, from, deps);
	const to = cleanSubdeckName(rawTo);
	if (!to) throw new StudyInputError("A subdeck needs a name of 1-80 characters", 400);
	const cards = deps.store.readCards();
	if (to !== from) {
		const twin = findSubdeck(courseSubdecks(course, cards, new Map()), to);
		if (twin !== undefined && twin !== from) throw new StudyInputError(`A subdeck called "${twin}" already exists`, 400);
		const moved = cards.filter((c) => c.courseId === courseId && c.topic === from).map((c) => ({ ...c, topic: to }));
		if (moved.length > 0) deps.store.upsertCards(moved);
		const swap = (names: readonly string[]) => names.map((n) => (n === from ? to : n));
		saveSubdeckFields(course, swap(course.inactiveTopics ?? []), swap(declaredSubdecks(course)), deps);
	}
	return courseSubdecks(requireCourse(courseId, deps), deps.store.readCards(), groupReviews(deps.store.readReviews()));
}

/** Delete a subdeck that has no cards (one made ahead of its first card, or emptied). One with cards is a 400: nothing is deleted. */
export function deleteSubdeck(courseId: string, name: string, deps: StudyDeps = defaultDeps()): StudySubdeck[] {
	const course = requireCourse(courseId, deps);
	const found = requireSubdeck(course, name, deps);
	if (found.total > 0) throw new StudyInputError(`"${name}" has ${found.total} card${found.total === 1 ? "" : "s"}; only an empty subdeck can be deleted`, 400);
	const drop = (names: readonly string[]) => names.filter((n) => n !== name);
	saveSubdeckFields(course, drop(course.inactiveTopics ?? []), drop(declaredSubdecks(course)), deps);
	return courseSubdecks(requireCourse(courseId, deps), deps.store.readCards(), groupReviews(deps.store.readReviews()));
}

const engine = (deps: StudyDeps): StudyEngineDeps => ({ store: deps.store, resolve: mediaResolver(deps.mediaDir) });

/** Courses with their queue counts, for the "which course?" screen. */
export function studyCourses(now: Date = new Date(), deps: StudyDeps = defaultDeps()): StudyCourseSummary[] {
	return engineCourses(now, engine(deps));
}

/**
 * The next card of a course; `step` 0 starts a session. `openCardId` opens that very card first
 * (a lesson links to the cards it came from, Slice 9) — a card that is gone, suspended or of
 * another course falls back to the queue's pick, so a stale link never reads as "done for today".
 */
export function studyNext(courseId: string, step = 0, now: Date = new Date(), deps: StudyDeps = defaultDeps(), openCardId?: string): StudyNextResult {
	return engineNext(courseId, step, now, engine(deps), openCardId);
}

/** Record one answer and return the card after it (`step` is the answered card's step). */
export function studyAnswer(
	input: { courseId: string; cardId: string; grade: number; ms?: number; step?: number },
	now: Date = new Date(),
	deps: StudyDeps = defaultDeps(),
): StudyNextResult {
	return engineAnswer(input, now, engine(deps));
}

/** Take back the latest review of a card (see core/study-engine.ts). */
export function studyUndo(input: { courseId: string; cardId: string; step?: number }, now: Date = new Date(), deps: StudyDeps = defaultDeps()): StudyNextResult {
	return engineUndo(input, now, engine(deps));
}

/** Change a card outside of answering it: suspend / bury / edit (see core/study-engine.ts). */
export function studyCardAction(
	input: { courseId: string; cardId: string; action: StudyCardAction; fields?: Record<string, string>; step?: number },
	now: Date = new Date(),
	deps: StudyDeps = defaultDeps(),
): StudyNextResult {
	return engineCardAction(input, now, engine(deps));
}

/** Put a card in the archive from the review screen, or bring it back (see core/study-engine.ts). */
export function studyCardArchive(
	input: { courseId: string; cardId: string; archived: boolean; step?: number },
	now: Date = new Date(),
	deps: StudyDeps = defaultDeps(),
): StudyNextResult {
	return engineCardArchive(input, now, engine(deps));
}
