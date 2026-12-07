/**
 * DeletionLog — the fs JSONL adapter for what waits in Deleted (core/contracts/deleted.ts), at config.DELETIONS_FILE (next to cards.jsonl).
 * Append-only, one write per call; a torn last line (a crash mid-append) is skipped on read, like the other JSONL stores. The fold that
 * turns the lines into the list is core/deletions.ts. `createDeletionLog(file)` takes the path so tests run in a temp dir.
 */

import * as crypto from "node:crypto";
import * as fs from "node:fs";
import * as path from "node:path";
import { DELETIONS_FILE } from "../../config.ts";
import type { DeletedRef, DeletionLine } from "../core/contracts/deleted.ts";
import { foldDeletions, readDeletionLine } from "../core/deletions.ts";
import type { DeletionLog } from "../core/ports.ts";

function readLines(file: string): DeletionLine[] {
	let raw: string;
	try {
		raw = fs.readFileSync(file, "utf-8");
	} catch {
		return []; // nothing deleted yet
	}
	const out: DeletionLine[] = [];
	for (const text of raw.split("\n")) {
		if (text.trim() === "") continue;
		try {
			const line = readDeletionLine(JSON.parse(text));
			if (line) out.push(line);
		} catch {
			// torn line: skip
		}
	}
	return out;
}

function append(file: string, line: DeletionLine): void {
	fs.mkdirSync(path.dirname(file), { recursive: true });
	fs.appendFileSync(file, `${JSON.stringify(line)}\n`, "utf-8");
}

const unique = (ids: readonly string[] | undefined): string[] | undefined => (ids && ids.length > 0 ? [...new Set(ids)] : undefined);
const uniqueRefs = (refs: readonly DeletedRef[] | undefined): DeletedRef[] => {
	const seen = new Set<string>();
	return (refs ?? []).filter((r) => !seen.has(r.id) && seen.add(r.id)).map((r) => (r.courseId ? { id: r.id, courseId: r.courseId } : { id: r.id }));
};

export function createDeletionLog(file: string): DeletionLog {
	const takeOff = (kind: "restored" | "purged", items: { cards?: readonly string[]; lessons?: readonly string[]; pdfs?: readonly string[]; quizzes?: readonly string[] }, now: Date) => {
		const cards = unique(items.cards);
		const lessons = unique(items.lessons);
		const pdfs = unique(items.pdfs);
		const quizzes = unique(items.quizzes);
		if (!cards && !lessons && !pdfs && !quizzes) return;
		append(file, { v: 1, kind, at: now.toISOString(), ...(cards ? { cards } : {}), ...(lessons ? { lessons } : {}), ...(pdfs ? { pdfs } : {}), ...(quizzes ? { quizzes } : {}) });
	};
	return {
		logDeleted(input, now = new Date()) {
			const cards = uniqueRefs(input.cards);
			const lessons = uniqueRefs(input.lessons);
			const pdfs = uniqueRefs(input.pdfs);
			const quizzes = uniqueRefs(input.quizzes);
			if (cards.length + lessons.length + pdfs.length + quizzes.length === 0) return null;
			const line: DeletionLine = { v: 1, kind: "deleted", id: `del_${now.getTime().toString(36)}_${crypto.randomUUID().slice(0, 8)}`, at: now.toISOString(), cause: input.cause, cards, lessons, pdfs, quizzes };
			append(file, line);
			return { id: line.id, at: line.at, cause: line.cause, cards, lessons, pdfs, quizzes };
		},
		logRestored: (items, now = new Date()) => takeOff("restored", items, now),
		logPurged: (items, now = new Date()) => takeOff("purged", items, now),
		readEntries: () => foldDeletions(readLines(file)),
	};
}

/** The live log (data/study/deletions.jsonl). */
export const deletionLog: DeletionLog = createDeletionLog(DELETIONS_FILE);
