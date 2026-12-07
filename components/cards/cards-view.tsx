"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { ColumnsIcon, CopyIcon, HelpCircleIcon, PlusIcon, SearchIcon, XIcon } from "lucide-react";
import { useRestoreProgress } from "@/components/archive/restore-progress";
import { SidebarToggle } from "@/components/sidebar";
import { STUDY_CHANGED } from "@/components/settings/study-section.tsx";
import { studyApi as api, postJson } from "@/components/study/api";
import { Button } from "@/components/ui/button";
import { usePopoverDismiss } from "@/components/popover-dismiss";
import { cn } from "@/lib/utils";
import { EMPTY_SELECTION, clickSelect, composeQuery, moveSelect, pruneSelection, selectAll } from "@/src/core";
import type { CardBulkResult, CardDetail, CardFacetCourse, CardFacets, CardList, CardSelection, CardSortKey } from "@/src/core";
import { CARD_COLUMNS, DEFAULT_COLUMNS, DEFAULT_SORT, loadColumns, loadSort, nextSort, saveColumns, saveSort, type CardSort } from "./card-columns";
import { bulkNotice } from "./bulk-text";
import { CardEditorPanel, type CardChanges } from "./card-editor-panel";
import { pageViewHref } from "./card-page-view";
import { CardPreview } from "./card-preview";
import { GapEditor } from "@/components/create/gap-editor";
import { CardsBulkBar } from "./cards-bulk-bar";
import { CardsFilterPane } from "./cards-filter-pane";
import { CardsTable, type RowClick } from "./cards-table";
import { ConfirmDialog } from "@/components/create/confirm-dialog";
import { DELETED_CARD_NOTE, purgeCardsText, purgedNotice, restoredDeletedNotice } from "./deleted-text";
import { DeleteCardsDialog } from "./delete-cards-dialog";
import { DuplicatesDialog } from "./duplicates-dialog";
import { NewCardDialog } from "./new-card-dialog";

/** How long the search line rests before it is run (Enter runs it at once). */
const SEARCH_DELAY_MS = 250;

/**
 * The Cards screen (Learnbox 2.0, 2026-11): every card of every course and subdeck, searched with Anki's search line, listed in a
 * sortable table, shown and (in the next slices) edited on the right. Three panes like Anki's browser: the collection as a tree and
 * filters on the left, the table in the middle, the selected card on the right.
 */
export function CardsView({ initialQuery = "" }: { initialQuery?: string }) {
	const [line, setLine] = useState(initialQuery);
	const [query, setQuery] = useState(initialQuery);
	const [sort, setSort] = useState<CardSort>(DEFAULT_SORT);
	const [columns, setColumns] = useState<CardSortKey[]>([...DEFAULT_COLUMNS]);
	const [list, setList] = useState<CardList | null>(null);
	const [queryError, setQueryError] = useState<string | null>(null);
	const [facets, setFacets] = useState<CardFacets | null>(null);
	const [selection, setSelection] = useState<CardSelection>(EMPTY_SELECTION);
	const [detail, setDetail] = useState<CardDetail | null>(null);
	const [detailError, setDetailError] = useState<string | null>(null);
	const [saving, setSaving] = useState(false);
	const [saveError, setSaveError] = useState<string | null>(null);
	const [bulkBusy, setBulkBusy] = useState(false);
	/** The line under the count: what the last bulk action did, with an Undo after a delete. */
	const [notice, setNotice] = useState<{ text: string; undo: { action: "restore" | "unarchive" | "unreset"; ids: string[] } | null; error?: boolean } | null>(null);
	const { choose: chooseProgress, dialog: progressDialog } = useRestoreProgress();
	const [confirmDelete, setConfirmDelete] = useState(false);
	const [confirmPurge, setConfirmPurge] = useState(false);
	const [showDuplicates, setShowDuplicates] = useState(false);
	const [showNew, setShowNew] = useState(false);
	const [now, setNow] = useState(() => new Date());
	const searchRef = useRef<HTMLInputElement>(null);
	const tableRef = useRef<HTMLDivElement>(null);

	// what the learner chose last time (read after mount: the server renders the defaults)
	useEffect(() => {
		setSort(loadSort());
		setColumns(loadColumns());
	}, []);

	// ── the list
	const listSeq = useRef(0);
	const loadList = useCallback(async (q: string, s: CardSort) => {
		const mine = ++listSeq.current;
		try {
			const out = await api<CardList>(`/api/cards?${new URLSearchParams({ q, sort: s.key, dir: s.dir })}`);
			if (mine !== listSeq.current) return;
			setList(out);
			setQueryError(null);
			setNow(new Date());
		} catch (e) {
			// a search that is not valid keeps the last good list on screen and says why under the line
			if (mine === listSeq.current) setQueryError(e instanceof Error ? e.message : String(e));
		}
	}, []);
	useEffect(() => {
		void loadList(query, sort);
	}, [query, sort, loadList]);

	const loadFacets = useCallback(async () => {
		try {
			setFacets(await api<CardFacets>("/api/cards/facets"));
		} catch {
			// the counters are a convenience: the table still works without them
		}
	}, []);
	useEffect(() => {
		void loadFacets();
	}, [loadFacets]);

	// the line rests a moment, then runs
	useEffect(() => {
		if (line === query) return;
		const timer = setTimeout(() => setQuery(line), SEARCH_DELAY_MS);
		return () => clearTimeout(timer);
	}, [line, query]);

	// keep the address in step with the search, so a reload or a link comes back to it
	useEffect(() => {
		try {
			window.history?.replaceState?.(null, "", query.trim() === "" ? "/cards" : `/cards?q=${encodeURIComponent(query)}`);
		} catch {
			// no history in this environment
		}
	}, [query]);

	// ⌘F is the surface's own: the search line
	useEffect(() => {
		const onFind = () => {
			searchRef.current?.focus();
			searchRef.current?.select();
		};
		window.addEventListener("lh:kbd-find", onFind);
		return () => window.removeEventListener("lh:kbd-find", onFind);
	}, []);

	// ── selection and the card on the right
	const rows = list?.rows ?? [];
	const order = useMemo(() => rows.map((r) => r.id), [rows]);
	useEffect(() => setSelection((s) => pruneSelection(s, order)), [order]);
	const selected = useMemo(() => new Set(selection.ids), [selection]);
	const detailId = selection.ids.length === 1 ? selection.ids[0]! : null;
	const tagNames = useMemo(() => (facets?.tags ?? []).map((t) => t.name), [facets]);

	const detailSeq = useRef(0);
	const loadDetail = useCallback(async (id: string | null) => {
		const mine = ++detailSeq.current;
		if (id === null) {
			setDetail(null);
			setDetailError(null);
			return;
		}
		try {
			const out = await api<CardDetail>(`/api/cards/${encodeURIComponent(id)}`);
			if (mine !== detailSeq.current) return;
			setDetail(out);
			setDetailError(null);
		} catch (e) {
			if (mine !== detailSeq.current) return;
			setDetail(null);
			setDetailError(e instanceof Error ? e.message : String(e));
		}
	}, []);
	useEffect(() => {
		void loadDetail(detailId);
		setSaveError(null);
	}, [detailId, loadDetail]);

	/** Save what the editor on the right changed. The answer is the card as it is now; the event makes this screen (and any other that shows cards) read again. */
	const saveCard = async (changes: CardChanges) => {
		if (!detail) return;
		setSaving(true);
		setSaveError(null);
		try {
			setDetail(await api<CardDetail>("/api/cards/edit", postJson({ id: detail.id, ...changes })));
			window.dispatchEvent(new Event(STUDY_CHANGED));
		} catch (e) {
			setSaveError(e instanceof Error ? e.message : String(e));
		} finally {
			setSaving(false);
		}
	};

	/** What takes a bulk action back: a delete is restored, an archive is brought back, cards that started as new get their progress back; anything else has no Undo here. */
	const undoOf = (result: CardBulkResult, ids: string[]) => {
		if (result.changed === 0) return null;
		if (result.action === "delete") return { action: "restore" as const, ids };
		if (result.action === "archive") return { action: "unarchive" as const, ids };
		if (result.action === "unarchive" && result.reset) return { action: "unreset" as const, ids };
		return null;
	};

	/** One action on the selected cards. The answer says what changed; the event makes this screen (and any other that shows cards) read again. */
	const runBulk = async (body: Record<string, unknown>, ids: string[] = [...selection.ids]) => {
		if (ids.length === 0 || bulkBusy) return;
		setBulkBusy(true);
		try {
			// bringing cards back from the archive: keep their progress or start them as new (2026-12); asked only when one of them was studied
			if (body.action === "unarchive" && body.progress === undefined) {
				const progress = await chooseProgress({ cardIds: ids }, { kind: "cards" });
				if (progress === null) return;
				body = { ...body, progress };
			}
			const result = await api<CardBulkResult>("/api/cards/bulk", postJson({ ...body, ...(body.action === "delete" ? { cause: "cards-screen" } : {}), ids }));
			setNotice({ text: bulkNotice(result), undo: undoOf(result, ids) });
			window.dispatchEvent(new Event(STUDY_CHANGED));
		} catch (e) {
			setNotice({ text: e instanceof Error ? e.message : String(e), undo: null, error: true });
		} finally {
			setBulkBusy(false);
			setConfirmDelete(false);
		}
	};

	/** The selected cards that wait in Deleted (2026-12): they are view-only, and the bar then offers only these two actions for them. */
	const deletedIds = useMemo(() => rows.filter((r) => r.deleted && selected.has(r.id)).map((r) => r.id), [rows, selected]);
	const runDeleted = async (what: "restore" | "purge") => {
		if (deletedIds.length === 0 || bulkBusy) return;
		setBulkBusy(true);
		try {
			const out = await api<{ cards: number }>(what === "restore" ? "/api/deleted/restore" : "/api/deleted/purge", postJson({ cards: deletedIds }));
			setNotice({ text: what === "restore" ? restoredDeletedNotice(out.cards) : purgedNotice(out.cards), undo: null });
			window.dispatchEvent(new Event(STUDY_CHANGED));
		} catch (e) {
			setNotice({ text: e instanceof Error ? e.message : String(e), undo: null, error: true });
		} finally {
			setBulkBusy(false);
			setConfirmPurge(false);
		}
	};

	// a message with no Undo goes by itself; one with an Undo stays until it is dismissed or the next action
	useEffect(() => {
		if (!notice || notice.undo) return;
		const timer = setTimeout(() => setNotice(null), 6000);
		return () => clearTimeout(timer);
	}, [notice]);

	/** Everything on screen is read again (the cards changed somewhere: here, in the review, in a lesson). */
	const refresh = useCallback(() => {
		void loadList(query, sort);
		void loadFacets();
		void loadDetail(detailId);
	}, [loadList, loadFacets, loadDetail, query, sort, detailId]);
	useEffect(() => {
		window.addEventListener(STUDY_CHANGED, refresh);
		return () => window.removeEventListener(STUDY_CHANGED, refresh);
	}, [refresh]);

	// ── input
	const runLine = (next: string) => {
		setLine(next);
		setQuery(next);
	};
	const onTerm = (term: string, add: boolean) => runLine(composeQuery(line, term, add));
	const onSort = (key: CardSortKey) => {
		const next = nextSort(sort, key);
		setSort(next);
		saveSort(next);
	};
	const onRowClick = (id: string, mods: RowClick) => {
		setSelection((s) => clickSelect(s, order, id, mods));
		tableRef.current?.focus();
	};
	const onTableKey = (e: React.KeyboardEvent<HTMLDivElement>) => {
		const mod = e.metaKey || e.ctrlKey;
		if (e.key === "ArrowDown" || e.key === "ArrowUp") {
			e.preventDefault();
			setSelection((s) => moveSelect(s, order, e.key === "ArrowDown" ? 1 : -1, e.shiftKey));
		} else if (mod && e.key.toLowerCase() === "a") {
			e.preventDefault();
			setSelection(selectAll(order));
		} else if ((e.key === "Delete" || e.key === "Backspace") && selection.ids.length > 0) {
			// asks first: the dialog says how many and that it can be undone (cards in Deleted are not deleted again from the keyboard)
			e.preventDefault();
			if (deletedIds.length === 0) setConfirmDelete(true);
		} else if (e.key === "Escape" && selection.ids.length > 0) {
			// one Esc, one layer: it clears the selection and goes no further
			e.preventDefault();
			e.stopPropagation();
			setSelection(EMPTY_SELECTION);
		}
	};
	const onSearchKey = (e: React.KeyboardEvent<HTMLInputElement>) => {
		if (e.key === "Enter") {
			e.preventDefault();
			setQuery(line);
		} else if (e.key === "Escape") {
			e.preventDefault();
			e.stopPropagation();
			if (line !== "") runLine("");
			else e.currentTarget.blur();
		} else if (e.key === "ArrowDown" && order.length > 0) {
			e.preventDefault();
			setSelection((s) => (s.ids.length > 0 ? s : moveSelect(s, order, 1, false)));
			tableRef.current?.focus();
		}
	};

	return (
		<div className="flex h-dvh flex-col" data-testid="cards-view">
			<header className="flex items-center gap-2 border-b px-3 py-2">
				<SidebarToggle />
				<h1 className="shrink-0 text-sm font-medium uppercase tracking-widest">Cards</h1>
				<div className="relative mx-2 flex min-w-0 flex-1 items-center">
					<SearchIcon aria-hidden="true" className="pointer-events-none absolute left-2.5 size-4 text-muted-foreground" />
					<input
						ref={searchRef}
						type="text"
						value={line}
						onChange={(e) => setLine(e.target.value)}
						onKeyDown={onSearchKey}
						placeholder='Search: heart  "left atrium"  -is:suspended  deck:Anatomy  tag:Exam  prop:lapses>2'
						spellCheck={false}
						autoCapitalize="off"
						autoCorrect="off"
						aria-label="Search cards"
						aria-invalid={queryError ? true : undefined}
						data-testid="cards-search"
						className={cn(
							"h-9 w-full rounded-md border border-input bg-transparent pl-8 pr-8 font-mono text-sm shadow-xs outline-none placeholder:text-muted-foreground/60 focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50 dark:bg-input/30",
							queryError && "border-destructive",
						)}
					/>
					{line !== "" && (
						<button type="button" aria-label="Clear the search" data-testid="cards-search-clear" onClick={() => runLine("")} className="absolute right-2 text-muted-foreground hover:text-foreground">
							<XIcon className="size-4" />
						</button>
					)}
				</div>
				<SearchHelp />
				<Button size="sm" data-testid="cards-new-open" onClick={() => setShowNew(true)}>
					<PlusIcon className="size-4" /> New card
				</Button>
				<Button variant="ghost" size="sm" disabled={(facets?.courses.length ?? 0) === 0} data-testid="cards-dupes-open" onClick={() => setShowDuplicates(true)}>
					<CopyIcon className="size-4" /> Duplicates
				</Button>
				<ColumnsMenu columns={columns} onChange={(keys) => { setColumns(keys); saveColumns(keys); }} />
			</header>
			{queryError && (
				<p role="alert" data-testid="cards-search-error" className="border-b border-destructive/40 bg-destructive/10 px-4 py-1.5 text-xs text-red-400">
					{queryError}
				</p>
			)}
			<div className="flex min-h-0 flex-1">
				<CardsFilterPane facets={facets} line={line} onTerm={onTerm} />
				<main className="flex min-h-0 min-w-0 flex-1 flex-col" aria-label="Card list">
					<div className="flex items-center gap-3 border-b px-3 py-1.5 text-xs text-muted-foreground" data-testid="cards-count">
						{list ? (
							<>
								<span>
									{list.total === list.all ? `${list.total} cards` : `${list.total} of ${list.all} cards`}
									{selection.ids.length > 0 && ` · ${selection.ids.length} selected`}
								</span>
								{list.capped && <span className="text-amber-400">Showing the first {list.rows.length}; narrow the search to see the rest.</span>}
							</>
						) : (
							<span>Loading…</span>
						)}
					</div>
					<CardsBulkBar
						count={selection.ids.length}
						courses={facets?.courses ?? []}
						selectedCourses={(facets?.courses ?? []).filter((c) => selection.ids.some((id) => rows.find((r) => r.id === id)?.courseId === c.id))}
						defaultCourseId={rows.find((r) => r.id === selection.ids[0])?.courseId ?? null}
						tagSuggestions={tagNames}
						busy={bulkBusy}
						onRun={(body) => void runBulk(body)}
						onDelete={() => setConfirmDelete(true)}
						deletedCount={deletedIds.length}
						onRestoreDeleted={() => void runDeleted("restore")}
						onPurgeDeleted={() => setConfirmPurge(true)}
					/>
					{notice && (
						<p role="status" data-testid="cards-notice" className={cn("flex items-center gap-2 border-b px-3 py-1 text-xs", notice.error ? "text-red-400" : "text-muted-foreground")}>
							<span className="flex-1">{notice.text}</span>
							{notice.undo && (
								<Button variant="outline" size="sm" disabled={bulkBusy} data-testid="cards-undo" onClick={() => void runBulk({ action: notice.undo!.action, ...(notice.undo!.action === "unarchive" ? { progress: "keep" } : {}) }, notice.undo!.ids)}>
									Undo
								</Button>
							)}
							<button type="button" aria-label="Dismiss" data-testid="cards-notice-dismiss" onClick={() => setNotice(null)} className="text-muted-foreground hover:text-foreground">
								<XIcon className="size-3.5" />
							</button>
						</p>
					)}
					{list && rows.length === 0 ? (
						<p className="p-6 text-sm text-muted-foreground" data-testid="cards-empty">
							{list.all === 0 ? "There are no cards yet." : "No card matches this search."}
						</p>
					) : (
						<TableSlot tableRef={tableRef}>
							<CardsTable rows={rows} columns={columns} sort={sort} selected={selected} cursor={selection.cursor} now={now} onSort={onSort} onRowClick={onRowClick} onKeyDown={onTableKey} />
						</TableSlot>
					)}
				</main>
				<aside aria-label="Selected card" data-testid="cards-detail" className="flex w-[24rem] shrink-0 flex-col gap-3 overflow-y-auto border-l p-3 2xl:w-[30rem]">
					<DetailPane
							count={selection.ids.length}
							detail={detail}
							error={detailError}
							courses={facets?.courses ?? []}
							tagSuggestions={tagNames}
							saving={saving}
							saveError={saveError}
							onSave={saveCard}
						/>
				</aside>
			</div>
			{progressDialog}
			{confirmDelete && selection.ids.length > 0 && (
				<DeleteCardsDialog count={selection.ids.length} busy={bulkBusy} onClose={() => setConfirmDelete(false)} onConfirm={() => void runBulk({ action: "delete" })} />
			)}
			{confirmPurge && deletedIds.length > 0 && (
				<ConfirmDialog testid="cards-purge-confirm" title="Delete for good?" confirmLabel="Delete for good" busyLabel="Deleting…" destructive busy={bulkBusy} onClose={() => setConfirmPurge(false)} onConfirm={() => void runDeleted("purge")}>
					<p data-testid="cards-purge-text">{purgeCardsText(deletedIds.length)}</p>
				</ConfirmDialog>
			)}
			{showDuplicates && (
				<DuplicatesDialog courses={facets?.courses ?? []} defaultCourseId={rows.find((r) => r.id === selection.ids[0])?.courseId ?? null} onClose={() => setShowDuplicates(false)} />
			)}
			{showNew && (
				<NewCardDialog
					courses={facets?.courses ?? []}
					defaultCourseId={rows.find((r) => r.id === selection.ids[0])?.courseId ?? null}
					tagSuggestions={tagNames}
					// the new card is in the ledger: this screen (and any other that shows cards) reads again
					onCreated={() => window.dispatchEvent(new Event(STUDY_CHANGED))}
					onClose={() => setShowNew(false)}
				/>
			)}
		</div>
	);
}

/** Holds the table's focus target so a click on a row can focus the grid (the keyboard then walks it). */
function TableSlot({ tableRef, children }: { tableRef: React.RefObject<HTMLDivElement | null>; children: React.ReactNode }) {
	return (
		<div
			ref={tableRef as React.RefObject<HTMLDivElement>}
			tabIndex={-1}
			className="flex min-h-0 flex-1 flex-col outline-none"
			onFocus={(e) => {
				// focus that lands on the slot itself moves on to the grid inside
				if (e.target === e.currentTarget) (e.currentTarget.querySelector('[role="grid"]') as HTMLElement | null)?.focus();
			}}
		>
			{children}
		</div>
	);
}

function DetailPane({
	count,
	detail,
	error,
	courses,
	tagSuggestions,
	saving,
	saveError,
	onSave,
}: {
	count: number;
	detail: CardDetail | null;
	error: string | null;
	courses: readonly CardFacetCourse[];
	tagSuggestions: readonly string[];
	saving: boolean;
	saveError: string | null;
	onSave: (changes: CardChanges) => void;
}) {
	if (count === 0) {
		return (
			<p className="p-2 text-sm text-muted-foreground" data-testid="cards-detail-empty">
				Select a card to see it here. Shift-click or ⌘-click selects several.
			</p>
		);
	}
	if (count > 1) {
		return (
			<p className="p-2 text-sm text-muted-foreground" data-testid="cards-detail-many">
				{count} cards selected.
			</p>
		);
	}
	if (error) {
		return (
			<p role="alert" className="rounded-md border border-red-500/40 p-3 text-sm text-red-400" data-testid="cards-detail-error">
				{error}
			</p>
		);
	}
	if (!detail) return <p className="p-2 text-sm text-muted-foreground">Loading…</p>;
	if (detail.deleted) {
		// a card in Deleted is only looked at: no editor, no gap editor; restoring it is done from the bar or the Archive
		return (
			<>
				<p role="note" data-testid="card-deleted-note" className="rounded-md border border-red-500/40 bg-red-500/10 px-3 py-2 text-sm text-red-400">
					{DELETED_CARD_NOTE}
				</p>
				<CardPreview card={detail} />
				<CardFacts card={detail} />
			</>
		);
	}
	return (
		<>
			<CardPreview card={detail} />
			{detail.gapCard && <GapButton job={detail.gapCard.jobId} card={detail.gapCard.cardId} />}
			{/* one editor per card and per saved version: a draft never leaks into another card, and a save starts a fresh one */}
			<CardEditorPanel key={`${detail.id}:${detail.editedAt ?? ""}`} card={detail} courses={courses} tagSuggestions={tagSuggestions} busy={saving} error={saveError} onSave={onSave} />
			<CardFacts card={detail} />
		</>
	);
}

/** "Edit gaps" for a gap of a whole-figure card: the gap editor of its draft; a save makes every screen that shows cards read again. */
function GapButton({ job, card }: { job: string; card: string }) {
	const [open, setOpen] = useState(false);
	return (
		<div>
			<Button variant="outline" size="xs" onClick={() => setOpen(true)} data-testid="card-edit-gaps">
				Edit gaps
			</Button>
			{open && <GapEditor jobId={job} cardId={card} onClose={() => setOpen(false)} onSaved={() => window.dispatchEvent(new Event(STUDY_CHANGED))} />}
		</div>
	);
}

/** What the card is and where it stands, read-only (what can be changed is in the editor above). */
function CardFacts({ card }: { card: CardDetail }) {
	const { state } = card;
	const rows: Array<[string, React.ReactNode]> = [
		["Source", card.page ? (
			<>
				{card.source}{" "}
				<Link href={pageViewHref(card.page.jobId, card.page.page)} className="whitespace-nowrap text-sky-400 hover:underline" data-testid="card-open-page">
					Open page view
				</Link>
			</>
		) : card.source],
		["Status", card.paused ? "Paused" : card.buried ? "Buried" : state.status],
		["Due", state.due ? new Date(state.due).toLocaleString("en-GB", { dateStyle: "medium", timeStyle: "short" }) : "—"],
		["Reps · lapses", `${state.reps} · ${state.lapses}`],
		["Created", new Date(card.createdAt).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" })],
		...(card.editedAt ? ([["Edited", new Date(card.editedAt).toLocaleString("en-GB", { dateStyle: "medium", timeStyle: "short" })]] as Array<[string, React.ReactNode]>) : []),
	];
	return (
		<dl className="grid grid-cols-[6.5rem_1fr] gap-x-3 gap-y-1 text-xs" data-testid="card-facts">
			{rows.map(([k, v]) => (
				<div key={k} className="contents">
					<dt className="text-muted-foreground">{k}</dt>
					<dd className="min-w-0 break-words">{v}</dd>
				</div>
			))}
		</dl>
	);
}

/** The "?" next to the search line: what it understands. */
function SearchHelp() {
	const [open, setOpen] = useState(false);
	const root = useRef<HTMLDivElement>(null);
	const close = useCallback(() => setOpen(false), []);
	usePopoverDismiss(root, open, close);
	return (
		<div ref={root} className="relative">
			<Button variant="ghost" size="icon-sm" aria-label="Search help" aria-expanded={open} data-testid="cards-help-toggle" onClick={() => setOpen((v) => !v)}>
				<HelpCircleIcon className="size-4" />
			</Button>
			{open && (
				<div role="dialog" aria-label="Search help" data-testid="cards-help" className="absolute right-0 top-full z-30 mt-1 w-[28rem] rounded-lg border bg-popover p-3 text-xs shadow-lg">
					<dl className="grid grid-cols-[11rem_1fr] gap-x-3 gap-y-1">
						{HELP.map(([term, what]) => (
							<div key={term} className="contents">
								<dt className="font-mono">{term}</dt>
								<dd className="text-muted-foreground">{what}</dd>
							</div>
						))}
					</dl>
				</div>
			)}
		</div>
	);
}

const HELP: ReadonlyArray<readonly [string, string]> = [
	["heart", "text in any field (a space is AND)"],
	['"left atrium"', "an exact phrase"],
	["-heart  -is:new", "NOT"],
	["heart OR lung", "either (OR binds loosest)"],
	['deck:Anatomy::Heart', "a course or subdeck, children included (* is a wildcard)"],
	["tag:Exam", "a tag and the tags below it"],
	['exam:"Anatomy exam"', "cards of an exam, by name, also those from its PDFs and lessons"],
	["kind:cloze", "basic, cloze, occlusion, mcq"],
	["is:due", "new, learn, review, due, suspended, buried"],
	["is:archived", "cards in the archive (only this shows them)"],
	["is:deleted", "cards waiting in Deleted (only this shows them)"],
	["deletion:del_abc_1234", "the cards of one deletion in Deleted"],
	["origin:pdf", "pdf, anki, graph, manual"],
	['pdf:"Lecture 1"', "cards of a PDF, by name"],
	["page:4  page:3-7", "the PDF page of the card"],
	["tier:1", "1, 2, 3 or none"],
	["core", "core-knowledge cards (the word as text: \"core\")"],
	["added:7  edited:1", "in the last N days (1 = today)"],
	["prop:lapses>2", "reps, lapses or ivl (days) with = != < <= > >="],
];

/** The column menu: which of the 14 columns the table shows. */
function ColumnsMenu({ columns, onChange }: { columns: readonly CardSortKey[]; onChange: (keys: CardSortKey[]) => void }) {
	const [open, setOpen] = useState(false);
	const root = useRef<HTMLDivElement>(null);
	const close = useCallback(() => setOpen(false), []);
	usePopoverDismiss(root, open, close);
	return (
		<div ref={root} className="relative">
			<Button variant="ghost" size="sm" aria-expanded={open} data-testid="cards-columns-toggle" onClick={() => setOpen((v) => !v)}>
				<ColumnsIcon className="size-4" /> Columns
			</Button>
			{open && (
				<div role="menu" aria-label="Columns" data-testid="cards-columns" className="absolute right-0 top-full z-30 mt-1 w-48 rounded-lg border bg-popover p-1.5 text-sm shadow-lg">
					{CARD_COLUMNS.map((c) => {
						const on = columns.includes(c.key);
						return (
							<label key={c.key} className="flex cursor-pointer items-center gap-2 rounded-md px-2 py-1 hover:bg-accent">
								<input
									type="checkbox"
									checked={on}
									// at least one column stays: a table with none is not a table
									disabled={on && columns.length === 1}
									data-testid={`cards-column-${c.key}`}
									onChange={() => onChange(CARD_COLUMNS.map((x) => x.key).filter((k) => (k === c.key ? !on : columns.includes(k))))}
								/>
								{c.label}
							</label>
						);
					})}
				</div>
			)}
		</div>
	);
}
