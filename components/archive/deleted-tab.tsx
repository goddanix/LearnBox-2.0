"use client";

import { useState } from "react";
import Link from "next/link";
import { ArchiveRestoreIcon, ChevronDownIcon, ChevronRightIcon, Trash2Icon } from "lucide-react";
import { ConfirmDialog } from "@/components/create/confirm-dialog";
import { DeleteSessionDialog } from "@/components/delete-session-dialog";
import { STUDY_CHANGED } from "@/components/settings/study-section";
import { postJson, studyApi } from "@/components/study/api";
import { Button } from "@/components/ui/button";
import { deletedCardsQuery, type DeletedGroup } from "@/src/core";

const noun = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;
const day = (iso: string) => new Date(iso).toLocaleDateString(undefined, { dateStyle: "medium" });

type DeletedCard = DeletedGroup["cards"][number];

/**
 * One group as the Archive shows it: the group, and the cards of it on screen — all of them, or (while the Archive is searched) those whose
 * question holds the text, `partial` then. A partial group's buttons act on just those cards ("Restore 3").
 */
export interface DeletedItem {
	group: DeletedGroup;
	cards: DeletedCard[];
	partial: boolean;
}

/** "3 of 614 cards match", "1 of 614 cards matches", "1 of 1 card matches": the search's share of a set of cards. */
export const matchOf = (matched: number, all: number): string => `${matched} of ${noun(all, "card", "cards")} ${matched === 1 ? "matches" : "match"}`;

/** What a group holds, in one phrase: `614 cards` (or `3 of 614 cards match`), a lesson's or a PDF's title. */
const whatOf = ({ group: g, cards, partial }: DeletedItem): string =>
	[
		g.cards.length > 0 ? (partial ? matchOf(cards.length, g.cards.length) : noun(g.cards.length, "card", "cards")) : "",
		...g.lessons.map((l) => l.title),
		...g.quizzes.map((q) => q.title),
		...g.pdfs.map((p) => p.title),
	]
		.filter(Boolean)
		.join(", ");

/** What "Delete for good" is about to remove: cards, one PDF or one practice quiz. */
type Purge = { cards: DeletedCard[]; pdf?: { id: string; title: string }; quiz?: { id: string; title: string } };

/**
 * The deleted things of one course in the Archive (2026-12): cards, lessons, PDFs and practice quizzes the learner deleted, one row per deletion — when, what,
 * and why — the newest first. Each can be restored or deleted for good. Cards are restored together or one by one (Show cards); a lesson is
 * deleted for good through the usual delete dialog (it asks what happens to its knowledge in the graph); a PDF's cards stay; so do the cards adopted from a practice quiz.
 * `onChanged` reads the lists again; the other screens hear of every change through the study-changed event.
 */
export function DeletedGroups({ items, onChanged, searchText = "" }: { items: readonly DeletedItem[]; onChanged: () => Promise<void> | void; searchText?: string }) {
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState<string | null>(null);
	const [shown, setShown] = useState<Set<string>>(new Set());
	const [purge, setPurge] = useState<Purge | null>(null);
	const [purgeLesson, setPurgeLesson] = useState<{ id: string; title: string } | null>(null);

	const changed = async () => {
		window.dispatchEvent(new Event(STUDY_CHANGED));
		await onChanged();
	};
	const act = async (run: () => Promise<unknown>) => {
		setBusy(true);
		setError(null);
		try {
			await run();
			await changed();
		} catch (e) {
			setError(e instanceof Error ? e.message : String(e));
		} finally {
			setBusy(false);
			setPurge(null);
		}
	};
	const restore = (body: { cards?: string[]; lessons?: string[]; pdfs?: string[]; quizzes?: string[] }) => act(() => studyApi("/api/deleted/restore", postJson(body)));
	const purgeNow = (p: Purge) => act(() => studyApi("/api/deleted/purge", postJson(p.pdf ? { pdfs: [p.pdf.id] } : p.quiz ? { quizzes: [p.quiz.id] } : { cards: p.cards.map((c) => c.id) })));
	const key = (g: DeletedGroup) => `${g.deletionId}|${g.courseId ?? ""}`;
	const toggle = (g: DeletedGroup) =>
		setShown((was) => {
			const next = new Set(was);
			if (!next.delete(key(g))) next.add(key(g));
			return next;
		});

	return (
		<>
			{error && (
				<li role="alert" data-testid="deleted-error" className="py-1.5 pr-4 text-xs text-red-400">
					{error}
				</li>
			)}
			{items.map((item) => {
				const { group: g, cards, partial } = item;
				const open = shown.has(key(g));
				return (
					<li key={key(g)} data-testid="deleted-group" className="py-2 pr-4">
						<div className="flex items-center gap-3">
							<div className="min-w-0 flex-1">
								<div className="truncate text-sm" data-testid="deleted-group-title">
									{[day(g.at), whatOf(item)].join(" · ")}
								</div>
								<div className="truncate text-xs text-muted-foreground" data-testid="deleted-group-cause">
									{g.causeLabel}
								</div>
							</div>
							{cards.length > 0 && (
								<>
									<Button variant="ghost" size="sm" onClick={() => toggle(g)} aria-expanded={open} data-testid="deleted-show-cards">
										{open ? <ChevronDownIcon className="size-4" /> : <ChevronRightIcon className="size-4" />} Show cards
									</Button>
									<Button variant="outline" size="sm" disabled={busy} onClick={() => void restore({ cards: cards.map((c) => c.id) })} data-testid="deleted-restore-all">
										<ArchiveRestoreIcon className="size-4" /> {partial ? `Restore ${cards.length}` : "Restore all"}
									</Button>
									<Button variant="ghost" size="sm" disabled={busy} onClick={() => setPurge({ cards })} data-testid="deleted-purge">
										<Trash2Icon className="size-4" /> {partial ? `Delete ${cards.length} for good` : "Delete for good"}
									</Button>
								</>
							)}
							{g.lessons.map((l) => (
								<span key={l.id} className="flex shrink-0 items-center gap-2" data-testid="deleted-lesson">
									<Button variant="outline" size="sm" disabled={busy} onClick={() => void restore({ lessons: [l.id] })} data-testid="deleted-lesson-restore">
										<ArchiveRestoreIcon className="size-4" /> Restore
									</Button>
									<Button variant="ghost" size="sm" disabled={busy} onClick={() => setPurgeLesson(l)} data-testid="deleted-lesson-purge">
										<Trash2Icon className="size-4" /> Delete for good
									</Button>
								</span>
							))}
							{g.quizzes.map((q) => (
								<span key={q.id} className="flex shrink-0 items-center gap-2" data-testid="deleted-quiz">
									<Button variant="outline" size="sm" disabled={busy} onClick={() => void restore({ quizzes: [q.id] })} data-testid="deleted-quiz-restore">
										<ArchiveRestoreIcon className="size-4" /> Restore
									</Button>
									<Button variant="ghost" size="sm" disabled={busy} onClick={() => setPurge({ cards: [], quiz: q })} data-testid="deleted-quiz-purge">
										<Trash2Icon className="size-4" /> Delete for good
									</Button>
								</span>
							))}
							{g.pdfs.map((p) => (
								<span key={p.id} className="flex shrink-0 items-center gap-2" data-testid="deleted-pdf">
									<Button variant="outline" size="sm" disabled={busy} onClick={() => void restore({ pdfs: [p.id] })} data-testid="deleted-pdf-restore">
										<ArchiveRestoreIcon className="size-4" /> Restore
									</Button>
									<Button variant="ghost" size="sm" disabled={busy} onClick={() => setPurge({ cards: [], pdf: p })} data-testid="deleted-pdf-purge">
										<Trash2Icon className="size-4" /> Delete for good
									</Button>
								</span>
							))}
						</div>
						{open && cards.length > 0 && (
							<div className="mt-2 flex justify-end">
								<Link href={`/cards?q=${encodeURIComponent(deletedCardsQuery(g.deletionId, g.courseId === null ? null : g.course, partial ? searchText : ""))}`} className="text-xs text-sky-400 hover:underline" data-testid="deleted-open-cards">
									Open in Cards
								</Link>
							</div>
						)}
						{open && cards.length > 0 && (
							<ul className="mt-2 divide-y rounded-md border" data-testid="deleted-cards">
								{cards.map((c) => (
									<li key={c.id} className="flex items-center gap-3 px-3 py-1.5" data-testid="deleted-card">
										<span className="min-w-0 flex-1 truncate text-sm" data-testid="deleted-card-question">
											{c.question || "(empty)"}
										</span>
										<Button variant="outline" size="sm" disabled={busy} onClick={() => void restore({ cards: [c.id] })} data-testid="deleted-card-restore">
											<ArchiveRestoreIcon className="size-4" /> Restore
										</Button>
									</li>
								))}
							</ul>
						)}
					</li>
				);
			})}
			{purge && (
				<ConfirmDialog
					testid="deleted-purge-confirm"
					title="Delete for good?"
					confirmLabel="Delete for good"
					busyLabel="Deleting…"
					destructive
					busy={busy}
					onClose={() => setPurge(null)}
					onConfirm={() => void purgeNow(purge)}
				>
					<p data-testid="deleted-purge-text">
						{purge.quiz
							? "Delete this practice quiz for good? Its questions and answers are removed; cards you adopted from it stay."
							: purge.pdf
							? `Delete ${purge.pdf.title} for good? The PDF and its pages are removed; its cards stay.`
							: purge.cards.length === 1
								? "Delete this card for good? It cannot be brought back in the app."
								: `Delete ${purge.cards.length} cards for good? They cannot be brought back in the app.`}
					</p>
				</ConfirmDialog>
			)}
			<DeleteSessionDialog
				chat={purgeLesson}
				onClose={() => setPurgeLesson(null)}
				onDeleted={(_id, _mode, graphRevision) => {
					setPurgeLesson(null);
					window.dispatchEvent(new CustomEvent("lh:graph-revision", { detail: { revision: graphRevision } }));
					void changed();
				}}
			/>
		</>
	);
}
