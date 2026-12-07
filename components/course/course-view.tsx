"use client";

import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import Link from "next/link";
import { ArchiveIcon, BookOpenIcon, CheckIcon, DumbbellIcon, FileUpIcon, GraduationCapIcon, LayersIcon, PencilIcon, SparklesIcon } from "lucide-react";
import { StartedAsNewNotice, useRestoreProgress } from "@/components/archive/restore-progress";
import { CourseAudio } from "@/components/create/course-audio";
import { CourseExams } from "@/components/course/course-exams";
import { CourseNotes } from "@/components/create/course-notes";
import { SidebarToggle, timeAgo } from "@/components/sidebar";
import { STUDY_CHANGED } from "@/components/settings/study-section.tsx";
import { patchJson, postJson, studyApi as api } from "@/components/study/api";
import { ExamPicks } from "@/components/study/exam-picks";
import { Runs } from "@/components/quiz/quiz-start";
import { SubdeckTools } from "@/components/course/subdeck-tools";
import { SubdeckList } from "@/components/study/subdeck-list";
import { WeakSpots } from "@/components/study/study-view";
import { COURSE_STYLE, TASK_TONE, daysLabel, examLabel } from "@/components/today/course-style";
import { Input } from "@/components/ui/input";
import { cn } from "@/lib/utils";
import { ConfirmDialog } from "@/components/create/confirm-dialog";
import { ArchiveCourseDialog } from "@/components/course/archive-course-dialog";
import { COURSE_COLORS, DEFAULT_MIX_LEARNING, DEFAULT_MIX_NEW, MIX_MAX, pageRanges } from "@/src/core";
import type { CourseColor, CourseExam, CourseLecture, CourseLesson, CoursePageData, CreateCourse, CreateJobSummary, LectureCoverageView, LectureSource } from "@/src/core";

/**
 * The page of one course (Learnbox 2.0, 2026-11): everything that belongs to it in one place — a coloured head with the
 * course's settings (name, new cards a day, the study order, colour), the buttons to learn, its exams (2026-12), the subdecks, the material,
 * the lessons, the weak spots, and the notes and audio summary. The Today plan links here from every course card.
 */

const KIND_LABEL: Record<CreateJobSummary["kind"], string> = { mcq: "Multiple-choice test", cards: "Flashcards", lesson: "Lesson cards" };

export function CourseView({ courseId }: { courseId: string }) {
	const [page, setPage] = useState<CoursePageData | null>(null);
	const [createCourse, setCreateCourse] = useState<CreateCourse | null>(null);
	const [error, setError] = useState<string | null>(null);
	/** The cards a restore just started as new (their ids): the line with the Undo, kept here because the bar is gone once the course is back. */
	const [startedAsNew, setStartedAsNew] = useState<string[] | null>(null);

	const load = useCallback(async () => {
		try {
			setPage(await api<CoursePageData>(`/api/study/courses/${encodeURIComponent(courseId)}`));
			setError(null);
		} catch (e) {
			setError(e instanceof Error ? e.message : String(e));
		}
		// The notes and the audio summary read the course in the Create shape; without it they are just left out.
		try {
			const out = await api<{ courses: CreateCourse[] }>("/api/create/courses?archived=include");
			setCreateCourse(out.courses.find((c) => c.id === courseId) ?? null);
		} catch {
			setCreateCourse(null);
		}
	}, [courseId]);

	const archived = Boolean(page?.course.archivedAt);

	useEffect(() => {
		void load();
		const onChanged = () => void load();
		window.addEventListener(STUDY_CHANGED, onChanged);
		return () => window.removeEventListener(STUDY_CHANGED, onChanged);
	}, [load]);

	return (
		<div className="flex h-dvh flex-col" data-testid="course-view">
			<header className="flex items-center gap-2 px-3 py-2">
				<SidebarToggle />
			</header>
			<main className="min-h-0 flex-1 overflow-y-auto">
				<div className="mx-auto flex w-full max-w-3xl flex-col gap-4 px-4 pb-10">
					{error && (
						<p className="rounded-md border border-red-500/40 p-3 text-sm text-red-400" role="alert" data-testid="course-error">
							{error}
						</p>
					)}
					{!page && !error && <p className="text-sm text-muted-foreground">Loading…</p>}
					{page && (
						<>
							{startedAsNew && <StartedAsNewNotice ids={startedAsNew} testid="course-notice" onUndone={() => void load()} onClose={() => setStartedAsNew(null)} />}
							{archived && <ArchivedBar courseId={page.course.id} name={page.course.name} onRestored={(reset) => { setStartedAsNew(reset.length > 0 ? reset : null); void load(); }} />}
							<Head page={page} onChanged={() => void load()} />
							<Actions page={page} onChanged={() => void load()} />
							<CourseExams page={page} onChanged={() => void load()} />
							<section className="overflow-hidden rounded-xl border bg-card" aria-label="Subdecks" data-testid="course-subdecks">
								<SubdeckList courseId={page.course.id} subdecks={page.subdecks} onChanged={() => void load()} defaultOpen withLessons noLessonLinks={archived} />
							</section>
							{createCourse && <SubdeckTools course={createCourse} onChanged={() => void load()} />}
							<Material courseId={page.course.id} jobs={page.jobs} lectures={page.lectures} exams={page.exams} archived={archived} onChanged={() => void load()} />
							<Lessons lessons={page.lessons} onChanged={() => void load()} />
							{page.quizzes.length > 0 && <Runs runs={page.quizzes} title="Practice quizzes" />}
							<section className="overflow-hidden rounded-xl border bg-card" aria-label="Weak spots" data-testid="course-weak">
								{page.weak.length > 0 ? (
									<WeakSpots course={page.course} cards={page.weak} lessons={page.lessons} />
								) : (
									<p className="px-4 py-2 text-xs text-muted-foreground">No weak spots — cards you keep getting wrong show up here.</p>
								)}
							</section>
							{createCourse && (
								<div className="flex flex-col gap-4">
									<CourseNotes course={createCourse} />
									<CourseAudio course={createCourse} />
								</div>
							)}
						</>
					)}
				</div>
			</main>
		</div>
	);
}

// ─── head: name, exam, progress, settings ──────────────────────────────────

/** A setting that saves when the field is left (or Enter is pressed): the draft is local, a refused value shows the server's message. */
function useSetting(courseId: string, onChanged: () => void) {
	const [error, setError] = useState<string | null>(null);
	const save = useCallback(
		async (patch: Record<string, unknown>) => {
			try {
				await api(`/api/study/courses/${encodeURIComponent(courseId)}`, patchJson(patch));
				setError(null);
				window.dispatchEvent(new Event(STUDY_CHANGED));
				onChanged();
				return true;
			} catch (e) {
				setError(e instanceof Error ? e.message : String(e));
				return false;
			}
		},
		[courseId, onChanged],
	);
	return { save, error };
}

function Head({ page, onChanged }: { page: CoursePageData; onChanged: () => void }) {
	const { course, today } = page;
	const style = COURSE_STYLE[course.color];
	const { save, error } = useSetting(course.id, onChanged);
	const [renaming, setRenaming] = useState(false);
	const [archiving, setArchiving] = useState(false);
	const [name, setName] = useState(course.name);
	const pct = today.total > 0 ? Math.round((today.learned / today.total) * 100) : 0;

	async function rename() {
		const clean = name.trim();
		if (!clean || clean === course.name) {
			setName(course.name);
			setRenaming(false);
			return;
		}
		if (await save({ name: clean })) setRenaming(false);
	}

	return (
		<section className="overflow-hidden rounded-xl border bg-card" data-testid="course-head" data-color={course.color}>
			<div className={cn("flex flex-col gap-3 border-b px-4 py-4", style.head)}>
				<div className="flex items-center gap-2">
					{renaming ? (
						<form
							className="flex min-w-0 flex-1 items-center gap-2"
							onSubmit={(e) => {
								e.preventDefault();
								void rename();
							}}
						>
							<Input value={name} onChange={(e) => setName(e.target.value)} maxLength={80} aria-label="Course name" autoFocus data-testid="course-name-input" onBlur={() => void rename()} />
						</form>
					) : (
						<>
							<h1 className="min-w-0 flex-1 truncate text-xl font-medium" data-testid="course-name">
								{course.name}
							</h1>
							<button
								type="button"
								aria-label="Rename the course"
								data-testid="course-rename"
								onClick={() => {
									setName(course.name);
									setRenaming(true);
								}}
								className="rounded-md p-1.5 text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
							>
								<PencilIcon className="size-4" />
							</button>
							{!course.archivedAt && (
								<button
									type="button"
									data-testid="course-archive"
									title="Put the course into the archive; nothing is deleted"
									onClick={() => setArchiving(true)}
									className="flex items-center gap-1.5 rounded-md px-2 py-1.5 text-xs text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
								>
									<ArchiveIcon className="size-3.5" aria-hidden="true" /> Archive course
								</button>
							)}
						</>
					)}
				</div>
				<div className="flex flex-wrap items-end gap-x-5 gap-y-3 text-xs text-muted-foreground">
					{today.nextExam && (
						<span className="flex flex-col gap-1" data-testid="course-next-exam">
							Next exam
							<span className="flex h-8 items-center text-sm text-foreground">
								{today.nextExam.name} · {examLabel(today.nextExam.date)} · <span className={cn("ml-1", style.text)}>{daysLabel(today.nextExam.daysLeft)}</span>
							</span>
						</span>
					)}
					<NumberSetting
						label="New cards a day"
						value={course.newPerDay}
						min={1}
						max={500}
						placeholder={`auto (${page.newQuota})`}
						testid="course-new-per-day"
						hint="Empty = spread the new cards of each exam evenly up to it"
						onSave={(v) => save({ newPerDay: v ?? null })}
					/>
					{/* the two numbers of the study order stay side by side when the row wraps */}
					<div className="flex items-end gap-x-5" data-testid="course-mix">
						<NumberSetting
							label="New in a row"
							value={course.mixNew}
							min={0}
							max={MIX_MAX}
							placeholder={String(DEFAULT_MIX_NEW)}
							testid="course-mix-new"
							hint="Studying: this many new cards (or due reviews), then the learning cards. 0 = learning cards first"
							onSave={(v) => save({ mixNew: v ?? null })}
						/>
						<NumberSetting
							label="Learning in a row"
							value={course.mixLearning}
							min={0}
							max={MIX_MAX}
							placeholder={String(DEFAULT_MIX_LEARNING)}
							testid="course-mix-learning"
							hint="Then this many learning cards. 0 = new cards first"
							onSave={(v) => save({ mixLearning: v ?? null })}
						/>
					</div>
				</div>
				<div className="flex items-center gap-2" role="radiogroup" aria-label="Course colour" data-testid="course-colors">
					{COURSE_COLORS.map((c) => (
						<button
							key={c}
							type="button"
							role="radio"
							aria-checked={course.color === c}
							aria-label={c}
							title={c}
							data-testid={`course-color-${c}`}
							onClick={() => void save({ color: c })}
							className={cn("size-5 rounded-full ring-offset-2 ring-offset-card transition", COURSE_STYLE[c].dot, course.color === c ? cn("ring-2", COURSE_STYLE[c].ring) : "opacity-70 hover:opacity-100")}
						/>
					))}
				</div>
				{error && (
					<p className="text-xs text-red-400" role="alert" data-testid="course-settings-error">
						{error}
					</p>
				)}
			</div>
			<div className="flex items-center gap-3 px-4 py-2.5 text-xs text-muted-foreground">
				<div className="h-1.5 flex-1 overflow-hidden rounded-full bg-muted" role="progressbar" aria-valuemin={0} aria-valuemax={today.total} aria-valuenow={today.learned} aria-label="Cards learned">
					<div className={cn("h-full", style.bar)} style={{ width: `${pct}%` }} />
				</div>
				<span className="tabular-nums" data-testid="course-learned">
					{today.learned} of {today.total} learned
				</span>
			</div>
			{archiving && <ArchiveCourseDialog course={course} onClose={() => setArchiving(false)} onArchived={onChanged} />}
		</section>
	);
}

/** The top of an archived course's page (2026-12): it says where the course is, and Restore course brings it back. */
function ArchivedBar({ courseId, name, onRestored }: { courseId: string; name: string; onRestored: (reset: string[]) => void }) {
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState<string | null>(null);
	const { choose, dialog } = useRestoreProgress();
	async function restore() {
		setBusy(true);
		setError(null);
		try {
			// the cards may keep their progress or begin again (2026-12); nothing to ask when none of them was ever studied
			const progress = await choose({ courseId }, { kind: "course", name });
			if (progress === null) return;
			const out = await api<{ reset?: string[] }>(`/api/study/courses/${encodeURIComponent(courseId)}/archive`, { ...postJson({ archived: false, progress }), method: "PUT" });
			window.dispatchEvent(new Event(STUDY_CHANGED));
			onRestored(out.reset ?? []);
		} catch (e) {
			setError(e instanceof Error ? e.message : String(e));
		} finally {
			setBusy(false);
		}
	}
	return (
		<div className="flex flex-wrap items-center gap-3 rounded-lg border border-amber-400/40 bg-amber-400/5 px-4 py-2.5 text-sm" data-testid="course-archived-bar">
			<ArchiveIcon aria-hidden="true" className="size-4 text-amber-300" />
			<span className="flex-1">This course is in the archive.</span>
			{error && (
				<span className="text-xs text-red-400" role="alert" data-testid="course-restore-error">
					{error}
				</span>
			)}
			<button type="button" disabled={busy} onClick={() => void restore()} data-testid="course-restore" className="rounded-md border bg-card px-3 py-1 text-xs transition-colors hover:bg-accent disabled:opacity-50">
				{busy ? "Restoring…" : "Restore course"}
			</button>
			{dialog}
		</div>
	);
}

/** A whole-number field that saves when it is left; empty is "none" (`onSave(undefined)`). */
function NumberSetting({
	label,
	value,
	min,
	max,
	placeholder,
	hint,
	testid,
	onSave,
}: {
	label: string;
	value: number | undefined;
	min: number;
	max: number;
	placeholder?: string;
	hint: string;
	testid: string;
	onSave: (value: number | undefined) => Promise<boolean>;
}) {
	const [draft, setDraft] = useState(value === undefined ? "" : String(value));
	useEffect(() => setDraft(value === undefined ? "" : String(value)), [value]);
	const commit = async () => {
		const trimmed = draft.trim();
		const next = trimmed === "" ? undefined : Number(trimmed);
		if (next === value) return;
		if (next !== undefined && !Number.isFinite(next)) return setDraft(value === undefined ? "" : String(value));
		if (!(await onSave(next))) setDraft(value === undefined ? "" : String(value));
	};
	return (
		<label className="flex flex-col gap-1" title={hint}>
			{label}
			<Input
				type="number"
				inputMode="numeric"
				min={min}
				max={max}
				value={draft}
				placeholder={placeholder}
				onChange={(e) => setDraft(e.target.value)}
				onBlur={() => void commit()}
				onKeyDown={(e) => {
					if (e.key === "Enter") {
						e.preventDefault();
						void commit();
					}
				}}
				className="h-8 w-32 text-sm"
				data-testid={testid}
			/>
		</label>
	);
}

// ─── the buttons ───────────────────────────────────────────────────────────

const BUTTON = "flex items-center gap-2 rounded-lg border bg-card px-3.5 py-2 text-sm transition-colors hover:bg-accent";

function Actions({ page, onChanged }: { page: CoursePageData; onChanged: () => void }) {
	const id = encodeURIComponent(page.course.id);
	const fileInput = useRef<HTMLInputElement>(null);
	const [uploading, setUploading] = useState(false);
	const [uploadError, setUploadError] = useState<string | null>(null);
	/** The PDFs the last upload put into this course: the next step is making flashcards from them. */
	const [added, setAdded] = useState<{ id: string; title: string }[]>([]);

	/** PDFs added here go into the library and into this course (a PDF that is in the library already is just put into the course). */
	async function upload(files: FileList | null) {
		if (!files || files.length === 0) return;
		setUploading(true);
		setUploadError(null);
		setAdded([]);
		try {
			const form = new FormData();
			for (const file of files) form.append("files", file);
			const res = await fetch("/api/library", { method: "POST", body: form });
			const body = (await res.json().catch(() => null)) as { results?: { fileName: string; ok: boolean; source?: LectureSource; error?: string }[]; error?: string } | null;
			const results = body?.results ?? [];
			const failed: string[] = results.filter((r) => !r.ok).map((r) => `${r.fileName}: ${r.error ?? "failed"}`);
			const put: { id: string; title: string }[] = [];
			for (const r of results) {
				if (!r.ok || !r.source) continue;
				try {
					await api(`/api/library/${encodeURIComponent(r.source.id)}`, patchJson({ courseId: page.course.id }));
					put.push({ id: r.source.id, title: r.source.title });
				} catch (e) {
					failed.push(`${r.fileName}: ${e instanceof Error ? e.message : String(e)}`);
				}
			}
			setUploadError(failed.length > 0 ? failed.join("\n") : !res.ok ? (body?.error ?? "Upload failed") : null);
			setAdded(put);
			onChanged();
		} finally {
			setUploading(false);
			if (fileInput.current) fileInput.current.value = "";
		}
	}
	const cards = page.today.tasks.find((t) => t.kind === "cards");
	const left = cards && cards.kind === "cards" ? cards.due + cards.fresh : 0;
	if (page.course.archivedAt) {
		/* An archived course is only to look at (2026-12): its buttons stay in place, switched off, until it is restored. */
		const off = (testid: string, tone: string, glyph: ReactNode, label: string) => (
			<button type="button" disabled data-testid={testid} title="Restore the course first" className={cn(BUTTON, "cursor-not-allowed opacity-50 hover:bg-card")}>
				<span className={cn("flex size-6 items-center justify-center rounded-md", tone)}>{glyph}</span>
				{label}
			</button>
		);
		return (
			<nav className="flex flex-wrap gap-2" aria-label="Learn" data-testid="course-actions">
				{off("course-study", TASK_TONE.cards, <LayersIcon className="size-3.5" />, "Study cards")}
				{off("course-new-lesson", TASK_TONE.lesson, <GraduationCapIcon className="size-3.5" />, "New lesson")}
				{off("course-practice", TASK_TONE.exam, <DumbbellIcon className="size-3.5" />, "Practice quiz")}
				{off("course-add-pdf", TASK_TONE.material, <FileUpIcon className="size-3.5" />, "Add PDF")}
			</nav>
		);
	}
	return (
		<nav className="flex flex-wrap gap-2" aria-label="Learn" data-testid="course-actions">
			<Link href={`/study?course=${id}`} data-testid="course-study" className={BUTTON}>
				<span className={cn("flex size-6 items-center justify-center rounded-md", TASK_TONE.cards)}>
					<LayersIcon className="size-3.5" />
				</span>
				Study cards
				{left > 0 && <span className="tabular-nums text-xs text-muted-foreground">{left} today</span>}
			</Link>
			<Link href={`/chat/new?course=${id}`} data-testid="course-new-lesson" className={BUTTON}>
				<span className={cn("flex size-6 items-center justify-center rounded-md", TASK_TONE.lesson)}>
					<GraduationCapIcon className="size-3.5" />
				</span>
				New lesson
			</Link>
			<Link href={`/quiz/new?course=${id}`} data-testid="course-practice" className={BUTTON}>
				<span className={cn("flex size-6 items-center justify-center rounded-md", TASK_TONE.exam)}>
					<DumbbellIcon className="size-3.5" />
				</span>
				Practice quiz
			</Link>
			<input ref={fileInput} type="file" accept="application/pdf" multiple hidden data-testid="course-add-pdf-input" onChange={(e) => void upload(e.target.files)} />
			<button type="button" data-testid="course-add-pdf" disabled={uploading} onClick={() => fileInput.current?.click()} className={cn(BUTTON, "disabled:opacity-60")}>
				<span className={cn("flex size-6 items-center justify-center rounded-md", TASK_TONE.material)}>
					<FileUpIcon className="size-3.5" />
				</span>
				{uploading ? "Adding…" : "Add PDF"}
			</button>
			{added.length > 0 && (
				<div className="flex w-full flex-wrap items-center gap-2 text-xs text-muted-foreground" role="status" data-testid="course-upload-next">
					<span className="text-emerald-400">{added.length === 1 ? "PDF added to this course." : `${added.length} PDFs added to this course.`}</span>
					{added.slice(0, 3).map((a) => (
						<Link key={a.id} href={`/create?lecture=${encodeURIComponent(a.id)}&course=${id}`} data-testid="course-upload-cards" className="inline-flex max-w-xs items-center gap-1.5 rounded-md border bg-card px-2 py-1 text-foreground transition-colors hover:bg-accent">
							<LayersIcon aria-hidden="true" className="size-3" /> <span className="truncate">Make flashcards{added.length > 1 ? `: ${a.title}` : ""}</span>
						</Link>
					))}
				</div>
			)}
			{uploadError && (
				<p className="w-full whitespace-pre-line rounded-md border border-red-500/40 p-2 text-xs text-red-400" role="alert" data-testid="course-upload-error">
					{uploadError}
				</p>
			)}
		</nav>
	);
}

// ─── material and lessons ──────────────────────────────────────────────────

function Material({ courseId, jobs, lectures, exams, archived, onChanged }: { courseId: string; jobs: CreateJobSummary[]; lectures: CourseLecture[]; exams: CourseExam[]; archived: boolean; onChanged: () => void }) {
	const [busy, setBusy] = useState<string | null>(null);
	const [error, setError] = useState<string | null>(null);
	/** A PDF into the archive (2026-12): it leaves the lists; the cards made from it are learned on. */
	async function archive(lectureId: string) {
		setBusy(lectureId);
		setError(null);
		try {
			await api(`/api/library/${encodeURIComponent(lectureId)}/archive`, { ...postJson({ archived: true }), method: "PUT" });
			onChanged();
		} catch (e) {
			setError(e instanceof Error ? e.message : String(e));
		} finally {
			setBusy(null);
		}
	}
	/** Which exams a PDF is for (2026-12): its cards follow at once. */
	async function saveExams(lectureId: string, ids: string[]) {
		setBusy(lectureId);
		setError(null);
		try {
			await api(`/api/library/${encodeURIComponent(lectureId)}`, patchJson({ exams: ids }));
			onChanged();
		} catch (e) {
			setError(e instanceof Error ? e.message : String(e));
		} finally {
			setBusy(null);
		}
	}
	return (
		<section className="flex flex-col gap-1.5" aria-label="Material" data-testid="course-material">
			<h2 className="flex items-center gap-2 text-xs uppercase tracking-widest text-muted-foreground/70">
				<SparklesIcon aria-hidden="true" className="size-3.5" /> Material
			</h2>
			{lectures.length === 0 && jobs.length === 0 && <p className="text-sm text-muted-foreground">No PDFs for this course yet. Add one with “Add PDF” above.</p>}
			{lectures.map((l) => (
				<div key={l.id} data-testid="course-lecture" className="flex items-center gap-3 rounded-lg border bg-card px-4 py-2.5 text-sm">
					<span className="flex min-w-0 flex-1 flex-col">
						<span className="truncate">{l.title}</span>
						<span className="text-xs text-muted-foreground">
							PDF{l.pages ? ` · ${l.pages} pages` : ""}
							{l.subdeck && ` · ${l.subdeck}`}
						</span>
						<ExamPicks choices={exams} value={l.exams} disabled={busy === l.id} onChange={(ids) => void saveExams(l.id, ids)} testid="course-lecture-exams" />
					</span>
					{archived ? (
						<span aria-disabled="true" data-testid="course-lecture-cards" title="Restore the course to make cards" className="shrink-0 rounded-md border px-2.5 py-1 text-xs text-muted-foreground opacity-50">
							{l.needsCards ? "Make cards" : "Make more cards"}
						</span>
					) : (
						<Link
							href={`/create?lecture=${encodeURIComponent(l.id)}&course=${encodeURIComponent(courseId)}`}
							data-testid="course-lecture-cards"
							className={cn("shrink-0 rounded-md border px-2.5 py-1 text-xs transition-colors hover:bg-accent", l.needsCards ? "border-emerald-400/50 text-emerald-300" : "text-muted-foreground")}
						>
							{l.needsCards ? "Make cards" : "Make more cards"}
						</Link>
					)}
					<button
						type="button"
						disabled={busy === l.id}
						onClick={() => void archive(l.id)}
						title="Put the PDF into the archive; its cards are learned on"
						data-testid="course-lecture-archive"
						className="shrink-0 rounded-md border px-2.5 py-1 text-xs text-muted-foreground transition-colors hover:bg-accent hover:text-foreground disabled:opacity-50"
					>
						Archive
					</button>
				</div>
			))}
			{error && (
				<p className="text-xs text-red-400" role="alert" data-testid="course-material-error">
					{error}
				</p>
			)}
			{jobs.map((j) => (
				<Link key={j.id} href={`/create?job=${encodeURIComponent(j.id)}`} data-testid="course-job" className="flex flex-col gap-0.5 rounded-lg border bg-card px-4 py-2.5 text-sm transition-colors hover:bg-accent">
					<span className="truncate">{j.name}</span>
					<span className="text-xs text-muted-foreground">
						{KIND_LABEL[j.kind]} · {j.counts.done} of {j.total} {j.kind === "lesson" ? "statements" : "pages"} · {j.drafts} drafts · {j.adopted} in your cards
						{j.drafts - j.adopted > 0 && !j.running && <span className="text-emerald-300"> · {j.drafts - j.adopted} waiting</span>}
					</span>
				</Link>
			))}
		</section>
	);
}

function Lessons({ lessons, onChanged }: { lessons: CourseLesson[]; onChanged: () => void }) {
	const [busy, setBusy] = useState<string | null>(null);
	/** Marking a lecture done with pages or topics still open: the list first, then the learner decides. */
	const [gaps, setGaps] = useState<{ lesson: CourseLesson; coverage: LectureCoverageView } | null>(null);
	async function askDone(l: CourseLesson) {
		const body = await api<{ coverage: LectureCoverageView | null }>(`/api/chats/${encodeURIComponent(l.id)}/lecture-coverage`).catch(() => null);
		if (body?.coverage && !body.coverage.complete) setGaps({ lesson: l, coverage: body.coverage });
		else await setDone(l, true);
	}
	async function setDone(l: CourseLesson, done: boolean) {
		setBusy(l.id);
		try {
			await api(`/api/chats/${encodeURIComponent(l.id)}/done`, { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ done }) });
			onChanged();
		} finally {
			setBusy(null);
		}
	}
	return (
		<section className="flex flex-col gap-1.5" aria-label="Lessons" data-testid="course-lessons">
			<h2 className="flex items-center gap-2 text-xs uppercase tracking-widest text-muted-foreground/70">
				<BookOpenIcon aria-hidden="true" className="size-3.5" /> Lessons
			</h2>
			{lessons.length === 0 && <p className="text-sm text-muted-foreground">No lessons yet. Start one from the buttons above, or from a subdeck.</p>}
			{lessons.map((l) => (
				<div key={l.id} data-testid="course-lesson" data-open={l.open ? "true" : "false"} data-done={l.done ? "true" : "false"} className="flex items-center gap-3 rounded-lg border bg-card px-4 py-2.5">
					<Link href={`/chat/${l.id}`} className="flex min-w-0 flex-1 flex-col text-sm transition-colors hover:text-foreground">
						<span className="truncate">{l.title}</span>
						<span className="text-xs text-muted-foreground">
							{l.done ? "Done" : l.waiting ? "A question is waiting" : l.plan ? (l.open ? `Step ${Math.max(1, l.plan.reached)} of ${l.plan.total}` : "Plan through") : "Planning"} · {timeAgo(l.updatedAt)}
						</span>
					</Link>
					<button
						type="button"
						disabled={busy === l.id}
						data-testid="course-lesson-done"
						onClick={() => void (l.done ? setDone(l, false) : askDone(l))}
						className="flex shrink-0 items-center gap-1 text-xs text-muted-foreground transition-colors hover:text-foreground disabled:opacity-50"
					>
						{l.done && <CheckIcon aria-hidden="true" className="size-3" />}
						{l.done ? "Reopen" : "Mark as done"}
					</button>
				</div>
			))}
			{gaps && (
				<ConfirmDialog
					testid="lecture-gaps"
					title="This lecture is not fully covered"
					confirmLabel="Mark as done anyway"
					busyLabel="Saving…"
					busy={busy === gaps.lesson.id}
					onClose={() => setGaps(null)}
					onConfirm={() => {
						const lesson = gaps.lesson;
						setGaps(null);
						void setDone(lesson, true);
					}}
				>
					<p>
						{gaps.coverage.readPages} of {gaps.coverage.totalPages} pages read, {gaps.coverage.coveredTopics} of {gaps.coverage.totalTopics} topics covered. Still open:
					</p>
					<ul className="mt-2 max-h-64 list-disc overflow-y-auto pl-5 text-xs">
						{gaps.coverage.lectures
							.flatMap((c) => c.topics)
							.filter((t) => !t.covered)
							.map((t) => (
								<li key={t.key}>
									{t.title} (pp. {t.pageStart}-{t.pageEnd}){t.unreadPages.length > 0 ? `: unread pp. ${pageRanges(t.unreadPages)}` : ": no check yet"}
								</li>
							))}
					</ul>
				</ConfirmDialog>
			)}
		</section>
	);
}
