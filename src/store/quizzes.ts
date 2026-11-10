/**
 * The practice quiz runs as files (Learnbox 2.0, 2026-11, workflow slice 3): data/quizzes/<run id>.json, one document per run
 * (the questions, the answers, where the writing stands). Read-modify-write, written through a temp file so a crash cannot leave
 * half a document. `createQuizStore(dir)` takes the folder so tests run in a temp dir.
 */

import * as fs from "node:fs";
import * as path from "node:path";
import { PATHS } from "../../config.ts";
import { QUIZ_SCHEMA, type QuizRun } from "../core/contracts/create-quiz.ts";

export interface QuizStore {
	/** A run (null: none by that id, or not a readable run). */
	read(id: string): QuizRun | null;
	/** Every run, newest first; a file that is not a run is left out. */
	list(): QuizRun[];
	/** Save a whole run (a new one or a changed one). */
	write(run: QuizRun): void;
	/** Read-modify-write (synchronous, so no other write interleaves); null when the run does not exist. */
	update(id: string, change: (run: QuizRun) => void): QuizRun | null;
	remove(id: string): void;
}

const SAFE = /^[A-Za-z0-9_-]+$/;
const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

function writeJson(file: string, value: unknown): void {
	fs.mkdirSync(path.dirname(file), { recursive: true });
	const tmp = `${file}.tmp`;
	fs.writeFileSync(tmp, JSON.stringify(value, null, 1), "utf8");
	fs.renameSync(tmp, file);
}

/** A parsed file as a run, or null: the stamp must be ours (a newer one is refused, like the job records) and the parts must have their shapes. */
function asRun(parsed: unknown): QuizRun | null {
	if (!isRecord(parsed) || parsed.v !== QUIZ_SCHEMA) return null;
	if (typeof parsed.id !== "string" || typeof parsed.courseId !== "string" || !isRecord(parsed.scope) || !Array.isArray(parsed.questions) || !isRecord(parsed.batches)) return null;
	return parsed as unknown as QuizRun;
}

export function createQuizStore(root: string): QuizStore {
	const fileOf = (id: string) => {
		if (!SAFE.test(id)) throw new Error("invalid quiz id");
		return path.join(root, `${id}.json`);
	};
	const read = (id: string): QuizRun | null => {
		try {
			return asRun(JSON.parse(fs.readFileSync(fileOf(id), "utf8")));
		} catch {
			return null;
		}
	};
	return {
		read,
		list() {
			let names: string[];
			try {
				names = fs.readdirSync(root);
			} catch {
				return [];
			}
			return names
				.filter((n) => n.endsWith(".json"))
				.flatMap((n) => {
					const run = read(n.slice(0, -".json".length));
					return run ? [run] : [];
				})
				.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
		},
		write(run) {
			writeJson(fileOf(run.id), run);
		},
		update(id, change) {
			const run = read(id);
			if (!run) return null;
			change(run);
			writeJson(fileOf(id), run);
			return run;
		},
		remove(id) {
			fs.rmSync(fileOf(id), { force: true });
		},
	};
}

/** The live store (data/quizzes/*). */
export const quizStore: QuizStore = createQuizStore(PATHS.quizzes);
