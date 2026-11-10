"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { FileUpIcon, SparklesIcon } from "lucide-react";
import { CardsJobDetail } from "@/components/create/cards-job-detail";
import { CourseDetail } from "@/components/create/course-detail";
import { CoursesPanel } from "@/components/create/courses-panel";
import { JobDetail } from "@/components/create/job-detail";
import { LegacyImport } from "@/components/create/legacy-import";
import { LessonJobDetail } from "@/components/create/lesson-job-detail";
import { NewCardsForm } from "@/components/create/new-cards-form";
import { NewLessonForm } from "@/components/create/new-lesson-form";
import { NewJobForm } from "@/components/create/new-job-form";
import { SidebarToggle } from "@/components/sidebar";
import { studyApi as api } from "@/components/study/api";
import { Button } from "@/components/ui/button";
import type { CreateCourse, CreateJobSummary, LectureSource, LessonSource } from "@/src/core";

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

const STATE_LABEL: Record<CreateJobSummary["state"], string> = {
	queued: "Waiting",
	running: "Working",
	done: "Finished",
	stopped: "Paused",
	interrupted: "Interrupted",
};

/** PDFs and their drafts, or the courses (topics, drafts by topic). */
function ViewSwitch({ view, onView }: { view: "pdfs" | "courses"; onView: (view: "pdfs" | "courses") => void }) {
	const tab = (id: "pdfs" | "courses", label: string) => (
		<button
			type="button"
			role="tab"
			aria-selected={view === id}
			onClick={() => onView(id)}
			data-testid={`create-tab-${id}`}
			className={`rounded-md px-3 py-1 text-sm transition-colors ${view === id ? "bg-accent text-foreground" : "text-muted-foreground hover:text-foreground"}`}
		>
			{label}
		</button>
	);
	return (
		<div role="tablist" className="flex gap-1" aria-label="Create">
			{tab("pdfs", "PDFs and drafts")}
			{tab("courses", "Courses")}
		</div>
	);
}

export function CreateView({ lesson, nodes, job }: { lesson?: string; nodes?: string[]; job?: string } = {}) {
	const [lectures, setLectures] = useState<LectureSource[] | null>(null);
	const [jobs, setJobs] = useState<CreateJobSummary[] | null>(null);
	const [courses, setCourses] = useState<CreateCourse[] | null>(null);
	const [view, setView] = useState<"pdfs" | "courses">("pdfs");
	const [openCourse, setOpenCourse] = useState<string | null>(null);
	const [openJob, setOpenJob] = useState<{ id: string; kind: CreateJobSummary["kind"] } | null>(null);
	const [newFor, setNewFor] = useState<{ lecture: LectureSource; kind: CreateJobSummary["kind"] } | null>(null);
	const [uploading, setUploading] = useState(false);
	const [error, setError] = useState<string | null>(null);
	// The statements a lesson-cards form was asked for (null: none asked, or already made into a job).
	const [lessonFor, setLessonFor] = useState<{ source: LessonSource; nodeIds?: string[] } | null>(null);
	const fileInput = useRef<HTMLInputElement>(null);

	const loadJobs = useCallback(async () => {
		try {
			setJobs((await api<{ jobs: CreateJobSummary[] }>("/api/create/jobs")).jobs);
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
	const loadCourses = useCallback(async () => {
		try {
			setCourses((await api<{ courses: CreateCourse[] }>("/api/create/courses")).courses);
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

	const Detail = openJob?.kind === "cards" ? CardsJobDetail : openJob?.kind === "lesson" ? LessonJobDetail : JobDetail;

	return (
		<div className="flex h-dvh flex-col" data-testid="create-view">
			<header className="flex items-center gap-2 px-3 py-2">
				<SidebarToggle />
			</header>
			<div className={`mx-auto flex w-full ${openJob?.kind === "cards" ? "max-w-6xl" : view === "courses" && !openJob ? "max-w-4xl" : "max-w-2xl"} flex-1 flex-col gap-4 overflow-y-auto px-4 pb-10`}>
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
				) : view === "courses" ? (
					<>
						<ViewSwitch view={view} onView={setView} />
						{openCourse ? (
							<CourseDetail
								courseId={openCourse}
								jobs={jobs ?? []}
								onBack={() => setOpenCourse(null)}
								onOpenJob={(job) => setOpenJob({ id: job.id, kind: job.kind })}
								onChanged={() => {
									void loadCourses();
									void loadJobs();
								}}
							/>
						) : (
							<CoursesPanel courses={courses} onOpen={setOpenCourse} onAdded={() => void loadCourses()} />
						)}
					</>
				) : (
					<>
						<ViewSwitch view={view} onView={setView} />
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
									<NewCardsForm lecture={newFor.lecture} courses={courses ?? []} onCancel={() => setNewFor(null)} onCreated={created} />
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
									</span>
									<Button variant="outline" size="sm" onClick={() => setNewFor({ lecture: l, kind: "cards" })} data-testid="create-cards">
										Flashcards
									</Button>
									<Button variant="outline" size="sm" onClick={() => setNewFor({ lecture: l, kind: "mcq" })} data-testid="create-mcq">
										Multiple-choice test
									</Button>
								</div>
							))}
						</section>

						<section className="flex flex-col gap-2" data-testid="create-jobs">
							<h2 className="text-xs uppercase tracking-widest text-muted-foreground/70">Drafts</h2>
							{jobs?.length === 0 && <p className="text-sm text-muted-foreground">Nothing created yet.</p>}
							{jobs?.map((j) => (
								<button
									key={j.id}
									type="button"
									data-testid="create-job"
									onClick={() => setOpenJob({ id: j.id, kind: j.kind })}
									className="flex flex-col gap-1.5 rounded-lg border bg-card px-4 py-3 text-left transition-colors hover:bg-accent"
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
										{j.counts.error > 0 && <span className="text-red-400"> · {j.counts.error} failed</span>}
										{j.blocked && <span className="text-red-400"> · needs your attention</span>}
									</span>
								</button>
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
		</div>
	);
}
