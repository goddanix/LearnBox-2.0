"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/create/confirm-dialog";
import { studyApi as api, postJson } from "@/components/study/api";
import { CardBody, Picture } from "@/components/create/draft-card";
import type { CardDraft, CourseDuplicateGroup, CourseDuplicateReview, CourseSemanticStep, DuplicateGroup, DuplicateReview, GapGroup, SemanticStep } from "@/src/core";

const STRICTNESS = [
	{ value: 0.9, label: "Strict — nearly the same wording" },
	{ value: 0.8, label: "Normal" },
	{ value: 0.6, label: "Loose — also similar questions" },
];

/** Where the duplicates are looked for: the drafts of one PDF's job, or of all PDFs of a course. */
export type DuplicatesScope = { jobId: string } | { courseId: string };

type Review = (DuplicateReview & { semantic: DuplicateGroup[]; semanticGaps: GapGroup[] }) | CourseDuplicateReview;

/** A group as the panel shows it, whichever scope it comes from: cards are named by `ref` (a draft id, or "jobId|cardId" across PDFs). */
interface ViewGroup {
	id: string;
	semantic: boolean;
	reason: string;
	keep: string;
	cards: { ref: string; jobId: string; where: string; card: CardDraft }[];
}

/** A group of gaps as the panel shows it: gaps are named by `ref` ("cardId#n", or "jobId|cardId#n" across PDFs). */
export interface ViewGapGroup {
	id: string;
	semantic: boolean;
	reason: string;
	keep: string;
	gaps: { ref: string; jobId: string; where: string; term: string; number: string; card: CardDraft }[];
}

const jobMedia = (jobId: string) => (file: string) => `/api/create/jobs/${jobId}/media/${encodeURIComponent(file)}`;

function viewGroup(g: DuplicateGroup | CourseDuplicateGroup, jobId: string | null): ViewGroup {
	const cards = g.cards.map((c) =>
		"ref" in c
			? { ref: c.ref, jobId: c.jobId, where: `${c.jobName} · page ${c.card.page}`, card: c.card }
			: { ref: c.id, jobId: jobId ?? "", where: `Page ${c.page}`, card: c },
	);
	return { id: g.id, semantic: g.semantic === true, reason: g.reason, keep: g.keep, cards };
}

function viewGapGroup(g: GapGroup, jobId: string | null): ViewGapGroup {
	const gaps = g.gaps.map((m) => ({
		ref: m.ref,
		jobId: m.jobId ?? jobId ?? "",
		where: `${m.jobName ? `${m.jobName} · ` : ""}page ${m.card.page} · card ${m.card.id.split("-c")[1] ?? m.card.id}`,
		term: m.answer,
		number: m.number,
		card: m.card,
	}));
	return { id: g.id, semantic: g.semantic === true, reason: g.reason, keep: g.keep, gaps };
}

/** The groups of gaps that name the same structure (job or course scope): only the single gap is removed, never the card. */
export function GapGroupList({
	groups,
	keeperOf,
	onKeep,
	busy,
	onRemove,
}: {
	groups: ViewGapGroup[];
	keeperOf: (g: ViewGapGroup) => string;
	onKeep: (groupId: string, ref: string) => void;
	busy: boolean;
	onRemove: (chosen: ViewGapGroup[]) => void;
}) {
	if (groups.length === 0) return null;
	return (
		<div className="flex flex-col gap-2" data-testid="gap-groups">
			<h4 className="text-sm font-medium">Gaps that name the same structure</h4>
			<p className="text-xs text-muted-foreground">Only the single gap is removed — the rest of its card stays. A card left without a gap is thrown away; every removed gap can be brought back on its page.</p>
			{groups.length > 1 && (
				<Button size="sm" className="self-start" disabled={busy} onClick={() => onRemove(groups)} data-testid="gap-keep-all">
					Keep the marked gap of every group ({groups.length})
				</Button>
			)}
			<ul className="flex flex-col gap-3">
				{groups.map((g) => (
					<li key={g.id} className="rounded-md border p-2" data-testid="gap-group">
						<div className="mb-1 flex items-center gap-2 text-xs text-muted-foreground">
							<span>{g.semantic ? "Same structure (checked by Claude)" : "Same term"}</span>
							<Button size="xs" variant="outline" className="ml-auto" disabled={busy} onClick={() => onRemove([g])} data-testid="gap-remove-others">
								Remove the other gaps
							</Button>
						</div>
						<ul className="flex flex-col gap-2">
							{g.gaps.map((m) => (
								<li key={m.ref} className="flex items-start gap-2 rounded border p-2 text-sm" data-testid="gap-member">
									<input type="radio" className="mt-1" name={`keep-${g.id}`} checked={keeperOf(g) === m.ref} onChange={() => onKeep(g.id, m.ref)} aria-label="Keep this gap" />
									<div className="min-w-0 flex-1">
										<p className="mb-0.5 text-xs text-muted-foreground">{m.where}</p>
										<p>
											{m.number && <span className="mr-1 text-muted-foreground">{m.number}</span>}
											<span className="rounded bg-sky-400/15 px-1 text-sky-300">{m.term}</span>
										</p>
									</div>
									{m.card.image?.file && <Picture src={jobMedia(m.jobId)(m.card.image.file)} alt="Figure" className="max-h-16 shrink-0" />}
								</li>
							))}
						</ul>
					</li>
				))}
			</ul>
		</div>
	);
}

/**
 * Cards of the job (or of all PDFs of a course) that ask for the same thing: the quick comparison first, and — on
 * request — Claude's check of the content (the same question worded differently, one label at another place of a
 * figure). Nothing is removed without the learner clicking; a removed card can be brought back from its page.
 */
export function DuplicatesPanel({ scope, onChanged }: { scope: DuplicatesScope; onChanged: () => void }) {
	const jobId = "jobId" in scope ? scope.jobId : null;
	const base = "jobId" in scope ? `/api/create/jobs/${scope.jobId}` : `/api/create/courses/${scope.courseId}`;
	const [threshold, setThreshold] = useState(0.8);
	const [review, setReview] = useState<Review | null>(null);
	const [keep, setKeep] = useState<Record<string, string>>({});
	const [error, setError] = useState<string | null>(null);
	const [busy, setBusy] = useState(false);
	const [progress, setProgress] = useState<string | null>(null);
	const [checking, setChecking] = useState(false);
	const stop = useRef(false);

	const load = useCallback(async () => {
		try {
			setReview(await api<Review>(`${base}/duplicates?threshold=${threshold}`));
		} catch (e) {
			setError(e instanceof Error ? e.message : String(e));
		}
	}, [base, threshold]);
	useEffect(() => {
		void load();
	}, [load]);

	const groups: ViewGroup[] = review ? [...review.groups, ...review.semantic].map((g) => viewGroup(g, jobId)) : [];
	const keeperOf = (g: ViewGroup) => (g.cards.some((c) => c.ref === keep[g.id]) ? keep[g.id]! : g.keep);
	const gapGroups: ViewGapGroup[] = review ? [...(review.gapGroups ?? []), ...("semanticGaps" in review ? (review.semanticGaps ?? []) : [])].map((g) => viewGapGroup(g, jobId)) : [];
	const gapKeeperOf = (g: ViewGapGroup) => (g.gaps.some((m) => m.ref === keep[g.id]) ? keep[g.id]! : g.keep);

	/** Gaps of cards already in the collection that a removal would take out: their study cards go with them (asked first). */
	const collectionGaps = (chosen: ViewGapGroup[]): number => chosen.reduce((n, g) => n + g.gaps.filter((m) => m.ref !== gapKeeperOf(g) && Boolean(m.card.adopted)).length, 0);

	/** A removal waiting for the learner's yes: it would delete study cards. */
	const [confirmGaps, setConfirmGaps] = useState<ViewGapGroup[] | null>(null);
	const [notice, setNotice] = useState<string | null>(null);

	/** Takes only the single gaps out of their cards (the rest of a card stays); asks first when cards of the collection would go. */
	function askRemoveGaps(chosen: ViewGapGroup[]) {
		if (collectionGaps(chosen) > 0) setConfirmGaps(chosen);
		else void removeGaps(chosen);
	}

	async function removeGaps(chosen: ViewGapGroup[]) {
		setBusy(true);
		setError(null);
		setNotice(null);
		try {
			const body = { groups: chosen.map((g) => ({ keep: gapKeeperOf(g), remove: g.gaps.map((m) => m.ref).filter((ref) => ref !== gapKeeperOf(g)) })) };
			const out = await api<{ removed: number; cardsGone: number; studyRemoved?: number }>(`${base}/duplicates/gaps`, postJson(body));
			const study = out.studyRemoved ?? 0;
			setNotice(
				`Removed ${out.removed} gap${out.removed === 1 ? "" : "s"}${out.cardsGone > 0 ? ` (${out.cardsGone} card${out.cardsGone === 1 ? "" : "s"} left without a gap)` : ""}${study > 0 ? `; ${study} card${study === 1 ? "" : "s"} of your collection deleted with ${study === 1 ? "it" : "them"}` : ""}. Bring any of them back on its page (“Bring back”)${study > 0 ? " — with its progress" : ""}.`,
			);
			setConfirmGaps(null);
			await load();
			onChanged();
		} catch (e) {
			setError(e instanceof Error ? e.message : String(e));
		} finally {
			setBusy(false);
		}
	}

	async function remove(chosen: ViewGroup[]) {
		setBusy(true);
		setError(null);
		try {
			const body = { groups: chosen.map((g) => ({ keep: keeperOf(g), remove: g.cards.map((c) => c.ref).filter((ref) => ref !== keeperOf(g)) })) };
			await api(`${base}/duplicates`, postJson(body));
			await load();
			onChanged();
		} catch (e) {
			setError(e instanceof Error ? e.message : String(e));
		} finally {
			setBusy(false);
		}
	}

	async function check() {
		setChecking(true);
		setError(null);
		stop.current = false;
		try {
			for (;;) {
				const step = await api<SemanticStep | CourseSemanticStep>(`${base}/duplicates/check`, postJson({ threshold }));
				setProgress(step.done ? null : `Claude checked ${step.checkedNow} cards or gaps, ${step.remaining} pairs left…`);
				if (step.error) {
					setError(`Claude's check stopped: ${step.error}`);
					break;
				}
				if (step.done || step.checkedNow === 0 || stop.current) break;
			}
		} catch (e) {
			setError(e instanceof Error ? e.message : String(e));
		} finally {
			setChecking(false);
			setProgress(null);
			await load();
		}
	}

	return (
		<section className="flex flex-col gap-3 rounded-lg border bg-card p-3" data-testid="duplicates-panel">
			<div className="flex flex-wrap items-end gap-2">
				<h3 className="mr-auto text-sm font-medium">{jobId ? "Duplicate cards" : "Duplicate cards across the PDFs of this course"}</h3>
				<label className="flex flex-col gap-1 text-xs text-muted-foreground">
					How alike
					<select className="h-8 rounded-md border bg-background px-2 text-sm text-foreground" value={threshold} onChange={(e) => setThreshold(Number(e.target.value))}>
						{STRICTNESS.map((s) => (
							<option key={s.value} value={s.value}>
								{s.label}
							</option>
						))}
					</select>
				</label>
				{checking ? (
					<Button size="sm" variant="outline" onClick={() => (stop.current = true)}>
						Stop checking
					</Button>
				) : (
					<Button size="sm" variant="outline" onClick={() => void check()} data-testid="dedupe-check" title="Claude reads the cards and finds the ones that ask for the same thing in other words">
						Check with Claude
					</Button>
				)}
			</div>
			{progress && <p className="text-xs text-muted-foreground">{progress}</p>}
			{review && "setAsideGaps" in review && (review.setAsideGaps ?? 0) > 0 && (
				<p className="text-xs text-muted-foreground" data-testid="gaps-set-aside">
					{review.setAsideGaps} duplicate gap{review.setAsideGaps === 1 ? " was" : "s were"} set aside — {review.setAsideGaps === 1 ? "its name stays" : "their names stay"} covered in the picture, but nothing asks {review.setAsideGaps === 1 ? "it" : "them"}. Bring any back on its card’s page (“Bring back”).
				</p>
			)}
			{review && review.autoRemoved > 0 && <p className="text-xs text-muted-foreground">{review.autoRemoved} almost identical card{review.autoRemoved === 1 ? " was" : "s were"} removed automatically — bring them back from their page if you want them.</p>}
			{error && (
				<p className="text-sm text-red-400" role="alert">
					{error}
				</p>
			)}
			{review && groups.length === 0 && gapGroups.length === 0 && <p className="text-sm text-muted-foreground">No duplicates found{threshold < 0.8 ? "" : " — try “Loose”, or check with Claude"}.</p>}
			{groups.length > 1 && (
				<Button size="sm" className="self-start" disabled={busy} onClick={() => void remove(groups)}>
					Keep the marked card of every group ({groups.length})
				</Button>
			)}
			<ul className="flex flex-col gap-3">
				{groups.map((g) => (
					<li key={g.id} className="rounded-md border p-2" data-testid="dup-group">
						<div className="mb-1 flex items-center gap-2 text-xs text-muted-foreground">
							<span>{g.semantic ? "Same concept (checked by Claude)" : g.reason === "identical" ? "Identical" : g.reason}</span>
							<Button size="xs" variant="outline" className="ml-auto" disabled={busy} onClick={() => void remove([g])}>
								Remove the others
							</Button>
						</div>
						<ul className="flex flex-col gap-2">
							{g.cards.map((c) => (
								<li key={c.ref} className="flex items-start gap-2 rounded border p-2 text-sm">
									<input type="radio" className="mt-1" name={`keep-${g.id}`} checked={keeperOf(g) === c.ref} onChange={() => setKeep((prev) => ({ ...prev, [g.id]: c.ref }))} aria-label="Keep this card" />
									<div className="min-w-0 flex-1">
										<p className="mb-0.5 text-xs text-muted-foreground">{c.where}</p>
										<CardBody c={c.card} mediaUrl={jobMedia(c.jobId)} />
									</div>
								</li>
							))}
						</ul>
					</li>
				))}
			</ul>
			{notice && (
				<p className="text-xs text-muted-foreground" role="status" data-testid="gap-remove-notice">
					{notice}
				</p>
			)}
			<GapGroupList groups={gapGroups} keeperOf={gapKeeperOf} onKeep={(groupId, ref) => setKeep((prev) => ({ ...prev, [groupId]: ref }))} busy={busy} onRemove={askRemoveGaps} />
			{confirmGaps && (
				<ConfirmDialog
					testid="gap-remove-confirm"
					title="Delete cards from your collection?"
					confirmLabel={`Remove and delete ${collectionGaps(confirmGaps)} card${collectionGaps(confirmGaps) === 1 ? "" : "s"}`}
					busyLabel="Removing…"
					destructive
					busy={busy}
					onClose={() => setConfirmGaps(null)}
					onConfirm={() => void removeGaps(confirmGaps)}
				>
					<p>
						{collectionGaps(confirmGaps)} of the gaps to remove {collectionGaps(confirmGaps) === 1 ? "is" : "are"} on cards already in your collection. Each of {collectionGaps(confirmGaps) === 1 ? "it" : "them"} is a study card of its own: it is deleted with the gap, and the other gaps of its card get the new picture.
					</p>
					<p>Nothing is lost: “Bring back” on the card’s page puts the gap back with the same study card and its progress.</p>
				</ConfirmDialog>
			)}
		</section>
	);
}
