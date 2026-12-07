/**
 * "Start as new" (Learnbox 2.0, 2026-12): a card brought back from the archive can begin again. A card's learning state is a fold of its
 * reviews (fsrs.ts), so beginning again is a line on the CARD, not a change of the ledger: `resetAt`. The reviews from before it stop counting
 * for the card's schedule, its weak-spot count and what the learner is shown (study-queue.ts `groupReviews` leaves them out). They are not
 * deleted: the ledger keeps every one, the retention statistics still read them, and taking `resetAt` off again (the Undo) gives the old state
 * back. A review the phone answered before it heard of the reset is older than `resetAt` too, so it does not count either. PURE.
 */

import type { StudyCard, StudyReview } from "./contracts/study.ts";

/** The card begun again from `now`: reviews from before this moment do not count for it any more. Stamped `editedAt` like every card change. */
export function cardStartedAsNew(card: StudyCard, now: Date): StudyCard {
	const at = now.toISOString();
	return { ...card, resetAt: at, editedAt: at };
}

/** The card with its earlier progress back (the Undo of "Start as new"): `resetAt` is taken off, the reviews it hid count again. */
export function cardProgressBack(card: StudyCard, now: Date): StudyCard {
	const { resetAt: _drop, ...rest } = card;
	return { ...rest, editedAt: now.toISOString() };
}

/** When each begun-again card began (ms), by card id. Cards that were never reset are not in it; a `resetAt` that is not a date is ignored. */
export function resetTimes(cards: readonly Pick<StudyCard, "id" | "resetAt">[]): Map<string, number> {
	const since = new Map<string, number>();
	for (const c of cards) {
		if (!c.resetAt) continue;
		const at = Date.parse(c.resetAt);
		if (Number.isFinite(at)) since.set(c.id, at);
	}
	return since;
}

/** Does this review still count for the card's schedule? Not when it is older than the card's `resetAt`. */
export function reviewCounts(card: Pick<StudyCard, "resetAt">, review: Pick<StudyReview, "at">): boolean {
	if (!card.resetAt) return true;
	const from = Date.parse(card.resetAt);
	return !Number.isFinite(from) || Date.parse(review.at) >= from;
}
