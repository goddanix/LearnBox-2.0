"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { ArrowLeftIcon, CheckIcon, LayersIcon, RotateCcwIcon } from "lucide-react";
import { ConfirmDialog } from "@/components/create/confirm-dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { studyApi as api, postJson } from "@/components/study/api";
import { CardsFocus } from "@/components/create/cards-focus";
import { DuplicatesPanel } from "@/components/create/duplicates-panel";
import type { CardsJobDetail } from "@/src/core";

const LAST_COURSE_KEY = "lb-create-course";

function remembered(): string {
	try {
		return window.localStorage.getItem(LAST_COURSE_KEY) ?? "";
	} catch {
		return "";
	}
}

const patch = (body: object): RequestInit => ({ ...postJson(body), method: "PATCH" });
const put = (body: object): RequestInit => ({ ...postJson(body), method: "PUT" });

/** The run's subdeck (one topic): where its cards go, and what they favour (or are limited to) — the focus counts for the pages processed from now on. */
function FocusTopics({ jobId, topics, strict, onSaved }: { jobId: string; topics: string[]; strict: boolean; onSaved: () => void }) {
	const [text, setText] = useState(topics.join(", "));
	const [only, setOnly] = useState(strict);
	const [note, setNote] = useState<string | null>(null);
	const [busy, setBusy] = useState(false);

	async function save() {
		setBusy(true);
		setNote(null);
		try {
			// an older job may hold several topics as its focus: they are only sent again when the text was changed
			const changed = text.trim() !== topics.join(", ");
			const out = await api<{ focusTopics: string[] }>(`/api/create/jobs/${jobId}/focus`, patch({ ...(changed ? { focusTopics: text } : {}), focusStrict: only }));
			setText(out.focusTopics.join(", "));
			setNote("Saved — it counts for the pages that are processed from now on.");
			onSaved();
		} catch (e) {
			setNote(e instanceof Error ? e.message : String(e));
		} finally {
			setBusy(false);
		}
	}

	return (
		<details className="rounded-lg border" data-testid="focus-topics">
			<summary className="cursor-pointer px-3 py-2 text-sm">
				Subdeck <span className="text-xs text-muted-foreground">{topics.length > 0 ? `· ${topics.join(", ")}${strict ? " (only this)" : ""}` : "· the PDF's own"}</span>
			</summary>
			<div className="flex flex-col gap-2 p-3 pt-0">
				<Input value={text} onChange={(e) => setText(e.target.value)} placeholder="e.g. Skull" aria-label="Subdeck" />
				<label className="flex items-center gap-2 text-sm">
					<input type="checkbox" className="size-4" checked={only} onChange={(e) => setOnly(e.target.checked)} />
					Only this subdeck (skip pages about anything else)
				</label>
				<div className="flex items-center gap-2">
					<Button size="xs" disabled={busy} onClick={() => void save()}>
						Save
					</Button>
					{note && <span className="text-xs text-muted-foreground">{note}</span>}
				</div>
			</div>
		</details>
	);
}

/** One job of flashcards: its pages (open one in the focus screen), the choice of cards, duplicates, and the adoption into a course. */
export function CardsJobDetail({
	jobId,
	courses,
	onBack,
	onChanged,
	onCourseAdded,
}: {
	jobId: string;
	courses: { id: string; name: string }[];
	onBack: () => void;
	/** The job list should reload (a run started or stopped, drafts adopted). */
	onChanged: () => void;
	onCourseAdded: () => void;
}) {
	const [detail, setDetail] = useState<CardsJobDetail | null>(null);
	const [error, setError] = useState<string | null>(null);
	const [courseId, setCourseId] = useState("");
	const [newCourse, setNewCourse] = useState("");
	const [note, setNote] = useState<string | null>(null);
	/** The course the last adoption went to: the next step, "Study them now", links to it (cleared with the note). */
	const [studyCourse, setStudyCourse] = useState<string | null>(null);
	const [busy, setBusy] = useState(false);
	const [focusPage, setFocusPage] = useState<number | null>(null);
	const [showDuplicates, setShowDuplicates] = useState(false);
	/** The confirmation before the whole document is made again. */
	const [confirmRerun, setConfirmRerun] = useState(false);

	const load = useCallback(async () => {
		try {
			setDetail(await api<CardsJobDetail>(`/api/create/jobs/${jobId}`));
			setError(null);
		} catch (e) {
			setError(e instanceof Error ? e.message : String(e));
		}
	}, [jobId]);

	const running = detail?.job.running ?? false;
	useEffect(() => {
		void load();
	}, [load]);
	useEffect(() => {
		if (!running) return;
		const timer = setInterval(() => void load(), 2000);
		return () => clearInterval(timer);
	}, [running, load]);

	// the course picked here, else the course the PDF belongs to, else the one used last
	const known = (id: string | undefined) => (id !== undefined && courses.some((c) => c.id === id) ? id : "");
	const effectiveCourse = known(courseId) || known(detail?.job.courseId) || known(remembered()) || (courses[0]?.id ?? "");

	/** Drafts that can still be adopted: neither thrown away nor already a card — and of those, the selected ones. */
	const eligible = useMemo(() => (detail?.pages ?? []).flatMap((p) => p.cards).filter((c) => !c.deleted && !c.adopted), [detail]);
	const chosen = eligible.filter((c) => c.include);

	async function act<T>(run: () => Promise<T>, then?: (out: T) => void) {
		setBusy(true);
		setNote(null);
		setStudyCourse(null);
		try {
			const out = await run();
			then?.(out);
			await load();
			onChanged();
		} catch (e) {
			setError(e instanceof Error ? e.message : String(e));
		} finally {
			setBusy(false);
		}
	}

	const start = (body: object) => act(() => api(`/api/create/jobs/${jobId}/start`, postJson(body)));
	const stop = () => act(() => api(`/api/create/jobs/${jobId}/stop`, postJson({})));
	/** Leave a page out of the job (it is not made and not counted, also while a run is going) or take it back in. */
	const skip = (page: number, on: boolean) => act(() => api(`/api/create/jobs/${jobId}/pages/${page}`, patch({ skip: on })));
	/** The pages a run would make: all but the ones the learner left out. */
	const wantedPages = (detail?.pages ?? []).filter((p) => !p.excluded);
	/** Every page of the job again: the drafts of the pages are replaced, the learner's own cards and the adopted ones stay (as for one page). Pages the learner left out stay out. */
	const rerunAll = async () => {
		await start({ pages: wantedPages.map((p) => p.page) });
		setConfirmRerun(false);
	};
	const reload = useCallback(async () => {
		await load();
		onChanged();
	}, [load, onChanged]);
	const setCourseOfPdf = (id: string) => act(() => api(`/api/create/jobs/${jobId}/course`, put({ courseId: id || null })));
	const selectAll = (include: boolean) => act(() => api(`/api/create/jobs/${jobId}/include`, postJson({ cardIds: eligible.map((c) => c.id), include })));

	async function adopt() {
		let target = effectiveCourse;
		await act(
			async () => {
				if (newCourse.trim()) {
					const out = await api<{ course: { id: string } }>("/api/study/courses", postJson({ name: newCourse.trim() }));
					target = out.course.id;
					setNewCourse("");
					onCourseAdded();
				}
				if (!target) throw new Error("Choose a course first, or name a new one.");
				const out = await api<{ adopted: number }>(`/api/create/jobs/${jobId}/adopt`, postJson({ courseId: target }));
				try {
					window.localStorage.setItem(LAST_COURSE_KEY, target);
				} catch {
					/* remembered choice is a convenience only */
				}
				setCourseId(target);
				return out;
			},
			(out) => {
					setNote(`${out.adopted} draft${out.adopted === 1 ? "" : "s"} added to your cards.`);
					if (out.adopted > 0) setStudyCourse(target);
				},
		);
	}

	if (!detail) {
		return (
			<div className="flex flex-col gap-3">
				<Button variant="ghost" size="sm" className="self-start" onClick={onBack}>
					<ArrowLeftIcon /> Back
				</Button>
				{error ? (
					<p className="text-sm text-red-400" role="alert">
						{error}
					</p>
				) : (
					<p className="text-sm text-muted-foreground">Loading…</p>
				)}
			</div>
		);
	}

	const { job } = detail;
	const unfinished = job.counts.pending + job.counts.running > 0;
	const mediaUrl = (file: string) => `/api/create/jobs/${jobId}/media/${encodeURIComponent(file)}`;
	return (
		<div className="flex flex-col gap-4" data-testid="cards-job-detail">
			<div className="flex items-center gap-2">
				<Button variant="ghost" size="sm" onClick={onBack}>
					<ArrowLeftIcon /> Back
				</Button>
				<h2 className="min-w-0 flex-1 truncate text-base">{job.name}</h2>
				{running ? (
					<Button variant="outline" size="sm" disabled={busy} onClick={() => void stop()} data-testid="job-stop">
						Stop
					</Button>
				) : (
					<>
						{unfinished && (
							<Button variant="outline" size="sm" disabled={busy} onClick={() => void start({})} data-testid="job-resume">
								{job.state === "queued" ? "Start" : "Continue"}
							</Button>
						)}
						{wantedPages.length > 0 && job.state !== "queued" && (
							<Button variant="outline" size="sm" disabled={busy} onClick={() => setConfirmRerun(true)} data-testid="job-rerun-all">
								<RotateCcwIcon /> Run all pages again
							</Button>
						)}
					</>
				)}
			</div>

			{(error || job.blocked || job.fatal) && (
				<p className="rounded-md border border-red-500/40 p-3 text-sm text-red-400" role="alert">
					{error ?? job.blocked ?? job.fatal}
				</p>
			)}

			<p className="text-xs text-muted-foreground" data-testid="job-progress">
				{running ? "Working… " : job.state === "done" ? "Finished. " : job.state === "queued" ? "Not started yet — look through the pages, skip what you do not need, then press Start (or make single pages). " : "Paused. "}
				{job.counts.done} of {job.total} pages · {job.drafts} drafts · {job.adopted} in your cards
				{job.counts.error > 0 && ` · ${job.counts.error} page${job.counts.error === 1 ? "" : "s"} failed`}
				{job.skippedByYou ? ` · ${job.skippedByYou} skipped by you` : ""}
			</p>

			<label className="flex flex-wrap items-center gap-2 text-sm" data-testid="job-course">
				<span className="text-xs text-muted-foreground">This PDF belongs to the course</span>
				<select
					className="h-8 rounded-md border bg-background px-2 text-sm"
					value={known(job.courseId)}
					disabled={busy}
					onChange={(e) => void setCourseOfPdf(e.target.value)}
					aria-label="Course of this PDF"
					data-testid="job-course-select"
				>
					<option value="">None</option>
					{courses.map((c) => (
						<option key={c.id} value={c.id}>
							{c.name}
						</option>
					))}
				</select>
			</label>

			<div className="flex flex-wrap items-end gap-2 rounded-lg border bg-card p-3" data-testid="adopt-bar">
				<label className="flex flex-col gap-1 text-xs text-muted-foreground">
					Add to course
					<select
						className="h-9 rounded-md border bg-background px-2 text-sm text-foreground"
						value={effectiveCourse}
						onChange={(e) => setCourseId(e.target.value)}
						disabled={newCourse.trim().length > 0}
						data-testid="adopt-course"
					>
						{courses.length === 0 && <option value="">No course yet</option>}
						{courses.map((c) => (
							<option key={c.id} value={c.id}>
								{c.name}
							</option>
						))}
					</select>
				</label>
				<label className="flex min-w-40 flex-1 flex-col gap-1 text-xs text-muted-foreground">
					Or a new course
					<Input value={newCourse} onChange={(e) => setNewCourse(e.target.value)} placeholder="e.g. Anatomy" data-testid="adopt-new-course" />
				</label>
				<Button size="sm" disabled={busy || chosen.length === 0} onClick={() => void adopt()} data-testid="adopt-button">
					<CheckIcon /> Add {chosen.length} to my cards
				</Button>
				<div className="flex w-full items-center gap-2 text-xs text-muted-foreground">
					{eligible.length - chosen.length > 0 ? `${eligible.length - chosen.length} of ${eligible.length} not selected.` : `All ${eligible.length} selected.`}
					<Button variant="ghost" size="xs" disabled={busy || eligible.length === 0} onClick={() => void selectAll(true)}>
						Select all
					</Button>
					<Button variant="ghost" size="xs" disabled={busy || eligible.length === 0} onClick={() => void selectAll(false)}>
						Select none
					</Button>
					{note && (
						<span className="text-emerald-400" role="status" data-testid="adopt-note">
							{note}
						</span>
					)}
					{note && studyCourse && (
						<Link href={`/study?course=${encodeURIComponent(studyCourse)}`} data-testid="adopt-study" className="inline-flex items-center gap-1.5 rounded-md border bg-background px-2 py-1 text-xs text-foreground transition-colors hover:bg-accent">
							<LayersIcon aria-hidden="true" className="size-3" /> Study them now
						</Link>
					)}
				</div>
			</div>

			{focusPage !== null ? (
				<CardsFocus jobId={jobId} detail={detail} page={focusPage} onPage={setFocusPage} onClose={() => setFocusPage(null)} onReload={reload} onStart={start} onSkip={skip} />
			) : (
				<>
					<FocusTopics key={`${detail.settings.focusTopics.join("|")}-${detail.settings.focusStrict}`} jobId={jobId} topics={detail.settings.focusTopics} strict={detail.settings.focusStrict} onSaved={() => void load()} />
					<div>
						<Button variant="outline" size="sm" onClick={() => setShowDuplicates((v) => !v)} data-testid="dup-toggle">
							{showDuplicates ? "Hide duplicates" : "Look for duplicates"}
						</Button>
					</div>
					{showDuplicates && <DuplicatesPanel scope={{ jobId }} onChanged={() => void reload()} />}

					<ul className="flex flex-col gap-1.5" data-testid="job-pages">
						{detail.pages.map((p) => {
							const live = p.cards.filter((c) => !c.deleted);
							const picked = live.filter((c) => c.include && !c.adopted).length;
							return (
								<li key={p.page} className="flex items-center gap-2 rounded-lg border px-3 py-2 text-sm" data-testid="job-page" data-excluded={p.excluded ? "" : undefined}>
									<button
										type="button"
										className="h-16 w-12 shrink-0 overflow-hidden rounded border bg-muted"
										onClick={() => setFocusPage(p.page)}
										aria-label={`Look at page ${p.page}`}
										data-testid="page-thumb"
									>
										{/* eslint-disable-next-line @next/next/no-img-element -- a small picture drawn by our own route, loaded when it scrolls into view */}
										<img src={`/api/create/jobs/${jobId}/pages/${p.page}/thumb`} alt="" loading="lazy" className={`size-full object-contain ${p.excluded ? "opacity-40" : ""}`} />
									</button>
									<span className="w-16 shrink-0 font-medium">Page {p.page}</span>
									<span className="min-w-0 flex-1 truncate text-xs text-muted-foreground">
										{p.topic}
										{p.excluded && " · skipped by you"}
										{!p.excluded && p.status === "done" && !p.skipped && ` · ${live.length} cards, ${picked} selected`}
										{!p.excluded && p.status === "done" && p.skipped && " · skipped"}
										{!p.excluded && p.status === "running" && " · working…"}
										{!p.excluded && p.status === "pending" && " · waiting"}
										{!p.excluded && p.status === "error" && <span className="text-red-400"> · failed — {p.error}</span>}
									</span>
									{!running && !p.excluded && (p.status === "error" || p.status === "done") && (
										<Button variant="ghost" size="xs" onClick={() => void start({ pages: [p.page] })}>
											{p.status === "error" ? "Try again" : "Run again"}
										</Button>
									)}
									{(p.status === "pending" || p.excluded) && (
										<Button variant="ghost" size="xs" disabled={busy || running} title={running ? "Not while a run is going" : undefined} onClick={() => void start({ pages: [p.page] })} data-testid="page-create">
											Create this page
										</Button>
									)}
									{p.excluded ? (
										<Button variant="ghost" size="xs" disabled={busy} onClick={() => void skip(p.page, false)} data-testid="page-include">
											Include again
										</Button>
									) : (
										(p.status === "pending" || p.status === "error") && (
											<Button variant="ghost" size="xs" disabled={busy} onClick={() => void skip(p.page, true)} data-testid="page-skip">
												Skip
											</Button>
										)
									)}
									<Button variant="outline" size="xs" onClick={() => setFocusPage(p.page)} data-testid="page-open">
										Open
									</Button>
								</li>
							);
						})}
					</ul>
				</>
			)}
			{confirmRerun && (
				<ConfirmDialog
					testid="job-rerun-all"
					title={`Make all ${wantedPages.length} pages again?`}
					confirmLabel="Run all pages again"
					busyLabel="Starting…"
					busy={busy}
					onClose={() => setConfirmRerun(false)}
					onConfirm={() => void rerunAll()}
				>
					<p>Claude reads every page of {job.name} again, so this can take a while and uses your plan.</p>
					<p>The drafts of these pages are replaced. Cards you made yourself and drafts you already added to your cards stay as they are.</p>
				</ConfirmDialog>
			)}
		</div>
	);
}
