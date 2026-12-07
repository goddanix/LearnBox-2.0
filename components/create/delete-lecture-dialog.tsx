"use client";

import { useState } from "react";
import { ConfirmDialog } from "@/components/create/confirm-dialog";
import { postJson, studyApi } from "@/components/study/api";

/**
 * The Library's "Delete" on a PDF (2026-12): the PDF moves to Deleted in the Archive — hidden everywhere, its cards stay in studying — and can
 * be restored or deleted for good there. The server's own refusal, if any, stays on the dialog.
 */
export function DeleteLectureDialog({ lecture, onClose, onDeleted }: { lecture: { id: string; title: string }; onClose: () => void; onDeleted: () => void }) {
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState<string | null>(null);

	const run = async () => {
		setBusy(true);
		setError(null);
		try {
			await studyApi(`/api/library/${encodeURIComponent(lecture.id)}/deleted`, { ...postJson({ deleted: true }), method: "PUT" });
			onDeleted();
		} catch (e) {
			setError(e instanceof Error ? e.message : String(e));
			setBusy(false);
		}
	};

	return (
		<ConfirmDialog testid="lecture-delete" title="Delete PDF?" confirmLabel="Delete" busyLabel="Deleting…" destructive busy={busy} onClose={onClose} onConfirm={() => void run()}>
			<p data-testid="lecture-delete-text">
				Delete {lecture.title}? It moves to Deleted in the Archive; its cards stay. You can restore it or delete it for good there.
			</p>
			{error && (
				<p role="alert" data-testid="lecture-delete-error" className="text-xs text-red-400">
					{error}
				</p>
			)}
		</ConfirmDialog>
	);
}
