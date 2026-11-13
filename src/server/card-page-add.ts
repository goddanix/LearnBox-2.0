/**
 * A card made by hand on a PDF page of the Cards screen's page view (Learnbox 2.0, 2026-11): a question/answer card (also both ways) or a
 * picture mask drawn over an area of the page, added to the page's Create job (`addManualCard`, the same card the focus screen's "add a card"
 * makes) and taken into the collection at once (`adoptCards`) — in the course and subdeck the learner picked, source "<PDF> · p. n".
 */

import type { CardPageAdded } from "../core/contracts/cards.ts";
import { StudyInputError } from "../core/study-engine.ts";
import { asStudyErrorAsync } from "./card-pages.ts";
import { repoint } from "./card-redraw.ts";
import { adoptCards, type CardsDeps, defaultCardsDeps, requireCards } from "./create-cards.ts";
import { addManualCard, pageImageFile } from "./create-cards-edit.ts";
import { resolveSubdeck } from "./study.ts";

/** What of the request is the card itself (the rest says where it goes). */
const CARD_KEYS = ["type", "front", "back", "tier", "label", "bbox", "figure", "extra", "tags", "header", "hint"] as const;

export function addPageCard(input: Record<string, unknown>, deps: CardsDeps = defaultCardsDeps()): Promise<CardPageAdded> {
	return asStudyErrorAsync(async () => {
		if (typeof input.job !== "string" || input.job === "") throw new StudyInputError("A job id is required", 400);
		const page = Number(input.page);
		if (!Number.isInteger(page) || page < 1) throw new StudyInputError("A page number is required", 400);
		if (typeof input.course !== "string" || input.course === "") throw new StudyInputError("A course is required", 400);
		const job = requireCards(input.job, deps);
		pageImageFile(job.id, page, deps); // 404 for a page that is unknown or not processed yet
		const courseId = input.course;
		if (!deps.study.readCourses().some((c) => c.id === courseId)) throw new StudyInputError("Unknown course", 404);
		const subdeck = input.subdeck === undefined || input.subdeck === null || input.subdeck === "" ? undefined : resolveSubdeck(courseId, input.subdeck, { store: deps.study, mediaDir: deps.studyMediaDir });

		const payload = Object.fromEntries(CARD_KEYS.filter((k) => input[k] !== undefined).map((k) => [k, input[k]]));
		const pageCards = await addManualCard(job.id, page, payload, deps);
		const draft = pageCards.at(-1)!;
		const result = adoptCards(job.id, { courseId, cardIds: [draft.id], ...(subdeck ? { subdeck } : {}) }, deps);
		if (result.adopted !== 1) throw new StudyInputError("The card was added to the page but could not be taken into your collection", 400);

		const made = deps.study.readCards().filter((c) => c.origin.kind === "pdf" && c.origin.jobId === job.id && c.origin.draftId === draft.id);
		// a new mask on a figure can change the pictures of the cards that share it (the "all masks" mode): the collection's cards follow
		const redrawn: CardPageAdded["redrawn"] = [];
		if (draft.type === "image_occlusion") repoint(job, deps.create.readCardPage(job.id, page)!, deps, deps.now().toISOString(), redrawn);
		return { id: draft.id, cardIds: made.map((c) => c.id), courseId, subdeck: made[0]?.topic ?? "", redrawn };
	});
}
