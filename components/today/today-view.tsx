"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { ArchiveIcon, CheckIcon, DumbbellIcon, FileTextIcon, GraduationCapIcon, LayersIcon, SparklesIcon, TargetIcon, WaypointsIcon } from "lucide-react";
import { GraphView } from "@/components/graph-view";
import { useNotifyHub } from "@/components/server-events";
import { useSettingsDialog } from "@/components/settings/settings-dialog.tsx";
import { STUDY_CHANGED } from "@/components/settings/study-section.tsx";
import { SidebarToggle } from "@/components/sidebar";
import { NewCourseForm } from "@/components/study/new-course-form";
import { postJson, studyApi as api } from "@/components/study/api";
import { COURSE_STYLE, TASK_TONE, daysLabel, examLabel } from "@/components/today/course-style";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import type { TodayCourse, TodayPlan, TodayTask } from "@/src/core";

/**
 * Today (Learnbox 2.0, 2026-11): the start page. Two columns side by side — left what there is to do, course by course
 * (the nearest exam first), right the knowledge graph in a field of its own; in a narrow window the graph moves under the
 * plan. Each course is a coloured card with its progress ("X of Y learned") and its tasks; a task is one step to the
 * learner's goal and links straight to where it is done. The plan is derived on the server on every call (core/today.ts).
 */
export function TodayView({ rendering = true }: { rendering?: boolean }) {
	const [plan, setPlan] = useState<TodayPlan | null>(null);
	const [error, setError] = useState<string | null>(null);
	const hub = useNotifyHub();

	const load = useCallback(async () => {
		try {
			setPlan(await api<TodayPlan>("/api/today"));
			setError(null);
		} catch (e) {
			setError(e instanceof Error ? e.message : String(e));
		}
	}, []);

	useEffect(() => {
		void load();
		const onChanged = () => void load();
		window.addEventListener(STUDY_CHANGED, onChanged);
		// Lessons and Create jobs change the plan too; a reconnect may have missed some.
		const offs = hub ? [hub.subscribe("chats-changed", onChanged), hub.subscribe("jobs-changed", onChanged), hub.onResync(onChanged)] : [];
		return () => {
			window.removeEventListener(STUDY_CHANGED, onChanged);
			for (const off of offs) off();
		};
	}, [load, hub]);

	return (
		<div className="flex h-dvh flex-col" data-testid="today-view">
			<header className="flex items-center gap-2 px-3 py-2">
				<SidebarToggle />
			</header>
			<main className="@container min-h-0 flex-1 overflow-y-auto px-4 pb-8">
				<div className="mx-auto grid w-full max-w-6xl grid-cols-1 gap-5 @3xl:grid-cols-2 @3xl:items-start">
					<section className="flex min-w-0 flex-col gap-3" aria-label="Today's plan" data-testid="today-plan">
						<div className="flex items-baseline gap-3 pt-1">
							<h1 className="text-xl font-medium">Today</h1>
							<span className="text-sm text-muted-foreground" data-testid="today-date">
								{new Date().toLocaleDateString("en-GB", { weekday: "long", day: "numeric", month: "long" })}
							</span>
						</div>
						{error && (
							<p className="rounded-md border border-red-500/40 p-3 text-sm text-red-400" role="alert">
								{error}
							</p>
						)}
						{plan === null && !error && <p className="text-sm text-muted-foreground">Loading…</p>}
						{plan?.courses.length === 0 && <EmptyPlan />}
						{plan?.courses.map((c) => (
							<CourseCard key={c.id} course={c} onChanged={() => void load()} />
						))}
					</section>
					<GraphField rendering={rendering} />
				</div>
			</main>
		</div>
	);
}

function EmptyPlan() {
	const router = useRouter();
	const { open: openSettings } = useSettingsDialog();
	return (
		<div className="flex flex-col gap-3 rounded-xl border p-4 text-sm text-muted-foreground" data-testid="today-empty">
			<p>No courses yet. A course keeps the cards, lessons and PDFs of one subject together, and Today plans them around its exam.</p>
			<NewCourseForm onCreated={(c) => router.push(`/course/${encodeURIComponent(c.id)}`)} />
			<div>
				<Button variant="outline" size="sm" onClick={() => openSettings("study")}>
					Import from Anki…
				</Button>
			</div>
		</div>
	);
}

/** The knowledge graph as a field of its own: zoom and drag, click a node for its card; the page chrome is on the full graph. */
function GraphField({ rendering }: { rendering: boolean }) {
	return (
		<section
			className="flex min-w-0 flex-col overflow-hidden rounded-xl border bg-card @3xl:sticky @3xl:top-0"
			aria-label="Knowledge graph"
			data-testid="today-graph"
		>
			<div className="flex items-center gap-2 border-b px-4 py-2.5">
				<WaypointsIcon aria-hidden="true" className="size-4 text-muted-foreground" />
				<h2 className="flex-1 text-sm font-medium">Knowledge graph</h2>
				<Link href="/graph" data-testid="today-open-graph" className="text-xs text-muted-foreground transition-colors hover:text-foreground">
					Open full graph →
				</Link>
			</div>
			<div className="relative h-[26rem] @3xl:h-[calc(100dvh-9rem)]">
				{rendering ? (
					<GraphView compact />
				) : (
					<p className="flex h-full items-center justify-center px-6 text-center text-sm text-muted-foreground">
						Drawing the graph is switched off in Settings. The full graph page still lists its chains.
					</p>
				)}
			</div>
		</section>
	);
}

/** One course: a coloured head (name, exam), the progress bar, and the tasks. */
function CourseCard({ course: c, onChanged }: { course: TodayCourse; onChanged: () => void }) {
	const style = COURSE_STYLE[c.color];
	const pct = c.total > 0 ? Math.round((c.learned / c.total) * 100) : 0;
	return (
		<article className="overflow-hidden rounded-xl border bg-card" data-testid="today-course" data-course={c.id} data-color={c.color}>
			<Link
				href={`/course/${encodeURIComponent(c.id)}`}
				data-testid="today-course-head"
				className={cn("flex items-center gap-3 border-b px-4 py-3 transition-opacity hover:opacity-90", style.head)}
			>
				<span className="flex min-w-0 flex-1 flex-col">
					<span className="truncate text-base font-medium">{c.name}</span>
					<span className="text-xs text-muted-foreground" data-testid="today-course-exam">
						{c.nextExam ? `${c.nextExam.name} · ${examLabel(c.nextExam.date)} · ${daysLabel(c.nextExam.daysLeft)}` : "No exam ahead"}
					</span>
				</span>
				<span className={cn("shrink-0 text-xs tabular-nums", style.text)} data-testid="today-course-learned">
					{c.learned} of {c.total} learned
				</span>
			</Link>
			<div className="h-1.5 bg-muted" role="progressbar" aria-valuemin={0} aria-valuemax={c.total} aria-valuenow={c.learned} aria-label={`${c.name}: ${c.learned} of ${c.total} cards learned`}>
				<div className={cn("h-full transition-[width]", style.bar)} style={{ width: `${pct}%` }} data-testid="today-course-bar" />
			</div>
			<ul className="flex flex-col divide-y">
				{c.tasks.map((t, i) => (
					<TaskRow key={taskKey(t, i)} course={c} task={t} onChanged={onChanged} />
				))}
			</ul>
			{c.more > 0 && (
				<Link
					href={`/course/${encodeURIComponent(c.id)}`}
					data-testid="today-course-more"
					className="block border-t px-4 py-2 text-xs text-muted-foreground transition-colors hover:text-foreground"
				>
					+{c.more} more on the course page
				</Link>
			)}
		</article>
	);
}

const taskKey = (t: TodayTask, i: number) =>
	t.kind === "lesson" ? `lesson-${t.chatId}` : t.kind === "drafts" ? `drafts-${t.jobId}` : t.kind === "makecards" ? `makecards-${t.lectureId}` : t.kind === "examover" ? `examover-${t.examId}` : `${t.kind}-${i}`;

/** The tasks' shared look: a coloured icon, a title with a line under it, and the action on the right. */
function TaskShell({ kind, tone, icon, title, detail, children }: { kind: TodayTask["kind"]; tone: string; icon: React.ReactNode; title: string; detail: string; children: React.ReactNode }) {
	return (
		<li className="flex items-center gap-3 px-4 py-2.5" data-testid="today-task" data-kind={kind}>
			<span className={cn("flex size-8 shrink-0 items-center justify-center rounded-lg", tone)}>{icon}</span>
			<span className="flex min-w-0 flex-1 flex-col">
				<span className="truncate text-sm">{title}</span>
				<span className="truncate text-xs text-muted-foreground">{detail}</span>
			</span>
			<span className="flex shrink-0 items-center gap-2">{children}</span>
		</li>
	);
}

const ACTION = "rounded-md border px-2.5 py-1 text-xs transition-colors hover:bg-accent";

function TaskRow({ course, task, onChanged }: { course: TodayCourse; task: TodayTask; onChanged: () => void }) {
	switch (task.kind) {
		case "examover":
			return <ExamOverTask course={course} task={task} />;
		case "cards": {
			const none = task.due + task.fresh === 0;
			return (
				<TaskShell
					kind="cards"
					tone={TASK_TONE.cards}
					icon={none ? <CheckIcon className="size-4" /> : <LayersIcon className="size-4" />}
					title="Study cards"
					detail={none ? "Done for today" : `${task.due} due · ${task.fresh} new`}
				>
					<Link href={`/study?course=${encodeURIComponent(course.id)}`} data-testid="task-cards-start" className={ACTION}>
						{none ? "Open" : "Start"}
					</Link>
				</TaskShell>
			);
		}
		case "exam":
			return (
				<TaskShell
					kind="exam"
					tone={TASK_TONE.exam}
					icon={<DumbbellIcon className="size-4" />}
					title="Exam practice"
					detail={`${task.exam} is ${daysLabel(task.daysLeft)} — try a practice quiz`}
				>
					<Link href={`/quiz/new?course=${encodeURIComponent(course.id)}`} data-testid="task-exam-start" className={ACTION}>
						Start quiz
					</Link>
				</TaskShell>
			);
		case "lesson":
			return <LessonTask task={task} onChanged={onChanged} />;
		case "weak":
			return (
				<TaskShell kind="weak" tone={TASK_TONE.weak} icon={<TargetIcon className="size-4" />} title="Lesson on weak spots" detail={`${task.count} cards you keep missing`}>
					<Link
						href={`/chat/new?course=${encodeURIComponent(course.id)}&cards=${task.cardIds.map(encodeURIComponent).join(",")}`}
						data-testid="task-weak-start"
						className={ACTION}
					>
						Start lesson
					</Link>
				</TaskShell>
			);
		case "makecards":
			return (
				<TaskShell
					kind="makecards"
					tone={TASK_TONE.material}
					icon={<FileTextIcon className="size-4" />}
					title="Make cards"
					detail={`${task.title}${task.pages ? ` · ${task.pages} pages` : ""}${task.subdeck ? ` · ${task.subdeck}` : ""}`}
				>
					<Link href={`/create?lecture=${encodeURIComponent(task.lectureId)}&course=${encodeURIComponent(course.id)}`} data-testid="task-makecards" className={ACTION}>
						Make cards
					</Link>
				</TaskShell>
			);
		case "drafts":
			return (
				<TaskShell
					kind="drafts"
					tone={TASK_TONE.material}
					icon={<SparklesIcon className="size-4" />}
					title="Review drafts"
					detail={`${task.name} · ${task.count} ${task.count === 1 ? "card" : "cards"} waiting`}
				>
					<Link href={`/create?job=${encodeURIComponent(task.jobId)}`} data-testid="task-drafts-review" className={ACTION}>
						Review
					</Link>
				</TaskShell>
			);
	}
}

/** An exam of the course is over (2026-12): "Archive" puts it into the archive with what belongs only to it; until then all of it is learned on. */
function ExamOverTask({ course, task }: { course: TodayCourse; task: Extract<TodayTask, { kind: "examover" }> }) {
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState<string | null>(null);
	async function archive() {
		setBusy(true);
		try {
			await api(`/api/study/courses/${encodeURIComponent(course.id)}/exams/${encodeURIComponent(task.examId)}/archive`, { ...postJson({ archived: true }), method: "PUT" });
			setError(null);
			// the page (and the sidebar) read the plan again on this
			window.dispatchEvent(new Event(STUDY_CHANGED));
		} catch (e) {
			setError(e instanceof Error ? e.message : String(e));
		} finally {
			setBusy(false);
		}
	}
	return (
		<TaskShell kind="examover" tone={TASK_TONE.exam} icon={<ArchiveIcon className="size-4" />} title={`${task.exam} is over.`} detail={error ?? "Archive it?"}>
			<button type="button" data-testid="task-examover-archive" disabled={busy} onClick={() => void archive()} className={cn(ACTION, "disabled:opacity-50")}>
				{busy ? "Archiving…" : "Archive"}
			</button>
		</TaskShell>
	);
}

function LessonTask({ task, onChanged }: { task: Extract<TodayTask, { kind: "lesson" }>; onChanged: () => void }) {
	const [busy, setBusy] = useState(false);
	async function markDone() {
		setBusy(true);
		try {
			await api(`/api/chats/${encodeURIComponent(task.chatId)}/done`, {
				method: "PUT",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ done: true }),
			});
			onChanged();
		} finally {
			setBusy(false);
		}
	}
	const step = task.plan ? `step ${Math.max(1, task.plan.reached)} of ${task.plan.total}` : "planning";
	return (
		<TaskShell
			kind="lesson"
			tone={TASK_TONE.lesson}
			icon={<GraduationCapIcon className="size-4" />}
			title="Continue lesson"
			detail={`${task.title} · ${task.waiting ? "a question is waiting" : step}`}
		>
			<button type="button" data-testid="task-lesson-done" disabled={busy} onClick={() => void markDone()} className="text-xs text-muted-foreground transition-colors hover:text-foreground disabled:opacity-50">
				Mark as done
			</button>
			<Link href={`/chat/${task.chatId}`} data-testid="task-lesson-continue" className={ACTION}>
				Continue
			</Link>
		</TaskShell>
	);
}
