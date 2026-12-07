"use client";

import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { useBackdropDismiss } from "@/components/backdrop-dismiss";
import { STUDY_CHANGED } from "@/components/settings/study-section";
import { postJson, studyApi } from "@/components/study/api";
import { Button } from "@/components/ui/button";
import type { CardBulkResult, RestorePreview, RestoreProgress } from "@/src/core";

/** What is brought back: cards in the archive, a whole course, or the exam of a course. */
export type RestoreTarget = { cardIds: string[] } | { courseId: string } | { courseId: string; examId: string };

/** What the dialog is about: the cards (a count in the title) or a course/exam (its name in the title). */
export type RestoreSubject = { kind: "cards" } | { kind: "course" | "exam"; name: string };

const noun = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

/** The dialog's words: the question, and what each answer does. Pure, so the wording is tested without a screen. */
export function restoreWords(subject: RestoreSubject, preview: RestorePreview): { title: string; lines: string[] } {
	const { cards, withProgress, dueToday } = preview;
	const title = subject.kind === "cards" ? `Bring back ${noun(cards, "card", "cards")}?` : `Restore ${subject.name}?`;
	const due = dueToday === 0 ? "none of them is due today" : dueToday === 1 ? "1 of them is due today" : `${dueToday} of them are due today`;
	const lines = [subject.kind === "cards" ? `With their progress, ${due}.` : `${noun(cards, "card", "cards")} ${cards === 1 ? "comes" : "come"} back. With their progress, ${due}.`];
	if (withProgress < cards) lines.push(`${withProgress === 0 ? "None" : `Only ${withProgress}`} of them ${withProgress === 1 ? "has" : "have"} been studied before.`);
	lines.push("Start as new lets them begin again, spread up to the exam like new cards. The old answers stay for the statistics, and the notice afterwards has an Undo.");
	return { title, lines };
}

/**
 * Bringing things back from the archive can keep their progress or start them as new (2026-12). `choose` asks the server what it would mean
 * (`POST /api/archive/restore-preview`) and shows the dialog — unless none of the cards has ever been studied: then there is nothing to
 * decide and it answers "keep" at once. It answers `null` when the learner cancels. `dialog` goes anywhere in the screen's tree.
 */
export function useRestoreProgress(): { choose: (target: RestoreTarget, subject: RestoreSubject) => Promise<RestoreProgress | null>; dialog: ReactNode } {
	const [asking, setAsking] = useState<{ subject: RestoreSubject; preview: RestorePreview } | null>(null);
	const resolver = useRef<((answer: RestoreProgress | null) => void) | null>(null);

	const settle = useCallback((answer: RestoreProgress | null) => {
		const resolve = resolver.current;
		resolver.current = null;
		setAsking(null);
		resolve?.(answer);
	}, []);

	const choose = useCallback(async (target: RestoreTarget, subject: RestoreSubject): Promise<RestoreProgress | null> => {
		const preview = await studyApi<RestorePreview>("/api/archive/restore-preview", postJson(target));
		if (preview.withProgress === 0) return "keep";
		return new Promise<RestoreProgress | null>((resolve) => {
			resolver.current?.(null);
			resolver.current = resolve;
			setAsking({ subject, preview });
		});
	}, []);

	// leaving the screen with the dialog open answers it with "cancel" so nothing waits for ever
	useEffect(
		() => () => {
			resolver.current?.(null);
			resolver.current = null;
		},
		[],
	);

	return { choose, dialog: asking ? <RestoreProgressDialog subject={asking.subject} preview={asking.preview} onAnswer={settle} /> : null };
}

/** "Keep progress" (the focus, so Enter), "Start as new" and Cancel. Esc cancels and goes no further; a click beside the dialog cancels. */
function RestoreProgressDialog({ subject, preview, onAnswer }: { subject: RestoreSubject; preview: RestorePreview; onAnswer: (answer: RestoreProgress | null) => void }) {
	const { title, lines } = restoreWords(subject, preview);
	const backdropDismiss = useBackdropDismiss(() => onAnswer(null));
	useEffect(() => {
		const onKeyDown = (e: KeyboardEvent) => {
			if (e.key === "Escape") {
				e.preventDefault();
				e.stopPropagation();
				onAnswer(null);
			}
		};
		document.addEventListener("keydown", onKeyDown);
		return () => document.removeEventListener("keydown", onKeyDown);
	}, [onAnswer]);

	return createPortal(
		<div className="fixed inset-0 z-50 flex items-center justify-center bg-background/80" {...backdropDismiss}>
			<div role="alertdialog" aria-modal="true" aria-label={title} data-testid="restore-progress-dialog" onClick={(e) => e.stopPropagation()} className="w-[32rem] max-w-[calc(100vw-2rem)] rounded-xl border bg-card p-5 shadow-xl">
				<h2 className="text-sm font-semibold" data-testid="restore-progress-title">
					{title}
				</h2>
				<div className="mt-2 flex flex-col gap-2 text-sm text-muted-foreground" data-testid="restore-progress-text">
					{lines.map((line) => (
						<p key={line}>{line}</p>
					))}
				</div>
				<div className="mt-4 flex justify-end gap-2">
					<button type="button" onClick={() => onAnswer(null)} data-testid="restore-progress-cancel" className="rounded-sm px-3 py-1.5 text-xs text-muted-foreground transition-colors hover:text-foreground">
						Cancel
					</button>
					<button type="button" onClick={() => onAnswer("reset")} data-testid="restore-progress-new" className="rounded-sm border px-3 py-1.5 text-xs transition-colors hover:bg-accent/70">
						Start as new
					</button>
					<button type="button" autoFocus onClick={() => onAnswer("keep")} data-testid="restore-progress-keep" className="rounded-sm border bg-accent px-3 py-1.5 text-xs transition-colors hover:bg-accent/70">
						Keep progress
					</button>
				</div>
			</div>
		</div>,
		document.body,
	);
}

const cardsOf = (n: number) => `${n} card${n === 1 ? "" : "s"}`;

/**
 * The line after cards were brought back as new: what happened, with an Undo that gives them their earlier progress back (`unreset`, the ledger
 * was never touched). After the Undo it says so; Dismiss closes it. The screens show it where their own notices go.
 */
export function StartedAsNewNotice({ ids, onUndone, onClose, testid }: { ids: string[]; onUndone?: () => void; onClose: () => void; testid: string }) {
	const [busy, setBusy] = useState(false);
	const [undone, setUndone] = useState<number | null>(null);
	const [error, setError] = useState<string | null>(null);
	const undo = async () => {
		setBusy(true);
		setError(null);
		try {
			const out = await studyApi<CardBulkResult>("/api/cards/bulk", postJson({ action: "unreset", ids }));
			setUndone(out.changed);
			window.dispatchEvent(new Event(STUDY_CHANGED));
			onUndone?.();
		} catch (e) {
			setError(e instanceof Error ? e.message : String(e));
		} finally {
			setBusy(false);
		}
	};
	return (
		<p role="status" data-testid={testid} className="flex items-center gap-2 border-b px-3 py-1.5 text-xs text-muted-foreground">
			<span className="flex-1" data-testid={`${testid}-text`}>
				{undone !== null ? `Gave ${cardsOf(undone)} their progress back.` : `Brought back ${cardsOf(ids.length)} as new.`}
				{error && <span className="ml-2 text-red-400">{error}</span>}
			</span>
			{undone === null && (
				<Button variant="outline" size="sm" disabled={busy} onClick={() => void undo()} data-testid={`${testid}-undo`}>
					Undo
				</Button>
			)}
			<button type="button" aria-label="Dismiss" onClick={onClose} data-testid={`${testid}-dismiss`} className="text-muted-foreground hover:text-foreground">
				✕
			</button>
		</p>
	);
}
