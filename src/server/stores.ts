/**
 * THE COMPOSITION ROOT for storage — the single place concrete store
 * adapters are wired. Everything else (core, services, agents) codes against
 * the port types in core/ports.ts and receives instances through this
 * module. Swapping the fs adapter for SQLite later changes exactly this
 * file (and the adapter implementations in src/store/).
 */

import { chatStore } from "../store/chats.ts";
import { createStore } from "../store/create.ts";
import { deletionLog } from "../store/deletions.ts";
import { graphStore } from "../store/graph.ts";
import { jobStore } from "../store/jobs.ts";
import { libraryStore } from "../store/library.ts";
import { settingsStore } from "../store/settings.ts";
import { studyStore as plainStudyStore } from "../store/study.ts";
import { resolveSettings, type EffectiveSettings } from "../core/settings-resolution.ts";
import { inheritingStudyStore } from "./exam-inheritance.ts";

/** The study ledgers; every card written through it carries the exams of the PDF or lesson it was made from (server/exam-inheritance.ts). */
const studyStore = inheritingStudyStore(plainStudyStore, { create: createStore, library: libraryStore, chats: chatStore });

/** The wired adapters. Satisfies core/graph.ts's GraphDeps structurally. */
export const stores = {
	chatStore,
	createStore,
	deletionLog,
	graphStore,
	jobStore,
	libraryStore,
	settingsStore,
	studyStore,
};

export type Stores = typeof stores;

/**
 * The resolved view of the settings record (core/settings-resolution.ts):
 * every knob concrete over its factory default — EXCEPT MODELS (BYOK all
 * the way down, owner 2026-09-22): no factory pins exist, so unset model
 * slots resolve to null and per-need refusal gates fire downstream. Read
 * fresh on every call — the record is a small file and turns are rare, so
 * no caching layer (stale toggles after a settings PUT would be worse).
 */
export function effectiveSettings(): EffectiveSettings {
	return resolveSettings(settingsStore.readSettings());
}
