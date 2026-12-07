"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { ArchiveIcon, FileUpIcon, SparklesIcon, Trash2Icon } from "lucide-react";
import { CardsJobDetail } from "@/components/create/cards-job-detail";
import { ConfirmDialog } from "@/components/create/confirm-dialog";
import { DeleteLectureDialog } from "@/components/create/delete-lecture-dialog";
import { JobDetail } from "@/components/create/job-detail";
import { LegacyImport } from "@/components/create/legacy-import";
import { LectureCourse } from "@/components/create/lecture-course";
import { LessonJobDetail } from "@/components/create/lesson-job-detail";
import { NewCardsForm } from "@/components/create/new-cards-form";
import { NewLessonForm } from "@/components/create/new-lesson-form";
import { NewJobForm } from "@/components/create/new-job-form";
import { SidebarToggle } from "@/components/sidebar";
import { studyApi as api, postJson } from "@/components/study/api";
import { Button } from "@/components/ui/button";
import type { CreateCourse, CreateJobSummary, CreateJobsDeleted, LectureSource, LessonSource } from "@/src/core";

/**
 * The Create area: the PDF library (the same one the lecture picker uses), the
 * jobs that turn a PDF into draft flashcards or multiple-choice questions, and
 * one job's drafts to adopt into a course. The server holds the runs; this page only polls their progress.
 * Flashcards from a lesson's statements start here too: `lesson` (a lesson's id) or `nodes` (graph nodes picked on
 * the home page) open the form for them above the library (Slice 9c).
 */

const KIND_LABEL: Record<CreateJobSummary["kind"], string> = {
	mcq: "Multiple-choice test",
	cards: "Flashcards",
	lesson: "Lesson cards",
};

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

const STATE_LABEL: Record<CreateJobSummary["state"], string> = {
	queued: "Not started",
	running: "Working",
	done: "Finished",
	stopped: "Paused",
	interrupted: "Interrupted",
};

export function CreateView({ lesson, nodes, job, lecture, course }: { lesson?: string; nodes?: string[]; job?: string; lecture?: string; course?: string } = {}) {
	const [lectures, setLectures] = useState<LectureSource[] | null>(null);
	const [jobs, setJobs] = useState<CreateJobSummary[] | null>(null);
	const [courses, setCourses] = useState<CreateCourse[] | null>(null);
	const [allCourses, setAllCourses] = useState<CreateCourse[] | null>(null);
	const [openJob, setOpenJob] = useState<{ id: string; kind: CreateJobSummary["kind"] } | null>(null);
	const [newFor, setNewFor] = useState<{ lecture: LectureSource; kind: CreateJobSummary["kind"]; courseId?: string } | null>(null);
	const [uploading, setUploading] = useState(false);
	const [error, setError] = useState<string | null>(null);
	// The statements a lesson-cards form was asked for (null: none asked, or already made into a job).
	const [lessonFor, setLessonFor] = useState<{ source: LessonSource; nodeIds?: string[] } | null>(null);
	const fileInput = useRef<HTMLInputElement>(null);
	// The jobs ticked in the list for "Delete selected", the confirmation, and what the last deletion did.
	const [selected, setSelected] = useState<Set<string>>(new Set());
	const [confirmDelete, setConfirmDelete] = useState(false);
	const [deleting, setDeleting] = useState(false);
	const [deletedNote, setDeletedNote] = useState<string | null>(null);
	// The PDF whose "Delete" is waiting for its confirmation (it moves to Deleted in the Archive).
	const [deletingLecture, setDeletingLecture] = useState<LectureSource | null>(null);

	const loadJobs = useCallback(async () => {
		try {
			const loaded = (await api<{ jobs: CreateJobSummary[] }>("/api/create/jobs?archived=exclude")).jobs;
			setJobs(loaded);
			// a ticked job that is gone (deleted, or by another window) or now running is not ticked any more
			setSelected((was) => {
				const ok = new Set(loaded.filter((j) => !j.running).map((j) => j.id));
				const next = new Set([...was].filter((id) => ok.has(id)));
				return next.size === was.size ? was : next;
			});
			setError(null);
		} catch (e) {
			setError(e instanceof Error ? e.message : String(e));
		}
	}, []);
	const loadLectures = useCallback(async () => {
		try {
			setLectures((await api<{ sources: LectureSource[] }>("/api/library")).sources);
		} catch (e) {
			setError(e instanceof Error ? e.message : String(e));
		}
	}, []);
	/** A PDF into the archive (2026-12): it leaves the library; the cards made from it are learned on. */
	const archiveLecture = useCallback(
		async (id: string) => {
			try {
				await api(`/api/library/${encodeURIComponent(id)}/archive`, { ...postJson({ archived: true }), method: "PUT" });
				await loadLectures();
			} catch (e) {
				setError(e instanceof Error ? e.message : String(e));
			}
		},
		[loadLectures],
	);
	const loadCourses = useCallback(async () => {
		try {
			setCourses((await api<{ courses: CreateCourse[] }>("/api/create/courses")).courses);
			// with the courses in the archive too: a PDF's course is shown by its name even then (the pickers stay without them)
			setAllCourses((await api<{ courses: CreateCourse[] }>("/api/create/courses?archived=include")).courses);
		} catch (e) {
			setError(e instanceof Error ? e.message : String(e));
		}
	}, []);

	useEffect(() => {
		void loadJobs();
		void loadLectures();
		void loadCourses();
	}, [loadJobs, loadLectures, loadCourses]);

	// A link to one job's drafts (the Today plan): open it once the list is there; an unknown id simply shows the list.
	const jobLinked = useRef(job);
	useEffect(() => {
		const id = jobLinked.current;
		if (!id || !jobs) return;
		jobLinked.current = undefined;
		const found = jobs.find((j) => j.id === id);
		if (found) setOpenJob({ id: found.id, kind: found.kind });
	}, [jobs]);

	// A link to the flashcard form of one PDF (the Today plan's "Make cards", a course page): open it once the PDFs and the courses are there.
	const lectureLinked = useRef(lecture);
	useEffect(() => {
		const id = lectureLinked.current;
		if (!id || !lectures || !courses) return;
		lectureLinked.current = undefined;
		const found = lectures.find((l) => l.id === id);
		if (found) setNewFor({ lecture: found, kind: "cards", courseId: course ?? found.courseId ?? undefined });
	}, [lectures, courses, course]);

	const nodeKey = (nodes ?? []).join(",");
	useEffect(() => {
		if (!lesson && !nodeKey) return;
		let live = true;
		api<LessonSource>(lesson ? `/api/create/lesson-source?chat=${encodeURIComponent(lesson)}` : `/api/create/lesson-source?nodes=${encodeURIComponent(nodeKey)}`)
			.then((source) => live && setLessonFor({ source, ...(lesson ? {} : { nodeIds: nodeKey.split(",") }) }))
			.catch((e) => live && setError(e instanceof Error ? e.message : String(e)));
		return () => {
			live = false;
		};
	}, [lesson, nodeKey]);

	/** The form is done with: the address goes back to plain /create so a reload does not open it again. */
	function closeLessonForm() {
		setLessonFor(null);
		try {
			window.history.replaceState(null, "", "/create");
		} catch {
			/* the address is a convenience only */
		}
	}

	const anyRunning = jobs?.some((j) => j.running) ?? false;
	useEffect(() => {
		if (!anyRunning) return;
		const timer = setInterval(() => void loadJobs(), 2000);
		return () => clearInterval(timer);
	}, [anyRunning, loadJobs]);

	async function upload(files: FileList | null) {
		if (!files || files.length === 0) return;
		setUploading(true);
		try {
			const form = new FormData();
			for (const file of files) form.append("files", file);
			const res = await fetch("/api/library", { method: "POST", body: form });
			const body = (await res.json().catch(() => null)) as { results?: { fileName: string; ok: boolean; error?: string }[]; error?: string } | null;
			const failed = (body?.results ?? []).filter((r) => !r.ok);
			setError(failed.length > 0 ? failed.map((r) => `${r.fileName}: ${r.error ?? "failed"}`).join("\n") : !res.ok ? (body?.error ?? "Upload failed") : null);
			await loadLectures();
		} finally {
			setUploading(false);
			if (fileInput.current) fileInput.current.value = "";
		}
	}

	const toggleSelected = (id: string) =>
		setSelected((was) => {
			const next = new Set(was);
			if (!next.delete(id)) next.add(id);
			return next;
		});
	const doomed = (jobs ?? []).filter((j) => selected.has(j.id));
	const doomedCards = doomed.reduce((sum, j) => sum + (j.cards ?? 0), 0);

	function askToDelete() {
		setDeletedNote(null);
		setConfirmDelete(true);
	}

	async function deleteSelected() {
		setDeleting(true);
		try {
			const out = await api<CreateJobsDeleted>("/api/create/jobs/delete", postJson({ ids: doomed.map((j) => j.id) }));
			setSelected(new Set());
			setDeletedNote(`Deleted ${plural(out.jobs, "job")} and ${plural(out.cards, "card")}.`);
			setError(null);
			await loadJobs();
			void loadCourses();
		} catch (e) {
			setError(e instanceof Error ? e.message : String(e));
		} finally {
			setDeleting(false);
			setConfirmDelete(false);
		}
	}

	const Detail = openJob?.kind === "cards" ? CardsJobDetail : openJob?.kind === "lesson" ? LessonJobDetail : JobDetail;

	return (
		<div className="flex h-dvh flex-col" data-testid="create-view">
			<header className="flex items-center gap-2 px-3 py-2">
				<SidebarToggle />
			</header>
			<div className={`mx-auto flex w-full ${openJob?.kind === "cards" ? "max-w-6xl" : "max-w-2xl"} flex-1 flex-col gap-4 overflow-y-auto px-4 pb-10`}>
				<div className="flex items-center gap-2 pt-4 text-muted-foreground">
					<SparklesIcon className="size-4" />
					<h1 className="text-xs uppercase tracking-widest">Library — your PDFs and the study material made from them</h1>
				</div>
				{error && (
					<p className="whitespace-pre-line rounded-md border border-red-500/40 p-3 text-sm text-red-400" role="alert">
						{error}
					</p>
				)}

				{openJob ? (
					<Detail
						jobId={openJob.id}
						courses={courses ?? []}
						onBack={() => {
							setOpenJob(null);
							void loadJobs();
							void loadCourses();
						}}
						onChanged={() => {
							void loadJobs();
							void loadCourses();
						}}
						onCourseAdded={() => void loadCourses()}
					/>
				) : (
					<>
						{lessonFor && (
							<NewLessonForm
								source={lessonFor.source}
								nodeIds={lessonFor.nodeIds}
								courses={courses ?? []}
								onCancel={closeLessonForm}
								onCreated={(job) => {
									closeLessonForm();
									setOpenJob({ id: job.id, kind: job.kind });
									void loadJobs();
								}}
							/>
						)}
						{newFor && lectures && (
							(() => {
								const created = (job: CreateJobSummary) => {
									setNewFor(null);
									setOpenJob({ id: job.id, kind: job.kind });
									void loadJobs();
								};
								return newFor.kind === "cards" ? (
									<NewCardsForm lecture={newFor.lecture} courses={courses ?? []} defaultCourseId={newFor.courseId ?? newFor.lecture.courseId ?? undefined} onCancel={() => setNewFor(null)} onCreated={created} />
								) : (
									<NewJobForm lecture={newFor.lecture} lectures={lectures} onCancel={() => setNewFor(null)} onCreated={created} />
								);
							})()
						)}

						<section className="flex flex-col gap-2" data-testid="create-library">
							<div className="flex items-center gap-2">
								<h2 className="flex-1 text-xs uppercase tracking-widest text-muted-foreground/70">Your PDFs</h2>
								<input
									ref={fileInput}
									type="file"
									accept="application/pdf"
									multiple
									hidden
									data-testid="create-upload-input"
									onChange={(e) => void upload(e.target.files)}
								/>
								<Button variant="outline" size="sm" disabled={uploading} onClick={() => fileInput.current?.click()} data-testid="create-upload">
									<FileUpIcon /> {uploading ? "Adding…" : "Add PDFs"}
								</Button>
							</div>
							{lectures === null && <p className="text-sm text-muted-foreground">Loading…</p>}
							{lectures?.length === 0 && (
								<p className="rounded-md border p-4 text-sm text-muted-foreground" data-testid="create-library-empty">
									No PDFs yet. Add your lecture slides or a question sheet; they stay in your library for lessons and for Create.
								</p>
							)}
							{lectures?.map((l) => (
								<div key={l.id} className="flex items-center gap-3 rounded-lg border bg-card px-4 py-3" data-testid="create-lecture">
									<span className="flex min-w-0 flex-1 flex-col">
										<span className="truncate text-base">{l.title}</span>
										<span className="text-xs text-muted-foreground">{l.pages ?? "?"} pages</span>
										<LectureCourse lecture={l} courses={courses ?? []} allCourses={allCourses ?? undefined} onChanged={() => void loadLectures()} />
									</span>
									<Button variant="outline" size="sm" onClick={() => setNewFor({ lecture: l, kind: "cards", courseId: l.courseId ?? undefined })} data-testid="create-cards">
										Flashcards
									</Button>
									<Button variant="outline" size="sm" onClick={() => setNewFor({ lecture: l, kind: "mcq" })} data-testid="create-mcq">
										Multiple-choice test
									</Button>
									<Button variant="ghost" size="sm" onClick={() => void archiveLecture(l.id)} title="Put the PDF into the archive; its cards are learned on" data-testid="create-lecture-archive">
										<ArchiveIcon /> Archive
									</Button>
									<Button variant="ghost" size="sm" onClick={() => setDeletingLecture(l)} title="Move the PDF to Deleted in the Archive; its cards stay" data-testid="create-lecture-delete">
										<Trash2Icon /> Delete
									</Button>
								</div>
							))}
						</section>

						<section className="flex flex-col gap-2" data-testid="create-jobs">
							<h2 className="text-xs uppercase tracking-widest text-muted-foreground/70">Drafts</h2>
							{jobs?.length === 0 && <p className="text-sm text-muted-foreground">Nothing created yet.</p>}
							{deletedNote && (
								<p className="text-sm text-emerald-400" role="status" data-testid="create-jobs-deleted">
									{deletedNote}
								</p>
							)}
							{doomed.length > 0 && (
								<div className="flex flex-wrap items-center gap-2 rounded-lg border bg-card px-3 py-2 text-sm" data-testid="create-jobs-selection">
									<span className="min-w-0 flex-1 text-xs text-muted-foreground">
										{plural(doomed.length, "job")} selected · {plural(doomedCards, "card")} in your collection
									</span>
									<Button variant="ghost" size="xs" onClick={() => setSelected(new Set())} data-testid="create-jobs-clear">
										Clear
									</Button>
									<Button variant="outline" size="sm" onClick={askToDelete} data-testid="create-jobs-delete">
										<Trash2Icon /> Delete selected ({doomed.length})
									</Button>
								</div>
							)}
							{jobs?.map((j) => (
								<div key={j.id} className="flex items-stretch gap-2" data-testid="create-job-row">
									<label className="flex items-center px-1" title={j.running ? "Stop the run first" : "Select to delete"}>
										<input
											type="checkbox"
											className="size-4"
											checked={selected.has(j.id)}
											disabled={j.running}
											onChange={() => toggleSelected(j.id)}
											aria-label={`Select ${j.name} (${new Date(j.createdAt).toLocaleString()})`}
											data-testid="create-job-select"
										/>
									</label>
									<button
										type="button"
										data-testid="create-job"
										onClick={() => setOpenJob({ id: j.id, kind: j.kind })}
										className="flex min-w-0 flex-1 flex-col gap-1.5 rounded-lg border bg-card px-4 py-3 text-left transition-colors hover:bg-accent"
									>
										<span className="flex items-center gap-2">
											<span className="min-w-0 flex-1 truncate text-base">{j.name}</span>
											<span className="text-xs text-muted-foreground">
												{KIND_LABEL[j.kind]} · {STATE_LABEL[j.state]}
												{j.courseId && courses?.some((c) => c.id === j.courseId) && ` · ${courses.find((c) => c.id === j.courseId)?.name}`}
											</span>
										</span>
										<span className="h-1 overflow-hidden rounded-full bg-muted" aria-hidden>
											<span className="block h-full bg-sky-400 transition-all" style={{ width: `${j.total === 0 ? 0 : (100 * j.counts.done) / j.total}%` }} />
										</span>
										<span className="text-xs text-muted-foreground">
											{j.counts.done} of {j.total} {j.kind === "lesson" ? "statements" : "pages"} · {j.drafts} drafts · {j.adopted} in your cards
											{j.skippedByYou ? ` · ${j.skippedByYou} skipped` : ""}
											{j.counts.error > 0 && <span className="text-red-400"> · {j.counts.error} failed</span>}
											{j.blocked && <span className="text-red-400"> · needs your attention</span>}
										</span>
									</button>
								</div>
							))}
						</section>

						<LegacyImport
							courses={courses ?? []}
							onImported={() => {
								void loadJobs();
								void loadLectures();
								void loadCourses();
							}}
						/>
					</>
				)}
			</div>
			{deletingLecture && (
				<DeleteLectureDialog
					lecture={deletingLecture}
					onClose={() => setDeletingLecture(null)}
					onDeleted={() => {
						setDeletingLecture(null);
						void loadLectures();
					}}
				/>
			)}
			{confirmDelete && doomed.length > 0 && (
				<ConfirmDialog
					testid="jobs-delete"
					title={`Delete ${plural(doomed.length, "job")}?`}
					confirmLabel={`Delete ${plural(doomed.length, "job")}`}
					busyLabel="Deleting…"
					destructive
					busy={deleting}
					onClose={() => setConfirmDelete(false)}
					onConfirm={() => void deleteSelected()}
				>
					<ul className="flex flex-col gap-0.5 text-xs" data-testid="jobs-delete-list">
						{doomed.map((j) => (
							<li key={j.id} className="truncate">
								{j.name} · {new Date(j.createdAt).toLocaleString()} · {plural(j.drafts, "draft")}, {plural(j.cards ?? 0, "card")} in your collection
							</li>
						))}
					</ul>
					<p>
						The {doomed.length === 1 ? "job" : "jobs"} and {doomed.length === 1 ? "its" : "their"} drafts and pictures are gone for good.{" "}
						{doomedCards === 0
							? "No card in your collection comes from them."
							: `The ${plural(doomedCards, "card")} made from ${doomed.length === 1 ? "it" : "them"} leave${doomedCards === 1 ? "s" : ""} your collection too and wait in Deleted in the Archive — their review history stays.`}
					</p>
					{doomedCards > 0 && <p>Your phone drops {doomedCards === 1 ? "it" : "them"} at its next update; answers it gave for {doomedCards === 1 ? "it" : "them"} in the meantime are skipped.</p>}
				</ConfirmDialog>
			)}
		</div>
	);
}
