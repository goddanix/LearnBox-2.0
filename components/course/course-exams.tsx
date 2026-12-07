"use client";

import { useEffect, useState } from "react";
import { ArchiveIcon, CalendarIcon, PlusIcon, Trash2Icon } from "lucide-react";
import { ConfirmDialog } from "@/components/create/confirm-dialog";
import { STUDY_CHANGED } from "@/components/settings/study-section.tsx";
import { patchJson, postJson, studyApi as api } from "@/components/study/api";
import { daysLabel, examLabel } from "@/components/today/course-style";
import { Input } from "@/components/ui/input";
import { DEFAULT_EXAM_BUFFER_DAYS, EXAM_BUFFER_MAX } from "@/src/core";
import type { CourseExam, CoursePageData, ExamArchiveCounts } from "@/src/core";

/**
 * The exams of a course (Learnbox 2.0, 2026-12), on the course page: each with its day, its buffer days and what belongs to it, and a
 * form to add one. Courses have no date of their own any more: the new cards are spread over the days up to each exam.
 * "Archive" puts an exam into the archive with what belongs only to it; before its day is over the page asks first.
 */

const noun = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

export function CourseExams({ page, onChanged }: { page: CoursePageData; onChanged: () => void }) {
	const base = `/api/study/courses/${encodeURIComponent(page.course.id)}/exams`;
	const [error, setError] = useState<string | null>(null);
	const [deleting, setDeleting] = useState<CourseExam | null>(null);
	/** An exam to archive early, with what would go with it (the page asks first). */
	const [archiving, setArchiving] = useState<{ exam: CourseExam; counts: ExamArchiveCounts } | null>(null);
	const [busy, setBusy] = useState(false);
	const archiveUrl = (e: CourseExam) => `${base}/${encodeURIComponent(e.id)}/archive`;

	/** An exam that is over goes at once; one that is not over yet first says what would leave studying. */
	async function askArchive(e: CourseExam) {
		if (e.daysLeft < 0) {
			await call(archiveUrl(e), { ...postJson({ archived: true }), method: "PUT" });
			return;
		}
		try {
			setArchiving({ exam: e, counts: await api<ExamArchiveCounts>(archiveUrl(e)) });
			setError(null);
		} catch (err) {
			setError(err instanceof Error ? err.message : String(err));
		}
	}

	async function call(url: string, init: RequestInit): Promise<boolean> {
		try {
			await api(url, init);
			setError(null);
			window.dispatchEvent(new Event(STUDY_CHANGED));
			onChanged();
			return true;
		} catch (e) {
			setError(e instanceof Error ? e.message : String(e));
			return false;
		}
	}

	return (
		<section className="flex flex-col gap-1.5" aria-label="Exams" data-testid="course-exams">
			<h2 className="flex items-center gap-2 text-xs uppercase tracking-widest text-muted-foreground/70">
				<CalendarIcon aria-hidden="true" className="size-3.5" /> Exams
			</h2>
			{page.exams.length === 0 && (
				<p className="text-sm text-muted-foreground" data-testid="course-exams-empty">
					No exams yet. Add one, and the new cards that belong to it are spread over the days up to it.
				</p>
			)}
			{page.exams.map((e) => (
				<ExamRow
					key={e.id}
					exam={e}
					onSave={(patch) => call(`${base}/${encodeURIComponent(e.id)}`, patchJson(patch))}
					onArchive={() => void askArchive(e)}
					onDelete={() => setDeleting(e)}
				/>
			))}
			{page.waiting > 0 && page.waitUntil && (
				<p className="text-xs text-muted-foreground" data-testid="course-exams-waiting">
					{noun(page.waiting, "new card without an exam waits", "new cards without an exam wait")} until after {page.waitUntil.name} ({examLabel(page.waitUntil.date)}).
				</p>
			)}
			<AddExam onAdd={(body) => call(base, postJson(body))} />
			{error && (
				<p className="text-xs text-red-400" role="alert" data-testid="course-exams-error">
					{error}
				</p>
			)}
			{deleting && (
				<ConfirmDialog
					testid="exam-delete"
					title={`Delete ${deleting.name}?`}
					confirmLabel="Delete exam"
					busyLabel="Deleting…"
					destructive
					busy={busy}
					onClose={() => setDeleting(null)}
					onConfirm={() => {
						setBusy(true);
						void call(`${base}/${encodeURIComponent(deleting.id)}`, { method: "DELETE" }).finally(() => {
							setBusy(false);
							setDeleting(null);
						});
					}}
				>
					<p>The cards, PDFs and lessons stay as they are; they just no longer belong to this exam.</p>
				</ConfirmDialog>
			)}
			{archiving && (
				<ConfirmDialog
					testid="exam-archive"
					title={`Archive ${archiving.exam.name}?`}
					confirmLabel="Archive"
					busyLabel="Archiving…"
					busy={busy}
					onClose={() => setArchiving(null)}
					onConfirm={() => {
						setBusy(true);
						void call(archiveUrl(archiving.exam), { ...postJson({ archived: true }), method: "PUT" }).finally(() => {
							setBusy(false);
							setArchiving(null);
						});
					}}
				>
					<p data-testid="exam-archive-counts">
						{noun(archiving.counts.cards, "card", "cards")}, {noun(archiving.counts.lessons, "lesson", "lessons")} and {noun(archiving.counts.pdfs, "PDF", "PDFs")} leave studying. You
						can restore it from the Archive.
					</p>
				</ConfirmDialog>
			)}
		</section>
	);
}

/** One exam: the name, the day and the buffer save when their field is left; the counts say what belongs to it. */
function ExamRow({
	exam,
	onSave,
	onArchive,
	onDelete,
}: {
	exam: CourseExam;
	onSave: (patch: Record<string, unknown>) => Promise<boolean>;
	onArchive: () => void;
	onDelete: () => void;
}) {
	const [name, setName] = useState(exam.name);
	const [buffer, setBuffer] = useState(String(exam.bufferDays));
	useEffect(() => setName(exam.name), [exam.name]);
	useEffect(() => setBuffer(String(exam.bufferDays)), [exam.bufferDays]);

	async function saveName() {
		const clean = name.trim();
		if (!clean || clean === exam.name) return setName(exam.name);
		if (!(await onSave({ name: clean }))) setName(exam.name);
	}
	async function saveBuffer() {
		const n = Number(buffer.trim());
		if (buffer.trim() === "" || !Number.isFinite(n) || n === exam.bufferDays) return setBuffer(String(exam.bufferDays));
		if (!(await onSave({ bufferDays: n }))) setBuffer(String(exam.bufferDays));
	}
	const when = exam.daysLeft < 0 ? "over" : daysLabel(exam.daysLeft);

	return (
		<div className="flex flex-col gap-2 rounded-lg border bg-card px-4 py-2.5" data-testid="course-exam" data-exam={exam.id} data-over={exam.daysLeft < 0 ? "true" : "false"}>
			<div className="flex flex-wrap items-end gap-x-4 gap-y-2 text-xs text-muted-foreground">
				<label className="flex min-w-40 flex-1 flex-col gap-1">
					Name
					<Input
						type="text"
						value={name}
						maxLength={80}
						onChange={(e) => setName(e.target.value)}
						onBlur={() => void saveName()}
						onKeyDown={(e) => e.key === "Enter" && (e.preventDefault(), void saveName())}
						className="h-8 text-sm"
						aria-label="Exam name"
						data-testid="course-exam-name"
					/>
				</label>
				<label className="flex flex-col gap-1">
					Day
					<Input
						type="date"
						value={exam.date}
						onChange={(e) => e.target.value && void onSave({ date: e.target.value })}
						className="h-8 w-40 text-sm"
						aria-label="Exam day"
						data-testid="course-exam-date"
					/>
				</label>
				<label className="flex flex-col gap-1" title="Days before the exam to keep free of new cards">
					Buffer days
					<Input
						type="number"
						inputMode="numeric"
						min={0}
						max={EXAM_BUFFER_MAX}
						value={buffer}
						onChange={(e) => setBuffer(e.target.value)}
						onBlur={() => void saveBuffer()}
						onKeyDown={(e) => e.key === "Enter" && (e.preventDefault(), void saveBuffer())}
						className="h-8 w-24 text-sm"
						aria-label="Buffer days"
						data-testid="course-exam-buffer"
					/>
				</label>
				<button
					type="button"
					aria-label={`Archive ${exam.name}`}
					title="Put the exam into the archive, with what belongs only to it"
					data-testid="course-exam-archive"
					onClick={onArchive}
					className="mb-1 rounded-md p-1.5 text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
				>
					<ArchiveIcon className="size-4" />
				</button>
				<button
					type="button"
					aria-label={`Delete ${exam.name}`}
					title="Delete the exam"
					data-testid="course-exam-delete"
					onClick={onDelete}
					className="mb-1 rounded-md p-1.5 text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
				>
					<Trash2Icon className="size-4" />
				</button>
			</div>
			<p className="text-xs text-muted-foreground" data-testid="course-exam-summary">
				<span className={exam.daysLeft < 0 ? "text-amber-400" : "text-foreground"}>{when}</span> · {noun(exam.cards, "card", "cards")} · {noun(exam.pdfs, "PDF", "PDFs")} ·{" "}
				{noun(exam.lessons, "lesson", "lessons")}
			</p>
		</div>
	);
}

/** Name, day and buffer of a new exam; "Add exam" sends them. */
function AddExam({ onAdd }: { onAdd: (body: { name: string; date: string; bufferDays: number }) => Promise<boolean> }) {
	const [name, setName] = useState("");
	const [date, setDate] = useState("");
	const [buffer, setBuffer] = useState(String(DEFAULT_EXAM_BUFFER_DAYS));
	const [busy, setBusy] = useState(false);
	const ready = name.trim().length > 0 && date.length > 0 && buffer.trim() !== "";

	async function add() {
		if (!ready || busy) return;
		setBusy(true);
		const ok = await onAdd({ name: name.trim(), date, bufferDays: Number(buffer) });
		setBusy(false);
		if (ok) {
			setName("");
			setDate("");
			setBuffer(String(DEFAULT_EXAM_BUFFER_DAYS));
		}
	}

	return (
		<form
			className="flex flex-wrap items-end gap-x-4 gap-y-2 rounded-lg border border-dashed px-4 py-2.5 text-xs text-muted-foreground"
			data-testid="course-exam-add"
			onSubmit={(e) => {
				e.preventDefault();
				void add();
			}}
		>
			<label className="flex min-w-40 flex-1 flex-col gap-1">
				New exam
				<Input type="text" value={name} maxLength={80} placeholder="e.g. Anatomy exam" onChange={(e) => setName(e.target.value)} className="h-8 text-sm" data-testid="course-exam-add-name" />
			</label>
			<label className="flex flex-col gap-1">
				Day
				<Input type="date" value={date} onChange={(e) => setDate(e.target.value)} className="h-8 w-40 text-sm" data-testid="course-exam-add-date" />
			</label>
			<label className="flex flex-col gap-1" title="Days before the exam to keep free of new cards">
				Buffer days
				<Input type="number" inputMode="numeric" min={0} max={EXAM_BUFFER_MAX} value={buffer} onChange={(e) => setBuffer(e.target.value)} className="h-8 w-24 text-sm" data-testid="course-exam-add-buffer" />
			</label>
			<button
				type="submit"
				disabled={!ready || busy}
				data-testid="course-exam-add-submit"
				className="mb-0.5 flex items-center gap-1.5 rounded-lg border bg-card px-3 py-1.5 text-sm text-foreground transition-colors hover:bg-accent disabled:opacity-50"
			>
				<PlusIcon aria-hidden="true" className="size-4" /> Add exam
			</button>
		</form>
	);
}
