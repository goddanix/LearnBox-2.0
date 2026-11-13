/**
 * The page view of the Cards screen (Learnbox 2.0, 2026-11): one PDF page of a Create job with the boxes of its cards, and the cards — the
 * ones in the collection, the drafts not adopted yet, the ones adopted once and removed since. Everything is read from the job's page files
 * and the study ledger; nothing is written here.
 */

import { draftToStudyCards, studyCardId } from "../core/card-adopt.ts";
import { MASK_VERSION } from "../core/card-media.ts";
import type { CardPageRow, CardPageView } from "../core/contracts/cards.ts";
import type { CardDraft } from "../core/contracts/create-cards.ts";
import { CreateInputError } from "../core/contracts.ts";
import type { StudyCard } from "../core/contracts/study.ts";
import { pageNumbers } from "../core/create.ts";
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

/** The Create area refuses with its own error; this screen answers with the Cards screen's. */
export function asStudyError<T>(work: () => T): T {
	try {
		return work();
	} catch (err) {
		if (err instanceof CreateInputError) throw new StudyInputError(err.message, err.status === 404 ? 404 : 400);
		throw err;
	}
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

		const cards: CardPageRow[] = [];
		for (const draft of result?.cards ?? []) {
			if (draft.deleted) continue;
			const study = draft.adopted ? studyById.get(draft.adopted.cardId) ?? studyById.get(studyCardId(job.id, draft.id)) : undefined;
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
				outdated: occlusion && Boolean(draft.questionFile) && (draft.maskV ?? 0) < MASK_VERSION,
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
		};
	});
}
