/**
 * THE SERVER-SIDE SURFACE — the only src module (besides the core barrel)
 * that app/ may import. Route handlers and server components come through
 * here; nothing under app/ touches src/store or src/agent directly.
 */

export * from "./chat-handler.ts";
export * from "./events-stream.ts";
export * from "./chats.ts";
export * from "./graph.ts";
export { NotesImportError } from "../agent/subagents/extraction.ts";
export * from "./commit-positions.ts";
export * from "./jobs.ts";
export * from "./library.ts";
export * from "./lecture-figures.ts";
export * from "./mobile.ts";
export * from "./phone-deck.ts";
export * from "./phone-lessons.ts";
export * from "./phone-sync.ts";
export * from "./study.ts";
export * from "./exams.ts";
export * from "./exam-archive.ts";
export * from "./course-archive.ts";
export * from "./cards.ts";
export * from "./archive.ts";
export * from "./deleted.ts";
export * from "./card-pages.ts";
export * from "./card-redraw.ts";
export * from "./card-gaps.ts";
export * from "./card-page-add.ts";
export * from "./library-course.ts";
export * from "./study-link.ts";
export * from "./today.ts";
export * from "./create.ts";
export * from "./create-cards.ts";
export * from "./create-cards-edit.ts";
export * from "./create-lesson.ts";
export * from "./create-courses.ts";
export * from "./create-notes.ts";
export * from "./create-vault.ts";
export * from "./create-audio.ts";
export * from "./create-quiz.ts";
export * from "./create-legacy.ts";
export * from "./create-migrate.ts";
export * from "./anki-import.ts";
export * from "./apkg-export.ts";
export * from "./stores.ts";
export { readRenderSettings, writeRenderSettings } from "../store/render-settings.ts";
// The settings record + prompt overrides (settings-storage wave, 2026-09-19).
// The *Record aliases keep the app/api/settings routes explicit about which
// seam they touch (the raw record, not the chat-section convenience view).
export {
	readSettings as readSettingsRecord,
	writeSettings as writeSettingsRecord,
	settingsStore,
} from "../store/settings.ts";
export { promptOverrides } from "../store/prompt-overrides.ts";
export { isValidSegmentPath } from "../core/prompt-segments.ts";
// The canonical segment discovery/resolution lives in the agent layer
// (composition is an agent concern); the barrel re-exports it for the
// routes — server→agent is the lawful direction (chat-handler precedent).
export { effectivePromptSegments, allSegmentPaths, readPromptOverride } from "../agent/prompt-segments.ts";

// The auth/keys composition (auth-keys wave, 2026-09-19): the curated
// key catalog + the env-reflecting store behind GET/PUT/DELETE /api/keys.
// Importing this module runs the idempotent boot fill-gap — every consumer
// keeps its plain process.env reads (that seam is the point).
export * from "./keys.ts";
export * from "./search.ts";
export { authStore } from "../store/auth.ts";
export * from "./settings-body.ts";
export * from "./turn-liveness.ts";
export * from "./turn-runs.ts";
export * from "./dismissal-park.ts";
export * from "./compaction.ts";
export { runPiTurn, piTurnResponse, type PiTurnHandle, type PiTurnSpec } from "./pi/ui-stream.ts";
export * from "./observability.ts";
export * from "./model-catalog.ts";
export { subscriptionControlsResponse, subscriptionBrowserResponse } from "./web-subscription-http.ts";
export { sessionCost } from "./pricing.ts";
