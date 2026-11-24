"use client";

import { useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { ArrowLeftIcon, ChevronLeftIcon, ChevronRightIcon, ChevronsDownUpIcon, ChevronsUpDownIcon, PlusIcon, XIcon } from "lucide-react";
import { SidebarToggle } from "@/components/sidebar";
import { studyApi as api, postJson } from "@/components/study/api";
import { Button } from "@/components/ui/button";
import { AddCardForm } from "@/components/create/card-editor";
import { GapEditor } from "@/components/create/gap-editor";
import { STUDY_CHANGED } from "@/components/settings/study-section.tsx";
import { PagePicture, type Marker } from "@/components/create/page-picture";
import { cn } from "@/lib/utils";
import type { Box, CardDetail, CardFacetCourse, CardFacets, CardPageAdded, CardPageRow, CardPageView as PageView, CardRedrawResult, CardRedrawUndo, CardRedrawUndone } from "@/src/core";
import { CardPreview } from "./card-preview";

const message = (e: unknown): string => (e instanceof Error ? e.message : String(e));

/** The address of the page view of one page (the screen keeps the address in step with the page it shows). */
export const pageViewHref = (jobId: string, page: number): string => `/cards/page?job=${encodeURIComponent(jobId)}&page=${page}`;

const FATE_LABEL: Record<CardPageRow["fate"], string> = { mine: "In collection", draft: "Draft", removed: "Removed" };
const FATE_STYLE: Record<CardPageRow["fate"], string> = {
	mine: "bg-sky-500/90 text-white",
	draft: "bg-amber-500/90 text-white",
	removed: "bg-muted text-muted-foreground line-through",
};
const TIER_LABEL = { 1: "Core", 2: "Good to know", 3: "Detail" } as const;

const plural = (n: number, one: string, many = `${one}s`): string => `${n} ${n === 1 ? one : many}`;

/** What a redraw did, in one sentence (plus what it could not do). */
export function redrawNotice(out: CardRedrawResult): { text: string; problem: boolean } {
	const where = out.pages.length === 1 ? `page ${out.pages[0]}` : `${plural(out.pages.length, "page")}`;
	const parts: string[] = [];
	if (out.pages.length > 0) {
		parts.push(
			`Drew the masks of ${where} again (${plural(out.pictures, "picture")}). ` +
				(out.cards > 0 ? `${plural(out.cards, "card")} in your collection ${out.cards === 1 ? "shows" : "show"} the new pictures now.` : "Your cards already showed the same pictures."),
		);
	}
	if (out.busy.length === 1) parts.push(`Page ${out.busy[0]} is being worked on and was left alone.`);
	else if (out.busy.length > 1) parts.push(`Pages ${out.busy.join(", ")} are being worked on and were left alone.`);
	for (const f of out.failed.slice(0, 2)) parts.push(`Page ${f.page} could not be drawn: ${f.error}`);
	if (out.failed.length > 2) parts.push(`${out.failed.length - 2} more pages could not be drawn.`);
	return { text: parts.join(" "), problem: out.busy.length > 0 || out.failed.length > 0 };
}

/**
 * One PDF page (Learnbox 2.0, 2026-11, "page view"): the rendered page with every card of it as a numbered box, and the cards beside it —
 * the ones in the collection, the drafts the run made that were never taken in, and the ones taken in and deleted since. What is on the
 * page comes from the page's Create job, so the PDF and its job have to still exist.
 */
export function CardPageView({ jobId, initialPage }: { jobId: string; initialPage: number }) {
	const [page, setPage] = useState(initialPage);
	const [view, setView] = useState<PageView | null>(null);
	const [error, setError] = useState<string | null>(null);
	const [activeId, setActiveId] = useState<string | null>(null);
	const [open, setOpen] = useState<ReadonlySet<string>>(new Set());
	/** Drawing the masks again: which one is running ("page" or "all") — a run can take a while. */
	const [redrawing, setRedrawing] = useState<"page" | "all" | null>(null);
	/** What the last redraw did, with the Undo that puts the collection's cards back. */
	const [notice, setNotice] = useState<{ text: string; undo: CardRedrawUndo[] | null; problem: boolean } | null>(null);
	/** Counts the changes made to the cards shown, so an opened card is read again. */
	const [generation, setGeneration] = useState(0);
	/** The whole-figure card whose gaps are open in the big gap editor. */
	const [gapCardId, setGapCardId] = useState<string | null>(null);
	/** "Add card": the form is open, the courses it can file into, the box the learner is drawing on the page right now, and the boxes drawn so far. */
	const [adding, setAdding] = useState(false);
	const [courses, setCourses] = useState<CardFacetCourse[] | null>(null);
	const [picking, setPicking] = useState<{ target: "mask" | "figure"; done: (box: Box) => void } | null>(null);
	const [pending, setPending] = useState<{ mask?: Box; figure?: Box }>({});
	const seq = useRef(0);

	const load = useCallback(
		async (n: number) => {
			const mine = ++seq.current;
			try {
				const next = await api<PageView>(`/api/cards/page?job=${encodeURIComponent(jobId)}&page=${n}`);
				if (mine !== seq.current) return;
				setView(next);
				setError(null);
			} catch (e) {
				if (mine !== seq.current) return;
				setView(null);
				setError(message(e));
			}
		},
		[jobId],
	);

	useEffect(() => {
		void load(page);
		window.history?.replaceState?.(null, "", pageViewHref(jobId, page));
	}, [load, page, jobId]);

	// a new page starts with nothing opened
	const go = useCallback((n: number) => {
		setActiveId(null);
		setOpen(new Set());
		setAdding(false);
		setPicking(null);
		setPending({});
		setPage(n);
	}, []);

	// the courses the form can file a card into (the same counters the Cards screen shows)
	useEffect(() => {
		if (!adding || courses !== null) return;
		let live = true;
		api<CardFacets>("/api/cards/facets").then(
			(f) => live && setCourses(f.courses),
			() => live && setCourses([]), // the form says there is no course
		);
		return () => {
			live = false;
		};
	}, [adding, courses]);

	// Esc stops drawing a box (and nothing else)
	useEffect(() => {
		if (!picking) return;
		const onKey = (e: KeyboardEvent) => {
			if (e.key !== "Escape") return;
			e.preventDefault();
			e.stopPropagation();
			setPicking(null);
		};
		document.addEventListener("keydown", onKey, true);
		return () => document.removeEventListener("keydown", onKey, true);
	}, [picking]);

	/** Send the card the form made; what happened is said under the header, with an Undo for the pictures that changed with it. */
	async function addCard(courseId: string, subdeck: string, payload: Record<string, unknown>) {
		const out = await api<CardPageAdded>("/api/cards/page/card", postJson({ job: jobId, page, course: courseId, subdeck, ...payload }));
		const where = [courses?.find((c) => c.id === out.courseId)?.name ?? out.courseId, out.subdeck].filter(Boolean).join(" · ");
		setNotice({
			text: `Added ${plural(out.cardIds.length, "card")} to ${where}.${out.redrawn.length > 0 ? ` ${plural(out.redrawn.length, "other card")} of this figure ${out.redrawn.length === 1 ? "shows" : "show"} the new mask now.` : ""}`,
			undo: out.redrawn.length > 0 ? out.redrawn : null,
			problem: false,
		});
		setPending({});
		setGeneration((g) => g + 1);
		setActiveId(out.id);
		setOpen((s) => new Set(s).add(out.id));
		await load(page);
	}

	async function redraw(all: boolean) {
		if (!view) return;
		setRedrawing(all ? "all" : "page");
		setNotice(null);
		try {
			const out = await api<CardRedrawResult>("/api/cards/redraw", postJson(all ? { job: jobId } : { job: jobId, page: view.page }));
			const { text, problem } = redrawNotice(out);
			setNotice({ text, problem, undo: out.undo.length > 0 ? out.undo : null });
			setGeneration((g) => g + 1);
			await load(page);
		} catch (e) {
			setNotice({ text: message(e), undo: null, problem: true });
		} finally {
			setRedrawing(null);
		}
	}

	async function undoRedraw(cards: CardRedrawUndo[]) {
		setRedrawing("page");
		try {
			const out = await api<CardRedrawUndone>("/api/cards/redraw/undo", postJson({ cards }));
			setNotice({ text: `Put back the old pictures of ${plural(out.restored, "card")}.${out.missing > 0 ? ` ${plural(out.missing, "card")} no longer exist.` : ""}`, undo: null, problem: false });
			setGeneration((g) => g + 1);
			await load(page);
		} catch (e) {
			setNotice({ text: message(e), undo: null, problem: true });
		} finally {
			setRedrawing(null);
		}
	}

	const at = view ? view.pages.indexOf(view.page) : -1;
	const prev = view && at > 0 ? view.pages[at - 1]! : null;
	const next = view && at >= 0 && at < view.pages.length - 1 ? view.pages[at + 1]! : null;

	// ← / → turn the page (not while typing)
	useEffect(() => {
		const onKey = (e: KeyboardEvent) => {
			if (e.metaKey || e.ctrlKey || e.altKey || e.shiftKey) return;
			const target = e.target as HTMLElement | null;
			if (target && (target.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName))) return;
			if (e.key === "ArrowLeft" && prev !== null) go(prev);
			else if (e.key === "ArrowRight" && next !== null) go(next);
		};
		window.addEventListener("keydown", onKey);
		return () => window.removeEventListener("keydown", onKey);
	}, [prev, next, go]);

	const cards = useMemo(() => view?.cards ?? [], [view]);
	const allOpen = cards.length > 0 && cards.every((c) => open.has(c.id));

	const markers = useMemo<Marker[]>(() => {
		const out: Marker[] = [];
		for (const c of cards) {
			const label = String(c.number);
			const active = c.id === activeId;
			const box = c.maskBox ?? c.sourceBox;
			if (box) out.push({ id: c.id, box, label, kind: c.maskBox ? "mask" : "source", active });
			if (active && c.figureBox) out.push({ id: c.id, box: c.figureBox, label, kind: "figure" });
		}
		// the boxes drawn for the card in the form (it is not a card yet)
		if (adding && pending.mask) out.push({ id: "pending-mask", box: pending.mask, label: "new", kind: "mask", active: true });
		if (adding && pending.figure) out.push({ id: "pending-figure", box: pending.figure, label: "new", kind: "figure" });
		return out;
	}, [cards, activeId, adding, pending]);

	const toggle = (id: string) => {
		setActiveId(id);
		setOpen((s) => {
			const n = new Set(s);
			if (n.has(id)) n.delete(id);
			else n.add(id);
			return n;
		});
	};

	const pick = (id: string) => {
		if (id.startsWith("pending-")) return;
		setActiveId(id);
		setOpen((s) => new Set(s).add(id));
		document.getElementById(`page-row-${id}`)?.scrollIntoView?.({ block: "nearest", behavior: "smooth" });
	};

	return (
		<div className="flex h-dvh flex-col" data-testid="card-page-view">
			{gapCardId && (
				<GapEditor
					jobId={jobId}
					cardId={gapCardId}
					onClose={() => setGapCardId(null)}
					onSaved={() => {
						setGeneration((g) => g + 1);
						void load(page);
						window.dispatchEvent(new Event(STUDY_CHANGED));
					}}
				/>
			)}
			<header className="flex flex-wrap items-center gap-x-3 gap-y-1 border-b px-3 py-2">
				<SidebarToggle />
				<Button asChild variant="ghost" size="sm">
					<Link href="/cards" data-testid="page-view-back">
						<ArrowLeftIcon className="size-4" /> Cards
					</Link>
				</Button>
				<h1 className="shrink-0 text-sm font-medium uppercase tracking-widest">Page view</h1>
				<p className="min-w-0 flex-1 truncate text-sm text-muted-foreground" data-testid="page-view-title">
					{view ? [view.jobName, view.topic].filter(Boolean).join(" · ") : ""}
				</p>
				<nav className="flex items-center gap-1" aria-label="Pages">
					<Button variant="outline" size="icon-sm" aria-label="Previous page" title="Previous page (←)" disabled={prev === null} data-testid="page-prev" onClick={() => prev !== null && go(prev)}>
						<ChevronLeftIcon className="size-4" />
					</Button>
					<span className="min-w-28 text-center text-sm tabular-nums" data-testid="page-position">
						{view ? `Page ${view.page} · ${at + 1} of ${view.pages.length}` : `Page ${page}`}
					</span>
					<Button variant="outline" size="icon-sm" aria-label="Next page" title="Next page (→)" disabled={next === null} data-testid="page-next" onClick={() => next !== null && go(next)}>
						<ChevronRightIcon className="size-4" />
					</Button>
				</nav>
			</header>

			{error && (
				<p role="alert" data-testid="page-view-error" className="m-4 rounded-md border border-red-500/40 p-3 text-sm text-red-400">
					{error}
				</p>
			)}
			{!view && !error && <p className="p-4 text-sm text-muted-foreground">Loading…</p>}

			{view && view.jobMasks > 0 && (
				<div className="flex flex-wrap items-center gap-2 border-b px-3 py-1.5 text-xs" data-testid="page-masks">
					<span className={cn("min-w-0 flex-1", view.jobOutdated > 0 ? "text-amber-400" : "text-muted-foreground")} data-testid="page-masks-text">
						{redrawing === "all"
							? "Drawing the masks of every page — this can take a while…"
							: redrawing === "page"
								? "Drawing the masks…"
								: view.jobOutdated > 0
									? `${plural(view.jobOutdated, "picture card")} of this PDF ${view.jobOutdated === 1 ? "was" : "were"} drawn with an older mask version (${view.outdated} on this page).`
									: "The masks are drawn with the current rules."}
					</span>
					<Button variant={view.outdated > 0 ? "default" : "outline"} size="sm" disabled={redrawing !== null || view.masks === 0} data-testid="page-redraw" onClick={() => void redraw(false)}>
						Redraw masks of this page
					</Button>
					<Button variant={view.jobOutdated > view.outdated ? "default" : "outline"} size="sm" disabled={redrawing !== null} data-testid="page-redraw-all" onClick={() => void redraw(true)}>
						Redraw all pages
					</Button>
				</div>
			)}
			{notice && (
				<p role="status" data-testid="page-notice" className={cn("flex items-center gap-2 border-b px-3 py-1.5 text-xs", notice.problem ? "text-red-400" : "text-muted-foreground")}>
					<span className="flex-1">{notice.text}</span>
					{notice.undo && (
						<Button variant="outline" size="sm" disabled={redrawing !== null} data-testid="page-undo" onClick={() => void undoRedraw(notice.undo!)}>
							Undo
						</Button>
					)}
					<button type="button" aria-label="Dismiss" data-testid="page-notice-dismiss" onClick={() => setNotice(null)} className="text-muted-foreground hover:text-foreground">
						<XIcon className="size-3.5" />
					</button>
				</p>
			)}

			{view && (
				<div className="flex min-h-0 flex-1">
					<section aria-label="PDF page" className="min-w-0 flex-1 overflow-y-auto p-4">
						<div className="mx-auto max-w-[56rem]">
							{picking && (
								<p role="status" data-testid="page-picking" className="mb-2 flex items-center gap-2 rounded-md border border-orange-400/60 bg-orange-400/10 px-3 py-1.5 text-xs">
									<span className="flex-1">{picking.target === "mask" ? "Drag over the part of the page to cover." : "Drag over the part of the page the picture should show."}</span>
									<Button variant="outline" size="sm" data-testid="page-picking-cancel" onClick={() => setPicking(null)}>
										Cancel
									</Button>
								</p>
							)}
							<PagePicture
								key={view.imageUrl}
								src={view.imageUrl}
								alt={`Page ${view.page} of ${view.jobName}`}
								markers={markers}
								onMarker={pick}
								tool={
									picking
										? {
												mode: "draw",
												onDraw: (box) => {
													picking.done(box);
													setPending((p) => ({ ...p, [picking.target]: box }));
													setPicking(null);
												},
											}
										: undefined
								}
							/>
						</div>
					</section>
					<aside aria-label="Cards of this page" data-testid="page-cards" className="flex w-[26rem] shrink-0 flex-col border-l 2xl:w-[32rem]">
						<div className="flex items-center gap-2 border-b px-3 py-1.5 text-xs text-muted-foreground">
							<span data-testid="page-count" className="flex-1">
								{cards.length === 0 ? "No cards" : cards.length === 1 ? "1 card" : `${cards.length} cards`}
							</span>
							<Button
								variant={adding ? "secondary" : "outline"}
								size="sm"
								aria-expanded={adding}
								disabled={redrawing !== null}
								data-testid="page-add-toggle"
								onClick={() => {
									setAdding((v) => !v);
									setPicking(null);
									setPending({});
								}}
							>
								<PlusIcon className="size-4" /> Add card
							</Button>
							{cards.length > 0 && (
								<Button variant="ghost" size="sm" data-testid="page-expand-all" onClick={() => setOpen(allOpen ? new Set() : new Set(cards.map((c) => c.id)))}>
									{allOpen ? <ChevronsDownUpIcon className="size-4" /> : <ChevronsUpDownIcon className="size-4" />}
									{allOpen ? "Collapse all" : "Expand all"}
								</Button>
							)}
						</div>
						<div className="min-h-0 flex-1 overflow-y-auto">
							{adding && (
								<AddPanel
									key={jobId}
									defaults={view.defaults}
									courses={courses}
									picking={picking !== null}
									onPick={(target, done) => setPicking({ target, done })}
									onSubmit={addCard}
								/>
							)}
							{view.skipped && (
								<p className="border-b px-3 py-2 text-xs text-muted-foreground" data-testid="page-skipped">
									The run found nothing to learn on this page (a title page, a table of contents, …).
								</p>
							)}
							{cards.length === 0 && !view.skipped && (
								<p className="px-3 py-4 text-sm text-muted-foreground" data-testid="page-empty">
									There are no cards on this page.
								</p>
							)}
							<ul>
								{cards.map((c) => (
									<PageRow key={c.id} row={c} active={c.id === activeId} open={open.has(c.id)} generation={generation} onToggle={() => toggle(c.id)} onEditGaps={() => setGapCardId(c.id)} />
								))}
							</ul>
						</div>
					</aside>
				</div>
			)}
		</div>
	);
}

/** One card of the list: its line, and — opened — the card itself. */
function PageRow({ row, active, open, generation, onToggle, onEditGaps }: { row: CardPageRow; active: boolean; open: boolean; generation: number; onToggle: () => void; onEditGaps: () => void }) {
	return (
		<li id={`page-row-${row.id}`} data-testid={`page-row-${row.id}`} data-fate={row.fate} data-active={active || undefined} className={cn("border-b", active && "bg-sky-400/10")}>
			<button type="button" aria-expanded={open} onClick={onToggle} className="flex w-full items-start gap-2 px-3 py-2 text-left hover:bg-accent/40">
				<span className="mt-0.5 flex size-5 shrink-0 items-center justify-center rounded-sm bg-sky-500/90 text-[11px] font-medium text-white" data-testid={`page-number-${row.id}`}>
					{row.number}
				</span>
				<span className="min-w-0 flex-1">
					<span className={cn("block text-sm", row.fate === "removed" && "text-muted-foreground")}>{row.question || "(no text)"}</span>
					<span className="mt-1 flex flex-wrap items-center gap-1.5 text-[11px]">
						<span className={cn("rounded px-1.5 py-px", FATE_STYLE[row.fate])} data-testid={`page-fate-${row.id}`}>
							{FATE_LABEL[row.fate]}
						</span>
						<span className="text-muted-foreground">{TIER_LABEL[row.tier]}</span>
						{row.type === "image_occlusion" && <span className="text-muted-foreground">Picture mask</span>}
						{row.outdated && (
							<span className="rounded border border-amber-500/60 px-1.5 py-px text-amber-400" data-testid={`page-outdated-${row.id}`}>
								Old mask
							</span>
						)}
					</span>
				</span>
			</button>
			{open && <RowBody row={row} generation={generation} onEditGaps={onEditGaps} />}
		</li>
	);
}

/** The card of a row: the real card (both faces) when it is in the collection, else the two lines of the draft. */
function RowBody({ row, generation, onEditGaps }: { row: CardPageRow; generation: number; onEditGaps: () => void }) {
	const [detail, setDetail] = useState<CardDetail | null>(null);
	const [error, setError] = useState<string | null>(null);
	const id = row.studyCardId;
	useEffect(() => {
		if (!id) return;
		let live = true;
		api<CardDetail>(`/api/cards/${encodeURIComponent(id)}`).then(
			(d) => live && setDetail(d),
			(e) => live && setError(message(e)),
		);
		return () => {
			live = false;
		};
	}, [id, generation]);

	return (
		<div className="flex flex-col gap-2 px-3 pb-3" data-testid={`page-body-${row.id}`}>
			{id ? (
				error ? (
					<p role="alert" className="text-xs text-red-400">
						{error}
					</p>
				) : detail ? (
					<CardPreview card={detail} />
				) : (
					<p className="text-xs text-muted-foreground">Loading…</p>
				)
			) : (
				<dl className="grid gap-1 text-sm">
					<dt className="text-[10px] uppercase tracking-widest text-muted-foreground">Front</dt>
					<dd className="break-words">{row.question || "—"}</dd>
					<dt className="text-[10px] uppercase tracking-widest text-muted-foreground">Back</dt>
					<dd className="break-words">{row.answer || "—"}</dd>
				</dl>
			)}
			{row.gaps && row.fate !== "removed" && (
				<div>
					<Button variant="outline" size="xs" onClick={onEditGaps} data-testid={`page-edit-gaps-${row.id}`}>
						Edit gaps
					</Button>
				</div>
			)}
			{row.fate === "draft" && <p className="text-xs text-muted-foreground">Not in your collection yet — take it in from the PDF run in Create.</p>}
			{row.fate === "removed" && <p className="text-xs text-muted-foreground">This card was in your collection and has been deleted.</p>}
		</div>
	);
}

const selectClass = "h-8 w-full rounded-md border border-input bg-background px-2 text-sm outline-none focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50";

/**
 * The form above the list: where the new card goes (course and subdeck — by default where the page's cards already are), then the same form
 * the focus screen has (question and answer, both ways, or a mask drawn over the page). The card is added to the page and taken into the
 * collection in one step; the form stays open for the next one.
 */
function AddPanel({
	defaults,
	courses,
	picking,
	onPick,
	onSubmit,
}: {
	defaults: PageView["defaults"];
	courses: readonly CardFacetCourse[] | null;
	picking: boolean;
	onPick: (target: "mask" | "figure", done: (box: Box) => void) => void;
	onSubmit: (courseId: string, subdeck: string, payload: Record<string, unknown>) => Promise<void>;
}) {
	const [chosen, setChosen] = useState<string | null>(null);
	const [subdeck, setSubdeck] = useState<string | null>(null);
	const subdeckList = useId();
	// until the learner chooses, the course is the page's own; a subdeck of another course means nothing
	const list = courses ?? [];
	const courseId = chosen ?? (list.some((c) => c.id === defaults?.courseId) ? defaults!.courseId : (list[0]?.id ?? ""));
	const subdeckText = subdeck ?? (courseId === defaults?.courseId ? (defaults?.subdeck ?? "") : "");
	const subdecks = list.find((c) => c.id === courseId)?.subdecks.map((s) => s.name) ?? [];

	return (
		<section aria-label="Add a card" data-testid="page-add" className="flex flex-col gap-2 border-b p-3">
			{courses === null ? (
				<p className="text-xs text-muted-foreground">Loading…</p>
			) : courses.length === 0 ? (
				<p className="text-xs text-muted-foreground" data-testid="page-add-nocourse">
					There is no course to put a card in yet.
				</p>
			) : (
				<>
					<div className="grid grid-cols-2 gap-2">
						<label className="flex flex-col gap-1 text-xs text-muted-foreground">
							Course
							<select
								value={courseId}
								onChange={(e) => {
									setChosen(e.target.value);
									setSubdeck("");
								}}
								data-testid="page-add-course"
								className={selectClass}
							>
								{courses.map((c) => (
									<option key={c.id} value={c.id}>
										{c.name}
									</option>
								))}
							</select>
						</label>
						<label className="flex flex-col gap-1 text-xs text-muted-foreground">
							Subdeck
							<input
								type="text"
								value={subdeckText}
								list={subdeckList}
								onChange={(e) => setSubdeck(e.target.value)}
								placeholder="This PDF's own"
								spellCheck={false}
								data-testid="page-add-subdeck"
								className={selectClass}
							/>
							<datalist id={subdeckList}>
								{subdecks.map((s) => (
									<option key={s} value={s} />
								))}
							</datalist>
						</label>
					</div>
					<AddCardForm onPick={onPick} picking={picking} onSubmit={(payload) => onSubmit(courseId, subdeckText.trim(), payload)} />
				</>
			)}
		</section>
	);
}
