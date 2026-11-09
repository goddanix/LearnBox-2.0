/**
 * The language rule every sub-agent and server-owned prompt carries (Learnbox 2.0, 2026-11): the whole application
 * writes in English, whatever language the learner, the lecture or the sources use. The teaching, practice and prober
 * agents get the same rule from prompts/shared/12-domain.md; Create's per-job language option (cards, questions) is its
 * own setting and defaults to English.
 */
export const ENGLISH_RULE =
	"Language: write everything you produce in English, whatever language the learner, the lecture or the sources use. " +
	"Quote the original wording only where the exact words matter, and keep standard technical terms (Latin and anatomical ones included) in their usual form.";

/** A system prompt with the English rule appended. */
export function withEnglishRule(prompt: string): string {
	return `${prompt}\n\n${ENGLISH_RULE}`;
}
