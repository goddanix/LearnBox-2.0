/**
 * The card browser's derivations (Learnbox 2.0, 2026-11, the "Cards" screen). PURE: the ledgers go in, rows, counters and the
 * detail of one card come out — the same way the review queue derives a card's state (core/study-queue.ts), nothing is stored.
 * server/cards.ts supplies the cards, courses, reviews, the PDFs' names and the media resolver.
 */

import type {
	CardDetail,
	CardFacetCount,
	CardFacets,
	CardList,
	CardRow,
	CardSortDir,
	CardSortKey,
	CardStatus,
} from "./contracts/cards.ts";
import { CARD_LIST_MAX } from "./contracts/cards.ts";
import type { StudyCard, StudyCourse, StudyExam, StudyReview } from "./contracts/study.ts";
import { matchesQuery, pathPrefixes, type CardFacts, type ParsedQuery, type QueryClock } from "./card-query.ts";
import { courseColor } from "./course-color.ts";
import { replay, type FsrsOptions } from "./fsrs.ts";
import { siblingsOf } from "./study-engine.ts";
import { declaredSubdecks } from "./subdecks.ts";
import { cardFaces, plainText } from "./study-link.ts";
import { renderFace, type MediaResolver } from "./study-render.ts";
import { cardExamIds, cardFsrsOptions, examChoices } from "./exams.ts";
import { clockAt, endOfStudyDay, groupReviews } from "./study-queue.ts";

/** Longest question / answer text a row carries. */
export const ROW_TEXT_CAP = 160;

const cap = (s: string): string => (s.length > ROW_TEXT_CAP ? `${s.slice(0, ROW_TEXT_CAP - 1).trimEnd()}…` : s);

export interface BrowseSource {
	courses: readonly StudyCourse[];
	cards: readonly StudyCard[];
	reviews: readonly StudyReview[];
	/** Create job id → the PDF's name (the cards of a PDF carry only the job's id). */
	jobNames: ReadonlyMap<string, string>;
	now: Date;
	/** Card id → the deletion action that put it in Deleted (the cards of `cards` that wait there). */
	deletedBy?: ReadonlyMap<string, string>;
}

const GAP = /\{\{c\d+::([\s\S]*?)(?:::[\s\S]*?)?\}\}/g;

/** A field as text to search: tags gone, gaps filled in, pictures and sounds left out (the word "figure" must not match every picture). */
function searchable(html: string): string {
	return plainText(html.replace(GAP, "$1").replace(/<img\b[^>]*>/gi, " ").replace(/\[sound:[^\]]*\]/g, " "));
}

/** Exams nearest day first (then by name): the order every list of a card's exams uses. */
const byDay = (a: StudyExam, b: StudyExam): number => a.date.localeCompare(b.date) || a.name.localeCompare(b.name);

/** The exams of its course a card belongs to, own and inherited, nearest day first (ids the course does not have are left out). */
export function examsOfCard(card: StudyCard, course: StudyCourse | undefined): StudyExam[] {
	if (!course?.exams) return [];
	const ids = new Set(cardExamIds(card));
	return course.exams.filter((e) => ids.has(e.id)).sort(byDay);
}


/** One card's facts for the matcher and the rows. */
export function buildFacts(src: BrowseSource): CardFacts[] {
	const clock = clockAt(src.now);
	const courses = new Map(src.courses.map((c) => [c.id, c]));
	const reviews = groupReviews(src.reviews, src.cards);
	const nowMs = src.now.getTime();
	const dayEnd = endOfStudyDay(src.now).getTime();
	return src.cards.map((card): CardFacts => {
		const course = courses.get(card.courseId);
		const opts: FsrsOptions = course ? cardFsrsOptions(card, course) : {};
		const list = reviews.get(card.id);
		const state = list && list.length > 0 ? replay(card.id, list, opts) : null;
		const paused = card.suspended === true;
		const buried = Boolean(card.buriedUntil && card.buriedUntil > clock.today);
		let due = false;
		if (state && !paused && !buried) {
			const at = Date.parse(state.due);
			due = state.phase === 1 || state.phase === 3 ? at <= nowMs : state.phase === 2 && at <= dayEnd;
		}
		const courseName = course?.name ?? card.courseId;
		const exams = examsOfCard(card, course);
		return {
			card,
			courseName,
			path: card.topic ? `${courseName}::${card.topic}` : courseName,
			state,
			paused,
			buried,
			due,
			...(src.deletedBy?.has(card.id) ? { deletionId: src.deletedBy.get(card.id)! } : {}),
			pdfName: card.origin.kind === "pdf" ? (src.jobNames.get(card.origin.jobId) ?? "") : "",
			exams,
			examNames: exams.map((e) => e.name),
			text: Object.values(card.fields).map(searchable).join(" ").toLowerCase(),
		};
	});
}

const STATUS_OF_PHASE: Record<number, CardStatus> = { 1: "learning", 2: "review", 3: "relearning" };

export const statusOf = (f: Pick<CardFacts, "state">): CardStatus => (f.state ? (STATUS_OF_PHASE[f.state.phase] ?? "new") : "new");

/** Where the card came from, as the Source column reads it. */
export function sourceLabel(card: StudyCard, pdfName: string): string {
	const o = card.origin;
	switch (o.kind) {
		case "pdf":
			return `${pdfName || "PDF"}${o.page !== undefined ? ` · p. ${o.page}` : ""}`;
		case "anki-import":
			return "Anki";
		case "graph":
			return "Lesson";
		case "manual":
			return "Manual";
	}
}

export function cardRow(f: CardFacts): CardRow {
	const { card, state } = f;
	const { front, back } = cardFaces(card);
	return {
		id: card.id,
		courseId: card.courseId,
		course: f.courseName,
		subdeck: card.topic ?? "",
		exams: f.examNames,
		kind: card.kind,
		question: cap(plainText(front)),
		answer: cap(plainText(back)),
		tags: card.tags,
		status: statusOf(f),
		paused: f.paused,
		buried: f.buried,
		due: state ? state.due : null,
		reps: state?.reps ?? 0,
		lapses: state?.lapses ?? 0,
		source: sourceLabel(card, f.pdfName),
		tier: card.tier ?? null,
		core: card.core,
		createdAt: card.createdAt,
		...(card.editedAt ? { editedAt: card.editedAt } : {}),
		...(f.deletionId !== undefined ? { deleted: true as const } : {}),
	};
}

// ─── sorting ─────────────────────────────────────────────────────────────────

const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: "base" });

/** The order of the Status column: the learning stages, then buried, then paused. */
const statusRank = (r: CardRow): number => (r.paused ? 5 : r.buried ? 4 : ({ new: 0, learning: 1, relearning: 2, review: 3 } as const)[r.status]);

/** Rows ordered by a column. A missing due date / tier always sorts last, whichever way the column runs. */
export function sortRows(rows: readonly CardRow[], key: CardSortKey, dir: CardSortDir): CardRow[] {
	const sign = dir === "asc" ? 1 : -1;
	const by = (a: CardRow, b: CardRow): number => {
		switch (key) {
			case "question":
				return collator.compare(a.question, b.question);
			case "answer":
				return collator.compare(a.answer, b.answer);
			case "course":
				return collator.compare(a.course, b.course);
			case "subdeck":
				return collator.compare(a.subdeck, b.subdeck);
			case "exams":
				return collator.compare(a.exams.join(" "), b.exams.join(" "));
			case "kind":
				return collator.compare(a.kind, b.kind);
			case "tags":
				return collator.compare(a.tags.join(" "), b.tags.join(" "));
			case "status":
				return statusRank(a) - statusRank(b);
			case "due":
				return Date.parse(a.due ?? "") - Date.parse(b.due ?? "");
			case "reps":
				return a.reps - b.reps;
			case "lapses":
				return a.lapses - b.lapses;
			case "source":
				return collator.compare(a.source, b.source);
			case "tier":
				return (a.tier ?? 0) - (b.tier ?? 0);
			case "created":
				return a.createdAt < b.createdAt ? -1 : a.createdAt > b.createdAt ? 1 : 0;
		}
	};
	const missing = (r: CardRow): boolean => (key === "due" ? r.due === null : key === "tier" ? r.tier === null : false);
	return [...rows].sort((a, b) => {
		const ma = missing(a);
		const mb = missing(b);
		if (ma !== mb) return ma ? 1 : -1;
		const c = ma && mb ? 0 : by(a, b) * sign;
		// equal rows keep a fixed order: oldest first, then by id — the table never jumps between requests
		return c || (a.createdAt < b.createdAt ? -1 : a.createdAt > b.createdAt ? 1 : 0) || a.id.localeCompare(b.id);
	});
}

/** The cards a search matches, sorted, as rows (at most `CARD_LIST_MAX`). */
export function listCards(facts: readonly CardFacts[], query: Extract<ParsedQuery, { ok: true }>, sort: CardSortKey, dir: CardSortDir, clock: QueryClock): CardList {
	const matched = facts.filter((f) => matchesQuery(query, f, clock)).map(cardRow);
	const sorted = sortRows(matched, sort, dir);
	return { rows: sorted.slice(0, CARD_LIST_MAX), total: sorted.length, all: facts.length, capped: sorted.length > CARD_LIST_MAX };
}

// ─── counters of the left pane ───────────────────────────────────────────────

const counts = (m: ReadonlyMap<string, number>): CardFacetCount[] => [...m].map(([name, count]) => ({ name, count }));
const bump = (m: Map<string, number>, k: string): void => void m.set(k, (m.get(k) ?? 0) + 1);

/**
 * The counters over every card (not the current search): courses with their subdecks, status, tags, origin, importance, kind. A subdeck
 * made ahead of its first card is listed with 0, as on the course page — so the left pane and every Subdeck field know it.
 */
export function cardFacets(facts: readonly CardFacts[], courses: readonly StudyCourse[]): CardFacets {
	const status = { new: 0, learn: 0, review: 0, due: 0, suspended: 0, buried: 0 };
	const origin = { pdf: 0, anki: 0, graph: 0, manual: 0 };
	const tier = { core: 0, 1: 0, 2: 0, 3: 0, none: 0 };
	const kind = { basic: 0, cloze: 0, occlusion: 0, mcq: 0 };
	const tags = new Map<string, number>();
	const pdfs = new Map<string, number>();
	const perCourse = new Map<string, { total: number; unfiled: number; subdecks: Map<string, number> }>();
	for (const c of courses) perCourse.set(c.id, { total: 0, unfiled: 0, subdecks: new Map(declaredSubdecks(c).map((name) => [name, 0])) });

	for (const f of facts) {
		const { card, state } = f;
		let own = perCourse.get(card.courseId);
		if (!own) {
			own = { total: 0, unfiled: 0, subdecks: new Map() };
			perCourse.set(card.courseId, own);
		}
		own.total++;
		if (card.topic) bump(own.subdecks, card.topic);
		else own.unfiled++;

		if (!state) status.new++;
		else if (state.phase === 1 || state.phase === 3) status.learn++;
		if (state && (state.phase === 2 || state.phase === 3)) status.review++;
		if (f.due) status.due++;
		if (f.paused) status.suspended++;
		if (f.buried) status.buried++;

		const prefixes = new Set(card.tags.flatMap(pathPrefixes));
		for (const p of prefixes) bump(tags, p);

		const kindOf = card.origin.kind;
		if (kindOf === "pdf") {
			origin.pdf++;
			if (f.pdfName) bump(pdfs, f.pdfName);
		} else if (kindOf === "anki-import") origin.anki++;
		else if (kindOf === "graph") origin.graph++;
		else origin.manual++;

		if (card.core) tier.core++;
		tier[card.tier ?? "none"]++;
		kind[card.kind]++;
	}

	const byName = (a: CardFacetCount, b: CardFacetCount): number => collator.compare(a.name, b.name);
	const known = new Set(courses.map((c) => c.id));
	return {
		total: facts.length,
		courses: [
			// an archived course (2026-12) is no entry, but the others keep the colour of their place in the FULL list
			...courses.map((c, i) => ({ c, i })).filter(({ c }) => !c.archivedAt),
			// cards of a course that no longer exists still show up, so no card is out of reach
			...[...perCourse.keys()].filter((id) => !known.has(id)).map((id, i) => ({ c: { id, name: id } as StudyCourse, i: courses.length + i })),
		].map(({ c, i }) => {
			const own = perCourse.get(c.id)!;
			return {
				id: c.id,
				name: c.name,
				color: courseColor(c, i),
				total: own.total,
				subdecks: counts(own.subdecks).sort(byName),
				unfiled: own.unfiled,
				exams: examChoices(c),
			};
		}),
		status,
		tags: counts(tags).sort(byName),
		origin,
		pdfs: counts(pdfs).sort(byName),
		tier,
		kind,
	};
}

// ─── one card ────────────────────────────────────────────────────────────────

/** Where an inherited exam of a card comes from, as the right pane says it. */
const inheritedFrom = (f: CardFacts): string => (f.card.origin.kind === "pdf" ? f.pdfName || "its PDF" : "its lesson");

/** The whole card for the right pane: raw fields, both faces rendered, schedule, its exams (`course` = the card's course). */
export function cardDetail(f: CardFacts, all: readonly StudyCard[], history: readonly StudyReview[], resolve: MediaResolver, course?: StudyCourse): CardDetail {
	const { card, state } = f;
	const front = renderFace(card, "front", resolve);
	const back = renderFace(card, "back", resolve);
	return {
		id: card.id,
		courseId: card.courseId,
		course: f.courseName,
		subdeck: card.topic ?? "",
		kind: card.kind,
		fields: card.fields,
		tags: card.tags,
		tier: card.tier ?? null,
		core: card.core,
		paused: f.paused,
		buried: f.buried,
		source: sourceLabel(card, f.pdfName),
		exams: f.exams.map((e) => {
			const inherited = card.inheritedExams?.includes(e.id) ?? false;
			return { id: e.id, name: e.name, date: e.date, inherited, ...(inherited ? { from: inheritedFrom(f) } : {}) };
		}),
		examChoices: examChoices(course),
		...(card.origin.kind === "pdf" && card.origin.page !== undefined ? { page: { jobId: card.origin.jobId, page: card.origin.page } } : {}),
		...(card.origin.kind === "pdf" && card.origin.draftId && card.kind === "cloze" && card.fields.LegendCloze === "1" ? { gapCard: { jobId: card.origin.jobId, cardId: card.origin.draftId } } : {}),
		front: front.html,
		back: back.html,
		split: front.split,
		siblings: siblingsOf(card, all).length,
		state: {
			status: statusOf(f),
			due: state ? state.due : null,
			reps: state?.reps ?? 0,
			lapses: state?.lapses ?? 0,
			interval: state?.scheduledDays ?? 0,
			stability: state?.stability ?? 0,
			difficulty: state?.difficulty ?? 0,
			...(state?.lastReview ? { lastReview: state.lastReview } : {}),
			history: history.map((r) => r.grade),
		},
		createdAt: card.createdAt,
		...(card.editedAt ? { editedAt: card.editedAt } : {}),
		...(f.deletionId !== undefined ? { deleted: true as const } : {}),
	};
}
