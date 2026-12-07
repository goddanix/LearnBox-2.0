"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { XIcon } from "lucide-react";
import { useBackdropDismiss } from "@/components/backdrop-dismiss";
import { STUDY_CHANGED } from "@/components/settings/study-section.tsx";
import { studyApi as api, postJson } from "@/components/study/api";
import { Button } from "@/components/ui/button";
import type { CardBulkResult, CardDuplicateGroup, CardDuplicates, CardFacetCourse } from "@/src/core";
import { bulkNotice } from "./bulk-text";
import { DeleteCardsDialog } from "./delete-cards-dialog";

/** How alike two cards must be (the share of words they have in common). 0.8 is the server's default too. */
const THRESHOLDS = [
	{ value: "1", label: "Identical text" },
	{ value: "0.9", label: "At least 90% alike" },
	{ value: "0.8", label: "At least 80% alike" },
	{ value: "0.7", label: "At least 70% alike" },
] as const;
const DEFAULT_THRESHOLD = "0.8";

const fieldClass = "h-8 rounded-md border border-input bg-background px-2 text-sm outline-none focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50";
/** What the learner chose for a group: the id of the card to keep, or all of them ("skip"). */
const SKIP = "skip";

const cards = (n: number) => `${n} card${n === 1 ? "" : "s"}`;

/**
 * Duplicate and near-duplicate cards of one course, group by group (Learnbox 2.0, 2026-11). Each group has a suggested keeper (the card with the
 * most reviews, else the older one — its history is the part that cannot be remade) and the learner may pick another, or keep them all.
 * Deleting asks first (the same dialog as in the table), keeps the review history and can be undone right after. It only ever deletes cards
 * the learner can see here; it never merges text.
 */
export function DuplicatesDialog({ courses, defaultCourseId, onClose }: { courses: readonly CardFacetCourse[]; defaultCourseId: string | null; onClose: () => void }) {
	const [courseId, setCourseId] = useState(courses.some((c) => c.id === defaultCourseId) ? (defaultCourseId as string) : (courses[0]?.id ?? ""));
	const [threshold, setThreshold] = useState<string>(DEFAULT_THRESHOLD);
	const [result, setResult] = useState<CardDuplicates | null>(null);
	const [scanning, setScanning] = useState(false);
	const [error, setError] = useState<string | null>(null);
	/** group (by its suggested keeper) → the card to keep, or SKIP; a group not in here keeps its suggestion */
	const [choices, setChoices] = useState<Record<string, string>>({});
	const [confirming, setConfirming] = useState(false);
	const [busy, setBusy] = useState(false);
	const [notice, setNotice] = useState<{ text: string; undo: string[] | null; error?: boolean } | null>(null);

	const seq = useRef(0);
	const scan = useCallback(async (course: string, th: string) => {
		const mine = ++seq.current;
		if (course === "") return;
		setScanning(true);
		setError(null);
		try {
			const out = await api<CardDuplicates>(`/api/cards/duplicates?${new URLSearchParams({ course, threshold: th })}`);
			if (mine !== seq.current) return;
			setResult(out);
			setChoices({});
		} catch (e) {
			if (mine !== seq.current) return;
			setResult(null);
			setError(e instanceof Error ? e.message : String(e));
		} finally {
			if (mine === seq.current) setScanning(false);
		}
	}, []);
	useEffect(() => {
		void scan(courseId, threshold);
	}, [courseId, threshold, scan]);

	const keeperOf = (g: CardDuplicateGroup) => choices[g.keep] ?? g.keep;
	/** The cards that would go: in every group that is not skipped, all but the chosen keeper. */
	const doomed = useMemo(
		() => (result?.groups ?? []).flatMap((g) => ((choices[g.keep] ?? g.keep) === SKIP ? [] : g.cards.filter((c) => c.id !== (choices[g.keep] ?? g.keep)).map((c) => c.id))),
		[result, choices],
	);

	const backdropDismiss = useBackdropDismiss(() => {
		if (!busy && !confirming) onClose();
	});
	useEffect(() => {
		const onKeyDown = (e: KeyboardEvent) => {
			// the confirmation on top takes this Esc; this dialog closes on the next one
			if (e.key === "Escape" && !confirming) {
				e.preventDefault();
				e.stopPropagation();
				onClose();
			}
		};
		document.addEventListener("keydown", onKeyDown);
		return () => document.removeEventListener("keydown", onKeyDown);
	}, [onClose, confirming]);

	/** Delete (the cards that would go) or bring back (the cards just deleted), then look again. */
	const run = async (action: "delete" | "restore", ids: string[]) => {
		if (ids.length === 0 || busy) return;
		setBusy(true);
		try {
			const out = await api<CardBulkResult>("/api/cards/bulk", postJson({ action, ids, ...(action === "delete" ? { cause: "duplicates" } : {}) }));
			setNotice({ text: bulkNotice(out), undo: action === "delete" && out.changed > 0 ? ids : null });
			window.dispatchEvent(new Event(STUDY_CHANGED));
			await scan(courseId, threshold);
		} catch (e) {
			setNotice({ text: e instanceof Error ? e.message : String(e), undo: null, error: true });
		} finally {
			setBusy(false);
			setConfirming(false);
		}
	};

	const groups = result?.groups ?? [];
	return createPortal(
		<div className="fixed inset-0 z-50 flex items-center justify-center bg-background/80" {...backdropDismiss}>
			<div
				role="dialog"
				aria-modal="true"
				aria-label="Find duplicates"
				data-testid="cards-dupes-dialog"
				onClick={(e) => e.stopPropagation()}
				className="flex max-h-[calc(100dvh-4rem)] w-[56rem] max-w-[calc(100vw-2rem)] flex-col rounded-xl border bg-card shadow-xl"
			>
				<div className="flex items-center gap-3 border-b px-5 py-3">
					<h2 className="text-sm font-semibold">Find duplicates</h2>
					<label className="ml-auto flex items-center gap-2 text-xs text-muted-foreground">
						Course
						<select value={courseId} onChange={(e) => setCourseId(e.target.value)} disabled={busy} data-testid="cards-dupes-course" className={fieldClass}>
							{courses.map((c) => (
								<option key={c.id} value={c.id}>
									{c.name}
								</option>
							))}
						</select>
					</label>
					<label className="flex items-center gap-2 text-xs text-muted-foreground">
						Match
						<select value={threshold} onChange={(e) => setThreshold(e.target.value)} disabled={busy} data-testid="cards-dupes-threshold" className={fieldClass}>
							{THRESHOLDS.map((t) => (
								<option key={t.value} value={t.value}>
									{t.label}
								</option>
							))}
						</select>
					</label>
					<button type="button" aria-label="Close" data-testid="cards-dupes-close" onClick={onClose} className="text-muted-foreground hover:text-foreground">
						<XIcon className="size-4" />
					</button>
				</div>

				<div className="min-h-0 flex-1 overflow-y-auto px-5 py-3" data-testid="cards-dupes-body">
					{error ? (
						<p role="alert" data-testid="cards-dupes-error" className="rounded-md border border-red-500/40 p-3 text-sm text-red-400">
							{error}
						</p>
					) : scanning && !result ? (
						<p className="text-sm text-muted-foreground" data-testid="cards-dupes-scanning">
							Scanning…
						</p>
					) : result ? (
						<>
							<p className="mb-3 text-xs text-muted-foreground" data-testid="cards-dupes-summary">
								{result.total === 0
									? `No duplicates among the ${result.scanned} cards of ${result.course}.`
									: `${result.total} group${result.total === 1 ? "" : "s"} of similar cards among ${result.scanned} in ${result.course}. In each group the card to keep is marked; pick another, or keep them all. Highlighted words are ones the other cards of the group do not have.`}
								{result.total > groups.length && ` Showing the first ${groups.length} — delete those and look again for the rest.`}
							</p>
							<ul className="flex flex-col gap-3">
								{groups.map((g) => (
									<GroupBox
										key={g.keep}
										group={g}
										keeper={keeperOf(g)}
										disabled={busy}
										onChoose={(id) => setChoices((prev) => ({ ...prev, [g.keep]: id }))}
									/>
								))}
							</ul>
						</>
					) : null}
				</div>

				<div className="flex items-center gap-3 border-t px-5 py-3">
					{notice ? (
						<p role="status" data-testid="cards-dupes-notice" className={`flex min-w-0 flex-1 items-center gap-2 text-xs ${notice.error ? "text-red-400" : "text-muted-foreground"}`}>
							<span className="min-w-0 flex-1">{notice.text}</span>
							{notice.undo && (
								<Button variant="outline" size="sm" disabled={busy} data-testid="cards-dupes-undo" onClick={() => void run("restore", notice.undo!)}>
									Undo
								</Button>
							)}
						</p>
					) : (
						<span className="flex-1" />
					)}
					<Button variant="ghost" size="sm" onClick={onClose} data-testid="cards-dupes-done">
						Close
					</Button>
					<button
						type="button"
						disabled={busy || scanning || doomed.length === 0}
						onClick={() => setConfirming(true)}
						data-testid="cards-dupes-delete"
						className="rounded-sm border border-destructive/50 bg-destructive/10 px-3 py-1.5 text-xs text-destructive transition-colors hover:bg-destructive/20 disabled:opacity-40"
					>
						{doomed.length === 0 ? "Delete the others" : `Delete the others (${cards(doomed.length)})`}
					</button>
				</div>
			</div>
			{confirming && doomed.length > 0 && <DeleteCardsDialog count={doomed.length} busy={busy} onClose={() => setConfirming(false)} onConfirm={() => void run("delete", doomed)} />}
		</div>,
		document.body,
	);
}

const wordsOf = (text: string): string[] => text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];

/** A text with the words the other cards of the group do not have marked (numbers count: "60%" against "40%" is the whole difference). */
function Diffed({ text, others }: { text: string; others: ReadonlySet<string> }) {
	return (
		<>
			{text.split(/(\s+)/).map((part, i) =>
				wordsOf(part).some((w) => !others.has(w)) ? (
					<mark key={i} data-testid="cards-dupes-diff" className="rounded-sm bg-amber-400/25 px-0.5 text-inherit">
						{part}
					</mark>
				) : (
					part
				),
			)}
		</>
	);
}

/** One group: its cards, a radio on each to keep it, and one to keep them all. */
function GroupBox({ group, keeper, disabled, onChoose }: { group: CardDuplicateGroup; keeper: string; disabled: boolean; onChoose: (id: string) => void }) {
	const name = `keep-${group.keep}`;
	const skipped = keeper === SKIP;
	/** The words the OTHER cards of the group use: what a card has beyond them is marked, so the learner sees what sets it apart. */
	const othersOf = (id: string): Set<string> => new Set(group.cards.filter((o) => o.id !== id).flatMap((o) => wordsOf(`${o.question} ${o.answer}`)));
	return (
		<li className="rounded-lg border" data-testid="cards-dupes-group">
			<div className="flex items-center gap-2 border-b px-3 py-1.5 text-xs text-muted-foreground">
				<span className="font-medium text-foreground">{group.reason === "identical" ? "Identical" : `${Math.round(group.score * 100)}% alike`}</span>
				<span>· {cards(group.cards.length)}</span>
				<label className="ml-auto flex cursor-pointer items-center gap-1.5">
					<input type="radio" name={name} checked={skipped} disabled={disabled} onChange={() => onChoose(SKIP)} data-testid="cards-dupes-keep-all" />
					Keep all
				</label>
			</div>
			<ul className="divide-y">
				{group.cards.map((c) => {
					const keep = keeper === c.id;
					return (
						<li key={c.id} data-testid="cards-dupes-card" data-keep={keep ? "true" : "false"} className={`flex items-start gap-3 px-3 py-2 text-sm ${keep || skipped ? "" : "opacity-60"}`}>
							<label className="mt-0.5 flex shrink-0 cursor-pointer items-center gap-1.5 text-xs text-muted-foreground">
								<input type="radio" name={name} checked={keep} disabled={disabled} onChange={() => onChoose(c.id)} data-testid="cards-dupes-keep" />
								Keep
							</label>
							<div className="min-w-0 flex-1">
								<p className="line-clamp-2 break-words" title={c.question} data-testid="cards-dupes-question">
									<Diffed text={c.question} others={othersOf(c.id)} />
								</p>
								<p className="line-clamp-2 break-words text-xs text-muted-foreground" title={c.answer} data-testid="cards-dupes-answer">
									<Diffed text={c.answer} others={othersOf(c.id)} />
								</p>
							</div>
							<div className="w-56 shrink-0 text-right text-xs text-muted-foreground">
								<p className="truncate" title={c.subdeck}>
									{c.subdeck === "" ? "No subdeck" : c.subdeck}
								</p>
								<p className="truncate" title={c.source}>
									{c.source}
								</p>
								<p>
									{c.reps === 0 ? "never answered" : `${c.reps} review${c.reps === 1 ? "" : "s"}`}
									{c.paused ? " · paused" : ""}
								</p>
							</div>
						</li>
					);
				})}
			</ul>
		</li>
	);
}
