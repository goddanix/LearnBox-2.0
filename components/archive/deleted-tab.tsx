"use client";

import { useState } from "react";
import { ArchiveRestoreIcon, ChevronDownIcon, ChevronRightIcon, Trash2Icon } from "lucide-react";
import { ConfirmDialog } from "@/components/create/confirm-dialog";
import { DeleteSessionDialog } from "@/components/delete-session-dialog";
import { STUDY_CHANGED } from "@/components/settings/study-section";
import { postJson, studyApi } from "@/components/study/api";
import { Button } from "@/components/ui/button";
import type { DeletedGroup } from "@/src/core";

const noun = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;
const day = (iso: string) => new Date(iso).toLocaleDateString(undefined, { dateStyle: "medium" });

/** What a group holds, in one phrase: `614 cards`, a lesson's or a PDF's title; a mix of kinds is joined with ", ". */
const whatOf = (g: DeletedGroup): string =>
	[g.cards.length > 0 ? noun(g.cards.length, "card", "cards") : "", ...g.lessons.map((l) => l.title), ...g.pdfs.map((p) => p.title)].filter(Boolean).join(", ");

/** What "Delete for good" is about to remove: cards (a count) or one PDF. */
type Purge = { group: DeletedGroup; pdf?: { id: string; title: string } };

/**
 * The Deleted tab of the Archive screen (2026-12): everything the learner deleted — cards, lessons, PDFs — in groups, one per deletion and
 * course, the newest first. Each group can be restored or deleted for good. Cards are restored together or one by one (Show cards); a
 * lesson is deleted for good through the usual delete dialog (it asks what happens to its knowledge in the graph); a PDF's cards stay.
 * `onChanged` reads the list again; the other screens hear of every change through the study-changed event.
 */
export function DeletedTab({ groups, onChanged }: { groups: DeletedGroup[] | null; onChanged: () => Promise<void> | void }) {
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
	const restore = (body: { cards?: string[]; lessons?: string[]; pdfs?: string[] }) => act(() => studyApi("/api/deleted/restore", postJson(body)));
	const purgeNow = (p: Purge) => act(() => studyApi("/api/deleted/purge", postJson(p.pdf ? { pdfs: [p.pdf.id] } : { cards: p.group.cards.map((c) => c.id) })));
	const key = (g: DeletedGroup) => `${g.deletionId}|${g.courseId ?? ""}`;
	const toggle = (g: DeletedGroup) =>
		setShown((was) => {
			const next = new Set(was);
			if (!next.delete(key(g))) next.add(key(g));
			return next;
		});

	if (groups === null) return <p className="p-6 text-sm text-muted-foreground">Loading…</p>;
	if (groups.length === 0) {
		return (
			<p className="p-6 text-sm text-muted-foreground" data-testid="archive-empty-deleted">
				Nothing in Deleted. Deleted cards, lessons and PDFs wait here until you restore them or delete them for good.
			</p>
		);
	}

	return (
		<>
			{error && (
				<p role="alert" data-testid="deleted-error" className="border-b border-destructive/40 bg-destructive/10 px-4 py-1.5 text-xs text-red-400">
					{error}
				</p>
			)}
			<ul className="divide-y" data-testid="archive-deleted">
				{groups.map((g) => {
					const open = shown.has(key(g));
					return (
						<li key={key(g)} data-testid="deleted-group" className="px-4 py-2.5">
							<div className="flex items-center gap-3">
								<div className="min-w-0 flex-1">
									<div className="truncate text-sm" data-testid="deleted-group-title">
										{[day(g.at), g.course, whatOf(g)].join(" · ")}
									</div>
									<div className="truncate text-xs text-muted-foreground" data-testid="deleted-group-cause">
										{g.causeLabel}
									</div>
								</div>
								{g.cards.length > 0 && (
									<>
										<Button variant="ghost" size="sm" onClick={() => toggle(g)} aria-expanded={open} data-testid="deleted-show-cards">
											{open ? <ChevronDownIcon className="size-4" /> : <ChevronRightIcon className="size-4" />} Show cards
										</Button>
										<Button variant="outline" size="sm" disabled={busy} onClick={() => void restore({ cards: g.cards.map((c) => c.id) })} data-testid="deleted-restore-all">
											<ArchiveRestoreIcon className="size-4" /> Restore all
										</Button>
										<Button variant="ghost" size="sm" disabled={busy} onClick={() => setPurge({ group: g })} data-testid="deleted-purge">
											<Trash2Icon className="size-4" /> Delete for good
										</Button>
									</>
								)}
							</div>
							{g.lessons.map((l) => (
								<div key={l.id} className="mt-1.5 flex items-center justify-end gap-2" data-testid="deleted-lesson">
									<span className="min-w-0 flex-1 truncate text-xs text-muted-foreground">{l.title}</span>
									<Button variant="outline" size="sm" disabled={busy} onClick={() => void restore({ lessons: [l.id] })} data-testid="deleted-lesson-restore">
										<ArchiveRestoreIcon className="size-4" /> Restore
									</Button>
									<Button variant="ghost" size="sm" disabled={busy} onClick={() => setPurgeLesson(l)} data-testid="deleted-lesson-purge">
										<Trash2Icon className="size-4" /> Delete for good
									</Button>
								</div>
							))}
							{g.pdfs.map((p) => (
								<div key={p.id} className="mt-1.5 flex items-center justify-end gap-2" data-testid="deleted-pdf">
									<span className="min-w-0 flex-1 truncate text-xs text-muted-foreground">{p.title}</span>
									<Button variant="outline" size="sm" disabled={busy} onClick={() => void restore({ pdfs: [p.id] })} data-testid="deleted-pdf-restore">
										<ArchiveRestoreIcon className="size-4" /> Restore
									</Button>
									<Button variant="ghost" size="sm" disabled={busy} onClick={() => setPurge({ group: g, pdf: p })} data-testid="deleted-pdf-purge">
										<Trash2Icon className="size-4" /> Delete for good
									</Button>
								</div>
							))}
							{open && g.cards.length > 0 && (
								<ul className="mt-2 divide-y rounded-md border" data-testid="deleted-cards">
									{g.cards.map((c) => (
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
			</ul>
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
						{purge.pdf
							? `Delete ${purge.pdf.title} for good? The PDF and its pages are removed; its cards stay.`
							: purge.group.cards.length === 1
								? "Delete this card for good? It cannot be brought back in the app."
								: `Delete ${purge.group.cards.length} cards for good? They cannot be brought back in the app.`}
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
