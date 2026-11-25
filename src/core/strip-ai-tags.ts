/**
 * The tags Claude invented (Learnbox 2.0, 2026-11): until then every PDF card got 0–3 topic keywords of Claude's choosing (166 different
 * ones across 4433 cards in the first collection), which cluttered the tag list. Cards of a PDF run now carry only the tag that says where
 * they came from (`Create::<PDF>::S<page>`, `Create::Process`) and, on a vocabulary sheet, its type tag; the topic is the run's one subdeck.
 * This is the rule for the cards made before — PURE; src/server/strip-ai-tags.ts applies it to the ledger.
 */

import { VOCAB_TAG } from "./contracts/create-cards.ts";
import type { StudyCard } from "./contracts/study.ts";

/** A tag that stays on a PDF card: where it came from (`Create::…`) or the vocabulary type. Every other tag of a PDF card was Claude's. */
export const isKeptPdfTag = (tag: string): boolean => tag.startsWith("Create::") || tag === VOCAB_TAG;

/**
 * The PDF card without Claude's tags; null when it has none (and for every card of another origin: Anki, lesson, graph and hand-made
 * cards keep their tags). `editedAt` is NOT stamped: this is housekeeping, not an edit the learner made.
 */
export function withoutInventedTags(card: StudyCard): StudyCard | null {
	if (card.origin.kind !== "pdf") return null;
	const tags = card.tags.filter(isKeptPdfTag);
	return tags.length === card.tags.length ? null : { ...card, tags };
}
