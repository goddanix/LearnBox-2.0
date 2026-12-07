"use client";

import { useEffect, useState } from "react";
import { ConfirmDialog } from "@/components/create/confirm-dialog";
import type { ChatListItem } from "@/src/core";

/**
 * The sidebar's "Delete…" on a lesson (2026-12): a short confirm, because a deleted lesson is not gone — it moves to Deleted in the Archive,
 * where it can be restored or deleted for good (that is where the question about its knowledge in the graph is asked, DeleteSessionDialog).
 * A refusal (409: a turn or background job is running) stays on the dialog with the server's own line, so the learner can try again.
 */
export function DeleteLessonConfirm({
	chat,
	onClose,
	onDeleted,
}: {
	/** The lesson up for deletion; null = closed. */
	chat: Pick<ChatListItem, "id" | "title"> | null;
	onClose: () => void;
	/** Success path — the sidebar owns navigation + list patching. */
	onDeleted: (id: string) => void;
}) {
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState<string | null>(null);

	// fresh state per lesson
	useEffect(() => {
		setBusy(false);
		setError(null);
	}, [chat?.id]);

	if (!chat) return null;

	const run = async () => {
		setBusy(true);
		setError(null);
		try {
			const res = await fetch(`/api/chats/${encodeURIComponent(chat.id)}/deleted`, {
				method: "PUT",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ deleted: true }),
			});
			if (!res.ok) {
				const body = (await res.json().catch(() => null)) as { error?: string } | null;
				setError(body?.error ?? `Delete failed (${res.status})`);
				setBusy(false);
				return;
			}
			onDeleted(chat.id);
		} catch {
			setError("Delete failed — network error. Try again.");
			setBusy(false);
		}
	};

	return (
		<ConfirmDialog testid="lesson-delete-confirm" title="Delete lesson?" confirmLabel="Delete" busyLabel="Deleting…" destructive busy={busy} onClose={onClose} onConfirm={() => void run()}>
			<p data-testid="lesson-delete-confirm-text">
				Delete {chat.title}? It moves to Deleted in the Archive; you can restore it or delete it for good there.
			</p>
			{error && (
				<p role="alert" data-testid="lesson-delete-confirm-error" className="text-xs text-red-400">
					{error}
				</p>
			)}
		</ConfirmDialog>
	);
}
