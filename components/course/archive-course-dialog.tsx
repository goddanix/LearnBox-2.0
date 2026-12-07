"use client";

import { useEffect, useState } from "react";
import { ConfirmDialog } from "@/components/create/confirm-dialog";
import { STUDY_CHANGED } from "@/components/settings/study-section.tsx";
import { postJson, studyApi as api } from "@/components/study/api";
import type { CourseArchiveCounts } from "@/src/core";

/**
 * The question before a course goes into the archive (Learnbox 2.0, 2026-12), shared by the course page and the sidebar's context menu.
 * It asks the server what the course holds (GET .../archive) and says it in the learner's words; Archive course puts it away
 * (PUT { archived: true }) and tells the sidebar and Today to reload. A card run or a practice quiz still running stops it: the
 * dialog then only says so. Nothing is deleted either way.
 */

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;

export function ArchiveCourseDialog({ course, onClose, onArchived }: { course: { id: string; name: string }; onClose: () => void; onArchived?: () => void }) {
	const [counts, setCounts] = useState<CourseArchiveCounts | null>(null);
	const [error, setError] = useState<string | null>(null);
	const [busy, setBusy] = useState(false);
	const url = `/api/study/courses/${encodeURIComponent(course.id)}/archive`;

	useEffect(() => {
		let live = true;
		void api<CourseArchiveCounts>(url)
			.then((c) => {
				if (live) setCounts(c);
			})
			.catch((e: unknown) => {
				if (live) setError(e instanceof Error ? e.message : String(e));
			});
		return () => {
			live = false;
		};
	}, [url]);

	async function archive() {
		setBusy(true);
		setError(null);
		try {
			await api(url, { ...postJson({ archived: true }), method: "PUT" });
			window.dispatchEvent(new Event(STUDY_CHANGED));
			onArchived?.();
			onClose();
		} catch (e) {
			setError(e instanceof Error ? e.message : String(e));
		} finally {
			setBusy(false);
		}
	}

	if (!counts && !error) return null;
	if (!counts || counts.running) {
		return (
			<ConfirmDialog testid="archive-course" title={`Archive ${course.name}?`} confirmLabel="OK" busyLabel="OK" infoOnly busy={false} onClose={onClose} onConfirm={onClose}>
				<p data-testid="archive-course-running">{counts ? `A card run or a practice quiz of ${course.name} is still running. Archive the course when it is done.` : error}</p>
			</ConfirmDialog>
		);
	}
	return (
		<ConfirmDialog testid="archive-course" title={`Archive ${course.name}?`} confirmLabel="Archive course" busyLabel="Archiving…" busy={busy} onClose={onClose} onConfirm={() => void archive()}>
			<p data-testid="archive-course-text">
				The course leaves the sidebar, Today, studying and your phone, with its {plural(counts.cards, "card")}, {plural(counts.lessons, "lesson")} and {plural(counts.pdfs, "PDF")}. Nothing is deleted; you can restore it from the Archive.
			</p>
			{error && (
				<p className="text-xs text-red-400" role="alert" data-testid="archive-course-error">
					{error}
				</p>
			)}
		</ConfirmDialog>
	);
}
