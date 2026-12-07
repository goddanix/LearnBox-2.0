/**
 * Storage ports (the hexagonal seams — vision §1 "storage stays swappable").
 *
 * One port per ENTITY, with domain operations — never one generic
 * key/value interface. Core and the service layer that orbits it code
 * against these types only; concrete adapters live in src/store/ (fs
 * JSON/JSONL today, SQLite drop-in later) and are wired exactly once, in
 * the composition root (src/server/stores.ts). Dependencies point one way:
 * adapters may import core; core NEVER imports an adapter.
 */

import type { LhMessage } from "./native-messages.ts";
import type {
	ChatRecord,
	ChatSettings,
	ChatSummary,
	CreateJob,
	McqPageResult,
	GraphChain,
	GraphNode,
	JobKind,
	JobRecord,
	LectureSource,
	ExtractionRunUsage,
	PlanTree,
	Position,
	CoverageEntry,
	SessionCheckpoint,
	StudyCard,
	StudyCourse,
	StudyReview,
	TurnUsage,
	NotesSource,
} from "./contracts.ts";
import type { DeletedRef, DeletionCause, DeletionEntry } from "./contracts/deleted.ts";
import type { CardPageResult, DedupeCache } from "./contracts/create-cards.ts";
import type { LessonPageResult } from "./contracts/create-lesson.ts";
import type { MobileConfig, MobileDevice } from "./contracts/mobile.ts";
import type { PageLayout } from "./contracts/page-layout.ts";
import type { UserSettings } from "./settings.ts";

// ─── ChatStore — the session record's home (data/chats) ─────────────────────

export interface ChatStore {
	/** Create a session record (persisted immediately). */
	/** Create a session record; kind "practice" marks a practice session
	 *  (absent = teach, the default). `link` stamps the study course and the
	 *  flashcards the lesson starts from (Learnbox 2.0, Slice 9). */
	createChat(title: string, kind?: "practice", link?: { courseId?: string; cardIds?: string[]; subdeck?: string }): ChatRecord;
	/** The full record, or null if unknown id / corrupt file. */
	getChat(id: string): ChatRecord | null;
	/** All sessions, newest activity first (the sidebar's list view). */
	listChats(): ChatSummary[];
	/** Persist the full native message list (the record IS the agent
	 * state — Wave B, owner-approved 2026-09-26). */
	saveMessages(id: string, messages: LhMessage[]): void;
	/** Persist the session plan tree (plan tools call this in execute). */
	saveTree(id: string, tree: PlanTree): void;
	/** Append one usage entry to the record's turn log (the money channel,
	 * 2026-09): idempotent per turn id — each request carries its own, so
	 * a turn persisted twice appends once while continuation turns (which
	 * share a response message id) each keep their usage. */
	appendTurnUsage(id: string, entry: TurnUsage): void;
	/** Append one extraction-run usage entry — idempotent per startedAt. */
	appendExtractionUsage(id: string, entry: ExtractionRunUsage): void;
	/** Persist the per-chat model/thinking settings (the model control).
	 *  Replace-whole: the picker sends the complete settings object. */
	saveSettings(id: string, settings: ChatSettings): void;
	/** Rename a session (the header's click-to-edit title, 2026-09-17).
	 * Like saveSettings: a rename is NOT conversation activity — updatedAt
	 * stays put, so sidebar order never churns on a rename. */
	renameChat(id: string, title: string): ChatRecord;
	/** Set (or clear, with null) the study course a session belongs to. Like a
	 *  rename it is NOT conversation activity: updatedAt stays put. */
	setChatCourse(id: string, courseId: string | null): ChatRecord;
	/** Set the exams the lesson is for (2026-12; an empty list clears them). Not conversation activity: updatedAt stays put. */
	setChatExams(id: string, exams: readonly string[]): ChatRecord;
	/** Set or take back the learner's "done" tick on a lesson (it leaves the Today plan). Not conversation activity: updatedAt stays put. */
	setChatDone(id: string, done: boolean): ChatRecord;
	/** Put a lesson in the archive, or take it back out (Learnbox 2.0, 2026-11). Not conversation activity: updatedAt stays put.
	 *  `byExam`: the exam whose archiving puts it there (2026-12, `archivedByExam`); taking it back out clears that too. */
	setChatArchived(id: string, archived: boolean, byExam?: string): ChatRecord;
	/** Move a lesson to Deleted (stamped; deleting twice keeps the first stamp), or bring it back (2026-12). Not conversation activity: updatedAt
	 *  stays put. The record and its knowledge in the graph are kept; only "delete for good" (`deleteChat`) removes them. */
	setChatDeleted(id: string, deleted: boolean): ChatRecord;
	/** Remember flashcards made from this lesson (ids added to `madeCardIds`, once each; Slice 9c).
	 *  Like a rename it is not conversation activity: updatedAt stays put. Null for an unknown id. */
	linkCards(id: string, cardIds: readonly string[]): ChatRecord | null;
	/** Delete the session record entirely (session-deletion wave 6, owner
	 *  2026-09-22). False when the id is unknown. The graph-ledger purge and
	 *  job cleanup are the caller's choreography (core/graph-deletion.ts +
	 *  the DELETE route), not the store's. */
	deleteChat(id: string): boolean;
}

// ─── GraphStore — the append-only evidence ledgers (data/graph) ──────────────
// Chains are the stored truth (owner, 2026-09-30): nodes + reasoning
// chains; edges are a DERIVED view (core/graph.ts) and never touch this
// seam. Reads return the raw append-order lines; merging chain assertions
// by (premises, conclusion) is DERIVED in core/graph.ts — the store never
// decides. The extraction pipeline is the sole writer; this read surface
// stays.

export interface GraphStore {
	/** Append one GraphNode (ids are unique — no merging needed). */
	appendNode(node: GraphNode): void;
	/** Raw node lines in append order. */
	readNodes(): GraphNode[];

	/** Append one chain ASSERTION (a second session asserting the same
	 *  (premises, conclusion) appends another line; readers merge). */
	appendChain(assertion: GraphChain): void;
	readChains(): GraphChain[];

	/** Append one emission checkpoint. */
	appendCheckpoint(checkpoint: SessionCheckpoint): void;
	readCheckpoints(): SessionCheckpoint[];
	/** Message-granular extraction coverage (vision-extraction-coverage.md):
	 *  append-only; one line per covered message. The chat-extraction
	 *  checkpoint — "uncovered" is derived from these, never tracked. */
	appendCoverage(entry: CoverageEntry): void;
	readCoverage(): CoverageEntry[];

	/** Append one cluster-naming run's usage (graph-global money channel) —
	 *  idempotent per startedAt. */

	/** Upsert one imported-notes source record (config.SOURCES_FILE — a
	 *  JSON map, not a ledger; an upsert keeps the existing usage log). */
	upsertSource(source: NotesSource): void;
	/** Every notes source record, by id order-insensitive. */
	readSources(): NotesSource[];
	/** Append one run's usage to a source record — idempotent per
	 *  startedAt, mirroring ChatRecord.extractions. */
	appendSourceUsage(id: string, entry: ExtractionRunUsage): void;

	/** The layout ledger (config.POSITIONS_FILE): nodeId → resting {x,y}.
	 *  WRITTEN ONLY by the incremental settle after a merge (core/layout.ts
	 *  settleGraphLayout) — read-only for everything else. */
	readPositions(): Record<string, Position>;
	/** Replace the whole ledger (the settle is a full-graph computation). */
	writePositions(positions: Record<string, Position>): void;

	/** THE DESTRUCTIVE SEAM (session-deletion wave 6, owner 2026-09-22 —
	 *  the first non-append operation on these ledgers): atomically
	 *  replace the full contents of any subset of the six rewritable
	 *  ledgers. Each provided array is written to a temp file and renamed
	 *  over the ledger (crash-safe: a torn write never replaces the
	 *  original); absent keys leave their ledger untouched. The pure
	 *  computation is core/graph-deletion.ts — the store only makes the
	 *  replacement atomic. */
	rewriteLedgers(next: {
		nodes?: GraphNode[];
		chains?: GraphChain[];
		coverage?: CoverageEntry[];
		checkpoints?: SessionCheckpoint[];
	}): void;
}

// ─── JobStore — background sub-agent jobs (data/jobs) ─────────────────────────

export interface CreateJobInit {
	kind: JobKind;
	chatId: string;
	toolCallId: string;
	/** First activity line (defaults to "starting"). */
	activity?: string;
	/** Saved on the job before its worker is spawned. */
	input?: unknown;
}

/** Mergeable fields — identity (id, kind, chatId, toolCallId, createdAt) is immutable. */
export type JobPatch = Partial<Omit<JobRecord, "id" | "kind" | "chatId" | "toolCallId" | "createdAt">>;

export interface JobStore {
	/** Create a running job (keyed by toolCallId for spawn dedup). */
	createJob(init: CreateJobInit): JobRecord;
	getJob(id: string): JobRecord | null;
	/** Merge a patch into the record; null if unknown id. */
	updateJob(id: string, patch: JobPatch): JobRecord | null;
	/** All jobs for a chat, newest activity first. */
	listJobs(chatId: string): JobRecord[];
	/** The job fulfilling a given tool part, if any (spawn-hook dedup). */
	findJobByToolCallId(chatId: string, toolCallId: string): JobRecord | null;
	/** Delete every job record for a chat — running or finished (session-
	 *  deletion wave 6). Returns how many files were removed. The deletion
	 *  route refuses while jobs are still running, so by the time this
	 *  fires every record is terminal. */
	deleteJobsForChat(chatId: string): number;
}

// ─── LibraryStore — the lecture PDF library (data/library) ───────────────────

/** A lecture upload: the file's base name and its raw bytes. */
export interface AddLectureInit {
	fileName: string;
	data: Uint8Array;
}

export interface LibraryStore {
	/** Store one PDF. Identical bytes (sha256) return the existing source with
	 *  duplicate:true instead of storing twice. Throws LibraryError for an
	 *  empty file, a non-PDF, or one over MAX_LECTURE_BYTES. */
	add(init: AddLectureInit): { source: LectureSource; duplicate: boolean };
	get(id: string): LectureSource | null;
	/** Every source, newest first. */
	list(): LectureSource[];
	/** Merge a patch (identity fields id/sha256/addedAt are immutable; a field set to
	 *  undefined is removed); null if unknown. */
	update(id: string, patch: Partial<Omit<LectureSource, "v" | "id" | "sha256" | "addedAt">>): LectureSource | null;
	/** Absolute path of the stored PDF, or null if unknown. */
	pdfPath(id: string): string | null;
	/** Delete the PDF and its record; false if unknown. */
	remove(id: string): boolean;
}

// ─── MobileStore — phone access (data/mobile) ────────────────────────────────

export interface MobileStore {
	/** The stored config; missing or malformed → the default (phone access off). */
	readConfig(): MobileConfig;
	writeConfig(config: MobileConfig): void;
	/** Every paired phone, revoked ones included (they stay listed until forgotten). */
	readDevices(): MobileDevice[];
	/** Replace the whole list (small; written atomically, readable by the owner only). */
	writeDevices(devices: readonly MobileDevice[]): void;
}

// ─── SettingsStore — THE user settings record (settings-storage wave, 2026-09-19) ──

/**
 * The one record for every non-secret product preference (core/settings.ts
 * UserSettings — delta semantics, see that module's doc). The store is
 * replace-whole on the RECORD; per-section scoping is a server-band concern
 * (single process, no stale-client hazard to defend against at this seam).
 * Schema-version lazy migration happens inside readSettings, never in
 * the callers. (The legacy default-settings.json fold died with the chat
 * section — per-session models, owner 2026-09-28.)
 */
export interface SettingsStore {
	/** The sanitized record, or null when none exists yet (first boot). */
	readSettings(): UserSettings | null;
	/** Persist the record (replace-whole). Callers pass a SANITIZED record. */
	writeSettings(settings: UserSettings): void;
}

// ─── PromptOverrideStore — per-segment system-prompt overrides (2026-09-19) ──

/**
 * User text overriding ONE source prompt segment (the shared base or one
 * numeric fragment), stored at the data-dir seam mirroring the source
 * layout (config.PROMPTS_OVERRIDE_DIR). File presence is NOT the override:
 * the settings record's agent.prompts switch is the explicit on/off, so a
 * user can keep a customized file on disk while running the source default.
 * The segment LIST is always derived from source at runtime — see the
 * adapter (src/store/prompt-overrides.ts) for the loader rules.
 */
export interface PromptOverrideStore {
	/** Every override path currently on disk ("system-prompt.md",
	 *  "teacher/20-teaching.md", ...), POSIX-relative, sorted. */
	listOverrides(): string[];
	/** The override text, or null when the path has no file. */
	readOverride(segmentPath: string): string | null;
	/** Persist override text for a segment path (creates parents). */
	writeOverride(segmentPath: string, text: string): void;
	/** Remove the override file, if present (switches are untouched — an
	 *  on-switch with no file composes the source default, inert). */
	deleteOverride(segmentPath: string): void;
}

// ─── AuthStore — BYOK provider keys (auth-keys wave, 2026-09-19) ────────────

/**
 * The long-standing flat {VAR: value} auth.json map (config.AUTH_FILE) —
 * the same file the Electron app has always hand-edited, now first-class
 * server-managed. Values are opaque strings: shape validation is a
 * server-band concern (core/auth-keys.ts validateKeyShape — the store
 * persists what it is given); env precedence is a server-band concern
 * too (src/server/keys.ts). Unknown vars ride along verbatim.
 */
export interface AuthStore {
	/** The whole map — absent or corrupt file = {} ("no keys yet", the
	 *  documented first-boot state). Never throws. */
	authVars(): Record<string, string>;
	/** Set one VAR (atomic write, mode 0600 always, other vars preserved). */
	setAuthVar(name: string, value: string): void;
	/** Remove one VAR if present (absent = no-op, still a silent success). */
	deleteAuthVar(name: string): void;
}

// ─── StudyStore — courses, flashcards, review ledger (data/study) ────────────
// Same doctrine as the graph: append-only. Courses and cards are UPSERT lines
// (the LAST line for an id wins; a removal is a tombstone line), reviews are
// pure appends. A card's schedule is never stored — core/fsrs.ts folds the
// review ledger into it on every read.

export interface StudyStore {
	/** Append the full current record of a course (last line for the id wins). */
	upsertCourse(course: StudyCourse): void;
	/** Tombstone a course. Its cards and reviews are kept (a later upsert revives it). */
	removeCourse(id: string): void;
	/** Every live course, folded last-wins, in first-appearance order. */
	readCourses(): StudyCourse[];

	/** Append the full current record of a card (edit, suspend, move: last wins). */
	upsertCard(card: StudyCard): void;
	/** Append many cards in ONE write (an import / a PDF job's output). */
	upsertCards(cards: readonly StudyCard[]): void;
	/** Tombstone a card. Its reviews stay in the ledger. */
	removeCard(id: string): void;
	/**
	 * Take the tombstone off these cards: each comes back exactly as it was when it was deleted (its last full record), and its reviews
	 * were never gone. A card that is live already, or that never existed, is left out. Returns the ids that came back.
	 */
	restoreCards(ids: readonly string[]): string[];
	/** The last full record of each of these cards that is deleted now (its tombstone is its last line) — what the Deleted list shows. Live or unknown ids are left out. */
	readRemovedCards(ids: readonly string[]): StudyCard[];
	/** Every live card, folded last-wins, in first-appearance order. */
	readCards(): StudyCard[];

	/** Append one answered review. */
	appendReview(review: StudyReview): void;
	/** Append many reviews in ONE write (the Anki history import). */
	appendReviews(reviews: readonly StudyReview[]): void;
	/** Every review line in append order. */
	readReviews(): StudyReview[];
}

// ─── DeletionLog — what waits in Deleted (data/study/deletions.jsonl) ────────
// Append-only: one line per user deletion action, later lines that take items off the list again (core/deletions.ts folds them).

export interface DeletionLog {
	/** Log one deletion action; with nothing in it nothing is written and null comes back. */
	logDeleted(input: { cause: DeletionCause; cards?: readonly DeletedRef[]; lessons?: readonly DeletedRef[]; pdfs?: readonly DeletedRef[]; quizzes?: readonly DeletedRef[] }, now?: Date): DeletionEntry | null;
	/** Take items off the list because they are back. */
	logRestored(items: { cards?: readonly string[]; lessons?: readonly string[]; pdfs?: readonly string[]; quizzes?: readonly string[] }, now?: Date): void;
	/** Take items off the list because they are gone for good (a deleted card's tombstone stays; the app offers no restore afterwards). */
	logPurged(items: { cards?: readonly string[]; lessons?: readonly string[]; pdfs?: readonly string[]; quizzes?: readonly string[] }, now?: Date): void;
	/** What still waits in Deleted, the newest deletion first. */
	readEntries(): DeletionEntry[];
}

// ─── CreateStore — Create jobs and their drafts (data/create) ────────────────
// One folder per job: the progress record, one result file per page, and the
// scratch the page prompts read (rendered page images). Drafts live here, apart
// from the study ledgers, until the learner adopts them.

export interface CreateStore {
	/** Write a new job record (the folder is created). */
	createJob(job: CreateJob): void;
	get(id: string): CreateJob | null;
	/** Every job, newest first. */
	list(): CreateJob[];
	/** Read-modify-write the record (synchronous, so no other write interleaves). Null if unknown. */
	update(id: string, change: (job: CreateJob) => void): CreateJob | null;
	/** Delete the job's folder; false if unknown. */
	remove(id: string): boolean;
	/** The job's working folder (page images, extra text), created on demand; the Claude CLI runs inside it. */
	workDir(id: string): string;
	readPage(id: string, page: number): McqPageResult | null;
	/** Replace one page's drafts. */
	writePage(id: string, result: McqPageResult): void;
	/** Cards jobs: one page's card drafts, and replacing them. */
	readCardPage(id: string, page: number): CardPageResult | null;
	writeCardPage(id: string, result: CardPageResult): void;
	/** Lesson jobs: one statement's card drafts, and replacing them. */
	readLessonPage(id: string, page: number): LessonPageResult | null;
	writeLessonPage(id: string, result: LessonPageResult): void;
	/** Cards jobs: the page layout the cards were made from (lines, figures, legends), cached so a rerun and the focus screen need no second reading. */
	readLayout(id: string, page: number): PageLayout | null;
	writeLayout(id: string, page: number, layout: PageLayout): void;
	/** Cards jobs: the folder of the rendered card pictures, created on demand. */
	mediaDir(id: string): string;
	/** Cards jobs: how far Claude's content check of duplicates has come (empty when never run). */
	readDedupeCache(id: string): DedupeCache;
	writeDedupeCache(id: string, cache: DedupeCache): void;
}
