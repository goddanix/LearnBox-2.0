"use client";

import { useEffect } from "react";
import { createPortal } from "react-dom";
import { useBackdropDismiss } from "@/components/backdrop-dismiss";

/**
 * The confirmation before cards are deleted from the Cards screen: how many, what stays (the review history), that it can be undone right
 * after, and what happens on the phone. Portaled like the other delete dialogs; Cancel has the focus, so a stray Enter does not delete.
 * Esc closes it and goes no further.
 */
export function DeleteCardsDialog({ count, busy, onClose, onConfirm }: { count: number; busy: boolean; onClose: () => void; onConfirm: () => void }) {
	const backdropDismiss = useBackdropDismiss(() => {
		if (!busy) onClose();
	});

	useEffect(() => {
		const onKeyDown = (e: KeyboardEvent) => {
			if (e.key === "Escape") {
				// one Esc, one layer
				e.preventDefault();
				e.stopPropagation();
				onClose();
			}
		};
		document.addEventListener("keydown", onKeyDown);
		return () => document.removeEventListener("keydown", onKeyDown);
	}, [onClose]);

	return createPortal(
		<div className="fixed inset-0 z-50 flex items-center justify-center bg-background/80" {...backdropDismiss}>
			<div role="alertdialog" aria-modal="true" aria-label="Delete cards" data-testid="cards-delete-dialog" onClick={(e) => e.stopPropagation()} className="w-[30rem] max-w-[calc(100vw-2rem)] rounded-xl border bg-card p-5 shadow-xl">
				<h2 className="text-sm font-semibold text-destructive" data-testid="cards-delete-title">
					{count === 1 ? "Delete this card?" : `Delete ${count} cards?`}
				</h2>
				<p className="mt-2 text-sm text-muted-foreground">
					{count === 1 ? "The card leaves your collection." : `The ${count} cards leave your collection.`} Their review history stays; you can undo this right after or restore {count === 1 ? "it" : "them"} from Deleted in the Archive.
				</p>
				<p className="mt-2 text-sm text-muted-foreground">Your phone drops {count === 1 ? "it" : "them"} at its next update; answers it gave for {count === 1 ? "it" : "them"} in the meantime are skipped.</p>
				<div className="mt-4 flex justify-end gap-2">
					<button
						type="button"
						autoFocus
						disabled={busy}
						onClick={onClose}
						data-testid="cards-delete-cancel"
						className="rounded-sm px-3 py-1.5 text-xs text-muted-foreground transition-colors hover:text-foreground disabled:opacity-40"
					>
						Cancel
					</button>
					<button
						type="button"
						disabled={busy}
						onClick={onConfirm}
						data-testid="cards-delete-confirm"
						className="rounded-sm border border-destructive/50 bg-destructive/10 px-3 py-1.5 text-xs text-destructive transition-colors hover:bg-destructive/20 disabled:opacity-40"
					>
						{busy ? "Deleting…" : count === 1 ? "Delete" : `Delete ${count} cards`}
					</button>
				</div>
			</div>
		</div>,
		document.body,
	);
}
