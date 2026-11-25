/**
 * Take the tags Claude invented off the PDF cards of the study ledger (Learnbox 2.0; scripts/strip-ai-tags.ts is the command line).
 * The rule is core/strip-ai-tags.ts. Without `apply` this only counts and changes nothing. With it: it refuses while the desktop app is
 * running on the data folder, copies cards.jsonl into the backup folder (which must be new or empty) and checks the copy, appends the
 * changed cards the way every other edit does (the last line of a card wins) and reads the ledger back to check the result.
 */

import * as fs from "node:fs";
import * as path from "node:path";
import { withoutInventedTags } from "../core/strip-ai-tags.ts";
import type { StudyCard } from "../core/contracts/study.ts";
import { createStudyStore, type StudyFiles } from "../store/study.ts";
import { appIsRunning } from "./anki-reset.ts";

export interface StripTagsOptions {
	dataDir: string;
	apply: boolean;
	backupDir: string;
}

export interface StripTagsReport {
	/** Live cards, and how many of them came from a PDF. */
	cards: number;
	pdfCards: number;
	/** PDF cards that carry tags Claude invented, and how many different tags those are (the tags, most used first). */
	changedCards: number;
	removedTags: Array<{ tag: string; count: number }>;
	applied: boolean;
	backupDir?: string;
}

export const studyFilesOf = (dataDir: string): StudyFiles => ({
	courses: path.join(dataDir, "study", "courses.jsonl"),
	cards: path.join(dataDir, "study", "cards.jsonl"),
	reviews: path.join(dataDir, "study", "reviews.jsonl"),
});

/** The cards that change and what goes (counted), worked out from the cards alone. */
export function planStripTags(cards: readonly StudyCard[]): { changes: StudyCard[]; report: Omit<StripTagsReport, "applied" | "backupDir"> } {
	const changes: StudyCard[] = [];
	const removed = new Map<string, number>();
	for (const card of cards) {
		const next = withoutInventedTags(card);
		if (!next) continue;
		changes.push(next);
		const kept = new Set(next.tags);
		for (const tag of card.tags) if (!kept.has(tag)) removed.set(tag, (removed.get(tag) ?? 0) + 1);
	}
	return {
		changes,
		report: {
			cards: cards.length,
			pdfCards: cards.filter((c) => c.origin.kind === "pdf").length,
			changedCards: changes.length,
			removedTags: [...removed].map(([tag, count]) => ({ tag, count })).sort((a, b) => b.count - a.count || a.tag.localeCompare(b.tag)),
		},
	};
}

export function runStripTags(o: StripTagsOptions): StripTagsReport {
	if (!fs.statSync(o.dataDir, { throwIfNoEntry: false })?.isDirectory()) throw new Error(`data folder not found: ${o.dataDir}`);
	const files = studyFilesOf(o.dataDir);
	const store = createStudyStore(files);
	const { changes, report } = planStripTags(store.readCards());
	if (!o.apply || changes.length === 0) return { ...report, applied: false };

	if (appIsRunning(o.dataDir)) throw new Error("Learnbox 2.0 is running on this data folder; quit it first");
	if (fs.existsSync(o.backupDir) && fs.readdirSync(o.backupDir).length > 0) throw new Error(`backup folder is not empty: ${o.backupDir}`);
	fs.mkdirSync(o.backupDir, { recursive: true });
	const copy = path.join(o.backupDir, "cards.jsonl");
	fs.copyFileSync(files.cards, copy);
	// the copy must be the ledger itself, or nothing is changed
	if (!fs.readFileSync(copy).equals(fs.readFileSync(files.cards))) throw new Error("the backup of cards.jsonl does not match the ledger; nothing was changed");

	store.upsertCards(changes);

	const after = createStudyStore(files).readCards();
	const left = planStripTags(after).report.changedCards;
	if (after.length !== report.cards || left !== 0) {
		throw new Error(`check failed after the change (cards ${after.length}/${report.cards}, still with invented tags: ${left}); the ledger before it is ${copy}`);
	}
	return { ...report, applied: true, backupDir: o.backupDir };
}

export function formatReport(r: StripTagsReport): string {
	const out = [
		`Cards in the ledger: ${r.cards} (${r.pdfCards} from PDFs)`,
		`PDF cards with tags Claude invented: ${r.changedCards} — ${r.removedTags.length} different tags`,
	];
	if (r.removedTags.length > 0) {
		out.push("Most used:", ...r.removedTags.slice(0, 15).map((t) => `  ${String(t.count).padStart(5)}  ${t.tag}`));
		if (r.removedTags.length > 15) out.push(`  … and ${r.removedTags.length - 15} more`);
	}
	out.push(
		"",
		r.applied
			? `Done: the invented tags are off ${r.changedCards} cards (Create:: tags, the vocabulary type tag and the tags of other cards stay).`
			: r.changedCards === 0
				? "Nothing to do."
				: "Nothing was changed (dry run). Quit the app and run again with --apply to do it.",
	);
	if (r.backupDir) out.push(`Ledger backup: ${r.backupDir}`);
	return out.join("\n");
}

export class StripUsageError extends Error {}

export function parseStripArgs(argv: readonly string[], now: Date = new Date()): StripTagsOptions {
	let dataDir: string | undefined;
	let backupDir: string | undefined;
	let apply = false;
	for (let i = 0; i < argv.length; i++) {
		const flag = argv[i]!;
		if (flag === "--apply") {
			apply = true;
			continue;
		}
		const value = argv[++i];
		if (value === undefined || value.startsWith("--")) throw new StripUsageError(`${flag} needs a value`);
		if (flag === "--data-dir") dataDir = path.resolve(value);
		else if (flag === "--backup-dir") backupDir = path.resolve(value);
		else throw new StripUsageError(`unknown option: ${flag}`);
	}
	if (dataDir === undefined) throw new StripUsageError("--data-dir is required");
	const stamp = now.toISOString().replace(/[-:]/g, "").replace(/\..*$/, "").replace("T", "-");
	return { dataDir, apply, backupDir: backupDir ?? path.join(path.dirname(dataDir), `${path.basename(dataDir)}-backup-vor-tag-aufraeumen-${stamp}`, "study") };
}
