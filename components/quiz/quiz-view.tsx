"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { ArrowLeftIcon, CheckIcon, DumbbellIcon, LayersIcon, XIcon } from "lucide-react";
import { SidebarToggle } from "@/components/sidebar";
import { studyApi as api, postJson } from "@/components/study/api";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { MCQ_LETTERS, adoptableQuestions, quizPoints, scopeLabel, weakTopics } from "@/src/core";
import type { McqLetter, QuizQuestion, QuizView as QuizViewData } from "@/src/core";

/**
 * One practice quiz run (Learnbox 2.0, 2026-11, workflow slice 3): the questions one at a time — tick the statements that are
 * right (one to three of the four), Check, the verdict and the explanation, Next — then the score, the weakest subdecks and the
 * way to keep the wrong questions as MC cards. The questions arrive while Claude writes them: the screen polls and starts at the
 * first one. Every answer is saved the moment it is checked, so a run can be left and reopened where it was.
 */
export function QuizView({ runId }: { runId: string }) {
	const [view, setView] = useState<QuizViewData | null>(null);
	const [error, setError] = useState<string | null>(null);
	const [picked, setPicked] = useState<McqLetter[]>([]);
	/** The question just checked, kept on screen (with its verdict) until the learner goes on. */
	const [reviewing, setReviewing] = useState<string | null>(null);
	const [busy, setBusy] = useState(false);

	const load = useCallback(async () => {
		try {
			setView(await api<QuizViewData>(`/api/study/quiz/${encodeURIComponent(runId)}`));
			setError(null);
		} catch (e) {
			setError(e instanceof Error ? e.message : String(e));
		}
	}, [runId]);

	useEffect(() => {
		void load();
	}, [load]);

	const writing = view?.run.state === "writing";
	useEffect(() => {
		if (!writing) return;
		const timer = setInterval(() => void load(), 2000);
		return () => clearInterval(timer);
	}, [writing, load]);

	const run = view?.run;
	const current = useMemo(() => (run ? (reviewing ? run.questions.find((q) => q.id === reviewing) : run.questions.find((q) => !q.answer)) : undefined), [run, reviewing]);
	const hasMore = Boolean(run && (run.questions.some((q) => !q.answer && q.id !== current?.id) || run.state === "writing"));

	const toggle = useCallback(
		(letter: McqLetter) => {
			if (!current || current.answer) return;
			setPicked((p) => (p.includes(letter) ? p.filter((l) => l !== letter) : [...p, letter]));
		},
		[current],
	);

	const check = useCallback(async () => {
		if (!current || current.answer || picked.length === 0 || busy) return;
		setBusy(true);
		try {
			setView(await api<QuizViewData>(`/api/study/quiz/${encodeURIComponent(runId)}/answer`, postJson({ questionId: current.id, picked })));
			setReviewing(current.id);
			setError(null);
		} catch (e) {
			setError(e instanceof Error ? e.message : String(e));
		} finally {
			setBusy(false);
		}
	}, [current, picked, busy, runId]);

	const next = useCallback(() => {
		setReviewing(null);
		setPicked([]);
	}, []);

	// the keyboard: A–D tick a statement, Enter checks or goes on
	useEffect(() => {
		const onKey = (e: KeyboardEvent) => {
			const target = e.target as HTMLElement | null;
			if (target && ["INPUT", "TEXTAREA", "SELECT"].includes(target.tagName)) return;
			if (e.metaKey || e.ctrlKey || e.altKey) return;
			const letter = e.key.toUpperCase();
			if ((MCQ_LETTERS as readonly string[]).includes(letter)) toggle(letter as McqLetter);
			else if (e.key === "Enter") {
				if (current?.answer) next();
				else void check();
			}
		};
		window.addEventListener("keydown", onKey);
		return () => window.removeEventListener("keydown", onKey);
	}, [toggle, check, next, current]);

	async function adopt(questionIds?: string[]) {
		setBusy(true);
		try {
			const out = await api<{ view: QuizViewData }>(`/api/study/quiz/${encodeURIComponent(runId)}/adopt`, postJson(questionIds ? { questionIds } : {}));
			setView(out.view);
			setError(null);
		} catch (e) {
			setError(e instanceof Error ? e.message : String(e));
		} finally {
			setBusy(false);
		}
	}

	const courseHref = view ? `/course/${encodeURIComponent(view.run.courseId)}` : "/";
	return (
		<div className="flex h-dvh flex-col" data-testid="quiz-view">
			<header className="flex items-center gap-2 px-3 py-2">
				<SidebarToggle />
			</header>
			<main className="min-h-0 flex-1 overflow-y-auto">
				<div className="mx-auto flex w-full max-w-2xl flex-col gap-5 px-4 pb-10">
					<Link href={courseHref} className="inline-flex items-center gap-1.5 self-start text-xs text-muted-foreground transition-colors hover:text-foreground" data-testid="quiz-back">
						<ArrowLeftIcon aria-hidden="true" className="size-3.5" /> {view?.courseName ?? "Back"}
					</Link>
					{error && (
						<p className="rounded-md border border-red-500/40 p-3 text-sm text-red-400" role="alert" data-testid="quiz-error">
							{error}
						</p>
					)}
					{!view && !error && <p className="text-sm text-muted-foreground">Loading…</p>}

					{view && run && (
						<>
							<div className="flex flex-col gap-1">
								<h1 className="flex items-center gap-2 font-title text-3xl tracking-tight">
									<DumbbellIcon aria-hidden="true" className="size-6 text-amber-300" /> Practice quiz
								</h1>
								<p className="text-sm text-muted-foreground" data-testid="quiz-scope-label">
									{view.courseName} · {scopeLabel(run.scope)}
									{view.daysLeft !== null ? ` · exam ${view.daysLeft === 0 ? "today" : view.daysLeft === 1 ? "tomorrow" : `in ${view.daysLeft} days`}` : ""}
								</p>
							</div>

							{run.state === "failed" && (
								<div className="flex flex-col gap-3 rounded-lg border border-red-500/40 p-4 text-sm" role="alert" data-testid="quiz-failed">
									<p className="text-red-400">{run.error ?? "No questions could be written."}</p>
									<div className="flex gap-2">
										<Link href={`/quiz/new?course=${encodeURIComponent(run.courseId)}`} className={STEP} data-testid="quiz-again">
											New run
										</Link>
									</div>
								</div>
							)}

							{run.state !== "failed" && run.questions.length === 0 && (
								<p className="text-sm text-muted-foreground" data-testid="quiz-writing">
									Writing the questions… {run.batches.done} of {run.batches.total} parts done. This takes a minute or two.
								</p>
							)}

							{current && (
								<QuestionCard
									question={current}
									index={run.questions.findIndex((q) => q.id === current.id)}
									total={run.state === "writing" ? run.planned : run.questions.length}
									progress={view.progress}
									picked={current.answer ? current.answer.picked : picked}
									busy={busy}
									hasMore={hasMore}
									onToggle={toggle}
									onCheck={() => void check()}
									onNext={next}
								/>
							)}

							{!current && run.state === "writing" && run.questions.length > 0 && (
								<p className="text-sm text-muted-foreground" data-testid="quiz-writing-more">
									Writing the next questions… {view.progress.points} of {view.progress.maxPoints} points so far.
								</p>
							)}

							{!current && view.progress.finished && <Result view={view} busy={busy} onAdopt={(ids) => void adopt(ids)} />}
						</>
					)}
				</div>
			</main>
		</div>
	);
}

const STEP = "inline-flex items-center gap-2 rounded-lg border bg-card px-3 py-2 text-sm transition-colors hover:bg-accent";

/** On a question asked again because it was answered wrong before. */
function RepeatMark() {
	return (
		<span className="shrink-0 rounded-md border border-amber-400/60 px-1.5 text-xs text-amber-300" data-testid="quiz-repeat">
			Repeat
		</span>
	);
}

/** One option row: the statement with its letter; after the check it shows what was right (green), what was ticked wrongly (red), what was missed (dashed). */
function Option({ letter, text, correct, picked, checked, onToggle }: { letter: McqLetter; text: string; correct: boolean; picked: boolean; checked: boolean; onToggle?: () => void }) {
	const state = !checked ? (picked ? "picked" : "open") : correct ? (picked ? "right" : "missed") : picked ? "wrong" : "open";
	return (
		<button
			type="button"
			role="checkbox"
			aria-checked={picked}
			disabled={checked || !onToggle}
			onClick={onToggle}
			data-testid={`quiz-option-${letter}`}
			data-state={state}
			className={cn(
				"flex items-start gap-3 rounded-lg border px-3.5 py-2.5 text-left text-sm transition-colors",
				state === "open" && "bg-card hover:bg-accent disabled:hover:bg-card",
				state === "picked" && "border-amber-400/60 bg-amber-500/10",
				state === "right" && "border-emerald-500/60 bg-emerald-500/10",
				state === "missed" && "border-dashed border-emerald-500/60",
				state === "wrong" && "border-red-500/60 bg-red-500/10",
			)}
		>
			<span className={cn("flex size-6 shrink-0 items-center justify-center rounded-md border text-xs font-medium", picked && "border-current")}>{letter}</span>
			<span className="min-w-0 flex-1">{text}</span>
			{state === "right" && <CheckIcon aria-label="Correct and ticked" className="mt-0.5 size-4 shrink-0 text-emerald-400" />}
			{state === "missed" && <span className="shrink-0 text-xs text-emerald-400">correct</span>}
			{state === "wrong" && <XIcon aria-label="Ticked, but wrong" className="mt-0.5 size-4 shrink-0 text-red-400" />}
		</button>
	);
}

function QuestionCard({
	question,
	index,
	total,
	progress,
	picked,
	busy,
	hasMore,
	onToggle,
	onCheck,
	onNext,
}: {
	question: QuizQuestion;
	index: number;
	total: number;
	progress: QuizViewData["progress"];
	picked: readonly McqLetter[];
	busy: boolean;
	hasMore: boolean;
	onToggle: (letter: McqLetter) => void;
	onCheck: () => void;
	onNext: () => void;
}) {
	const answer = question.answer;
	return (
		<section className="flex flex-col gap-4" aria-label="Question" data-testid="quiz-question">
			<div className="flex items-center gap-3 text-xs text-muted-foreground">
				<span className="tabular-nums" data-testid="quiz-position">
					Question {index + 1} of {total}
				</span>
				{question.repeat && <RepeatMark />}
				<span className="h-1.5 flex-1 overflow-hidden rounded-full bg-muted" aria-hidden="true">
					<span className="block h-full rounded-full bg-amber-400" style={{ width: `${total > 0 ? Math.round((progress.answered / total) * 100) : 0}%` }} />
				</span>
				<span className="tabular-nums" data-testid="quiz-score-so-far">
					{progress.maxPoints > 0 ? `${progress.points} of ${progress.maxPoints} points` : "0 points"}
				</span>
			</div>
			<p className="text-base leading-relaxed" data-testid="quiz-question-text">
				{question.question}
			</p>
			<div className="flex flex-col gap-2" role="group" aria-label="Statements">
				{MCQ_LETTERS.map((letter) => (
					<Option key={letter} letter={letter} text={question.options[letter]} correct={question.correct.includes(letter)} picked={picked.includes(letter)} checked={Boolean(answer)} onToggle={() => onToggle(letter)} />
				))}
			</div>
			{!answer && <p className="text-xs text-muted-foreground">Tick every statement that applies — one to three of the four.</p>}
			{answer && (
				<div className="flex flex-col gap-2 rounded-lg border bg-card p-4 text-sm" data-testid="quiz-feedback">
					<p className={cn("font-medium", answer.right ? "text-emerald-400" : "text-red-400")} data-testid="quiz-verdict">
						{answer.right ? `Correct · ${quizPoints(question)} of ${MCQ_LETTERS.length} points` : `${quizPoints(question)} of ${MCQ_LETTERS.length} points — the correct answer is ${question.correct.join(", ")}`}
					</p>
					{question.explanation.split("\n").map((line, i) => (
						<p key={i} className="text-muted-foreground">
							{line}
						</p>
					))}
				</div>
			)}
			<div className="flex items-center gap-3">
				{!answer ? (
					<Button disabled={picked.length === 0 || busy} onClick={onCheck} data-testid="quiz-check">
						Check
					</Button>
				) : (
					<Button onClick={onNext} data-testid="quiz-next">
						{hasMore ? "Next question" : "See the result"}
					</Button>
				)}
				<span className="text-xs text-muted-foreground">Keys A–D, Enter</span>
			</div>
		</section>
	);
}

/** The end of a run: the score, the weakest subdecks, every question with its explanation and a way to keep a wrong one as a card, and where to go on. */
function Result({ view, busy, onAdopt }: { view: QuizViewData; busy: boolean; onAdopt: (questionIds?: string[]) => void }) {
	const { run, progress } = view;
	const percent = progress.maxPoints > 0 ? Math.round((progress.points / progress.maxPoints) * 100) : 0;
	const topics = weakTopics(run);
	const open = adoptableQuestions(run);
	return (
		<section className="flex flex-col gap-5" aria-label="Result" data-testid="quiz-result">
			<div className="flex flex-col gap-2 rounded-xl border bg-card p-5">
				<p className="font-title text-4xl tracking-tight" data-testid="quiz-score">
					{progress.points} of {progress.maxPoints} points
				</p>
				<p className="text-sm text-muted-foreground">{percent}%</p>
				<span className="h-2 overflow-hidden rounded-full bg-muted" aria-hidden="true">
					<span className="block h-full rounded-full bg-emerald-400" style={{ width: `${percent}%` }} />
				</span>
				{run.error && (
					<p className="text-xs text-muted-foreground" data-testid="quiz-note">
						{run.error}
					</p>
				)}
			</div>

			{topics.length > 0 && (
				<div className="flex flex-col gap-1.5" data-testid="quiz-weak-topics">
					<h2 className="text-xs uppercase tracking-widest text-muted-foreground/70">Where it went wrong</h2>
					{topics.map((t) => (
						<p key={t.topic} className="flex items-center justify-between rounded-lg border bg-card px-4 py-2 text-sm" data-testid="quiz-weak-topic">
							<span>{t.topic}</span>
							<span className="text-xs text-muted-foreground">{t.wrong} wrong</span>
						</p>
					))}
				</div>
			)}

			<div className="flex flex-col gap-1.5">
				<div className="flex items-center gap-3">
					<h2 className="flex-1 text-xs uppercase tracking-widest text-muted-foreground/70">The questions</h2>
					{open.length > 0 && (
						<Button variant="outline" size="sm" disabled={busy} onClick={() => onAdopt()} data-testid="quiz-adopt-all">
							<LayersIcon /> Add the {open.length} wrong to my cards
						</Button>
					)}
				</div>
				{run.questions.map((q, i) => (
					<details key={q.id} className="rounded-lg border bg-card" data-testid="quiz-review-item">
						<summary className="flex cursor-pointer items-start gap-3 px-4 py-2.5 text-sm">
							{q.answer?.right ? <CheckIcon aria-label="Right" className="mt-0.5 size-4 shrink-0 text-emerald-400" /> : <XIcon aria-label="Wrong" className="mt-0.5 size-4 shrink-0 text-red-400" />}
							<span className="min-w-0 flex-1">
								<span className="text-muted-foreground">{i + 1}. </span>
								{q.question}
							</span>
							{q.repeat && <RepeatMark />}
							<span className="shrink-0 text-xs tabular-nums text-muted-foreground" data-testid="quiz-review-points">
									{quizPoints(q)} of {MCQ_LETTERS.length}
								</span>
							</summary>
						<div className="flex flex-col gap-2 px-4 pb-4">
							{MCQ_LETTERS.map((letter) => (
								<Option key={letter} letter={letter} text={q.options[letter]} correct={q.correct.includes(letter)} picked={Boolean(q.answer?.picked.includes(letter))} checked />
							))}
							{q.explanation.split("\n").map((line, j) => (
								<p key={j} className="text-sm text-muted-foreground">
									{line}
								</p>
							))}
							{q.adopted ? (
								<p className="text-xs text-emerald-400" data-testid="quiz-adopted">
									In your cards.
								</p>
							) : (
								!q.answer?.right && (
									<Button variant="outline" size="sm" className="self-start" disabled={busy} onClick={() => onAdopt([q.id])} data-testid="quiz-adopt-one">
										<LayersIcon /> Add to my cards
									</Button>
								)
							)}
						</div>
					</details>
				))}
			</div>

			<div className="flex flex-wrap items-center gap-2" data-testid="quiz-next-steps">
				<Link href={`/quiz/new?course=${encodeURIComponent(run.courseId)}`} className={STEP} data-testid="quiz-again">
					<DumbbellIcon aria-hidden="true" className="size-4" /> New run
				</Link>
				<Link href={`/study?course=${encodeURIComponent(run.courseId)}`} className={STEP} data-testid="quiz-study">
					<LayersIcon aria-hidden="true" className="size-4" /> Study cards
				</Link>
				<Link href={`/course/${encodeURIComponent(run.courseId)}`} className={STEP} data-testid="quiz-course">
					<ArrowLeftIcon aria-hidden="true" className="size-4" /> Back to {view.courseName}
				</Link>
			</div>
		</section>
	);
}
