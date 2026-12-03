"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { ArrowLeftIcon, DumbbellIcon } from "lucide-react";
import { SidebarToggle } from "@/components/sidebar";
import { studyApi as api, postJson } from "@/components/study/api";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { DEFAULT_QUIZ_LENGTH, QUIZ_LEAVE_OUT_CHARS, QUIZ_LENGTHS, scopeLabel } from "@/src/core";
import type { QuizRunSummary, QuizScope, QuizStartInfo } from "@/src/core";

/**
 * The start panel of a practice quiz (Learnbox 2.0, 2026-11, workflow slice 3): what to practice (the weak spots, the whole course,
 * one subdeck), how many questions (10 / 20 / 30) and optionally what to leave out (offered again next time), then "Start" — Claude
 * writes the questions in the background and the quiz screen opens at once. Questions answered wrong before are named as waiting
 * (the quiz repeats them). Below: the runs of the course so far.
 */
export function QuizStart({ courseId }: { courseId: string }) {
	const router = useRouter();
	const [info, setInfo] = useState<QuizStartInfo | null>(null);
	const [error, setError] = useState<string | null>(null);
	const [kind, setKind] = useState<QuizScope["kind"] | null>(null);
	const [subdeck, setSubdeck] = useState("");
	const [length, setLength] = useState<number>(DEFAULT_QUIZ_LENGTH);
	// null while untouched: the field then shows what the course's newest run left out
	const [leaveOut, setLeaveOut] = useState<string | null>(null);
	const [busy, setBusy] = useState(false);

	useEffect(() => {
		let live = true;
		if (!courseId) {
			setError("Choose a course first: open a course and press “Practice quiz”.");
			return;
		}
		api<QuizStartInfo>(`/api/study/quiz?course=${encodeURIComponent(courseId)}`)
			.then((out) => {
				if (live) setInfo(out);
			})
			.catch((e: unknown) => {
				if (live) setError(e instanceof Error ? e.message : String(e));
			});
		return () => {
			live = false;
		};
	}, [courseId]);

	// the scope offered first: the weak spots when there are any, else the whole course
	const chosen: QuizScope["kind"] = kind ?? (info && info.weak > 0 ? "weak" : "course");
	const subdeckName = subdeck || info?.subdecks[0]?.name || "";
	const cardsInScope = !info ? 0 : chosen === "weak" ? info.weak : chosen === "course" ? info.total : (info.subdecks.find((s) => s.name === subdeckName)?.total ?? 0);
	const waiting = !info ? 0 : chosen === "subdeck" ? (info.repeats.subdecks[subdeckName] ?? 0) : info.repeats.course;
	const canStart = Boolean(info) && (cardsInScope > 0 || waiting > 0) && !busy;
	const leaveOutText = leaveOut ?? info?.leaveOut ?? "";

	async function start() {
		if (!info) return;
		const scope: QuizScope = chosen === "subdeck" ? { kind: "subdeck", subdeck: subdeckName } : { kind: chosen };
		setBusy(true);
		setError(null);
		try {
			const out = await api<{ id: string }>("/api/study/quiz", postJson({ courseId: info.course.id, scope, length, leaveOut: leaveOutText.trim() }));
			router.push(`/quiz/${encodeURIComponent(out.id)}`);
		} catch (e) {
			setError(e instanceof Error ? e.message : String(e));
			setBusy(false);
		}
	}

	const option = (active: boolean, disabled = false) =>
		cn("flex cursor-pointer items-start gap-3 rounded-lg border px-3.5 py-2.5 text-sm transition-colors", active ? "border-amber-400/60 bg-amber-500/10" : "bg-card hover:bg-accent", disabled && "cursor-not-allowed opacity-50 hover:bg-card");

	return (
		<div className="flex h-dvh flex-col" data-testid="quiz-start">
			<header className="flex items-center gap-2 px-3 py-2">
				<SidebarToggle />
			</header>
			<main className="min-h-0 flex-1 overflow-y-auto">
				<div className="mx-auto flex w-full max-w-2xl flex-col gap-5 px-4 pb-10">
					{courseId && (
						<Link href={`/course/${encodeURIComponent(courseId)}`} className="inline-flex items-center gap-1.5 self-start text-xs text-muted-foreground transition-colors hover:text-foreground" data-testid="quiz-back">
							<ArrowLeftIcon aria-hidden="true" className="size-3.5" /> {info?.course.name ?? "Course"}
						</Link>
					)}
					<div className="flex flex-col gap-1">
						<h1 className="flex items-center gap-2 font-title text-3xl tracking-tight">
							<DumbbellIcon aria-hidden="true" className="size-6 text-amber-300" /> Practice quiz
						</h1>
						<p className="text-sm text-muted-foreground" data-testid="quiz-intro">
							Claude writes exam-style multiple-choice questions from your cards
							{info?.course.daysLeft != null ? ` — the exam is ${info.course.daysLeft === 0 ? "today" : info.course.daysLeft === 1 ? "tomorrow" : `in ${info.course.daysLeft} days`}` : ""}. Your cards and their schedule are not touched.
						</p>
					</div>

					{error && (
						<p className="rounded-md border border-red-500/40 p-3 text-sm text-red-400" role="alert" data-testid="quiz-start-error">
							{error}
						</p>
					)}
					{!info && !error && <p className="text-sm text-muted-foreground">Loading…</p>}

					{info && (
						<>
							<fieldset className="flex flex-col gap-2" data-testid="quiz-scope">
								<legend className="mb-1 text-xs uppercase tracking-widest text-muted-foreground/70">What to practice</legend>
								<label className={option(chosen === "weak", info.weak === 0 && info.repeats.course === 0)}>
									<input type="radio" name="scope" className="mt-0.5" checked={chosen === "weak"} disabled={info.weak === 0 && info.repeats.course === 0} onChange={() => setKind("weak")} data-testid="quiz-scope-weak" />
									<span className="flex flex-col">
										Weak spots
										<span className="text-xs text-muted-foreground">{info.weak === 0 ? (info.repeats.course > 0 ? "No failed cards — only the questions you got wrong" : "None yet — cards you keep getting wrong show up here.") : `${info.weak} card${info.weak === 1 ? "" : "s"} you have failed`}</span>
									</span>
								</label>
								<label className={option(chosen === "course")}>
									<input type="radio" name="scope" className="mt-0.5" checked={chosen === "course"} onChange={() => setKind("course")} data-testid="quiz-scope-course" />
									<span className="flex flex-col">
										Whole course
										<span className="text-xs text-muted-foreground">{info.total} card{info.total === 1 ? "" : "s"}, the weak ones first</span>
									</span>
								</label>
								<label className={option(chosen === "subdeck", info.subdecks.length === 0)}>
									<input type="radio" name="scope" className="mt-0.5" checked={chosen === "subdeck"} disabled={info.subdecks.length === 0} onChange={() => setKind("subdeck")} data-testid="quiz-scope-subdeck" />
									<span className="flex flex-col gap-1.5">
										One subdeck
										{info.subdecks.length > 0 && (
											<select
												aria-label="Subdeck"
												className="h-8 max-w-xs rounded-md border bg-background px-2 text-sm"
												value={subdeckName}
												onChange={(e) => {
													setSubdeck(e.target.value);
													setKind("subdeck");
												}}
												data-testid="quiz-subdeck"
											>
												{info.subdecks.map((s) => (
													<option key={s.name} value={s.name}>
														{s.name} ({s.total})
													</option>
												))}
											</select>
										)}
									</span>
								</label>
							</fieldset>

							<fieldset className="flex flex-col gap-2" data-testid="quiz-length">
								<legend className="mb-1 text-xs uppercase tracking-widest text-muted-foreground/70">How many questions</legend>
								<div className="flex gap-2">
									{QUIZ_LENGTHS.map((n) => (
										<label key={n} className={cn(option(length === n), "items-center")}>
											<input type="radio" name="length" checked={length === n} onChange={() => setLength(n)} data-testid={`quiz-length-${n}`} />
											{n}
										</label>
									))}
								</div>
								<p className="text-xs text-muted-foreground">Fewer when the scope has too few cards. Writing takes a minute or two; you can start as soon as the first questions are in.</p>
								{waiting > 0 && (
									<p className="text-xs text-amber-300" data-testid="quiz-waiting">
										{waiting === 1 ? "1 wrong question is" : `${waiting} wrong questions are`} waiting; up to half of a quiz repeats them.
									</p>
								)}
							</fieldset>

							<label className="flex flex-col gap-2">
								<span className="text-xs uppercase tracking-widest text-muted-foreground/70">Leave out (optional)</span>
								<input
									type="text"
									className="h-9 rounded-lg border bg-card px-3 text-sm"
									placeholder="e.g. nerves, blood vessels"
									maxLength={QUIZ_LEAVE_OUT_CHARS}
									value={leaveOutText}
									onChange={(e) => setLeaveOut(e.target.value)}
									data-testid="quiz-leave-out"
								/>
								<span className="text-xs text-muted-foreground">Claude writes no questions about these topics. Remembered for this course.</span>
							</label>

							<div className="flex items-center gap-3">
								<Button disabled={!canStart} onClick={() => void start()} data-testid="quiz-start-button">
									{busy ? "Starting…" : "Start"}
								</Button>
								{cardsInScope === 0 && waiting === 0 && <span className="text-xs text-muted-foreground">Nothing to write questions from in this scope.</span>}
							</div>

							{info.runs.length > 0 && <Runs runs={info.runs} />}
						</>
					)}
				</div>
			</main>
		</div>
	);
}

/** The runs of the course so far, newest first; each opens its quiz (to go on with it or look at it again). */
export function Runs({ runs, title = "Earlier runs" }: { runs: readonly QuizRunSummary[]; title?: string }) {
	return (
		<section className="flex flex-col gap-1.5" aria-label={title} data-testid="quiz-runs">
			<h2 className="text-xs uppercase tracking-widest text-muted-foreground/70">{title}</h2>
			{runs.map((r) => (
				<Link key={r.id} href={`/quiz/${encodeURIComponent(r.id)}`} data-testid="quiz-run" className="flex items-center gap-3 rounded-lg border bg-card px-4 py-2.5 text-sm transition-colors hover:bg-accent">
					<span className="min-w-0 flex-1 truncate">{scopeLabel(r.scope)}</span>
					<span className="text-xs text-muted-foreground">{new Date(r.createdAt).toLocaleDateString(undefined, { day: "numeric", month: "short" })}</span>
					<span className="shrink-0 whitespace-nowrap text-right text-xs tabular-nums text-muted-foreground" data-testid="quiz-run-score">
						{r.state === "failed" ? "failed" : r.state === "writing" && r.asked === 0 ? "writing…" : r.finished ? `${r.points} of ${r.maxPoints} points` : `${r.answered} of ${r.asked} answered`}
					</span>
				</Link>
			))}
		</section>
	);
}
