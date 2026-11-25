/**
 * The subdeck of a cards run (Learnbox 2.0, 2026-11): the one topic the learner types into the form ("Subdeck (optional)") is where
 * ALL cards of the run go. Claude invents no topics or tags of its own any more. Older jobs may still hold a list of several topics
 * as their focus: that stays a hint for Claude and files nothing. PURE — the form, the server and the adoption all read it from here.
 */

import { cleanTopics } from "./card-util.ts";

/** What the learner sees when they type more than one topic. */
export const ONE_SUBDECK_MESSAGE = "A run has one subdeck — name one topic, not several.";

/** The topic(s) typed: the clean list, and the reason it cannot be used (more than one), or null. */
export function readRunSubdeck(value: unknown): { topics: string[]; error: string | null } {
	const topics = cleanTopics(value);
	return { topics, error: topics.length > 1 ? ONE_SUBDECK_MESSAGE : null };
}

/** The subdeck a run files its cards under: its focus when that is exactly one topic, else "" (none, or an older job's list of several). */
export const runSubdeck = (focusTopics: readonly string[]): string => (focusTopics.length === 1 ? focusTopics[0]! : "");

/**
 * The subdeck the cards of a run belong to: its own (the one the learner typed), else the PDF's subdeck, else the PDF's name. Where adopted
 * cards go unless another subdeck is chosen, and where the course notes look for the drafts of a run that carry no label of their own.
 */
export const filingSubdeck = (job: { settings: { focusTopics: readonly string[] }; subdeck?: string; name: string }): string => runSubdeck(job.settings.focusTopics) || job.subdeck || job.name;
