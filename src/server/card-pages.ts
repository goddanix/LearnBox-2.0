/**
 * The page view of the Cards screen (Learnbox 2.0, 2026-11): one PDF page of a Create job with the boxes of its cards, and the cards — the
 * ones in the collection, the drafts not adopted yet, the ones adopted once and removed since. Everything is read from the job's page files
 * and the study ledger; nothing is written here.
 */

import { draftToStudyCards, legendPictureOf, studyCardId } from "../core/card-adopt.ts";
import { MASK_VERSION } from "../core/card-media.ts";
import type { CardPageRow, CardPageView } from "../core/contracts/cards.ts";
import type { CardDraft } from "../core/contracts/create-cards.ts";
import { CreateInputError } from "../core/contracts.ts";
import type { StudyCard } from "../core/contracts/study.ts";
import { pageNumbers } from "../core/create.ts";
import { wantsCovers } from "../core/gap-dedupe.ts";
import { StudyInputError } from "../core/study-engine.ts";
import { cardFaces, plainText } from "../core/study-link.ts";
import { requireCards } from "./create-cards.ts";
import { pageImageFile } from "./create-cards-edit.ts";
import { type CreateDeps, defaultCreateDeps } from "./create-shared.ts";

const LINE_CAP = 160;
const oneLine = (html: string): string => {
	const s = plainText(html);
	return s.length > LINE_CAP ? `${s.slice(0, LINE_CAP - 1).trimEnd()}…` : s;
};

const asStudy = (err: unknown): unknown => (err instanceof CreateInputError ? new StudyInputError(err.message, err.status === 404 ? 404 : 400) : err);

/** The Create area refuses with its own error; this screen answers with the Cards screen's. */
export function asStudyError<T>(work: () => T): T {
	try {
		return work();
	} catch (err) {
		throw asStudy(err);
	}
}

/** `asStudyError` for work that is async. */
export async function asStudyErrorAsync<T>(work: () => Promise<T>): Promise<T> {
	try {
		return await work();
	} catch (err) {
		throw asStudy(err);
	}
}

/** The same picture-card ids the study card of a draft has, found in a ledger read once. */
export function studyCardOf(job: { id: string }, draft: CardDraft, studyById: ReadonlyMap<string, StudyCard>): StudyCard | undefined {
	return draft.adopted ? (studyById.get(draft.adopted.cardId) ?? studyById.get(studyCardId(job.id, draft.id))) : undefined;
}

/**
 * The collection's cards of one whole-figure draft, by gap: variant (gap number − 1) → card. Matched by the draft and the gap, not by the
 * card id — a gap taken out in the gap editor moves the later gaps up the list, while their cards keep their ids.
 */
export function gapCardsOf(job: { id: string }, draft: CardDraft, cards: Iterable<StudyCard>): Map<number, StudyCard> {
	const out = new Map<number, StudyCard>();
	for (const c of cards) {
		if (c.origin.kind !== "pdf" || c.origin.jobId !== job.id || c.origin.draftId !== draft.id || c.kind !== "cloze" || c.variant === undefined) continue;
		if (!out.has(c.variant)) out.set(c.variant, c);
	}
	return out;
}

/** A draft whose picture the redraw draws again: a picture mask, or a whole-figure gap card with names covered in its picture. */
export function isRedrawable(draft: CardDraft): boolean {
	if (draft.deleted) return false;
	if (draft.type === "image_occlusion") return true;
	return draft.type === "cloze" && draft.legendCloze === true && (draft.cover !== undefined || wantsCovers(draft));
}

/**
 * A picture card whose pictures were drawn with an older rule than today's — an occlusion with an older mask version, a whole-figure
 * gap card whose covers are still burned into its one picture (they cannot lift when the card is turned) — or whose card in the
 * collection shows other pictures than the page has now (a redraw that was cut short, or put back). Drawing the page again fixes both.
 */
export function maskOutdated(job: { id: string; name: string }, draft: CardDraft, study: StudyCard | undefined): boolean {
	if (draft.type === "cloze") {
		if (!isRedrawable(draft)) return false;
		if (!draft.cover) return true;
		if (!study || study.kind !== "cloze") return false;
		const fresh = draftToStudyCards(draft, { jobId: job.id, jobName: job.name, courseId: study.courseId, at: "" }).find((c) => c.variant === study.variant);
		return Boolean(fresh) && legendPictureOf(fresh!.fields.Text ?? "") !== legendPictureOf(study.fields.Text ?? "");
	}
	if (draft.type !== "image_occlusion" || !draft.questionFile) return false;
	if ((draft.maskV ?? 0) < MASK_VERSION) return true;
	if (!study || study.kind !== "occlusion") return false;
	const [fresh] = draftToStudyCards(draft, { jobId: job.id, jobName: job.name, courseId: study.courseId, at: "" });
	return Boolean(fresh) && (fresh!.fields.QuestionImage !== study.fields.QuestionImage || fresh!.fields.AnswerImage !== study.fields.AnswerImage);
}

/** The value that occurs most (the first of a tie), or undefined for none. */
function mostCommon(values: readonly string[]): string | undefined {
	const counts = new Map<string, number>();
	for (const v of values) counts.set(v, (counts.get(v) ?? 0) + 1);
	let best: string | undefined;
	for (const [v, n] of counts) if (n > (counts.get(best ?? "") ?? 0)) best = v;
	return best;
}

/** The two sides of a card as one line each — of the study card when there is one, else of what adopting the draft would make. */
function sides(draft: CardDraft, study: StudyCard | undefined, jobId: string, jobName: string): { question: string; answer: string } {
	const card =
		study ??
		draftToStudyCards(draft, { jobId, jobName, courseId: "", at: "" })[0] ??
		undefined;
	if (!card) {
		// an occlusion whose pictures were never drawn: its label is all there is
		return { question: draft.type === "image_occlusion" ? oneLine(draft.header) : "", answer: draft.type === "image_occlusion" ? oneLine(draft.label) : "" };
	}
	const { front, back } = cardFaces(card);
	return { question: oneLine(front), answer: oneLine(back) };
}

/**
 * One page of a cards job: `page` must be one the job has a rendered picture of. `pages` is the list of such pages (what the arrows walk).
 * Deleted drafts are left out; an adopted draft whose study card is gone (the learner deleted it) is "removed", not "mine".
 */
export function getCardPage(input: { job?: unknown; page?: unknown }, deps: CreateDeps = defaultCreateDeps()): CardPageView {
	return asStudyError(() => {
		if (typeof input.job !== "string" || input.job === "") throw new StudyInputError("A job id is required", 400);
		const page = Number(input.page);
		if (!Number.isInteger(page) || page < 1) throw new StudyInputError("A page number is required", 400);
		const job = requireCards(input.job, deps);
		pageImageFile(job.id, page, deps); // 404 for a page that is unknown or not processed yet

		const pages = pageNumbers(job).filter((n) => {
			try {
				pageImageFile(job.id, n, deps);
				return true;
			} catch {
				return false;
			}
		});
		const result = deps.create.readCardPage(job.id, page);
		const studyById = new Map(deps.study.readCards().map((c) => [c.id, c]));

		let jobMasks = 0;
		let jobOutdated = 0;
		for (const n of pageNumbers(job)) {
			for (const draft of deps.create.readCardPage(job.id, n)?.cards ?? []) {
				if (!isRedrawable(draft)) continue;
				jobMasks++;
				if (maskOutdated(job, draft, studyCardOf(job, draft, studyById))) jobOutdated++;
			}
		}

		const cards: CardPageRow[] = [];
		const mine: StudyCard[] = [];
		for (const draft of result?.cards ?? []) {
			if (draft.deleted) continue;
			const study = studyCardOf(job, draft, studyById);
			if (study) mine.push(study);
			const fate: CardPageRow["fate"] = study ? "mine" : draft.adopted ? "removed" : "draft";
			const { question, answer } = sides(draft, study, job.id, job.name);
			const occlusion = draft.type === "image_occlusion";
			cards.push({
				id: draft.id,
				number: cards.length + 1,
				type: draft.type,
				tier: draft.tier,
				question,
				answer,
				fate,
				studyCardId: study?.id ?? null,
				sourceBox: !occlusion ? (draft.sourceBbox ?? null) : null,
				maskBox: occlusion ? (draft.boxes[0] ?? null) : null,
				figureBox: occlusion ? draft.figureBbox : (draft.image?.bbox ?? null),
				outdated: maskOutdated(job, draft, study),
				gaps: draft.type === "cloze" && draft.legendCloze === true && Boolean(draft.image),
			});
		}
		return {
			jobId: job.id,
			jobName: job.name,
			page,
			pages,
			imageUrl: `/api/create/jobs/${encodeURIComponent(job.id)}/pages/${page}/image`,
			topic: result?.topic ?? job.pages[String(page)]?.topic ?? "",
			skipped: result?.skip ?? false,
			cards,
			outdated: cards.filter((c) => c.outdated).length,
			masks: (result?.cards ?? []).filter(isRedrawable).length,
			jobMasks,
			jobOutdated,
			defaults: (() => {
				const courseId = mostCommon(mine.map((c) => c.courseId)) ?? job.courseId ?? "";
				return courseId === "" ? null : { courseId, subdeck: mostCommon(mine.filter((c) => c.courseId === courseId).map((c) => c.topic ?? "").filter(Boolean)) ?? job.subdeck ?? "" };
			})(),
		};
	});
}
