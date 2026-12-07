"use client";

import { type ReactNode, useEffect } from "react";
import { createPortal } from "react-dom";
import { useBackdropDismiss } from "@/components/backdrop-dismiss";

/**
 * The confirmation before something big happens on the Create page (jobs deleted with their cards, a whole document made again): a title,
 * what it will do, Cancel and the action. Portaled like the other delete dialogs; Cancel has the focus, so a stray Enter does nothing.
 * Esc closes it and goes no further. `destructive` paints the action red. `infoOnly` shows just an OK button (a notice, not a question).
 */
export function ConfirmDialog({
	testid,
	title,
	children,
	confirmLabel,
	busyLabel,
	destructive = false,
	infoOnly = false,
	busy,
	onClose,
	onConfirm,
}: {
	testid: string;
	title: string;
	children: ReactNode;
	confirmLabel: string;
	busyLabel: string;
	destructive?: boolean;
	infoOnly?: boolean;
	busy: boolean;
	onClose: () => void;
	onConfirm: () => void;
}) {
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
			<div role="alertdialog" aria-modal="true" aria-label={title} data-testid={`${testid}-dialog`} onClick={(e) => e.stopPropagation()} className="w-[32rem] max-w-[calc(100vw-2rem)] rounded-xl border bg-card p-5 shadow-xl">
				<h2 className={`text-sm font-semibold ${destructive ? "text-destructive" : ""}`} data-testid={`${testid}-title`}>
					{title}
				</h2>
				<div className="mt-2 flex flex-col gap-2 text-sm text-muted-foreground">{children}</div>
				<div className="mt-4 flex justify-end gap-2">
					{infoOnly ? (
						<button
							type="button"
							autoFocus
							onClick={onClose}
							data-testid={`${testid}-ok`}
							className="rounded-sm border bg-accent px-3 py-1.5 text-xs transition-colors hover:bg-accent/70"
						>
							OK
						</button>
					) : (
						<>
					<button
						type="button"
						autoFocus
						disabled={busy}
						onClick={onClose}
						data-testid={`${testid}-cancel`}
						className="rounded-sm px-3 py-1.5 text-xs text-muted-foreground transition-colors hover:text-foreground disabled:opacity-40"
					>
						Cancel
					</button>
					<button
						type="button"
						disabled={busy}
						onClick={onConfirm}
						data-testid={`${testid}-confirm`}
						className={
							destructive
								? "rounded-sm border border-destructive/50 bg-destructive/10 px-3 py-1.5 text-xs text-destructive transition-colors hover:bg-destructive/20 disabled:opacity-40"
								: "rounded-sm border bg-accent px-3 py-1.5 text-xs transition-colors hover:bg-accent/70 disabled:opacity-40"
						}
					>
						{busy ? busyLabel : confirmLabel}
					</button>
						</>
					)}
				</div>
			</div>
		</div>,
		document.body,
	);
}
