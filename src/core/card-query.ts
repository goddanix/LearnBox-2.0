/**
 * The search line of the Cards screen (Learnbox 2.0, 2026-11): Anki's browser search, the part Daniel asked for. PURE — the
 * server runs it over the cards (server/cards.ts), the screen only builds terms with it (the left pane writes into the line).
 *
 *   Always:   free text (a part of any field, any case) · "a phrase" · -not · OR (lowest priority, a space is AND)
 *   Where:    deck:  course or course::subdeck (children included, `*` is a wildcard) · tag: (exact or children) · kind:
 *             exam:  the name of an exam the card belongs to, its own or its PDF's or lesson's (`*` is a wildcard; 2026-12)
 *   Progress: is:new|learn|review|due|suspended|buried   (relearning counts as learn AND review, like Anki)
 *   Archive:  is:archived — the cards in the archive (2026-12). They are in no other search: a part of the line without it never
 *             matches an archived card, so `is:archived OR heart` is the archive plus the hearts that are not archived.
 *   Deleted:  is:deleted — the cards still waiting in Deleted (2026-12), like the archive: in no other search, `is:deleted OR heart` is
 *             the deleted cards plus the live hearts. deletion:<id> — the cards of ONE deletion action (the id of a group in Deleted); a
 *             non-negated `deletion:` also asks for the deleted cards, an unknown id matches nothing. A deleted card that was archived
 *             before counts as deleted only.
 *   Source:   origin:pdf|anki|graph|manual · pdf:<part of the PDF's name> · page:N or page:A-B · tier:1|2|3|none · core
 *   Time:     added:N · edited:N (the last N study days; 1 = today)      Numbers: prop:reps|lapses|ivl <op> N  (= != < <= > >=)
 *
 * Not included: parentheses, regular expressions. A bare `core` is the core-knowledge filter — the WORD core as text is "core".
 * A word with a colon whose key is not an operator (`foo:bar`) is an error, never silently text: a typo must not look like "no match".
 */

import type { StudyCard, StudyCardKind, StudyCardState, StudyExam } from "./contracts/study.ts";
import { addDays, localDay } from "./study-queue.ts";

export type CompareOp = "=" | "!=" | "<" | "<=" | ">" | ">=";
export type CardProp = "reps" | "lapses" | "ivl";
export const IS_VALUES = ["new", "learn", "review", "due", "suspended", "buried", "archived", "deleted"] as const;
export type IsValue = (typeof IS_VALUES)[number];
export type OriginValue = "pdf" | "anki" | "graph" | "manual";
const ORIGINS: readonly OriginValue[] = ["pdf", "anki", "graph", "manual"];
const KINDS: readonly StudyCardKind[] = ["basic", "cloze", "occlusion", "mcq"];

export type QueryTerm =
	| { kind: "text"; text: string }
	| { kind: "deck"; pattern: string }
	| { kind: "tag"; pattern: string }
	| { kind: "exam"; pattern: string }
	| { kind: "card-kind"; value: StudyCardKind }
	| { kind: "is"; value: IsValue }
	| { kind: "deletion"; id: string }
	| { kind: "origin"; value: OriginValue }
	| { kind: "pdf"; pattern: string }
	| { kind: "page"; from: number; to: number }
	| { kind: "tier"; value: 1 | 2 | 3 | "none" }
	| { kind: "core" }
	| { kind: "added"; days: number }
	| { kind: "edited"; days: number }
	| { kind: "prop"; prop: CardProp; op: CompareOp; value: number };

export interface QueryItem {
	term: QueryTerm;
	negate: boolean;
}

/** OR of ANDs: a card matches when it matches every item of at least one clause. No clause = every card. */
export type ParsedQuery = { ok: true; clauses: QueryItem[][] } | { ok: false; error: string };

// ─── parsing ─────────────────────────────────────────────────────────────────

interface Token {
	negate: boolean;
	/** The operator key, lower-case; undefined for free text. */
	key?: string;
	value: string;
	/** A "quoted phrase": never an operator, never `OR`, never `core`. */
	phrase: boolean;
}

const OPERATORS = new Set(["deck", "tag", "exam", "kind", "is", "deletion", "origin", "pdf", "page", "tier", "added", "edited", "prop"]);

function tokenize(input: string): Token[] | { error: string } {
	const out: Token[] = [];
	const n = input.length;
	let i = 0;
	const readQuoted = (): string | null => {
		// `i` is just after the opening quote
		let v = "";
		while (i < n) {
			const c = input[i]!;
			if (c === "\\" && i + 1 < n) {
				v += input[i + 1];
				i += 2;
			} else if (c === '"') {
				i++;
				return v;
			} else {
				v += c;
				i++;
			}
		}
		return null;
	};
	while (i < n) {
		if (/\s/.test(input[i]!)) {
			i++;
			continue;
		}
		let negate = false;
		if (input[i] === "-" && i + 1 < n && !/\s/.test(input[i + 1]!)) {
			negate = true;
			i++;
		}
		if (input[i] === '"') {
			i++;
			const phrase = readQuoted();
			if (phrase === null) return { error: "A quote is not closed" };
			if (phrase.trim() !== "") out.push({ negate, value: phrase, phrase: true });
			continue;
		}
		let word = "";
		while (i < n && !/\s/.test(input[i]!)) {
			if (input[i] === '"' && word.endsWith(":")) {
				i++;
				const v = readQuoted();
				if (v === null) return { error: "A quote is not closed" };
				word += v;
				continue;
			}
			word += input[i];
			i++;
		}
		if (word === "") continue;
		const colon = word.indexOf(":");
		if (colon > 0) {
			const key = word.slice(0, colon).toLowerCase();
			const value = word.slice(colon + 1);
			if (OPERATORS.has(key)) {
				if (value.trim() === "") return { error: `"${key}:" needs a value` };
				out.push({ negate, key, value, phrase: false });
				continue;
			}
			if (/^[a-z]+$/i.test(key)) {
				return { error: `Unknown search "${key}:" — put the text in quotes to search for it` };
			}
		}
		out.push({ negate, value: word, phrase: false });
	}
	return out;
}

const CMP = /^(reps|lapses|ivl)(!=|<=|>=|=|<|>)(\d+(?:\.\d+)?)$/i;

/** One operator token → its term, or the reason it is not valid. */
function operatorTerm(key: string, value: string): QueryTerm | { error: string } {
	const v = value.trim();
	const lower = v.toLowerCase();
	switch (key) {
		case "deck":
			return { kind: "deck", pattern: v };
		case "tag":
			return { kind: "tag", pattern: v };
		case "exam":
			return { kind: "exam", pattern: v };
		case "pdf":
			return { kind: "pdf", pattern: v };
		case "deletion":
			return { kind: "deletion", id: v };
		case "kind": {
			const found = KINDS.find((k) => k === lower);
			return found ? { kind: "card-kind", value: found } : { error: `kind: must be ${KINDS.join(", ")}` };
		}
		case "is": {
			const found = IS_VALUES.find((k) => k === lower);
			return found ? { kind: "is", value: found } : { error: `is: must be ${IS_VALUES.join(", ")}` };
		}
		case "origin": {
			const wanted = lower === "anki-import" ? "anki" : lower;
			const found = ORIGINS.find((k) => k === wanted);
			return found ? { kind: "origin", value: found } : { error: `origin: must be ${ORIGINS.join(", ")}` };
		}
		case "tier":
			if (lower === "none") return { kind: "tier", value: "none" };
			if (lower === "1" || lower === "2" || lower === "3") return { kind: "tier", value: Number(lower) as 1 | 2 | 3 };
			return { error: "tier: must be 1, 2, 3 or none" };
		case "page": {
			const m = /^(\d+)(?:-(\d+))?$/.exec(v);
			if (!m) return { error: "page: must be a number or a range like 3-7" };
			const from = Number(m[1]);
			const to = m[2] === undefined ? from : Number(m[2]);
			return { kind: "page", from: Math.min(from, to), to: Math.max(from, to) };
		}
		case "added":
		case "edited": {
			if (!/^\d+$/.test(v) || Number(v) < 1) return { error: `${key}: must be a whole number of days, 1 or more` };
			return { kind: key, days: Number(v) };
		}
		case "prop": {
			const m = CMP.exec(v);
			if (!m) return { error: "prop: must look like lapses>2 (reps, lapses or ivl with = != < <= > >=)" };
			return { kind: "prop", prop: m[1]!.toLowerCase() as CardProp, op: m[2] as CompareOp, value: Number(m[3]) };
		}
		default:
			return { error: `Unknown search "${key}:"` };
	}
}

/** The search line as terms. An empty line is valid and matches every card. */
export function parseCardQuery(input: string): ParsedQuery {
	const tokens = tokenize(input);
	if (!Array.isArray(tokens)) return { ok: false, error: tokens.error };
	const clauses: QueryItem[][] = [];
	let current: QueryItem[] = [];
	let expectTerm = false; // after an OR
	for (const t of tokens) {
		if (!t.phrase && !t.key && !t.negate && t.value.toLowerCase() === "or") {
			if (current.length === 0) return { ok: false, error: "OR needs a search on both sides" };
			clauses.push(current);
			current = [];
			expectTerm = true;
			continue;
		}
		expectTerm = false;
		if (t.key) {
			const term = operatorTerm(t.key, t.value);
			if ("error" in term) return { ok: false, error: term.error };
			current.push({ term, negate: t.negate });
		} else if (!t.phrase && t.value.toLowerCase() === "core") {
			current.push({ term: { kind: "core" }, negate: t.negate });
		} else {
			current.push({ term: { kind: "text", text: t.value }, negate: t.negate });
		}
	}
	if (expectTerm) return { ok: false, error: "OR needs a search on both sides" };
	if (current.length > 0) clauses.push(current);
	return { ok: true, clauses };
}

// ─── matching ────────────────────────────────────────────────────────────────

/** Everything the matcher needs to know about a card, derived once per request (server/cards.ts builds it). */
export interface CardFacts {
	card: StudyCard;
	courseName: string;
	/** "Course" or "Course::Subdeck". */
	path: string;
	/** The FSRS state from the card's reviews; null = never answered. */
	state: StudyCardState | null;
	paused: boolean;
	buried: boolean;
	/** Learning / review and due now (or by the end of the study day), not paused or buried. */
	due: boolean;
	/** Set for a card that waits in Deleted: the id of the deletion action that put it there (server/cards.ts). */
	deletionId?: string;
	/** The name of the PDF the card came from ("" for any other origin). */
	pdfName: string;
	/** The exams of its course the card belongs to (own and inherited), nearest day first, and their names. */
	exams: StudyExam[];
	examNames: string[];
	/** All the card's fields as lower-case plain text (tags dropped, gaps filled in). */
	text: string;
}

const escapeRe = (s: string): string => s.replace(/[.+?^${}()|[\]\\]/g, "\\$&");

/** A pattern with `*` wildcards as a case-insensitive regular expression. */
function likeRegex(pattern: string, whole: boolean): RegExp {
	const body = pattern.split("*").map(escapeRe).join(".*");
	return new RegExp(whole ? `^${body}$` : body, "i");
}

/** "a::b::c" → ["a", "a::b", "a::b::c"]. */
export function pathPrefixes(path: string): string[] {
	const parts = path.split("::");
	return parts.map((_, i) => parts.slice(0, i + 1).join("::"));
}

function compare(actual: number, op: CompareOp, wanted: number): boolean {
	switch (op) {
		case "=":
			return actual === wanted;
		case "!=":
			return actual !== wanted;
		case "<":
			return actual < wanted;
		case "<=":
			return actual <= wanted;
		case ">":
			return actual > wanted;
		case ">=":
			return actual >= wanted;
	}
}

export interface QueryClock {
	/** The study day "YYYY-MM-DD" (core/study-queue.ts). */
	today: string;
}

const withinDays = (iso: string | undefined, days: number, today: string): boolean =>
	iso !== undefined && !Number.isNaN(Date.parse(iso)) && localDay(new Date(iso)) >= addDays(today, -(days - 1));

function matchesTerm(term: QueryTerm, f: CardFacts, clock: QueryClock): boolean {
	const { card, state } = f;
	switch (term.kind) {
		case "text":
			return term.text.includes("*") ? likeRegex(term.text.toLowerCase(), false).test(f.text) : f.text.includes(term.text.toLowerCase());
		case "deck": {
			const re = likeRegex(term.pattern, true);
			return pathPrefixes(f.path).some((p) => re.test(p));
		}
		case "tag": {
			const re = likeRegex(term.pattern, true);
			return card.tags.some((tag) => pathPrefixes(tag).some((p) => re.test(p)));
		}
		case "exam": {
			const re = likeRegex(term.pattern, true);
			return f.examNames.some((name) => re.test(name));
		}
		case "card-kind":
			return card.kind === term.value;
		case "is":
			switch (term.value) {
				case "new":
					return state === null;
				case "learn":
					return state !== null && (state.phase === 1 || state.phase === 3);
				case "review":
					return state !== null && (state.phase === 2 || state.phase === 3);
				case "due":
					return f.due;
				case "suspended":
					return f.paused;
				case "buried":
					return f.buried;
				case "archived":
					// a deleted card that was archived before counts as deleted only
					return Boolean(card.archivedAt) && f.deletionId === undefined;
				case "deleted":
					return f.deletionId !== undefined;
			}
		case "deletion":
			return f.deletionId !== undefined && f.deletionId === term.id;
		case "origin": {
			const kind = card.origin.kind;
			return term.value === "anki" ? kind === "anki-import" : kind === term.value;
		}
		case "pdf":
			return f.pdfName !== "" && (term.pattern.includes("*") ? likeRegex(term.pattern, false).test(f.pdfName) : f.pdfName.toLowerCase().includes(term.pattern.toLowerCase()));
		case "page": {
			const page = card.origin.kind === "pdf" ? card.origin.page : undefined;
			return page !== undefined && page >= term.from && page <= term.to;
		}
		case "tier":
			return term.value === "none" ? card.tier === undefined : card.tier === term.value;
		case "core":
			return card.core;
		case "added":
			return withinDays(card.createdAt, term.days, clock.today);
		case "edited":
			return withinDays(card.editedAt, term.days, clock.today);
		case "prop": {
			const actual = term.prop === "reps" ? (state?.reps ?? 0) : term.prop === "lapses" ? (state?.lapses ?? 0) : (state?.scheduledDays ?? 0);
			return compare(actual, term.op, term.value);
		}
	}
}

/** Does a clause ask for the archive (`is:archived`, not negated)? Only such a clause can match an archived card. */
const asksForArchive = (items: readonly QueryItem[]): boolean => items.some((i) => !i.negate && i.term.kind === "is" && i.term.value === "archived");

/** Does the search reach into the archive at all? (The server then reads the archived cards too.) */
export function queryAsksForArchive(query: Extract<ParsedQuery, { ok: true }>): boolean {
	return query.clauses.some(asksForArchive);
}

/** Does a clause ask for the deleted cards (`is:deleted` or `deletion:<id>`, not negated)? Only such a clause can match a deleted card. */
const asksForDeleted = (items: readonly QueryItem[]): boolean => items.some((i) => !i.negate && (i.term.kind === "deletion" || (i.term.kind === "is" && i.term.value === "deleted")));

/** Does the search reach into Deleted at all? (The server then reads the cards waiting there too.) */
export function queryAsksForDeleted(query: Extract<ParsedQuery, { ok: true }>): boolean {
	return query.clauses.some(asksForDeleted);
}

/**
 * Does the card match the parsed search? An empty search matches every card that is neither archived nor deleted; an archived one only
 * `is:archived`, a deleted one only `is:deleted` / `deletion:<id>` (a deleted card that was archived before is a deleted one).
 */
export function matchesQuery(query: Extract<ParsedQuery, { ok: true }>, f: CardFacts, clock: QueryClock): boolean {
	const deleted = f.deletionId !== undefined;
	const archived = !deleted && Boolean(f.card.archivedAt);
	if (query.clauses.length === 0) return !archived && !deleted;
	return query.clauses.some((items) => (!archived || asksForArchive(items)) && (!deleted || asksForDeleted(items)) && items.every((item) => matchesTerm(item.term, f, clock) !== item.negate));
}

// ─── terms for the left pane ─────────────────────────────────────────────────

/** Any text as ONE search term: always "a phrase" (never an operator, `OR` or `core`), quotes and backslashes escaped. */
export function phraseTerm(text: string): string {
	return `"${text.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`;
}

/**
 * The Cards search for the archived cards of one subdeck (the Archive screen's "Open in Cards", 2026-12): `is:archived`, the deck — a card
 * with no subdeck is the course without its subdecks — and, while the Archive is searched, the same text as a phrase, so the Cards screen
 * shows exactly the cards the Archive counted.
 */
export function archiveCardsQuery(course: string, subdeck: string, text = ""): string {
	const deck = subdeck !== "" ? `deck:${quoteValue(`${course}::${subdeck}`)}` : `deck:${quoteValue(course)} -deck:${quoteValue(`${course}::*`)}`;
	const t = text.trim();
	return ["is:archived", deck, ...(t !== "" ? [phraseTerm(t)] : [])].join(" ");
}

/**
 * The Cards search for one group of Deleted (the Deleted tab's "Open in Cards", 2026-12): `deletion:<id>`, the group's course as the deck term
 * (none for a group without a course) and, while the Archive is searched and the group is shown partially, the same phrase the archived
 * "Open in Cards" uses, so the Cards screen shows exactly the cards the Archive counted.
 */
export function deletedCardsQuery(deletionId: string, course: string | null, text = ""): string {
	const t = text.trim();
	return [`deletion:${quoteValue(deletionId)}`, ...(course ? [deckTerm(course)] : []), ...(t !== "" ? [phraseTerm(t)] : [])].join(" ");
}

/** A value as the search line needs it: in quotes when it has a space or a quote, or starts with a hyphen. */
export function quoteValue(v: string): string {
	return /[\s"]/.test(v) || v.startsWith("-") ? `"${v.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"` : v;
}

/** `deck:Course` / `deck:"Course::Sub deck"`. */
export const deckTerm = (course: string, subdeck?: string): string => `deck:${quoteValue(subdeck ? `${course}::${subdeck}` : course)}`;
/** A course's cards that are in no subdeck. */
export const unfiledTerm = (course: string): string => `${deckTerm(course)} -deck:${quoteValue(`${course}::*`)}`;
export const tagTerm = (tag: string): string => `tag:${quoteValue(tag)}`;
export const examTerm = (name: string): string => `exam:${quoteValue(name)}`;
export const pdfTerm = (name: string): string => `pdf:${quoteValue(name)}`;

/** The items of a line: split at spaces that are not inside quotes. */
export function splitLine(line: string): string[] {
	const out: string[] = [];
	let cur = "";
	let quoted = false;
	for (let i = 0; i < line.length; i++) {
		const c = line[i]!;
		if (c === "\\" && quoted && i + 1 < line.length) {
			cur += c + line[i + 1];
			i++;
		} else if (c === '"') {
			quoted = !quoted;
			cur += c;
		} else if (/\s/.test(c) && !quoted) {
			if (cur !== "") out.push(cur);
			cur = "";
		} else cur += c;
	}
	if (cur !== "") out.push(cur);
	return out;
}

/**
 * The line with `term` put in: replacing the line (the term alone, or an empty line when it already was), or — with `add` — as
 * further AND items; the same term a second time is taken out again. A term may be several items (`unfiledTerm`).
 */
export function composeQuery(line: string, term: string, add: boolean): string {
	const parts = splitLine(line);
	const wanted = splitLine(term);
	if (!add) return parts.length === wanted.length && wanted.every((w) => parts.includes(w)) ? "" : term;
	if (wanted.every((w) => parts.includes(w))) return parts.filter((p) => !wanted.includes(p)).join(" ");
	return [...parts, ...wanted.filter((w) => !parts.includes(w))].join(" ");
}

/** Is `term` on the line? (The left pane highlights what is active.) */
export function lineHasTerm(line: string, term: string): boolean {
	const parts = splitLine(line);
	return splitLine(term).every((w) => parts.includes(w));
}
