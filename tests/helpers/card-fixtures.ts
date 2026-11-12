/**
 * A small collection for the Cards screen's tests: two courses, a handful of cards of every origin and kind, and review lines that
 * leave them in different states. Times are relative to NOW so the study day never matters.
 */
import type { StudyCard, StudyCourse, StudyReview } from "../../src/core/contracts/study.ts";

/** A Thursday morning, local time. */
export const NOW = new Date(2026, 10, 12, 10, 0, 0);
const at = (minutesBefore: number): string => new Date(NOW.getTime() - minutesBefore * 60_000).toISOString();
const DAY = 24 * 60;

export const course = (id: string, name: string, over: Partial<StudyCourse> = {}): StudyCourse => ({ id, name, bufferDays: 5, createdAt: at(200 * DAY), ...over });

export const card = (id: string, over: Partial<StudyCard> = {}): StudyCard => ({
	id,
	courseId: "anatomy",
	kind: "basic",
	fields: { Front: `Q ${id}`, Back: `A ${id}` },
	tags: [],
	core: false,
	origin: { kind: "manual" },
	createdAt: at(30 * DAY),
	...over,
});

export const review = (cardId: string, minutesBefore: number, grade: StudyReview["grade"]): StudyReview => ({ cardId, at: at(minutesBefore), grade });

export const COURSES: StudyCourse[] = [course("anatomy", "Anatomy"), course("physio", "Physiology")];

export const CARDS: StudyCard[] = [
	// an Anki card: reviewed, with one lapse
	card("c1", {
		topic: "Heart",
		fields: { Front: "What pumps blood?", Back: "The <b>heart</b>", Extra: "", Source: "" },
		tags: ["Anki::Cardio", "Exam::Ch1"],
		origin: { kind: "anki-import", noteId: 11 },
		createdAt: at(120 * DAY),
	}),
	// a PDF cloze, two gaps = two cards of one draft, tier 1
	card("c2", {
		topic: "Heart",
		kind: "cloze",
		fields: { Text: "The {{c1::aorta}} leaves the {{c2::left ventricle}}", Extra: "" },
		variant: 0,
		tags: ["Create::Lecture_1::S004"],
		core: true,
		tier: 1,
		origin: { kind: "pdf", jobId: "j1", page: 4, draftId: "d1" },
		createdAt: at(10 * DAY),
	}),
	card("c3", {
		topic: "Heart",
		kind: "cloze",
		fields: { Text: "The {{c1::aorta}} leaves the {{c2::left ventricle}}", Extra: "" },
		variant: 1,
		tags: ["Create::Lecture_1::S004"],
		core: true,
		tier: 1,
		origin: { kind: "pdf", jobId: "j1", page: 4, draftId: "d1" },
		createdAt: at(10 * DAY),
	}),
	// paused, tier 3, made by hand
	card("c4", { topic: "Lungs", suspended: true, tier: 3, createdAt: at(2 * DAY), editedAt: at(60) }),
	// another course, no subdeck, buried until tomorrow
	card("c5", { courseId: "physio", tier: 2, buriedUntil: "2026-11-13", fields: { Front: "What is the GFR?", Back: "About 120 ml/min" } }),
	card("c6", {
		courseId: "physio",
		topic: "Kidney",
		kind: "mcq",
		fields: { Question: "Which hormone raises BP?", OptionA: "Renin", OptionB: "Insulin", OptionC: "", OptionD: "", Correct: "A", Explanation: "RAAS" },
		tags: ["Exam::Ch1"],
		origin: { kind: "graph", nodeId: "n1" },
		createdAt: at(1 * DAY),
	}),
	// image occlusion from a PDF page 12
	card("c7", {
		topic: "Heart",
		kind: "occlusion",
		fields: { Header: "Label the heart", QuestionImage: '<img src="q.png">', AnswerImage: '<img src="a.png">', Answer: "Left atrium", Extra: "", Source: "" },
		origin: { kind: "pdf", jobId: "j1", page: 12, draftId: "d2" },
		createdAt: at(10 * DAY),
	}),
];

export const REVIEWS: StudyReview[] = [
	// c1: learned a hundred days ago, a lapse a day later, now overdue
	review("c1", 100 * DAY, 3),
	review("c1", 100 * DAY - 15, 3),
	review("c1", 99 * DAY, 1),
	review("c1", 99 * DAY - 15, 3),
	// c2: answered "Again" five minutes ago: learning, due again within a minute or two
	review("c2", 5, 1),
];

export const JOB_NAMES = new Map([["j1", "Cardio Lecture 1.pdf"]]);
