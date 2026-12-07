"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { ArrowLeftIcon, LayersIcon } from "lucide-react";
import type { LessonSource } from "@/src/core";

/**
 * What follows a finished lesson of a course (Learnbox 2.0, 2026-11, workflow slice 3): a strip at the end of the transcript with
 * "Make cards from this lesson" (once the lesson has been read into the knowledge graph, it has statements to make them from;
 * the same source as the header's button) and "Back to <course>". The chat shows it when the lesson's plan is through (or the
 * learner ticked the lesson off) and no turn is running.
 */
export function LessonNextSteps({ chatId, courseId }: { chatId: string; courseId: string }) {
	const [statements, setStatements] = useState(0);
	const [courseName, setCourseName] = useState<string | null>(null);

	useEffect(() => {
		let live = true;
		void fetch(`/api/create/lesson-source?chat=${encodeURIComponent(chatId)}`)
			.then((r) => (r.ok ? (r.json() as Promise<LessonSource>) : null))
			.then((source) => {
				if (live) setStatements(source ? source.statements.length : 0);
			})
			.catch(() => {
				/* no statements: the button stays out */
			});
		void fetch("/api/study/courses?archived=include")
			.then((r) => (r.ok ? (r.json() as Promise<{ courses?: { id: string; name: string }[] }>) : null))
			.then((out) => {
				if (live) setCourseName(out?.courses?.find((c) => c.id === courseId)?.name ?? null);
			})
			.catch(() => {
				/* the link falls back to "the course" */
			});
		return () => {
			live = false;
		};
	}, [chatId, courseId]);

	const step = "inline-flex items-center gap-2 rounded-lg border bg-card px-3 py-2 text-sm transition-colors hover:bg-accent";
	return (
		<div className="flex flex-wrap items-center gap-2 border-t pt-4" data-testid="lesson-next-steps">
			<span className="w-full text-xs uppercase tracking-widest text-muted-foreground/70">Next</span>
			{statements > 0 && (
				<Link href={`/create?lesson=${encodeURIComponent(chatId)}`} data-testid="lesson-next-cards" className={step}>
					<LayersIcon aria-hidden="true" className="size-4" /> Make cards from this lesson
				</Link>
			)}
			<Link href={`/course/${encodeURIComponent(courseId)}`} data-testid="lesson-next-course" className={step}>
				<ArrowLeftIcon aria-hidden="true" className="size-4" /> Back to {courseName ?? "the course"}
			</Link>
		</div>
	);
}
